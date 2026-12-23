"""Taking in a PDF: the request body is counted as it arrives, the file is read in blocks, and each person has a
daily limit and one open upload at a time. The server has little memory and keeps PDFs, so no upload is held whole and
the disk has a floor.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
import re
import shutil
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Iterator, Optional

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
STILL_OPEN = "Your other PDF is still being added. Try again when that is done."
SILENT_S = 60  # a browser that sends nothing more of the body for so long has gone away without a word
_SAY_NO_ROOM_EVERY_S = 60
_NAME_MAX = 200
# Control characters, and lone surrogates (no database can store them).
_BAD_NAME_CHARACTER = re.compile("[\x00-\x1f\x7f-\x9f\ud800-\udfff]")
_FORM_ROOM = 1024 * 1024  # what the form's own lines may add to the file
_UNREADABLE = "There was an error parsing the body"
# `charset*=...`: the parser ignores the starred form today, so it is looked for separately.
_STARRED_CHARSET = re.compile(r";\s*charset\*", re.IGNORECASE)

# Who has an upload open, by user id. In the memory of the one API process, as the turns of app/turns.py.
_OPEN: set[str] = set()
_no_room_said_at: Optional[float] = None


class UploadRefused(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _too_large(max_bytes: int) -> UploadRefused:
    return UploadRefused(413, f"PDF too large (max {max_bytes // (1024 * 1024)} MB)")


def _none_left() -> UploadRefused:
    return UploadRefused(429, f"You can add {get_settings().uploads_per_day} books a day. Try again tomorrow.")


@contextlib.contextmanager
def open_upload(user: User, now: datetime) -> Iterator[None]:
    """Around the whole of an upload, before any of its body is read: refuses for what costs nothing to know, and holds
    the person's one place until the end, however it ends. ``user`` was just loaded: the count that holds is made by
    ``take_upload``. Nothing here waits, so no other upload comes between the look at the disk and the place."""
    who = str(user.id)
    require_room(new=1)
    used = user.uploads_that_day if user.upload_day == as_utc(now).date().isoformat() else 0
    if used >= get_settings().uploads_per_day and not access.is_site_owner(user):
        raise _none_left()
    if who in _OPEN:
        raise UploadRefused(429, STILL_OPEN)
    _OPEN.add(who)
    try:
        yield
    finally:
        _OPEN.remove(who)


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
    read = 0
    stopped: Optional[BaseException] = None

    def stop(why: BaseException) -> MultiPartException:
        """The one error on which the parser closes its temporary files. ``why`` is raised in its place afterwards."""
        nonlocal stopped
        stopped = why
        return MultiPartException("stopped")

    async def counted_receive():
        nonlocal read
        try:
            async with asyncio.timeout(SILENT_S):
                message = await request.receive()
        except asyncio.CancelledError as cancelled:
            raise stop(cancelled) from None
        except TimeoutError:
            raise stop(UploadRefused(400, _UNREADABLE)) from None
        if message["type"] == "http.disconnect":
            raise stop(UploadRefused(400, _UNREADABLE))
        read += len(message.get("body", b""))
        if read > limit:
            raise stop(_too_large(max_bytes))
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


def _can_be_opened(path: Path) -> bool:
    """Whether a PDF is there that can be read to its end. No PyMuPDF here: it says nothing about a page of it."""
    try:
        with path.open("rb") as pdf:
            block = pdf.read(BLOCK)
            if not block.startswith(b"%PDF"):  # what ``_measure`` asks of an upload
                return False
            while block:
                block = pdf.read(BLOCK)
    except OSError:
        return False
    return True


async def store(file: UploadFile, path: Path) -> None:
    """Put the PDF where its hash says, only when none that can be opened is there. Two people may hold one PDF, so the
    file is shared and a good one is never rewritten. It is written next to its place under another name, then moved into
    place: whoever opens a broken one meanwhile finds the old file or the new one."""
    with unnamed_disk_faults():
        if not await asyncio.to_thread(_can_be_opened, path):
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
    raise _none_left()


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


def keep_free_of_pictures() -> int:
    """The same for the saved page pictures of books. They stop long before uploads do: a picture that is not kept is
    drawn again, and nobody's reading may take the room for new books."""
    return 2 * keep_free()


def _free_on_disk(folder: Path) -> int:
    """How many bytes are free on the disk that holds ``folder``, which need not exist yet."""
    with unnamed_disk_faults():
        there = next(path for path in (folder, *folder.parents) if path.exists())
        return shutil.disk_usage(there).free


def require_room(new: int = 0) -> None:
    """Refuses an upload when the disk could lose the room it must keep: every open upload, and ``new`` ones, may still
    write the largest PDF. Asked before the body, which goes to a temporary file, and again before that is copied: so an
    upload never writes more than that between two looks."""
    global _no_room_said_at
    settings = get_settings()
    uploads, free = len(_OPEN) + new, _free_on_disk(settings.pdf_dir)
    if free - uploads * settings.max_pdf_size_mb * 1024 * 1024 >= keep_free():
        return
    now = time.monotonic()
    if _no_room_said_at is None or now - _no_room_said_at >= _SAY_NO_ROOM_EVERY_S:
        _no_room_said_at = now
        log.warning(
            "an upload was refused for lack of room: %d MB of the disk are free and %d MB must stay free;"
            " uploads open with this one: %d, each may take %d MB",
            free // 1024**2, keep_free() // 1024**2, uploads, settings.max_pdf_size_mb,
        )  # fmt: skip
    raise UploadRefused(503, NO_ROOM)
