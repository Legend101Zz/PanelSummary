"""A PDF is opened in a process of its own (app/pdf_process.py): its limits, its ends, and the line in front of it.

No database. The work is small functions of this module, so the child imports it: keep its imports light.
"""

from __future__ import annotations

import asyncio
import ctypes
import logging
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from app import pdf_process
from app.pdf_process import PdfBusy, PdfProcessDown, PdfTooHeavy, in_pdf_process

LINUX = sys.platform == "linux"


@pytest.fixture(autouse=True)
def _no_child_is_left():
    pdf_process.stop()
    yield
    pdf_process.stop()


# --- the work: these run in the child ---


def hold_the_lock(started, seconds):
    """Nothing else of this process's Python runs meanwhile, as with a heavy page."""
    Path(started).touch()
    ctypes.PyDLL(None).sleep(seconds)


def never_ends(started):
    Path(started).touch()
    while True:
        pass


def wait_for(started, go):
    Path(started).touch()
    while not Path(go).exists():
        time.sleep(0.005)
    return os.getpid()


def note(file, name):
    with open(file, "a") as notes:
        notes.write(f"{name} in\n")
        notes.flush()
        time.sleep(0.02)
        notes.write(f"{name} out\n")
    return os.getpid()


def hold_each_draw(folder, function, *args):
    """``function(*args)``, but a page is drawn only once the file ``open`` is there; ``draws`` gets a line for each."""
    import fitz

    real = fitz.Page.get_pixmap

    def held(page, *a, **k):
        with open(folder / "draws", "a") as draws:
            draws.write("one\n")
        while not (folder / "open").exists():
            time.sleep(0.005)
        return real(page, *a, **k)

    fitz.Page.get_pixmap = held
    try:
        return function(*args)
    finally:
        fitz.Page.get_pixmap = real


def no_room_for_a_picture():
    import fitz

    fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 10**7, 10**7), False)  # 300 TB


def a_fault_in_the_reader(_path):
    raise KeyError("blocks")


def fill_the_memory():
    return len(bytearray(pdf_process.MEMORY_LIMIT_MB * 1024 * 1024))


# --- helpers of the tests ---


def gone(pid: int, within: float = 2.0) -> bool:
    """The process has ended, and nobody has to take it off the list any more."""
    end = time.monotonic() + within
    while True:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        if time.monotonic() > end:
            return False
        time.sleep(0.01)


async def there(path: Path, within: float = 5.0) -> None:
    async with asyncio.timeout(within):
        while not path.exists():
            await asyncio.sleep(0.005)


async def child() -> int:
    return await in_pdf_process(os.getpid, limit_s=5)


# --- the limits ---


def test_the_api_answers_while_a_page_takes_long(tmp_path):
    async def scenario():
        from app.main import app
        from helpers import api_client

        page = asyncio.create_task(in_pdf_process(hold_the_lock, tmp_path / "started", 2, limit_s=10))
        await there(tmp_path / "started")
        waits = []
        async with api_client(app) as api:
            for _ in range(9):
                asked = time.monotonic()
                assert (await api.get("/health")).status_code == 200
                waits.append(time.monotonic() - asked)
                await asyncio.sleep(0.05)
        assert not page.done()  # all nine were answered while the page still took its time
        assert sorted(waits)[4] < 0.2, waits  # the middle one: a busy machine may hold up one of them
        page.cancel()

    asyncio.run(scenario())


def test_a_call_over_its_time_is_ended(tmp_path, caplog):
    async def scenario():
        first = await child()
        begun = time.monotonic()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(never_ends, tmp_path / "started", limit_s=0.5)
        assert 0.5 <= time.monotonic() - begun < 1.5
        assert gone(first)
        assert await child() != first

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [line] = [r.getMessage() for r in caplog.records if "was ended" in r.getMessage()]
    assert "over its time limit of 0.5 s" in line and str(tmp_path) not in line


def test_a_child_that_dies_is_replaced():
    async def scenario():
        first = await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(os._exit, 1, limit_s=5)
        assert gone(first)
        assert await child() != first

    asyncio.run(scenario())


