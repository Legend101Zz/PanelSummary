"""Uploads: read in blocks, limited per person, and safe against a deletion.

The database tests need a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
The limit is small here (MAX_PDF_SIZE_MB=1), so no test writes a large file.
"""

from __future__ import annotations

import asyncio
import errno
import hashlib
import io
import json
import logging
import os
import pathlib
import time
from collections import Counter, namedtuple
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from helpers import ORIGIN, api_client, claim_next, make_user, owner_client, run_scenario, sign_in, untitled_pdf
from test_ownership import _file, _insert_book, _pdf, _pdf_dir
from test_preflight import needs_mongo

OWNER = "owner@example.test"
MB = 1024 * 1024
TOO_LARGE = "PDF too large (max 1 MB)"
LIMIT_SENTENCE = "You can add 5 books a day. Try again tomorrow."
NO_ROOM = "PanelSummary has no room for new books right now. Try again later."
STILL_OPEN = "Your other PDF is still being added. Try again when that is done."


@pytest.fixture(autouse=True)
def _each_test_begins_and_ends_with_no_upload_open(monkeypatch):
    from app import uploads

    monkeypatch.setattr(uploads, "_no_room_said_at", None)
    yield
    assert uploads._OPEN == set()


def _run(monkeypatch, tmp_path, scenario, **env):
    env.setdefault("MAX_PDF_SIZE_MB", "1")
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_uploads", OWNER_EMAIL=OWNER, **env)


def _members_can_make(monkeypatch):
    """v0.4 opens uploads to members; until that rule changes, the tests open it themselves."""
    from app import access

    monkeypatch.setattr(access, "can_make", lambda user: user is not None)


def _files_on_disk(tmp_path):
    folder = _pdf_dir(tmp_path)
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


async def _nothing_was_made(tmp_path):
    from app.documents import GenerationJob, LibraryBook

    assert await LibraryBook.find_all().count() == 0 and await GenerationJob.find_all().count() == 0
    assert _files_on_disk(tmp_path) == []


# --- reading in blocks: no database ---


class _Raw:
    """A file of `blocks` MB that starts with the PDF mark and records what every read asked for."""

    def __init__(self, blocks: int):
        self.size, self.at, self.asked, self.given = blocks * MB, 0, [], 0

    def read(self, size=None):
        self.asked.append(size)
        assert size is not None and size > 0, "read() without a size"
        count = min(size, self.size - self.at)
        block = (b"%PDF" + bytes(count))[:count] if self.at == 0 else bytes(count)
        self.at += count
        self.given += count
        return block

    def seek(self, offset):
        self.at = offset


class _Upload:
    def __init__(self, blocks: int):
        self.file = _Raw(blocks)


def test_a_large_upload_is_not_read_into_memory(tmp_path):
    from app.uploads import BLOCK, measure, store

    upload = _Upload(60)

    async def scenario():
        digest = await measure(upload, 60 * MB)
        assert upload.file.at == 0  # left at the start
        small = _Upload(2)
        await store(small, tmp_path / "pdfs" / "a.pdf")
        assert (tmp_path / "pdfs" / "a.pdf").stat().st_size == 2 * MB
        assert small.file.asked and max(small.file.asked) <= BLOCK
        assert [p.name for p in (tmp_path / "pdfs").iterdir()] == ["a.pdf"]
        return digest

    digest = asyncio.run(scenario())
    expected = hashlib.sha256(b"%PDF")
    expected.update(bytes(60 * MB - 4))
    assert digest == expected.hexdigest()
    assert BLOCK == MB and max(upload.file.asked) <= BLOCK


def test_a_file_over_the_limit_is_refused_early():
    from app.uploads import BLOCK, UploadRefused, measure

    upload = _Upload(200)
    with pytest.raises(UploadRefused) as refused:
        asyncio.run(measure(upload, 60 * MB))
    assert (refused.value.status_code, refused.value.message) == (413, "PDF too large (max 60 MB)")
    assert upload.file.given <= 60 * MB + BLOCK


@pytest.mark.parametrize("content", [b"", b"not a PDF at all", b"%PD"])
def test_a_file_that_does_not_start_like_a_pdf_is_refused(content):
    from app.uploads import UploadRefused, measure

    class _Small:
        file = io.BytesIO(content)

    with pytest.raises(UploadRefused) as refused:
        asyncio.run(measure(_Small(), MB))
    assert (refused.value.status_code, refused.value.message) == (400, "That file is not a PDF")


