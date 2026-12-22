"""Taking in a PDF: the request body is counted as it arrives, the file is read in blocks, and each person has a
daily limit. The server has little memory and keeps PDFs, so no upload is held whole and the disk has a floor.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import shutil
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import Request, UploadFile
from fastapi.exceptions import RequestValidationError
from python_multipart.multipart import parse_options_header
from starlette.datastructures import UploadFile as FormFile
from starlette.exceptions import HTTPException
from starlette.formparsers import MultiPartException

from app import access
from app.documents import User, as_utc
from app.pdf_pages import unnamed_disk_faults
from app.settings import get_settings

log = logging.getLogger(__name__)

BLOCK = 1024 * 1024
NO_ROOM = "PanelSummary has no room for new books right now. Try again later."
_NAME_MAX = 200
# Control characters, and lone surrogates (no database can store them).
_BAD_NAME_CHARACTER = re.compile("[\x00-\x1f\x7f-\x9f\ud800-\udfff]")
_FORM_ROOM = 1024 * 1024  # what the form's own lines may add to the file
_UNREADABLE = "There was an error parsing the body"
# `charset*=...`: the parser ignores the starred form today, so it is looked for separately.
_STARRED_CHARSET = re.compile(r";\s*charset\*", re.IGNORECASE)


class UploadRefused(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _too_large(max_bytes: int) -> UploadRefused:
    return UploadRefused(413, f"PDF too large (max {max_bytes // (1024 * 1024)} MB)")


def clean_file_name(raw: str) -> str:
    """The name of a PDF as it may be stored: no folders, no character that cannot be stored, at most 200
    characters with its ending kept."""
    name = _BAD_NAME_CHARACTER.sub("_", re.split(r"[/\\]", raw)[-1])
    return name if len(name) <= _NAME_MAX else name[: _NAME_MAX - 4] + name[-4:]


def _not_a_file() -> RequestValidationError:
    """What FastAPI answers for a request with no ``file``."""
    return RequestValidationError([{"type": "missing", "loc": ("body", "file"), "msg": "Field required", "input": None}])


async def read_upload_form(request: Request, max_bytes: int) -> UploadFile:
    """The file named ``file`` of the form, read only while the body stays within the limit. The caller closes it."""
    limit = max_bytes + _FORM_ROOM
    length = request.headers.get("content-length", "")
    if length.isdecimal() and int(length) > limit:
        raise _too_large(max_bytes)
    # Anything else is refused unread: the parser for urlencoded forms has no limit of its own.
    content_type = request.headers.get("content-type", "")
    if content_type.split(";")[0].strip().lower() != "multipart/form-data":
        raise _not_a_file()
    # The charset would choose how the parser decodes the fields and the file name, and some decoders take seconds
    # on a small field. No browser sends one.
    if b"charset" in parse_options_header(content_type)[1] or _STARRED_CHARSET.search(content_type):
        raise UploadRefused(400, _UNREADABLE)
    read, stopped = 0, None

    async def counted_receive():
        nonlocal read, stopped
        message = await request.receive()
        if message["type"] == "http.disconnect":
            stopped = UploadRefused(400, _UNREADABLE)
        else:
            read += len(message.get("body", b""))
            if read > limit:
                stopped = _too_large(max_bytes)
        if stopped is not None:
            raise MultiPartException("stopped")  # the one error on which the parser closes its temporary files
        return message

    try:
        form = await Request(request.scope, receive=counted_receive).form(max_files=1, max_fields=5)
    except Exception as error:
        if stopped is not None:
            raise stopped from None
        if isinstance(error, HTTPException):  # the parser's own refusal, with its sentence
            raise
        log.warning("upload form not read: %s", type(error).__name__)  # the type only: no body, no name
        if isinstance(error, OSError):  # the temporary disk is full
            raise UploadRefused(503, NO_ROOM) from error
        raise UploadRefused(400, _UNREADABLE) from error
    file = form.get("file")
    if not isinstance(file, FormFile):
        await form.close()
        raise _not_a_file()
    return file


def _measure(raw, max_bytes: int) -> str:
    digest, total = hashlib.sha256(), 0
    raw.seek(0)
    while block := raw.read(BLOCK):
        if total == 0 and not block.startswith(b"%PDF"):
            break
        total += len(block)
        if total > max_bytes:
            raise _too_large(max_bytes)
        digest.update(block)
    if total == 0:
        raise UploadRefused(400, "That file is not a PDF")
    raw.seek(0)
    return digest.hexdigest()


async def measure(file: UploadFile, max_bytes: int) -> str:
    """The SHA-256 of the file, which is left at its start. Refuses a file over the limit, or one that is no PDF."""
    return await asyncio.to_thread(_measure, file.file, max_bytes)


def _copy(raw, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f"{path.name}.{uuid.uuid4().hex}.part")
    try:
        raw.seek(0)
        with part.open("wb") as out:
            while block := raw.read(BLOCK):
                out.write(block)
        os.replace(part, path)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


async def store(file: UploadFile, path: Path) -> None:
    """Put the PDF where its hash says, only when it is not there yet. Two people may hold one PDF, so the file is
    shared and never rewritten: it is written next to its place under another name, then moved into place."""
    with unnamed_disk_faults():
        if not path.is_file():
            await asyncio.to_thread(_copy, file.file, path)


async def take_upload(user: User, now: datetime) -> None:
    """Count this upload against the person's day, in one update so that uploads sent at once count exactly."""
    if access.is_site_owner(user):
        return
    limit = get_settings().uploads_per_day
    day = as_utc(now).date().isoformat()
    users = User.get_motor_collection()
    counted = {"$cond": [{"$eq": ["$upload_day", day]}, {"$add": ["$uploads_that_day", 1]}, 1]}
    if limit > 0:
        result = await users.update_one(
            {"_id": user.id, "$or": [{"upload_day": {"$ne": day}}, {"uploads_that_day": {"$lt": limit}}]},
            [{"$set": {"uploads_that_day": counted, "upload_day": day}}],
        )
        if result.matched_count:
            return
    if not await users.count_documents({"_id": user.id}, limit=1):  # deleted while the body arrived
        raise UploadRefused(401, "Sign in first.")
    raise UploadRefused(429, f"You can add {limit} books a day. Try again tomorrow.")


async def give_back_upload(user: User, taken_at: datetime) -> None:
    """Undo one ``take_upload`` of this request: it started no reading."""
    if not access.is_site_owner(user):  # who is not counted
        await User.get_motor_collection().update_one(
            {"_id": user.id, "upload_day": as_utc(taken_at).date().isoformat(), "uploads_that_day": {"$gt": 0}},
            {"$inc": {"uploads_that_day": -1}},
        )


def keep_free() -> int:
    """How many bytes of the disk stay free."""
    return int(get_settings().min_free_disk_gb * 1024**3)


def room_on_disk(folder: Path) -> bool:
    """Whether the disk that holds ``folder`` (which need not exist yet) still has the free room it must keep."""
    with unnamed_disk_faults():
        there = next(path for path in (folder, *folder.parents) if path.exists())
        return shutil.disk_usage(there).free >= keep_free()