def test_a_call_that_finds_no_memory_is_too_heavy_and_the_child_is_replaced():
    """PyMuPDF says it in its own way, Python with a MemoryError."""

    async def scenario():
        first = await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(no_room_for_a_picture, limit_s=5)
        assert gone(first)
        second = await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(eval, "(_ for _ in ()).throw(MemoryError())", limit_s=5)
        assert gone(second)

    asyncio.run(scenario())


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_memory_is_limited():
    async def scenario():
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(fill_the_memory, limit_s=5)
        assert await child()

    asyncio.run(scenario())


@pytest.mark.skipif(LINUX, reason="Linux takes the limit")
def test_a_system_that_refuses_the_memory_limit_is_told_of_once(monkeypatch, caplog):
    monkeypatch.setattr(pdf_process, "_LINE", pdf_process._Line())  # as in a new process

    async def scenario():
        for _ in range(2):
            await child()
            pdf_process.stop()

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    assert len([r for r in caplog.records if "memory" in r.getMessage()]) == 1


# --- the line ---


def test_calls_wait_their_turn_and_too_many_are_refused(tmp_path, monkeypatch):
    monkeypatch.setattr(pdf_process, "MAX_WAITING", 3)

    async def scenario():
        ahead = asyncio.create_task(in_pdf_process(wait_for, tmp_path / "started", tmp_path / "go", limit_s=10))
        await there(tmp_path / "started")
        # Their time counts from their own start: they wait longer than they may take.
        waiting = [asyncio.create_task(in_pdf_process(note, tmp_path / "notes", n, limit_s=0.8)) for n in range(3)]
        await asyncio.sleep(1.0)
        with pytest.raises(PdfBusy):
            await in_pdf_process(note, tmp_path / "notes", "one too many", limit_s=5)
        assert not (tmp_path / "notes").exists()
        (tmp_path / "go").touch()
        assert len({await ahead, *await asyncio.gather(*waiting)}) == 1  # one process did all of them
        assert (tmp_path / "notes").read_text().splitlines() == [f"{n} {way}" for n in range(3) for way in ("in", "out")]

    asyncio.run(scenario())


def test_a_caller_that_goes_away_leaves_nothing_stuck(tmp_path):
    """A call that waits is taken out of the line; a call that runs is ended with its child."""

    async def scenario():
        first = await child()
        running = asyncio.create_task(in_pdf_process(never_ends, tmp_path / "started", limit_s=60))
        await there(tmp_path / "started")
        waiting = asyncio.create_task(in_pdf_process(note, tmp_path / "notes", "gone", limit_s=5))
        behind = asyncio.create_task(in_pdf_process(os.getpid, limit_s=5))
        await asyncio.sleep(0)
        waiting.cancel()
        running.cancel()
        assert await behind != first and gone(first)
        assert not (tmp_path / "notes").exists()
        assert running.cancelled() and waiting.cancelled()

    asyncio.run(scenario())


# --- the ends ---


@pytest.mark.parametrize("how", ["stop", "told to stop with the whole service"])
def test_a_stop_ends_the_child_and_is_no_heavy_pdf(tmp_path, how):
    async def scenario():
        first = await child()
        work = [in_pdf_process(never_ends, tmp_path / "started", limit_s=60), child(), child()]
        calls = [asyncio.create_task(one) for one in work]
        await there(tmp_path / "started")
        if how == "stop":
            pdf_process.stop()
        else:
            os.kill(first, signal.SIGTERM)  # what systemd sends to every process of a service
        answers = await asyncio.gather(*calls, return_exceptions=True)
        assert [type(answer) for answer in answers] == [PdfBusy] * 3
        assert gone(first)
        assert await child() != first

    asyncio.run(scenario())


PARENT = """
import asyncio, os, sys
from app.pdf_process import in_pdf_process
from test_pdf_process import never_ends

async def main():
    print(await in_pdf_process(os.getpid, limit_s=5), flush=True)
    if sys.argv[1] == "busy":
        await in_pdf_process(never_ends, sys.argv[2], limit_s=float(sys.argv[3]))
    await asyncio.sleep(60)

asyncio.run(main())
"""