WHOLE = b"%PDF" + b"text" * (MB // 2 - 1)  # 2 MB


def _place_of(tmp_path, pdf: bytes = WHOLE) -> pathlib.Path:
    return tmp_path / f"{hashlib.sha256(pdf).hexdigest()}.pdf"


def test_store_leaves_a_pdf_that_is_there(tmp_path):
    from app.uploads import store

    path = _place_of(tmp_path)
    path.write_bytes(WHOLE)
    before = path.stat()
    upload = _Upload(1)
    asyncio.run(store(upload, path))
    after = path.stat()
    assert (after.st_ino, after.st_mtime_ns, after.st_size) == (before.st_ino, before.st_mtime_ns, before.st_size)
    assert upload.file.asked == [] and list(tmp_path.iterdir()) == [path]


def _nobody_may_read(monkeypatch, path):
    path.write_bytes(WHOLE)
    path.chmod(0)


def _a_bad_place_in_the_middle(monkeypatch, path):
    path.write_bytes(WHOLE)
    real = pathlib.Path.open

    class _Bad(io.FileIO):
        def readinto(self, block):
            if self.tell() >= MB:
                raise OSError(errno.EIO, os.strerror(errno.EIO))
            return super().readinto(block)

    monkeypatch.setattr(
        pathlib.Path, "open", lambda self, mode="r", *more: _Bad(self) if (self, mode) == (path, "rb") else real(self, mode, *more)
    )


BROKEN = {
    "nobody may read it": _nobody_may_read,
    "the disk has a bad place": _a_bad_place_in_the_middle,
    "it is empty": lambda _patch, path: path.write_bytes(b""),
    "it is all zeros": lambda _patch, path: path.write_bytes(bytes(2 * MB)),
    "it was cut short": lambda _patch, path: path.write_bytes(WHOLE[:MB]),
    "its second half is zeros": lambda _patch, path: path.write_bytes(WHOLE[:MB] + bytes(MB)),
    "it is another PDF": lambda _patch, path: path.write_bytes(b"%PDF of another day"),
}


@pytest.mark.parametrize("how", BROKEN)
def test_store_writes_a_file_again_that_is_not_whole(monkeypatch, tmp_path, how):
    """In one step: whoever opens it finds the old one or the new one, and an open one can be read to its end."""
    from app import uploads

    path, upload, moves = _place_of(tmp_path), SimpleNamespace(file=io.BytesIO(WHOLE)), []
    real = os.replace

    def watched(old, new):
        assert path.exists()
        real(old, new)
        moves.append(pathlib.Path(new))

    with monkeypatch.context() as patch:
        BROKEN[how](patch, path)
        patch.setattr(os, "replace", watched)
        for gone in ("unlink", "rename"):
            patch.setattr(pathlib.Path, gone, lambda *_args, **_kwargs: pytest.fail("a file was taken away"))
        asyncio.run(uploads.store(upload, path))
    assert moves == [path] and list(tmp_path.iterdir()) == [path]
    assert path.read_bytes() == WHOLE


def test_a_broken_file_stays_when_it_cannot_be_written_again(tmp_path):
    from app.pdf_pages import PdfNotRead
    from app.uploads import store

    path = tmp_path / "a.pdf"
    path.write_bytes(b"")
    before = path.stat().st_ino

    class _DiskFull(_Upload):
        def __init__(self):
            self.file = SimpleNamespace(seek=lambda _at: None, read=self._fails)

        def _fails(self, _size):
            raise OSError(errno.ENOSPC, os.strerror(errno.ENOSPC))

    with pytest.raises(PdfNotRead):
        asyncio.run(store(_DiskFull(), path))
    assert [p.name for p in tmp_path.iterdir()] == ["a.pdf"] and path.stat().st_ino == before


def _a_disk_with(monkeypatch, free) -> None:
    """``free()`` says how many bytes of the disk are free."""
    from app import uploads

    usage = namedtuple("usage", "total used free")
    monkeypatch.setattr(uploads.shutil, "disk_usage", lambda _path: usage(0, 0, free()))


def test_the_floor_counts_what_open_uploads_may_still_take(monkeypatch, tmp_path):
    from app import uploads
    from app.settings import get_settings

    monkeypatch.setenv("MIN_FREE_DISK_GB", "2")
    monkeypatch.setenv("MAX_PDF_SIZE_MB", "60")
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path / "not" / "there" / "yet"))
    get_settings.cache_clear()
    try:
        for already_open, new in ((0, 0), (0, 1), (3, 0), (3, 1)):
            monkeypatch.setattr(uploads, "_OPEN", {str(n) for n in range(already_open)})
            needed = 2 * 1024**3 + (already_open + new) * 60 * MB
            _a_disk_with(monkeypatch, lambda needed=needed: needed)
            uploads.require_room(new=new)
            _a_disk_with(monkeypatch, lambda needed=needed: needed - 1)
            with pytest.raises(uploads.UploadRefused) as refused:
                uploads.require_room(new=new)
            assert (refused.value.status_code, refused.value.message) == (503, NO_ROOM)
        monkeypatch.setattr(uploads, "_OPEN", set())
    finally:
        get_settings.cache_clear()


def test_the_settings_defaults(monkeypatch):
    from app.settings import Settings

    monkeypatch.delenv("UPLOADS_PER_DAY", raising=False)
    monkeypatch.delenv("MIN_FREE_DISK_GB", raising=False)
    settings = Settings(_env_file=None)
    assert (settings.uploads_per_day, settings.min_free_disk_gb) == (5, 5.0)


# --- the body of the request: who is read, and how much ---

BOUNDARY = "xBOUNDARYx"


def _head(field: str = "file", name: str = "book.pdf") -> bytes:
    return (
        f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="{field}"; filename="{name}"\r\n'
        "Content-Type: application/pdf\r\n\r\n"
    ).encode()


