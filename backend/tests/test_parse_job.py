"""The parse job reads the PDF in the PDF process: a heavy PDF, a cancelled job and a runner that stops.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import signal
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path

import pytest

from app.pdf_process import PdfBusy, in_pdf_process
from helpers import api_client, claim_next, heavy_pdf, make_user, owner_client, pdf_that_says, run_scenario, sign_in, untitled_pdf
from test_ownership import _file, _insert_book
from test_pdf_process import a_fault_in_the_reader, a_source_of, gone, new_line
from test_preflight import needs_mongo

TOO_HEAVY = "This PDF is too heavy to read. Try a smaller or simpler one."
DAMAGED = "We could not read this PDF. It may be damaged."
LOCKED = "This PDF is locked with a password. Upload one without a password."
NOT_NOW = "We could not read this PDF right now. Upload it again in a few minutes."


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_parse", OWNER_EMAIL="owner@example.test")


async def _uploaded(pdf: bytes, owner=None):
    """A book whose PDF waits to be read, and its job as the runner has claimed it."""
    from app.documents import GenerationJob

    book = await _insert_book(owner, title="A title of its own", with_pdf=True, original_filename="a-name-of-its-own.pdf")
    Path(book.pdf_path).write_bytes(pdf)
    await book.set({"status": "uploaded", "page_count": 0})
    await GenerationJob(kind="parse", book_id=str(book.id), message="Waiting to read the PDF").insert()
    return book, await claim_next()


@needs_mongo
def test_a_pdf_that_is_too_heavy_fails_the_book_and_the_heartbeat_goes_on(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, GenerationJob, LibraryBook
        from app.jobs import parse
        from app.jobs.runner import beat_runner, execute

        monkeypatch.setattr(parse, "READ_LIMIT_S", 1.0)
        book, job = await _uploaded(heavy_pdf())
        reading, beats, last = asyncio.create_task(execute(job)), [], time.monotonic()
        while not reading.done():
            await beat_runner()
            beats.append(time.monotonic() - last)
            last = time.monotonic()
            await asyncio.sleep(0.02)
        await reading
        assert len(beats) > 5 and max(beats) < 0.8, beats

        book, job = await LibraryBook.get(book.id), await GenerationJob.get(job.id)
        assert (book.status, book.error) == ("failed", TOO_HEAVY)
        assert (job.status, job.message) == ("failed", TOO_HEAVY)
        assert await BookSource.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_cancelled_job_ends_the_child(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.parse import run_parse_job
        from app.jobs.runner import JobCancelled, JobContext

        child = await in_pdf_process(os.getpid, limit_s=5)
        _, job = await _uploaded(heavy_pdf())
        ctx = JobContext(job)
        reading = asyncio.create_task(run_parse_job(ctx))
        await asyncio.sleep(0.3)
        assert not reading.done()
        ctx.cancelled.set()  # what the job's heartbeat does when the book was deleted
        with pytest.raises(JobCancelled):
            await reading
        assert await in_pdf_process(os.getpid, limit_s=5) != child and gone(child)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_reading_that_was_stopped_from_outside_is_done_again(monkeypatch, tmp_path):
    """The PDF process is told to stop together with the runner, a moment before it: the book must not fail for it."""

    async def scenario():
        from app.jobs import parse
        from app.jobs.runner import execute
        from app.documents import LibraryBook
        from test_generate_journey import _make_three_chapter_pdf

        _make_three_chapter_pdf(tmp_path / "book.pdf")
        book, job = await _uploaded((tmp_path / "book.pdf").read_bytes())
        real, tries = parse.in_pdf_process, []

        async def stopped_once(*args, **kwargs):
            tries.append(1)
            if len(tries) == 1:
                raise PdfBusy()
            return await real(*args, **kwargs)

        monkeypatch.setattr(parse, "in_pdf_process", stopped_once)
        monkeypatch.setattr(parse, "TRY_AGAIN_S", 0.01)
        await execute(job)
        assert (await LibraryBook.get(book.id)).status == "parsed" and len(tries) == 2

    _run(monkeypatch, tmp_path, scenario)


async def _ended_as(book, job, sentence: str) -> None:
    from app.documents import BookSource, GenerationJob, LibraryBook

    book, job = await LibraryBook.get(book.id), await GenerationJob.get(job.id)
    assert (book.status, book.error) == ("failed", sentence)
    assert (job.status, job.message, job.error) == ("failed", sentence, None)
    assert await BookSource.find_all().count() == 0


def _locked_pdf() -> bytes:
    import fitz

    with fitz.open() as doc:
        doc.new_page().insert_text((72, 72), "Nobody reads this.")
        return doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="a", owner_pw="b")


@needs_mongo
@pytest.mark.parametrize(
    "what, logged, told",
    [
        ("torn", "FileDataError", DAMAGED),
        ("a fault in the reader", "KeyError", DAMAGED),
        ("the file is gone", "FileNotFoundError", NOT_NOW),  # not the PDF's fault
        ("the file can't be read", "PermissionError", NOT_NOW),
    ],
)
def test_a_pdf_that_cannot_be_read_ends_its_book(monkeypatch, tmp_path, caplog, what, logged, told):
    async def scenario():
        from app.jobs import parse
        from app.jobs.runner import execute

        owner = await make_user("member")
        book, job = await _uploaded(b"%PDF-1.7 torn", owner)
        if what == "a fault in the reader":
            monkeypatch.setattr(parse, "parse_pdf", a_fault_in_the_reader)
        if what == "the file is gone":
            Path(book.pdf_path).unlink()
        if what == "the file can't be read":
            Path(book.pdf_path).chmod(0)
        with caplog.at_level(logging.INFO):
            await execute(job)
        await _ended_as(book, job, told)
        assert logged in caplog.text and str(job.id) in caplog.text
        for private in (book.pdf_hash, book.title, book.original_filename, str(owner.id), str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("trouble", ["the file is gone", "the file can't be read"])
def test_after_a_fault_of_the_disk_the_same_pdf_can_be_uploaded_again(monkeypatch, tmp_path, trouble):
    """What the sentence says. The book does not wait on "parsing": it is failed until then."""

    async def scenario(api, me):
        from app.documents import LibraryBook
        from app.jobs.runner import execute

        first = await _member_uploads(api)
        [pdf] = (tmp_path / "storage" / "pdfs").iterdir()
        if trouble == "the file is gone":
            pdf.unlink()
        else:
            pdf.chmod(0)
        await execute(await claim_next())
        seen = (await api.get(f"/books/{first['book']['id']}")).json()
        assert (seen["status"], seen["error"]) == ("failed", NOT_NOW)
        assert await claim_next() is None  # nothing tries again by itself

        if trouble != "the file is gone":  # an upload does not write over a file that is there: the disk must work again
            pdf.chmod(0o600)
        second = await _member_uploads(api)
        assert second["cached"] is False and second["book"]["id"] == first["book"]["id"]
        await execute(await claim_next())
        book = await LibraryBook.get(first["book"]["id"])
        assert (book.status, book.error) == ("parsed", None) and pdf.read_bytes() == untitled_pdf()

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("where", ["Title", "Author", "toc"])
def test_a_pdf_with_half_an_emoji_is_read(monkeypatch, tmp_path, where):
    async def scenario(api, me):
        from app.documents import BookSource, LibraryBook
        from app.jobs.runner import execute

        answer = await api.post("/upload", files=_file(pdf_that_says(where, "0041D83D")))
        assert answer.status_code == 200, answer.text
        await execute(await claim_next())
        book, source = await LibraryBook.find_one({}), await BookSource.find_one({})
        assert (book.status, book.error) == ("parsed", None)
        told = {"Title": book.title, "Author": book.author, "toc": source.sections[0]["title"]}[where]
        assert told == "A???"
        assert (await api.get(f"/books/{book.id}")).status_code == 200

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_locked_pdf_ends_its_book_and_says_why(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import execute

        book, job = await _uploaded(_locked_pdf())
        await execute(job)
        await _ended_as(book, job, LOCKED)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_with_too_many_pages_ends_its_book_and_says_how_many_it_may_have(monkeypatch, tmp_path):
    async def scenario():
        import fitz

        from app.jobs.runner import execute

        with fitz.open(stream=untitled_pdf()) as doc:
            doc.xref_set_key(int(doc.xref_get_key(doc.pdf_catalog(), "Pages")[1].split()[0]), "Count", "3001")
            book, job = await _uploaded(doc.tobytes())
        await execute(job)
        await _ended_as(book, job, "This PDF has too many pages. We can read up to 3,000.")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("size, fits", [(16 * 1024 * 1024 - 1500, True), (16 * 1024 * 1024, False)], ids=["just fits", "too large"])
def test_a_source_the_database_cannot_hold_is_a_pdf_that_is_too_heavy(monkeypatch, tmp_path, size, fits):
    async def scenario():
        from app.documents import BookSource, LibraryBook
        from app.jobs import parse
        from app.jobs.runner import execute

        book, job = await _uploaded(str(size).encode())
        monkeypatch.setattr(parse, "parse_pdf", a_source_of)
        await execute(job)
        if fits:
            assert (await LibraryBook.get(book.id)).status == "parsed"
            assert len((await BookSource.find_one()).units[0]["text"]) == size
        else:
            await _ended_as(book, job, TOO_HEAVY)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_process_that_does_not_start_ends_the_book_but_not_as_damaged(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import execute

        book, job = await _uploaded(heavy_pdf())
        new_line(monkeypatch)
        monkeypatch.setattr(sys, "executable", "/nowhere/python")
        await execute(job)
        await _ended_as(book, job, NOT_NOW)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_damaged_pdf_uploaded_again_is_read_again(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob
        from app.jobs.runner import execute
        from app.main import app

        async with await owner_client(app) as api:
            answers = []
            for _ in range(2):
                answer = (await api.post("/upload", files=_file(b"%PDF-1.7 torn"))).json()
                assert answer["cached"] is False and answer["book"]["status"] == "uploaded"
                assert answer["book"]["error"] is None
                await execute(await claim_next())
                book = (await api.get(f"/books/{answer['book']['id']}")).json()
                assert (book["status"], book["error"]) == ("failed", DAMAGED)
                answers.append(answer)
        assert answers[0]["book"]["id"] == answers[1]["book"]["id"]
        assert answers[0]["job_id"] != answers[1]["job_id"] and await GenerationJob.find_all().count() == 2

    _run(monkeypatch, tmp_path, scenario)


def _children_of(pid: int) -> list[int]:
    rows = subprocess.run(["ps", "-ax", "-o", "pid=,ppid="], capture_output=True, text=True, check=True).stdout.splitlines()
    return [int(child) for child, parent in (row.split() for row in rows) if int(parent) == pid]


@needs_mongo
def test_a_runner_that_is_stopped_ends_the_child_at_once(monkeypatch, tmp_path):
    """The real runner, in the middle of a heavy PDF. Only the runner gets the signal, not its child."""

    async def scenario():
        from app.documents import LibraryBook

        book, job = await _uploaded(heavy_pdf())
        await job.set({"status": "queued"})
        env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
        runner = subprocess.Popen([sys.executable, "-m", "app.runner"], env=env, stderr=subprocess.DEVNULL)
        children = []
        try:
            async with asyncio.timeout(10):
                while (await LibraryBook.get(book.id)).status != "parsing" or not children:
                    assert runner.poll() is None
                    children = _children_of(runner.pid)
                    await asyncio.sleep(0.05)
            await asyncio.sleep(0.2)
            runner.send_signal(signal.SIGTERM)
            assert runner.wait(timeout=2) == -signal.SIGTERM
            assert len(children) == 1 and gone(children[0], within=1.0)
            assert (await LibraryBook.get(book.id)).status == "parsing"  # the next runner takes the job up again
        finally:
            runner.kill()
            runner.wait()
            for child in children:
                if not gone(child, within=0):
                    os.kill(child, signal.SIGKILL)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_without_a_title_keeps_the_name_of_its_file_for_its_owner(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, LibraryBook
        from app.jobs.runner import execute
        from app.main import app

        async with await owner_client(app) as api:
            answer = (await api.post("/upload", files=_file(untitled_pdf(), "Jane_Example-diary.pdf"))).json()
            await execute(await claim_next())  # the real parser
            book = (await api.get(f"/books/{answer['book']['id']}")).json()
        assert (book["status"], book["title"]) == ("parsed", "Jane Example diary")
        row = await LibraryBook.get(answer["book"]["id"])
        assert row.title_from_file is True
        assert (await BookSource.find_one(BookSource.book_id == str(row.id))).title == ""

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("in_data, title", [("  The Old Mill  ", "The Old Mill"), ("   ", None)])
def test_the_title_in_the_pdf_takes_the_place_of_the_file_name(monkeypatch, tmp_path, in_data, title):
    async def scenario():
        import fitz

        from app.documents import LibraryBook
        from app.jobs.runner import execute

        with fitz.open(stream=untitled_pdf(), filetype="pdf") as doc:
            doc.set_metadata({"title": in_data})
            data = doc.tobytes()
        book, job = await _uploaded(data)
        await book.set({"title_from_file": True})
        await execute(job)
        row = await LibraryBook.get(book.id)
        assert (row.title, row.title_from_file) == ((title, False) if title else (book.title, True))

    _run(monkeypatch, tmp_path, scenario)


FILE_NAME = "Jane_Example-diary.pdf"
HIDDEN_TITLE, HIDDEN_AUTHOR = "Microsoft Word - quarrel with my landlord final.docx", "Sam Machine"


def _hiding_pdf() -> bytes:
    """A PDF whose data names a file and the computer's user, and whose pages name nobody."""
    import fitz

    with fitz.open(stream=untitled_pdf(), filetype="pdf") as doc:
        doc.set_metadata({"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR, "subject": "landlord", "keywords": "Machine"})
        return doc.tobytes()


async def _member_uploads(api) -> dict:
    answer = await api.post("/upload", files=_file(untitled_pdf(), FILE_NAME))
    assert answer.status_code == 200, answer.text
    return answer.json()


def _as_member(monkeypatch, tmp_path, scenario, **env):
    async def signed_in():
        from app.main import app

        me = await make_user("member")
        async with api_client(app, token=await sign_in(me)) as api:
            await scenario(api, me)

    run_scenario(monkeypatch, tmp_path, signed_in, prefix="ps_parse", OWNER_EMAIL="owner@example.test", MAKING="open", **env)


@needs_mongo
@pytest.mark.parametrize(
    "how", ["an error after the reading", "cancelled before the reading", "cancelled during the reading", "taken up a fifth time"]
)
def test_a_book_never_stays_on_parsing_when_its_job_is_over(monkeypatch, tmp_path, caplog, how):
    async def scenario(api, me):
        from app.documents import BookSource, GenerationJob, LibraryBook, utcnow
        from app.jobs import parse
        from app.jobs.runner import execute

        first = await _member_uploads(api)
        with monkeypatch.context() as patched:
            if how == "an error after the reading":

                private_text = " ".join(["Jane", "Example", "diary", FILE_NAME])

                async def too_large(*args, **kwargs):
                    raise RuntimeError(f"BSON document too large: {private_text}")

                patched.setattr(BookSource.get_motor_collection(), "update_one", too_large)
            if how == "cancelled before the reading":
                await GenerationJob.get_motor_collection().update_many({}, {"$set": {"cancel_requested": True}})
            if how == "cancelled during the reading":
                real = parse.in_pdf_process

                async def cancel_then_read(*args, **kwargs):
                    contexts[0].cancelled.set()
                    await asyncio.sleep(1)
                    return await real(*args, **kwargs)

                contexts = []
                real_read = parse._read

                async def seen(ctx, path):
                    contexts.append(ctx)
                    return await real_read(ctx, path)

                patched.setattr(parse, "_read", seen)
                patched.setattr(parse, "in_pdf_process", cancel_then_read)
            if how == "taken up a fifth time":
                # four runners died with it; nothing is read a fifth time
                await GenerationJob.get_motor_collection().update_many(
                    {}, {"$set": {"status": "running", "attempts": 4, "lease_expires_at": utcnow() - timedelta(seconds=1)}}
                )
                await LibraryBook.get_motor_collection().update_many({}, {"$set": {"status": "parsing"}})

                async def never(*args, **kwargs):
                    raise AssertionError("the PDF was read")

                patched.setattr(parse, "_read", never)
            caplog.set_level(logging.INFO)
            await execute(await claim_next())

        book = await LibraryBook.get(first["book"]["id"])
        assert (book.status, book.error) == ("failed", NOT_NOW)
        job = await GenerationJob.get(first["job_id"])
        assert job.status == ("cancelled" if how.startswith("cancelled") else "failed")
        for private in ("Jane", FILE_NAME, book.pdf_hash, str(tmp_path)):
            assert private not in caplog.text, private

        second = await _member_uploads(api)
        assert second["cached"] is False and second["job_id"] != first["job_id"]
        await execute(await claim_next())
        assert (await LibraryBook.get(book.id)).status == "parsed"

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_reading_is_done_after_three_restarts(monkeypatch, tmp_path):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook, utcnow
        from app.jobs.runner import execute

        first = await _member_uploads(api)
        await GenerationJob.get_motor_collection().update_many(
            {}, {"$set": {"status": "running", "attempts": 3, "lease_expires_at": utcnow() - timedelta(seconds=1)}}
        )
        await execute(await claim_next())
        assert (await LibraryBook.get(first["book"]["id"])).status == "parsed"

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_drawing_job_is_taken_up_as_often_as_it_needs(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob
        from app.jobs import generate
        from app.jobs.runner import execute

        async def draws(ctx):
            return "succeeded", "Drawn"

        monkeypatch.setattr(generate, "run_generate_job", draws)
        await GenerationJob(kind="generate", book_id="0" * 24, attempts=9).insert()
        job = await claim_next()
        await execute(job)
        assert (await GenerationJob.get(job.id)).message == "Drawn"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("job_is", ["cancelled", "failed", "succeeded", "gone", "never linked"])
@pytest.mark.parametrize("left_on", ["uploaded", "parsing"])
def test_a_book_left_behind_by_its_job_is_read_again_when_uploaded(monkeypatch, tmp_path, left_on, job_is):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook, User, utcnow

        first = await _member_uploads(api)
        jobs, books = GenerationJob.get_motor_collection(), LibraryBook.get_motor_collection()
        await books.update_many({}, {"$set": {"status": left_on}})
        if job_is in ("gone", "never linked"):
            await jobs.delete_many({})
        else:
            await jobs.update_many({}, {"$set": {"status": job_is}})
        if job_is == "never linked":  # a row from before the job's id was written with it
            await books.update_many({}, {"$set": {"parse_job_id": None}})
        if job_is in ("gone", "never linked"):  # no longer one that may still be being added
            await books.update_many({}, {"$set": {"updated_at": utcnow() - timedelta(minutes=5)}})

        second = await _member_uploads(api)
        assert second["cached"] is False and second["job_id"] != first["job_id"]
        assert (second["book"]["status"], second["book"]["error"]) == ("uploaded", None)
        assert (await User.get(me.id)).uploads_that_day == 2

        third = await _member_uploads(api)  # its job waits now
        assert third["cached"] is True and (await User.get(me.id)).uploads_that_day == 2

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_left_behind_is_read_again_from_the_next_day_when_no_upload_is_left_today(monkeypatch, tmp_path):
    """Which PDF it is would be known only from the body, which is not read then."""

    async def scenario(api, me):
        from app.api import library
        from app.documents import GenerationJob, LibraryBook, utcnow

        first = await _member_uploads(api)
        await GenerationJob.get_motor_collection().update_many({}, {"$set": {"status": "cancelled"}})
        assert (await api.post("/upload", files=_file(untitled_pdf(), FILE_NAME))).status_code == 429
        assert (await LibraryBook.get(first["book"]["id"])).status == "uploaded"
        monkeypatch.setattr(library, "utcnow", lambda: utcnow() + timedelta(days=1))
        second = await _member_uploads(api)
        assert second["cached"] is False and second["book"]["id"] == first["book"]["id"]
        assert second["job_id"] != first["job_id"]

    _as_member(monkeypatch, tmp_path, scenario, UPLOADS_PER_DAY="1")


def _from_two_processes(monkeypatch) -> None:
    """One API process has one open upload of a person (test_uploads.py). An old process that still finishes its requests
    does not know those of the new one: then the rows alone keep two sends apart."""
    from app import uploads

    monkeypatch.setattr(uploads, "open_upload", lambda user, now: contextlib.nullcontext())


def _at_the_insert(monkeypatch, meanwhile) -> None:
    """``meanwhile(insert)`` runs in place of the first insert of a job; ``insert()`` is the real one."""
    from app.documents import GenerationJob

    real, seen = GenerationJob.insert, []

    async def insert(job, *args, **kwargs):
        if seen:
            return await real(job, *args, **kwargs)
        seen.append(job)
        await meanwhile(lambda: real(job, *args, **kwargs))
        return job

    monkeypatch.setattr(GenerationJob, "insert", insert)


@needs_mongo
def test_a_reading_that_ends_at_once_is_not_written_over(monkeypatch, tmp_path):
    async def scenario(api, me):
        from app.documents import LibraryBook
        from app.jobs.runner import execute

        async def runner_is_quicker(insert):
            await insert()
            await execute(await claim_next())

        _at_the_insert(monkeypatch, runner_is_quicker)
        answer = await _member_uploads(api)
        book = await LibraryBook.get(answer["book"]["id"])
        assert (book.status, book.parse_job_id) == ("parsed", answer["job_id"])

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("before", ["a new book", "a book that failed", "a new book whose row has no job id"])
def test_the_same_file_sent_twice_at_once_is_read_once(monkeypatch, tmp_path, before):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook, User

        _from_two_processes(monkeypatch)
        uploads = 1
        if before == "a book that failed":
            await _member_uploads(api)
            await GenerationJob.get_motor_collection().delete_many({})
            await LibraryBook.get_motor_collection().update_many({}, {"$set": {"status": "failed"}})
            uploads = 2
        second = []

        async def send_again_first(insert):
            if before == "a new book whose row has no job id":  # as it is while the first send still writes the file
                await LibraryBook.get_motor_collection().update_many({}, {"$set": {"parse_job_id": None}})
            second.append(await _member_uploads(api))
            await insert()

        _at_the_insert(monkeypatch, send_again_first)
        first = await _member_uploads(api)
        assert first["cached"] is False and second[0]["cached"] is True
        assert second[0]["book"]["id"] == first["book"]["id"]
        assert await GenerationJob.find_all().count() == 1
        assert (await User.get(me.id)).uploads_that_day == uploads

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_whose_job_cannot_be_made_is_failed(monkeypatch, tmp_path):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook

        async def refuse(insert):
            raise RuntimeError("the database said no")

        _at_the_insert(monkeypatch, refuse)
        with pytest.raises(RuntimeError):
            await _member_uploads(api)
        [book] = await LibraryBook.find_all().to_list()
        assert (book.status, book.error) == ("failed", NOT_NOW)
        assert await GenerationJob.find_all().count() == 0
        assert (await _member_uploads(api))["cached"] is False

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("when", ["before the job is made", "after the job is made"])
def test_a_book_deleted_while_it_is_added_leaves_nothing(monkeypatch, tmp_path, when):
    async def scenario(api, me):
        from app import deletion
        from app.documents import GenerationJob, LibraryBook

        async def delete_the_book(insert):
            if when == "after the job is made":
                await insert()
            await deletion.delete_book(await LibraryBook.find_one({}))
            if when == "before the job is made":
                await insert()

        _at_the_insert(monkeypatch, delete_the_book)
        answer = await api.post("/upload", files=_file(untitled_pdf(), FILE_NAME))
        assert answer.status_code == 404, answer.text
        assert await LibraryBook.find_all().count() == 0 and await GenerationJob.find_all().count() == 0
        assert not list((tmp_path / "storage" / "pdfs").iterdir())

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_old_job_that_ends_leaves_the_book_of_a_newer_one(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, LibraryBook
        from app.jobs.runner import execute

        book, old = await _uploaded(untitled_pdf())
        await old.set({"cancel_requested": True})
        await GenerationJob(kind="parse", book_id=str(book.id)).insert()
        await execute(old)
        assert (await LibraryBook.get(book.id)).status == "uploaded"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("before", ["a new book", "a book that failed", "a book left behind"])
def test_two_sends_at_the_same_moment_are_read_once_and_counted_once(monkeypatch, tmp_path, before):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook, User, utcnow

        _from_two_processes(monkeypatch)
        counted = 0
        for round_ in range(5):  # the two meet in another place each time
            pdf = untitled_pdf(f"round{round_}")
            if before != "a new book":
                await api.post("/upload", files=_file(pdf))
                counted += 1
                await GenerationJob.get_motor_collection().delete_many({})
                left = {"status": "failed"} if before == "a book that failed" else {"updated_at": utcnow() - timedelta(minutes=5)}
                await LibraryBook.get_motor_collection().update_many({}, {"$set": left})
            answers = await asyncio.gather(*[api.post("/upload", files=_file(pdf)) for _ in range(2)])
            counted += 1
            assert [a.status_code for a in answers] == [200, 200]
            bodies = [a.json() for a in answers]
            assert sorted(body["cached"] for body in bodies) == [False, True], round_
            book_id = bodies[0]["book"]["id"]
            assert bodies[1]["book"]["id"] == book_id
            jobs = await GenerationJob.find(GenerationJob.book_id == book_id).to_list()
            book = await LibraryBook.get(book_id)
            assert [str(job.id) for job in jobs] == [book.parse_job_id] and book.status == "uploaded", round_
            assert (await User.get(me.id)).uploads_that_day == counted, round_
            await GenerationJob.get_motor_collection().delete_many({})

    _as_member(monkeypatch, tmp_path, scenario, UPLOADS_PER_DAY="50")


@needs_mongo
def test_an_old_job_that_ends_after_the_book_is_uploaded_again_leaves_it(monkeypatch, tmp_path):
    async def scenario(api, me):
        from app.documents import GenerationJob, LibraryBook
        from app.jobs.runner import execute

        first = await _member_uploads(api)
        old = await claim_next()
        # the old job has written its answer and has not ended yet
        await LibraryBook.get_motor_collection().update_many({}, {"$set": {"status": "failed", "error": DAMAGED}})

        async def the_old_job_ends_first(insert):
            old.cancel_requested = True  # nothing more is read
            await execute(old)
            await insert()

        _at_the_insert(monkeypatch, the_old_job_ends_first)
        second = await _member_uploads(api)
        book = await LibraryBook.get(first["book"]["id"])
        assert (book.status, book.error, book.parse_job_id) == ("uploaded", None, second["job_id"])
        assert (await GenerationJob.get(second["job_id"])).status == "queued"

    _as_member(monkeypatch, tmp_path, scenario)


async def _another_runner_takes(job) -> None:
    from app.documents import GenerationJob

    await GenerationJob.get_motor_collection().update_one(
        {"_id": job.id}, {"$set": {"lease_owner": "another:1"}, "$inc": {"attempts": 1}}
    )


@needs_mongo
@pytest.mark.parametrize("how", ["its heartbeat finds out", "its reading fails", "its reading ends well"])
def test_a_runner_that_lost_its_lease_writes_nothing_about_the_reading(monkeypatch, tmp_path, how):
    async def scenario():
        from app.documents import BookSource, GenerationJob, LibraryBook
        from app.jobs import parse
        from app.jobs.runner import JobCancelled, execute

        book, job = await _uploaded(untitled_pdf())
        real = parse._read

        async def wakes_up(ctx, path):
            await _another_runner_takes(job)  # it reads now, and the book says "parsing"
            if how == "its reading ends well":
                return await real(ctx, path)
            raise JobCancelled() if how == "its heartbeat finds out" else RuntimeError("the reader broke")

        monkeypatch.setattr(parse, "_read", wakes_up)
        await execute(job)
        now = await GenerationJob.get(job.id)
        assert (now.status, now.lease_owner, now.finished_at) == ("running", "another:1", None)
        assert (await LibraryBook.get(book.id)).status == "parsing"
        assert await BookSource.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_runner_that_lost_its_lease_does_not_end_a_drawing_job(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob
        from app.jobs import generate
        from app.jobs.runner import execute

        await GenerationJob(kind="generate", book_id="0" * 24).insert()
        job = await claim_next()

        async def draws(ctx):
            await _another_runner_takes(job)
            return "succeeded", "Drawn"

        monkeypatch.setattr(generate, "run_generate_job", draws)
        await execute(job)
        now = await GenerationJob.get(job.id)
        assert (now.status, now.lease_owner, now.finished_at) == ("running", "another:1", None) and now.message != "Drawn"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_a_pdf_hides_about_itself_reaches_no_row_no_log_and_not_the_model(monkeypatch, tmp_path, caplog):
    async def scenario(api, me):
        from app.documents import BookSource, LibraryBook
        from app.jobs.generate import _book_payload
        from app.jobs.runner import execute

        caplog.set_level(logging.INFO)
        answer = (await api.post("/upload", files=_file(_hiding_pdf(), "my-tale.pdf"))).json()
        await execute(await claim_next())  # the real parser
        view = (await api.get(f"/books/{answer['book']['id']}")).json()
        assert (view["status"], view["title"], view["author"]) == ("parsed", "my tale", "")
        row, source = await LibraryBook.find_one(), await BookSource.find_one()
        assert row.title_from_file is True  # others read "Untitled book"
        payload = _book_payload(source)
        assert (payload["title"], payload["author"]) == ("Untitled", "")
        database = LibraryBook.get_motor_collection().database
        rows = [await database[name].find().to_list(None) for name in await database.list_collection_names()]
        assert not any(word in repr(rows) + repr(view) + caplog.text for word in ("Machine", "landlord"))

    _as_member(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_names_that_an_earlier_release_took_do_not_come_back(monkeypatch, tmp_path):
    """When the PDF is read again. What the model gets is what was read, not what the book row has."""

    async def scenario():
        from app.documents import BookSource, LibraryBook
        from app.jobs.generate import _book_payload
        from app.jobs.runner import execute

        book, job = await _uploaded(_hiding_pdf())
        await book.set({"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR})
        await execute(job)
        row = await LibraryBook.get(book.id)
        assert (row.status, row.author, row.title_from_file) == ("parsed", "", True)
        assert _book_payload(await BookSource.find_one())["author"] == ""

    _run(monkeypatch, tmp_path, scenario)