@pytest.mark.parametrize("state", ["idle", "busy"])
def test_the_child_ends_with_its_parent(tmp_path, state):
    """A busy child cannot look at the pipe. On Linux the kernel ends it with its parent; elsewhere its own timer does,
    a second after the call's limit."""
    limit = 60 if LINUX else 0.7
    env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
    command = [sys.executable, "-c", PARENT, state, str(tmp_path / "started"), str(limit)]
    parent = subprocess.Popen(command, stdout=subprocess.PIPE, text=True, env=env)
    pid = None
    try:
        pid = int(parent.stdout.readline())
        if state == "busy":
            asyncio.run(there(tmp_path / "started"))
        os.kill(pid, 0)  # it is there
        parent.kill()
        parent.wait()
        assert gone(pid, within=2.5)
    finally:
        parent.kill()
        parent.wait()
        parent.stdout.close()
        if pid is not None and not gone(pid, within=0):
            os.kill(pid, signal.SIGKILL)


@pytest.mark.parametrize("python", [shutil.which("false"), "/nowhere/python"], ids=["ends at once", "is not there"])
def test_a_child_that_cannot_start_is_not_a_heavy_pdf(monkeypatch, python):
    monkeypatch.setattr(sys, "executable", python)
    with pytest.raises(PdfProcessDown):
        asyncio.run(child())
    monkeypatch.undo()
    assert asyncio.run(child())


# --- what the child is given, and what comes back ---


def test_the_child_has_no_secret_and_nothing_of_the_app(tmp_path, monkeypatch):
    import fitz

    from app.pdf_pages import render_pdf_page
    from app.sources.pdf_source import parse_pdf

    for name in ("MONGODB_URL", "OWNER_EMAIL", "GOOGLE_CLIENT_SECRET", "AGENT_WORKER_TOKEN", "ANYTHING_ELSE"):
        monkeypatch.setenv(name, "not-for-the-child")
    with fitz.open() as doc:
        doc.new_page().insert_textbox(fitz.Rect(72, 72, 520, 780), "The swallow flew over the town. " * 60)
        doc.save(tmp_path / "book.pdf")

    async def scenario():
        assert (await in_pdf_process(render_pdf_page, tmp_path / "book.pdf", 1, limit_s=5)).startswith(b"\x89PNG")
        assert (await in_pdf_process(parse_pdf, tmp_path / "book.pdf", limit_s=5)).page_count == 1
        environment = await in_pdf_process(eval, "dict(__import__('os').environ)", limit_s=5)
        loaded = await in_pdf_process(eval, "set(__import__('sys').modules)", limit_s=5)
        return environment, loaded

    environment, loaded = asyncio.run(scenario())
    assert "not-for-the-child" not in environment.values() and environment["PATH"] == os.environ["PATH"]
    assert {name for name in loaded if name.partition(".")[0] == "app"} == {
        "app", "app.pdf_pages", "app.pdf_process", "app.sources", "app.sources.pdf_source"
    }
    assert not loaded & {"fastapi", "beanie", "motor", "pymongo", "pydantic", "pydantic_settings"}


def test_an_error_in_the_child_is_the_error_in_the_parent(tmp_path):
    import fitz

    from app.sources.pdf_source import NoTextError, parse_pdf

    with fitz.open() as doc:
        doc.new_page()
        doc.save(tmp_path / "scan.pdf")
    (tmp_path / "torn.pdf").write_bytes(b"%PDF-1.7 torn")

    async def scenario():
        first = await child()
        with pytest.raises(NoTextError) as no_text:
            await in_pdf_process(parse_pdf, tmp_path / "scan.pdf", limit_s=5)
        assert str(no_text.value) == "The PDF has no extractable text."
        with pytest.raises(OSError):  # an error of the work, not of the pipe
            await in_pdf_process(os.listdir, tmp_path / "nowhere", limit_s=5)
        with pytest.raises(RuntimeError, match="FileDataError"):  # PyMuPDF's own errors: by name
            await in_pdf_process(parse_pdf, tmp_path / "torn.pdf", limit_s=5)
        assert await child() == first

    asyncio.run(scenario())