async def _raw_upload(app, receive, *, token=None, length=None, content_type="multipart/form-data"):
    """POST /upload as raw ASGI, so the test decides what every read of the body gives."""
    from app.sessions import session_cookie_name

    headers = [(b"origin", ORIGIN.encode())]
    if content_type is not None:
        headers.append((b"content-type", f"{content_type}; boundary={BOUNDARY}".encode()))
    if token is not None:
        headers.append((b"cookie", f"{session_cookie_name()}={token}".encode()))
    if length is not None:
        headers.append((b"content-length", str(length).encode()))
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": "/upload", "raw_path": b"/upload", "root_path": "", "query_string": b"", "headers": headers,
        "client": ("127.0.0.1", 1), "server": ("api", 80),
    }  # fmt: skip
    sent = []

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    return status, json.loads(b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body"))


async def _never_read():
    pytest.fail("the body was read")


def _spooled_files(monkeypatch) -> list:
    """Every temporary file the form parser opens from now on."""
    from starlette import formparsers

    opened = []
    real = formparsers.SpooledTemporaryFile

    def record(*args, **kwargs):
        opened.append(real(*args, **kwargs))
        return opened[-1]

    monkeypatch.setattr(formparsers, "SpooledTemporaryFile", record)
    return opened


@needs_mongo
def test_a_guest_and_a_member_are_refused_without_the_body_being_read(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        member = await make_user("member")
        assert await _raw_upload(app, _never_read, length=60 * MB) == (401, {"detail": "Sign in first."})
        assert await _raw_upload(app, _never_read, token=await sign_in(member)) == (
            403, {"detail": "Making manga is only open to the site owner right now."},
        )  # fmt: skip
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_length_over_the_limit_is_refused_without_reading(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        token = await sign_in(await make_user("owner"))
        answer = await _raw_upload(app, _never_read, token=token, length=2 * MB + 1)
        assert answer == (413, {"detail": TOO_LARGE})
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_body_without_a_length_is_cut_at_the_limit(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        opened = _spooled_files(monkeypatch)
        token = await sign_in(await make_user("owner"))
        step, given = 256 * 1024, []

        async def endless():
            body = _head() + b"%PDF" if not given else bytes(step)
            given.append(len(body))
            assert sum(given) < 8 * MB, "the body was not cut"
            return {"type": "http.request", "body": body, "more_body": True}

        assert await _raw_upload(app, endless, token=token) == (413, {"detail": TOO_LARGE})
        assert sum(given) <= MB + MB + step
        assert opened and all(file.closed for file in opened)
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_form_without_a_file_named_file_is_422(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        opened = _spooled_files(monkeypatch)
        missing = {"detail": [{"type": "missing", "loc": ["body", "file"], "msg": "Field required"}]}
        async with await owner_client(app) as api:
            for kwargs in ({}, {"data": {"file": "text"}}, {"files": {"other": ("book.pdf", _pdf())}}, {"json": {}}):
                answer = await api.post("/upload", **kwargs)
                assert (answer.status_code, answer.json()) == (422, missing), kwargs
        assert opened and all(file.closed for file in opened)
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_form_that_cannot_be_read_is_400(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        opened = _spooled_files(monkeypatch)
        async with await owner_client(app) as api:
            two = await api.post("/upload", files=[("file", ("a.pdf", _pdf())), ("file", ("b.pdf", _pdf()))])
        assert (two.status_code, two.json()) == (400, {"detail": "Too many files. Maximum number of files is 1."})
        token = await sign_in(await make_user("member", email="writer@example.test", handle="writer"))
        _members_can_make(monkeypatch)
        messages = [{"type": "http.request", "body": _head() + b"%PDF", "more_body": True}, {"type": "http.disconnect"}]

        async def leaves_half_way():
            return messages.pop(0)

        unreadable = {"detail": "There was an error parsing the body"}
        assert await _raw_upload(app, leaves_half_way, token=token) == (400, unreadable)
        assert opened and all(file.closed for file in opened)
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_route_refuses_a_bad_file_and_closes_it(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        opened = _spooled_files(monkeypatch)
        over = b"%PDF" + bytes(MB)  # over the limit, inside the room for the form
        async with await owner_client(app) as api:
            for files, expected in (
                (_file(over), (413, TOO_LARGE)),
                (_file(b"hello"), (400, "That file is not a PDF")),
                (_file(_pdf(), "book.txt"), (400, "Only PDF files are supported")),
            ):
                answer = await api.post("/upload", files=files)
                assert (answer.status_code, answer.json()["detail"]) == expected
            assert (await api.post("/upload", files=_file(_pdf()))).status_code == 200
        assert len(opened) == 4 and all(file.closed for file in opened)

    _run(monkeypatch, tmp_path, scenario)


# --- the daily limit and the disk floor ---


@needs_mongo
def test_the_sixth_book_of_a_day_is_refused(monkeypatch, tmp_path):
    async def scenario():
        from app.api import library
        from app.documents import GenerationJob, LibraryBook, User
        from app.main import app

        _members_can_make(monkeypatch)
        member = await make_user("member")
        async with api_client(app, token=await sign_in(member)) as api:
            books = [_pdf(f"book {n}") for n in range(6)]  # kept: the same text gives other bytes each time
            for data in books[:5]:
                assert (await api.post("/upload", files=_file(data))).status_code == 200
            files = _files_on_disk(tmp_path)
            sixth = await api.post("/upload", files=_file(books[5]))
            assert (sixth.status_code, sixth.json()) == (429, {"detail": LIMIT_SENTENCE})
            assert await LibraryBook.find_all().count() == 5 and await GenerationJob.find_all().count() == 5
            assert _files_on_disk(tmp_path) == files

            # nor is a book they hold looked for: that would need the body
            again = await api.post("/upload", files=_file(books[0]))
            assert (again.status_code, again.json()) == (429, {"detail": LIMIT_SENTENCE})
            assert (await User.get(member.id)).uploads_that_day == 5

            tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
            monkeypatch.setattr(library, "utcnow", lambda: tomorrow)
            assert (await api.post("/upload", files=_file(books[5]))).status_code == 200
            again = await api.post("/upload", files=_file(books[0]))  # a book they hold: not counted
            assert again.status_code == 200 and again.json()["cached"] is True
        row = await User.get(member.id)
        assert (row.upload_day, row.uploads_that_day) == (tomorrow.strftime("%Y-%m-%d"), 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_site_owner_has_no_daily_limit(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with await owner_client(app) as api:
            codes = [(await api.post("/upload", files=_file(_pdf(f"book {n}")))).status_code for n in range(6)]
        assert codes == [200] * 6

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_day_of_the_limit_is_the_utc_day_and_the_number_is_the_setting(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User
        from app.uploads import UploadRefused, take_upload

        member = await make_user("member")
        india = timezone(timedelta(hours=5, minutes=30))
        await take_upload(member, datetime(2027, 1, 2, 2, 0, tzinfo=india))  # 1 January in UTC
        await take_upload(member, datetime(2027, 1, 1, 23, 0, tzinfo=timezone.utc))
        with pytest.raises(UploadRefused) as refused:
            await take_upload(member, datetime(2027, 1, 1, 23, 59, tzinfo=timezone.utc))
        assert refused.value.message == "You can add 2 books a day. Try again tomorrow."
        await take_upload(member, datetime(2027, 1, 2, 0, 0, tzinfo=timezone.utc))
        row = await User.get(member.id)
        assert (row.upload_day, row.uploads_that_day) == ("2027-01-02", 1)

        await member.delete()
        with pytest.raises(UploadRefused) as gone:
            await take_upload(member, datetime(2027, 1, 3, tzinfo=timezone.utc))
        assert (gone.value.status_code, gone.value.message) == (401, "Sign in first.")
        assert await User.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario, UPLOADS_PER_DAY="2")


@needs_mongo
def test_ten_uploads_counted_at_once_count_exactly(monkeypatch, tmp_path):
    """One person has one upload open, but two API processes would not know of each other's: the count holds alone."""

    async def scenario():
        from app.documents import User
        from app.uploads import UploadRefused, take_upload

        member = await make_user("member")
        now = datetime(2027, 1, 1, 12, 0, tzinfo=timezone.utc)
        taken = await asyncio.gather(*[take_upload(member, now) for _ in range(10)], return_exceptions=True)
        assert [one for one in taken if one is not None and not isinstance(one, UploadRefused)] == []
        assert Counter(getattr(one, "message", None) for one in taken) == {None: 5, LIMIT_SENTENCE: 5}
        assert (await User.get(member.id)).uploads_that_day == 5

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_failed_book_uploaded_again_is_counted(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        _members_can_make(monkeypatch)
        member = await make_user("member")
        data = _pdf()
        async with api_client(app, token=await sign_in(member)) as api:
            first = (await api.post("/upload", files=_file(data))).json()
            await LibraryBook.get_motor_collection().update_one({}, {"$set": {"status": "failed"}})
            again = await api.post("/upload", files=_file(data))
        assert again.status_code == 200 and again.json()["cached"] is False
        assert again.json()["book"]["id"] == first["book"]["id"]
        assert (await User.get(member.id)).uploads_that_day == 2

    _run(monkeypatch, tmp_path, scenario)


def _full(monkeypatch) -> None:
    from app.uploads import keep_free

    _a_disk_with(monkeypatch, lambda: keep_free())  # nothing is free above the floor


@needs_mongo
def test_a_disk_that_fills_while_the_body_arrives_refuses(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app import uploads
        from app.documents import User
        from app.main import app

        _members_can_make(monkeypatch)
        real_measure = uploads.measure
        member = await make_user("member")
        for person in (member, await make_user("owner")):  # the floor holds for everyone
            with monkeypatch.context() as patched:

                async def and_the_disk_is_full(*args):
                    digest = await real_measure(*args)
                    _full(patched)
                    return digest

                patched.setattr(uploads, "measure", and_the_disk_is_full)
                async with api_client(app, token=await sign_in(person)) as api:
                    answer = await api.post("/upload", files=_file(_pdf()))
            assert (answer.status_code, answer.json()) == (503, {"detail": NO_ROOM})
        await _nothing_was_made(tmp_path)
        assert (await User.get(member.id)).uploads_that_day == 0
        assert len(_said(caplog)) == 1

    _run(monkeypatch, tmp_path, scenario)


# --- what is refused before the body is read ---


class _Body:
    """The body of one upload, in pieces. ``given`` counts what was asked for; it can wait or do something before a piece."""

    def __init__(self, pdf: bytes, *, step: int = 64 * 1024, before=None):
        whole = _head() + pdf + _tail()
        self.pieces = [whole[at : at + step] for at in range(0, len(whole), step)]
        self.length, self.given, self.before = len(whole), 0, before

    async def __call__(self):
        await asyncio.sleep(0)
        if self.before is not None:
            await self.before(self)
        if not self.pieces:
            return {"type": "http.disconnect"}
        piece = self.pieces.pop(0)
        self.given += len(piece)
        return {"type": "http.request", "body": piece, "more_body": bool(self.pieces)}


def _said(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "app.uploads"]


async def _until(true, within: float = 5.0) -> None:
    async with asyncio.timeout(within):
        while not true():
            await asyncio.sleep(0.005)


@needs_mongo
def test_what_costs_nothing_to_know_is_refused_in_order_with_the_body_unread(monkeypatch, tmp_path):
    """Who asks, then the disk, then the day, then an upload of theirs that is open."""

    async def scenario():
        from app import uploads
        from app.main import app

        today = datetime.now(timezone.utc).date().isoformat()
        reader = await make_user("member")
        used_up = await make_user(
            "member", email="writer@example.test", handle="writer", upload_day=today, uploads_that_day=5
        )
        owner = await make_user("owner", upload_day=today, uploads_that_day=50)  # who is not counted
        tokens = {who: await sign_in(person) for who, person in (("reader", reader), ("used up", used_up), ("owner", owner))}

        async def answer(who):
            body = _Body(_pdf())
            status, said = await _raw_upload(app, body, token=tokens.get(who), length=body.length)
            assert body.given == 0 or status == 200, (who, status)
            return status, said.get("detail")

        nobody, not_open = (401, "Sign in first."), (403, "Making manga is only open to the site owner right now.")
        with monkeypatch.context() as patched:
            patched.setattr(uploads, "_OPEN", {str(person.id) for person in (reader, used_up, owner)})
            _full(patched)
            assert [await answer(who) for who in ("guest", "reader", "owner")] == [nobody, not_open, (503, NO_ROOM)]
            _members_can_make(patched)
            assert [await answer(who) for who in ("guest", "reader", "used up")] == [nobody, (503, NO_ROOM), (503, NO_ROOM)]
            patched.undo()
            _members_can_make(patched)
            patched.setattr(uploads, "_OPEN", {str(person.id) for person in (reader, used_up, owner)})
            assert [await answer(who) for who in ("used up", "reader", "owner")] == [
                (429, LIMIT_SENTENCE), (429, STILL_OPEN), (429, STILL_OPEN),
            ]  # fmt: skip
        await _nothing_was_made(tmp_path)
        _members_can_make(monkeypatch)
        assert [(await answer(who))[0] for who in ("used up", "reader", "owner")] == [429, 200, 200]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_upload_from_yesterday_is_not_counted_today(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        _members_can_make(monkeypatch)
        yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).date().isoformat()
        member = await make_user("member", upload_day=yesterday, uploads_that_day=5)
        async with api_client(app, token=await sign_in(member)) as api:
            assert (await api.post("/upload", files=_file(_pdf()))).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


# --- one open upload for each person ---


@needs_mongo
@pytest.mark.parametrize("role", ["member", "owner"])
def test_of_ten_uploads_at_once_by_one_person_one_goes_on(monkeypatch, tmp_path, role):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        _members_can_make(monkeypatch)
        opened = _spooled_files(monkeypatch)
        token = await sign_in(await make_user(role))
        others_answered = asyncio.Event()

        async def held(body):
            if body.given:  # its last piece waits until everybody else has an answer
                await others_answered.wait()

        bodies = [_Body(b"%PDF" + bytes([n]) * 300_000, before=held) for n in range(10)]
        sent = [asyncio.create_task(_raw_upload(app, body, token=token)) for body in bodies]
        await _until(lambda: sum(one.done() for one in sent) == 9)
        assert sorted(body.given > 0 for body in bodies) == [False] * 9 + [True] and len(opened) == 1
        others_answered.set()
        answers = [await one for one in sent]
        assert [answer for answer in answers if answer[0] != 200] == [(429, {"detail": STILL_OPEN})] * 9
        assert await LibraryBook.find_all().count() == 1 and len(_files_on_disk(tmp_path)) == 1
        assert (await _raw_upload(app, _Body(b"%PDF the next one"), token=token))[0] == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_body_that_comes_a_byte_at_a_time_holds_only_its_own_persons_place(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        _members_can_make(monkeypatch)
        slow = await sign_in(await make_user("member"))
        other = await sign_in(await make_user("member", email="writer@example.test", handle="writer"))
        go_on = asyncio.Event()

        async def halfway(body):
            if body.given == 100:
                await go_on.wait()

        body = _Body(b"%PDF a small one", step=1, before=halfway)
        dribbled = asyncio.create_task(_raw_upload(app, body, token=slow))
        await _until(lambda: body.given == 100)
        assert await _raw_upload(app, _never_read, token=slow) == (429, {"detail": STILL_OPEN})
        assert (await _raw_upload(app, _Body(b"%PDF of another person"), token=other))[0] == 200
        go_on.set()
        assert (await dribbled)[0] == 200
        assert (await _raw_upload(app, _Body(b"%PDF the next one"), token=slow))[0] == 200

    _run(monkeypatch, tmp_path, scenario)


WAYS_OUT = {
    "it is added": 200,
    "it is no PDF": 400,
    "it is too large": 413,
    "it is no form": 422,
    "the browser goes away": 400,
    "the browser goes away without a word": 400,
    "the disk is full at the end": 503,
    "none is left at the end": 429,
    "the temporary disk is full": 503,
    "an error while the book is added": RuntimeError,
    "cancelled while the body arrives": asyncio.CancelledError,
    "cancelled while the book is added": asyncio.CancelledError,
}


@needs_mongo
@pytest.mark.parametrize("how", WAYS_OUT)
def test_the_place_is_free_again_after(monkeypatch, tmp_path, how):
    async def scenario():
        from starlette.datastructures import UploadFile

        from app import uploads
        from app.documents import LibraryBook
        from app.main import app

        _members_can_make(monkeypatch)
        opened = _spooled_files(monkeypatch)
        member = await make_user("member")
        token = await sign_in(member)
        pdf, at_the_end, reached = b"%PDF" + bytes(300_000), None, asyncio.Event()

        async def waits_for_ever(*_args, **_kwargs):
            assert uploads._OPEN == {str(member.id)}
            reached.set()
            await asyncio.Event().wait()

        async def the_last_piece(body):
            if len(body.pieces) == 1 and at_the_end is not None:
                await at_the_end(body)

        async def goes_away(body):
            body.pieces.clear()

        async def breaks(*_args, **_kwargs):
            raise RuntimeError("broken")

        async def no_space_left(*_args):
            raise OSError(28, "No space left on device")

        async def none_left(*_args):
            raise uploads.UploadRefused(429, LIMIT_SENTENCE)

        with monkeypatch.context() as patched:
            if how == "it is no PDF":
                pdf = b"hello"
            if how == "it is too large":
                pdf = b"%PDF" + bytes(3 * MB)
            if how == "the browser goes away":
                at_the_end = goes_away
            if how == "the browser goes away without a word":
                patched.setattr(uploads, "SILENT_S", 0.1)
                at_the_end = waits_for_ever
            if how == "the disk is full at the end":
                at_the_end = lambda _body: asyncio.sleep(0, _full(patched))  # noqa: E731
            if how == "none is left at the end":
                patched.setattr(uploads, "take_upload", none_left)
            if how == "the temporary disk is full":
                patched.setattr(UploadFile, "write", no_space_left)
            if how == "an error while the book is added":
                patched.setattr(LibraryBook, "insert", breaks)
            if how == "cancelled while the body arrives":
                at_the_end = waits_for_ever
            if how == "cancelled while the book is added":
                patched.setattr(uploads, "take_upload", waits_for_ever)
            form = "application/json" if how == "it is no form" else "multipart/form-data"
            sent = asyncio.create_task(
                _raw_upload(app, _Body(pdf, before=the_last_piece), token=token, content_type=form)
            )
            if how.startswith("cancelled"):
                await asyncio.wait_for(reached.wait(), 5)
                sent.cancel()
            want = WAYS_OUT[how]
            # Not asyncio.timeout: where a cancelled upload is wanted, its own cancelling would pass for that.
            assert (await asyncio.wait({sent}, timeout=10))[0], "the upload did not end in 10 s"
            if isinstance(want, int):
                assert sent.result()[0] == want
            else:
                with pytest.raises(want):
                    await sent
        assert uploads._OPEN == set()
        if how != "the temporary disk is full":  # then the parser leaves its file to Python, which closes it with the request
            assert all(file.closed for file in opened)
        assert (await _raw_upload(app, _Body(b"%PDF the next one"), token=token))[0] == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_many_people_at_once_never_cross_the_floor(monkeypatch, tmp_path):
    """Room for three of the largest PDFs above the floor, and ten people who each send one."""

    async def scenario():
        from starlette.formparsers import MultiPartParser

        from app import uploads
        from app.main import app

        _members_can_make(monkeypatch)
        monkeypatch.setattr(MultiPartParser, "max_file_size", 1)  # every temporary file is on the disk
        opened = _spooled_files(monkeypatch)
        floor, seen = uploads.keep_free(), []

        def free() -> int:
            temporary = sum(os.fstat(file.fileno()).st_size for file in opened if not file.closed)
            folder = _pdf_dir(tmp_path)
            stored = sum(path.stat().st_size for path in folder.iterdir()) if folder.exists() else 0
            seen.append(floor + 3 * MB - temporary - stored)
            return seen[-1]

        _a_disk_with(monkeypatch, free)
        real_store = uploads.store

        async def store_and_look(*args):
            await real_store(*args)
            free()  # the temporary file and the stored one are both there

        def one_after_the_other(number):
            async def look_and_wait(body):
                free()
                if len(body.pieces) == 1 and sent[:number]:  # all are open, and end in turn
                    await asyncio.wait(sent[:number])

            return look_and_wait

        monkeypatch.setattr(uploads, "store", store_and_look)
        people = [await make_user("member", email=f"p{n}@example.test", handle=f"person{n}") for n in range(10)]
        tokens = [await sign_in(person) for person in people]
        bodies = [_Body(b"%PDF" + bytes([n]) * (MB - 4), before=one_after_the_other(n)) for n in range(10)]
        sent = []
        for body, token in zip(bodies, tokens):
            sent.append(asyncio.create_task(_raw_upload(app, body, token=token)))
        statuses = Counter(status for status, _ in await asyncio.gather(*sent))
        assert min(seen) >= floor, (statuses, (min(seen) - floor) / MB)
        assert sum(body.given == 0 for body in bodies) >= 7  # they were not let in at all
        # who was let in and ends while another is open can be refused still: a book is on the disk twice for a moment
        assert set(statuses) == {200, 503} and len(_files_on_disk(tmp_path)) == statuses[200]
        assert (await _raw_upload(app, _Body(b"%PDF the next one"), token=tokens[0]))[0] == 200

    _run(monkeypatch, tmp_path, scenario)


# --- the operator is told ---


@needs_mongo
def test_the_operator_is_told_once_a_minute_that_there_is_no_room(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app import uploads
        from app.main import app

        caplog.set_level(logging.INFO, logger="app")
        _full(monkeypatch)
        now = [1000.0]
        monkeypatch.setattr(uploads, "time", SimpleNamespace(monotonic=lambda: now[0]))  # not the event loop's clock
        owner = await make_user("owner")
        token = await sign_in(owner)
        for at, lines in ((1000.0, 1), (1001.0, 1), (1059.0, 1), (1060.0, 2), (1061.0, 2)):
            now[0] = at
            assert (await _raw_upload(app, _never_read, token=token))[0] == 503
            assert len(_said(caplog)) == lines, at
        assert all(r.levelno == logging.WARNING for r in caplog.records if r.name == "app.uploads")
        assert "5120 MB" in _said(caplog)[0]  # how much is free
        for private in (str(tmp_path), str(owner.id), owner.email, owner.handle, owner.name):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


# --- deletions and races ---


@needs_mongo
def test_an_upload_during_the_deletion_of_the_account_leaves_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, LibraryBook, User
        from app.main import app

        _members_can_make(monkeypatch)
        member = await make_user("member")
        real_insert = LibraryBook.insert

        async def insert_then_delete_the_person(book, *args, **kwargs):
            made = await real_insert(book, *args, **kwargs)
            await User.get_motor_collection().delete_one({"_id": member.id})
            return made

        monkeypatch.setattr(LibraryBook, "insert", insert_then_delete_the_person)
        async with api_client(app, token=await sign_in(member)) as api:
            answer = await api.post("/upload", files=_file(_pdf()))
        assert (answer.status_code, answer.json()) == (401, {"detail": "Sign in first."})
        await _nothing_was_made(tmp_path)
        assert await BookSource.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("lands", ["between the person and the last pass", "after the last pass"])
@needs_mongo
def test_an_upload_that_lands_late_in_an_account_deletion_leaves_nothing(monkeypatch, tmp_path, lands):
    async def scenario():
        from app.deletion import delete_account
        from app.documents import BookSource, LibraryBook, Session, User
        from app.main import app

        _members_can_make(monkeypatch)
        member = await make_user("member")
        real_insert = LibraryBook.insert

        async def late_insert(book, *args, **kwargs):
            if lands == "after the last pass":
                await delete_account(member)
                return await real_insert(book, *args, **kwargs)
            sessions = Session.get_motor_collection()
            real_delete = sessions.delete_many

            async def the_row_lands(*a, **k):  # the person is gone, the last pass is still to come
                assert await User.get(member.id) is None
                await real_insert(book, *args, **kwargs)
                return await real_delete(*a, **k)

            with monkeypatch.context() as patched:
                patched.setattr(sessions, "delete_many", the_row_lands)
                await delete_account(member)
            assert await LibraryBook.find_all().count() == 0  # the last pass took it
            return book

        monkeypatch.setattr(LibraryBook, "insert", late_insert)
        async with api_client(app, token=await sign_in(member)) as api:
            answer = await api.post("/upload", files=_file(_pdf()))
        assert answer.status_code == (401 if lands == "after the last pass" else 404), answer.text
        await _nothing_was_made(tmp_path)
        assert await BookSource.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_pdf_is_there_after_another_person_deleted_theirs(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_book
        from app.documents import LibraryBook
        from app.main import app

        data = _pdf()
        pdf_hash = hashlib.sha256(data).hexdigest()
        other = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        theirs = await _insert_book(other, pdf_hash=pdf_hash)
        path = _pdf_dir(tmp_path) / f"{pdf_hash}.pdf"
        path.parent.mkdir(parents=True)
        path.write_bytes(data)
        real_insert = LibraryBook.insert

        async def delete_theirs_then_insert(book, *args, **kwargs):
            await delete_book(theirs)
            assert not path.exists()  # the shared file went with their book
            return await real_insert(book, *args, **kwargs)

        monkeypatch.setattr(LibraryBook, "insert", delete_theirs_then_insert)
        async with await owner_client(app) as api:
            answer = await api.post("/upload", files=_file(data))
        assert answer.status_code == 200 and path.read_bytes() == data

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("who", ["the person whose reading failed", "somebody else"])
def test_a_broken_pdf_is_repaired_by_the_next_upload_of_it(monkeypatch, tmp_path, who):
    """Also while another person's book, which nothing happens to, has the same file."""

    async def scenario():
        from app.documents import LibraryBook
        from app.jobs.parse import NOT_NOW
        from app.jobs.runner import execute
        from app.main import app

        _members_can_make(monkeypatch)
        pdf = untitled_pdf()
        pdf_hash = hashlib.sha256(pdf).hexdigest()
        reader, writer = await make_user("member"), await make_user("member", email="writer@example.test", handle="writer")
        theirs = await _insert_book(reader, pdf_hash=pdf_hash)
        path = pathlib.Path(theirs.pdf_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pdf)
        path.chmod(0)
        if who != "somebody else":
            failed = await _insert_book(writer, pdf_hash=pdf_hash)
            await LibraryBook.get_motor_collection().update_one({"_id": failed.id}, {"$set": {"status": "failed", "error": NOT_NOW}})
        before = await LibraryBook.get(theirs.id)
        page = f"/books/{theirs.id}/pdf/page/1"
        async with api_client(app, token=await sign_in(writer)) as api, api_client(app, token=await sign_in(reader)) as other:
            assert (await other.get(page)).status_code == 500
            answer = await api.post("/upload", files=_file(pdf))
            assert answer.status_code == 200 and not answer.json()["cached"], answer.text
            assert path.read_bytes() == pdf and _files_on_disk(tmp_path) == [f"{pdf_hash}.pdf"]
            assert (await other.get(page)).content.startswith(b"\x89PNG")
        await execute(await claim_next())
        mine = await LibraryBook.get(answer.json()["book"]["id"])
        assert (mine.owner_id, mine.status) == (str(writer.id), "parsed")
        assert await LibraryBook.get(theirs.id) == before

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("status", ["parsed", "uploaded"])
def test_a_person_s_own_book_gets_its_pdf_back_from_their_upload(monkeypatch, tmp_path, status):
    """The person who sees the fault is the one who has the book. Nothing else of it changes, and it is no new book."""

    async def scenario():
        from app.documents import GenerationJob, LibraryBook, User
        from app.main import app

        _members_can_make(monkeypatch)
        pdf = untitled_pdf()
        reader = await make_user("member")
        book = await _insert_book(reader, pdf_hash=hashlib.sha256(pdf).hexdigest())
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"status": status}})
        path = pathlib.Path(book.pdf_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pdf[: len(pdf) // 2])
        before = await LibraryBook.get(book.id)
        async with api_client(app, token=await sign_in(reader)) as api:
            for _ in range(2):  # the second one finds it whole
                answer = await api.post("/upload", files=_file(pdf))
                assert answer.status_code == 200 and answer.json()["cached"], answer.text
                assert answer.json()["book"]["id"] == str(book.id)
                assert path.read_bytes() == pdf and _files_on_disk(tmp_path) == [path.name]
                written = path.stat().st_ino
            assert path.stat().st_ino == written
            assert (await api.get(f"/books/{book.id}/pdf/page/1")).content.startswith(b"\x89PNG")
        assert await LibraryBook.find_all().to_list() == [before] and await GenerationJob.find_all().count() == 0
        assert (await User.get(reader.id)).uploads_that_day == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("moment", ["before the file is written", "after the file is written"])
@pytest.mark.parametrize("goes", ["the book", "the account", "a book that is kept", "the account, and the book is kept"])
def test_a_book_that_goes_while_its_pdf_is_repaired(monkeypatch, tmp_path, goes, moment):
    """No file stays behind for a book that is gone, and a kept book has its file."""

    async def scenario():
        from app import uploads
        from app.deletion import delete_account, let_go
        from app.documents import GenerationJob, KeptBook, LibraryBook
        from app.main import app
        from test_kept_books import _processed_book

        _members_can_make(monkeypatch)
        pdf, reader = untitled_pdf(), await make_user("member")
        pdf_hash, kept = hashlib.sha256(pdf).hexdigest(), "kept" in goes
        book = (await _processed_book(reader, pdf_hash=pdf_hash))[0] if kept else await _insert_book(reader, pdf_hash=pdf_hash, with_pdf=True)
        path = pathlib.Path(book.pdf_path)
        path.write_bytes(pdf[: len(pdf) // 2])
        real_store = uploads.store

        async def it_goes():
            await (delete_account(reader) if "account" in goes else let_go(book))

        async def store(*args):
            if moment.startswith("before"):
                await it_goes()
            await real_store(*args)
            if moment.startswith("after"):
                assert path.read_bytes() == pdf
                await it_goes()

        monkeypatch.setattr(uploads, "store", store)
        async with api_client(app, token=await sign_in(reader)) as api:
            answer = await api.post("/upload", files=_file(pdf))
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert await LibraryBook.find_all().count() == 0 and await GenerationJob.find_all().count() == 0
        assert await KeptBook.find_all().count() == (1 if kept else 0)
        assert _files_on_disk(tmp_path) == ([path.name] if kept else [])
        assert not kept or path.read_bytes() == pdf

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_full_disk_refuses_the_repair_and_nothing_else(monkeypatch, tmp_path):
    async def scenario():
        from app import uploads
        from app.main import app

        _members_can_make(monkeypatch)
        real_measure, pdf, reader = uploads.measure, untitled_pdf(), await make_user("member")
        path = pathlib.Path((await _insert_book(reader, pdf_hash=hashlib.sha256(pdf).hexdigest(), with_pdf=True)).pdf_path)

        async def and_the_disk_is_full(*args):
            digest = await real_measure(*args)
            _full(monkeypatch)
            return digest

        monkeypatch.setattr(uploads, "measure", and_the_disk_is_full)
        for stored, code in ((pdf[:99], 503), (pdf, 200)):
            path.write_bytes(stored)
            _a_disk_with(monkeypatch, lambda: 100 * 1024**3)
            async with api_client(app, token=await sign_in(reader)) as api:
                answer = await api.post("/upload", files=_file(pdf))
            assert answer.status_code == code and path.read_bytes() == stored, answer.text
        assert _files_on_disk(tmp_path) == [path.name]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("held_by_another", [False, True])
def test_a_failed_book_deleted_during_its_new_upload_leaves_no_file_of_its_own(monkeypatch, tmp_path, held_by_another):
    async def scenario():
        from app import uploads
        from app.deletion import delete_book
        from app.documents import GenerationJob, LibraryBook
        from app.main import app

        data = _pdf()
        pdf_hash = hashlib.sha256(data).hexdigest()
        owner = await make_user("owner")
        book = await _insert_book(owner, pdf_hash=pdf_hash)
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"status": "failed"}})
        if held_by_another:
            await _insert_book(await make_user("member"), pdf_hash=pdf_hash)
        real_take = uploads.take_upload

        async def delete_then_take(*args):  # the book goes before the file is stored again
            await delete_book(book)
            await real_take(*args)

        monkeypatch.setattr(uploads, "take_upload", delete_then_take)
        async with api_client(app, token=await sign_in(owner)) as api:
            answer = await api.post("/upload", files=_file(data))
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert await GenerationJob.find_all().count() == 0
        assert _files_on_disk(tmp_path) == ([f"{pdf_hash}.pdf"] if held_by_another else [])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_upload_that_loses_a_race_against_itself_answers_the_book_that_won(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, LibraryBook
        from app.main import app

        real_insert = LibraryBook.insert

        async def the_other_one_first(book, *args, **kwargs):
            rival = book.model_copy(update={"parse_job_id": "the-first-job", "title": "The first"})
            await real_insert(rival)
            return await real_insert(book, *args, **kwargs)

        monkeypatch.setattr(LibraryBook, "insert", the_other_one_first)
        async with await owner_client(app) as api:
            answer = await api.post("/upload", files=_file(_pdf()))
        assert answer.status_code == 200
        body = answer.json()
        assert (body["cached"], body["job_id"], body["book"]["title"]) == (True, "the-first-job", "The first")
        assert await LibraryBook.find_all().count() == 1 and await GenerationJob.find_all().count() == 0
        assert len(_files_on_disk(tmp_path)) == 1

    _run(monkeypatch, tmp_path, scenario)


# --- the parser's limits, the content type, the file name ---


async def _post_body(api, body: bytes):
    content_type = f"multipart/form-data; boundary={BOUNDARY}"
    return await api.post("/upload", content=body, headers={"content-type": content_type})


def _tail() -> bytes:
    return f"\r\n--{BOUNDARY}--\r\n".encode()


@needs_mongo
@pytest.mark.parametrize(
    "headers",
    [b"X-Long: " + b";a" * (150 * 1024) + b"\r\n", b"X: y\r\n" * (50 * 1024)],
    ids=["one long part header", "many tiny part headers"],
)
def test_part_headers_over_the_parsers_limits_are_refused_fast(monkeypatch, tmp_path, headers):
    async def scenario():
        from app.main import app

        head = _head()
        body = head[:-2] + headers + b"\r\n" + _pdf() + _tail()
        async with await owner_client(app) as api:
            started = time.monotonic()
            answer = await _post_body(api, body)
            took = time.monotonic() - started
        assert (answer.status_code, answer.json()) == (400, {"detail": "There was an error parsing the body"})
        assert took < 1
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_bytes_after_the_last_boundary_are_dropped_without_a_log_line_each(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.main import app

        body = _head() + _pdf() + _tail() + b"x" * (20 * 1024)
        async with await owner_client(app) as api:
            caplog.clear()
            answer = await _post_body(api, body)
        assert answer.status_code == 200
        noisy = [r for r in caplog.records if "multipart" in r.name]
        assert len([r for r in noisy if r.levelno >= logging.WARNING]) <= 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("content_type", ["application/x-www-form-urlencoded", "application/json", "multipart/mixed", None])
def test_a_body_that_is_not_multipart_is_422_without_being_read(monkeypatch, tmp_path, content_type):
    async def scenario():
        from app.main import app

        token = await sign_in(await make_user("owner"))
        status, body = await _raw_upload(app, _never_read, token=token, content_type=content_type)
        assert status == 422
        assert body == {"detail": [{"type": "missing", "loc": ["body", "file"], "msg": "Field required"}]}

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize(
    "raw, cleaned",
    [
        ("a book.pdf", "a book.pdf"),
        ("C:\\books\\x.pdf", "x.pdf"),
        ("../x.pdf", "x.pdf"),
        ("a\x00b\nc\x7f\ud800.PDF", "a_b_c__.PDF"),
        ("n" * 500 + ".Pdf", "n" * 196 + ".Pdf"),
        ("n" * 196 + ".pdf", "n" * 196 + ".pdf"),
    ],
)
def test_clean_file_name(raw, cleaned):
    from app.uploads import clean_file_name

    assert clean_file_name(raw) == cleaned


@needs_mongo
def test_a_file_name_with_half_a_character_is_stored(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        head = _head(name="a HERE.pdf").replace(b"HERE", "\ud83d".encode("utf-8", "surrogatepass"))
        async with await owner_client(app) as api:
            answer = await _post_body(api, head + _pdf() + _tail())
        assert answer.status_code == 200, answer.text
        book = await LibraryBook.find_one()
        assert book.original_filename.endswith(".pdf") and book.title.startswith("a ")
        (book.original_filename + book.title).encode()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_stored_name_and_title_are_cleaned(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        async with await owner_client(app) as api:
            answer = await _post_body(api, _head(name="n" * 1000 + ".pdf") + _pdf() + _tail())
        assert answer.status_code == 200
        book = await LibraryBook.find_one()
        assert (book.original_filename, book.title) == ("n" * 196 + ".pdf", "n" * 196)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize(
    "parameter",
    ["charset=punycode", "charset=utf-8", 'Charset="utf-7"', "charset*=utf-8''punycode", "charset=unicode_escape"],
)
def test_a_form_that_names_a_charset_is_refused_unread(monkeypatch, tmp_path, parameter):
    """The charset would choose how the fields and the file name are decoded, and some decoders take seconds."""

    async def scenario():
        from app.main import app

        token = await sign_in(await make_user("owner"))
        answer = await _raw_upload(app, _never_read, token=token, content_type=f"multipart/form-data ;  {parameter}")
        assert answer == (400, {"detail": "There was an error parsing the body"})
        await _nothing_was_made(tmp_path)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("fails", ["the insert", "the look for a hidden one before it"])
@pytest.mark.parametrize("held_by_another", [False, True])
def test_a_book_that_cannot_be_inserted_leaves_no_file_of_its_own(monkeypatch, tmp_path, held_by_another, fails):
    async def scenario():
        from pymongo.errors import DocumentTooLarge

        from app import hiding
        from app.documents import LibraryBook
        from app.main import app

        data = _pdf()
        pdf_hash = hashlib.sha256(data).hexdigest()
        if held_by_another:
            await _insert_book(await make_user("member"), pdf_hash=pdf_hash)

        async def refuse(*args, **kwargs):
            raise DocumentTooLarge("too large")

        monkeypatch.setattr(*((LibraryBook, "insert") if fails == "the insert" else (hiding, "from_the_start")), refuse)
        async with await owner_client(app) as api:
            with pytest.raises(DocumentTooLarge):
                await api.post("/upload", files=_file(data))
        assert _files_on_disk(tmp_path) == ([f"{pdf_hash}.pdf"] if held_by_another else [])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize(
    "error, status, detail",
    [
        (OSError(28, "a name that must stay out of the log"), 503, NO_ROOM),
        (RuntimeError("a name that must stay out of the log"), 400, "There was an error parsing the body"),
    ],
    ids=["full temporary disk", "anything else"],
)
def test_an_unexpected_error_of_the_form_is_logged_by_type_only(monkeypatch, tmp_path, caplog, error, status, detail):
    async def scenario():
        from starlette.formparsers import MultiPartParser

        from app.main import app

        async def fail(parser):
            raise error

        monkeypatch.setattr(MultiPartParser, "parse", fail)
        async with await owner_client(app) as api:
            answer = await api.post("/upload", files=_file(_pdf()))
        assert (answer.status_code, answer.json()) == (status, {"detail": detail})
        lines = [r.getMessage() for r in caplog.records if r.name == "app.uploads"]
        assert len(lines) == 1 and type(error).__name__ in lines[0] and "a name" not in lines[0]

    _run(monkeypatch, tmp_path, scenario)
