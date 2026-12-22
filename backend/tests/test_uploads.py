"""Uploads: read in blocks, limited per person, and safe against a deletion.

The database tests need a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
The limit is small here (MAX_PDF_SIZE_MB=1), so no test writes a large file.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import time
from datetime import datetime, timedelta, timezone

import pytest

from helpers import ORIGIN, api_client, make_user, owner_client, run_scenario, sign_in
from test_ownership import _file, _insert_book, _pdf, _pdf_dir
from test_preflight import needs_mongo

OWNER = "owner@example.test"
MB = 1024 * 1024
TOO_LARGE = "PDF too large (max 1 MB)"
LIMIT_SENTENCE = "You can add 5 books a day. Try again tomorrow."
NO_ROOM = "PanelSummary has no room for new books right now. Try again later."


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


def test_store_leaves_a_file_that_is_there(tmp_path):
    from app.uploads import store

    path = tmp_path / "a.pdf"
    path.write_bytes(b"first")
    upload = _Upload(1)
    asyncio.run(store(upload, path))
    assert path.read_bytes() == b"first" and upload.file.asked == []


def test_room_on_disk_keeps_a_floor(monkeypatch, tmp_path):
    from collections import namedtuple

    from app import uploads
    from app.settings import get_settings

    usage = namedtuple("usage", "total used free")
    monkeypatch.setenv("MIN_FREE_DISK_GB", "2")
    get_settings.cache_clear()
    try:
        for free, expected in ((2 * 1024**3, True), (2 * 1024**3 - 1, False)):
            monkeypatch.setattr(uploads.shutil, "disk_usage", lambda path, free=free: usage(0, 0, free))
            assert uploads.room_on_disk(tmp_path / "not" / "there" / "yet") is expected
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

            again = await api.post("/upload", files=_file(books[0]))  # a book they hold: not counted
            assert again.status_code == 200 and again.json()["cached"] is True
            assert (await User.get(member.id)).uploads_that_day == 5

            tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
            monkeypatch.setattr(library, "utcnow", lambda: tomorrow)
            assert (await api.post("/upload", files=_file(books[5]))).status_code == 200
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
def test_ten_uploads_at_once_count_exactly(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        _members_can_make(monkeypatch)
        member = await make_user("member")
        async with api_client(app, token=await sign_in(member)) as api:
            answers = await asyncio.gather(*[api.post("/upload", files=_file(_pdf(f"book {n}"))) for n in range(10)])
        assert sorted(a.status_code for a in answers) == [200] * 5 + [429] * 5
        assert await LibraryBook.find_all().count() == 5 and len(_files_on_disk(tmp_path)) == 5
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


@needs_mongo
def test_a_full_disk_refuses(monkeypatch, tmp_path):
    async def scenario():
        from app import uploads
        from app.documents import User
        from app.main import app

        _members_can_make(monkeypatch)
        monkeypatch.setattr(uploads, "room_on_disk", lambda folder: False)
        member = await make_user("member")
        for person in (member, await make_user("owner")):  # the floor holds for everyone
            async with api_client(app, token=await sign_in(person)) as api:
                answer = await api.post("/upload", files=_file(_pdf()))
            assert (answer.status_code, answer.json()) == (503, {"detail": NO_ROOM})
        await _nothing_was_made(tmp_path)
        assert (await User.get(member.id)).uploads_that_day == 0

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
@pytest.mark.parametrize("held_by_another", [False, True])
def test_a_book_that_cannot_be_inserted_leaves_no_file_of_its_own(monkeypatch, tmp_path, held_by_another):
    async def scenario():
        from pymongo.errors import DocumentTooLarge

        from app.documents import LibraryBook
        from app.main import app

        data = _pdf()
        pdf_hash = hashlib.sha256(data).hexdigest()
        if held_by_another:
            await _insert_book(await make_user("member"), pdf_hash=pdf_hash)

        async def refuse(book, *args, **kwargs):
            raise DocumentTooLarge("too large")

        monkeypatch.setattr(LibraryBook, "insert", refuse)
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
