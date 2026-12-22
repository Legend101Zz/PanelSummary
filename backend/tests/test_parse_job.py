"""The parse job reads the PDF in the PDF process: a heavy PDF, a cancelled job and a runner that stops.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from app.pdf_process import PdfBusy, in_pdf_process
from helpers import heavy_pdf, make_user, owner_client, run_scenario
from test_ownership import _file, _insert_book
from test_pdf_process import a_fault_in_the_reader, gone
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
    from app.jobs.runner import claim_job

    book = await _insert_book(owner, title="A title of its own", with_pdf=True, original_filename="a-name-of-its-own.pdf")
    Path(book.pdf_path).write_bytes(pdf)
    await book.set({"status": "uploaded", "page_count": 0})
    await GenerationJob(kind="parse", book_id=str(book.id), message="Waiting to read the PDF").insert()
    return book, await claim_job()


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
    "what, logged",
    [("torn", "FileDataError"), ("a fault in the reader", "KeyError"), ("the file is gone", "FileNotFoundError")],
)
def test_a_pdf_that_cannot_be_read_ends_its_book(monkeypatch, tmp_path, caplog, what, logged):
    async def scenario():
        from app.jobs import parse
        from app.jobs.runner import execute

        owner = await make_user("member")
        book, job = await _uploaded(b"%PDF-1.7 torn", owner)
        if what == "a fault in the reader":
            monkeypatch.setattr(parse, "parse_pdf", a_fault_in_the_reader)
        if what == "the file is gone":
            Path(book.pdf_path).unlink()
        with caplog.at_level(logging.INFO):
            await execute(job)
        await _ended_as(book, job, DAMAGED)
        assert logged in caplog.text and str(job.id) in caplog.text
        for private in (book.pdf_hash, book.title, book.original_filename, str(owner.id), str(tmp_path)):
            assert private not in caplog.text, private

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_locked_pdf_ends_its_book_and_says_why(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import execute

        book, job = await _uploaded(_locked_pdf())
        await execute(job)
        await _ended_as(book, job, LOCKED)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_process_that_does_not_start_ends_the_book_but_not_as_damaged(monkeypatch, tmp_path):
    async def scenario():
        from app import pdf_process
        from app.jobs.runner import execute

        book, job = await _uploaded(heavy_pdf())
        pdf_process.stop()
        monkeypatch.setattr(sys, "executable", "/nowhere/python")
        await execute(job)
        await _ended_as(book, job, NOT_NOW)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_damaged_pdf_uploaded_again_is_read_again(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob
        from app.jobs.runner import claim_job, execute
        from app.main import app

        async with await owner_client(app) as api:
            answers = []
            for _ in range(2):
                answer = (await api.post("/upload", files=_file(b"%PDF-1.7 torn"))).json()
                assert answer["cached"] is False and answer["book"]["status"] == "uploaded"
                assert answer["book"]["error"] is None
                await execute(await claim_job())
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
