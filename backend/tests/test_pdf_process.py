"""A PDF is opened in a process of its own (app/pdf_process.py): its limits, its ends, and the line in front of it.

No database. The work is small functions of this module, so the child imports it: keep its imports light.
"""

from __future__ import annotations

import asyncio
import ctypes
import errno
import logging
import os
import pickle
import shutil
import signal
import struct
import subprocess
import sys
import time
from collections import deque
from pathlib import Path

import pytest

from app import pdf_process
from app.pdf_process import PdfBusy, PdfProcessDied, PdfProcessDown, PdfTooHeavy, in_pdf_process

LINUX = sys.platform == "linux"


@pytest.fixture(autouse=True)
def _a_line_of_its_own(monkeypatch):
    """Each test begins as a new process does, and leaves no child behind."""
    new_line(monkeypatch)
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


def _only_the_parent_ends_this():
    """The timer the child has for a parent that is gone goes off a second after the call's limit. Here much later: on a
    busy machine it could be the first of the two."""
    signal.setitimer(signal.ITIMER_REAL, 10)


def never_ends_by_itself(started):
    _only_the_parent_ends_this()
    never_ends(started)


def never_ends_with(pdf):
    """In place of a function that opens this PDF. Its tries are counted beside it."""
    with open(Path(pdf).with_suffix(".tries"), "a") as tries:
        tries.write("one\n")
    while True:
        pass


def _begun(cache, page_num, pdfs):
    with open(pdfs / "begun", "a") as begun:
        begun.write(f"{cache.parent.name} {page_num}\n")


def page_that_takes_long(_path, cache, page_num, _keep_free):
    """In place of ``draw_page``, for a page that is slow and not too heavy."""
    _begun(cache, page_num, cache.parents[2] / "pdfs")
    time.sleep(0.15)
    return b"\x89PNG"


def page_that_waits(_path, cache, page_num, _keep_free):
    """In place of ``draw_page``: it goes on when the file ``go`` is there."""
    pdfs = cache.parents[2] / "pdfs"
    _begun(cache, page_num, pdfs)
    while not (pdfs / "go").exists():
        time.sleep(0.005)
    return b"\x89PNG"


def draw_from_a_broken_disk(*args):
    from app.pdf_pages import draw_page

    def fails(self, *_args, **_kwargs):
        raise OSError(errno.EIO, os.strerror(errno.EIO), str(self))

    Path.read_bytes = Path.open = fails  # for as long as this child lives: use a line of its own
    return draw_page(*args)


def ended_by_the_system(*_args):
    os.kill(os.getpid(), signal.SIGKILL)


def count_that_is_noted(pdf):
    """``count_pages``, and slow. Its tries are counted beside the PDF."""
    from app.pdf_pages import count_pages

    with open(Path(pdf).with_suffix(".tries"), "a") as tries:
        tries.write("one\n")
    time.sleep(0.05)
    return count_pages(pdf)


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


def no_room_while_a_page_is_drawn(path):
    import fitz

    from app.pdf_pages import render_pdf_page

    fitz.Page.get_pixmap = lambda *_args, **_kwargs: no_room_for_a_picture()  # this child ends for it
    return render_pdf_page(path, 1)


def a_fault_in_the_reader(_path):
    raise KeyError("blocks")


def a_source_of(path):
    """What a PDF gives whose text has as many letters as the file says."""
    from app.sources.pdf_source import ParsedSource, Section, SourceUnit

    unit = SourceUnit("s1u1", "s1", 1, 1, 1, "a" * int(Path(path).read_text()))
    return ParsedSource("test", 1, "A title", "", [Section("s1", "Opening", 1, 1, 1, ["s1u1"])], [unit], 1, "hash")


_KEPT: list[bytes] = []  # in the child: it lives as long as the child does


def keep(mb, answer=None):
    """Takes memory and never gives it back, as PyMuPDF's cache does. An error is raised in place of an answer."""
    _KEPT.append(b"x" * (mb << 20))
    if isinstance(answer, Exception):
        raise answer
    return os.getpid(), answer


def memory_that_cannot_be_counted():
    """From now on the system does not say how much memory this process has used."""
    import resource

    def fails(*_args):
        raise OSError(errno.EACCES, "Permission denied")

    resource.getrusage = sys.modules["__main__"].open = fails  # macOS is asked with the first, Linux with the second
    time.sleep(0.05)
    return os.getpid()


def answer_and_end(error=None):
    """The process ends between its answer and what it says about its memory. That takes a moment, as when Python shuts
    down: its pipe is closed already."""

    def ends():
        os.close(int(sys.argv[1]))
        time.sleep(0.5)
        os._exit(1)

    sys.modules["__main__"]._most_memory_mb = ends
    time.sleep(0.05)
    if error is not None:
        raise error
    return os.getpid()


def take(mb):
    """Takes memory and gives it back."""
    return len(b"x" * (mb << 20)) and os.getpid()


def with_no_room_left(tries, above_mb, seconds, function, *args):
    """``function(*args)``, but after ``seconds`` there is no memory when this child keeps more than ``above_mb``.
    ``tries`` gets the time of each try."""
    with open(tries, "a") as file:
        file.write(f"{time.monotonic()}\n")
    if sum(map(len, _KEPT)) > above_mb << 20:
        time.sleep(seconds)
        raise MemoryError
    return function(*args)


def draw_and_keep(path, cache, page_num, keep_free):
    """``draw_page``. The first page leaves 60 MB behind, and any other finds no room beside them. The last one finds
    none anywhere."""
    from app.pdf_pages import draw_page

    if page_num == 1:
        keep(60)
        return draw_page(path, cache, page_num, keep_free)
    above_mb = -1 if page_num == 3 else 50
    return with_no_room_left(path.with_suffix(".tries"), above_mb, 0, draw_page, path, cache, page_num, keep_free)


def fill_the_memory():
    return len(bytearray(pdf_process.MEMORY_LIMIT_MB * 1024 * 1024))


def begin_an_answer(length, sent):
    """An answer of ``length`` bytes is announced, ``sent`` of them follow, and then nothing more."""
    _only_the_parent_ends_this()
    pipe = int(sys.argv[1])
    os.write(pipe, struct.pack("!i", length) + bytes(sent))
    time.sleep(60)


def answer_twice():
    """Something before the answer that nobody can read."""
    os.write(int(sys.argv[1]), struct.pack("!i", 3) + b"???")


# --- helpers of the tests ---


def new_line(monkeypatch) -> None:
    """As in a process that has not opened a PDF yet. A stop stays with this line: other tests go on with theirs."""
    monkeypatch.setattr(pdf_process, "_LINE", pdf_process._Line())
    monkeypatch.setattr(pdf_process, "_CARD_LINE", pdf_process._Line(pdf_process.CARDS))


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
        took = []
        for _ in range(3):
            first = await child()
            begun = time.monotonic()
            async with asyncio.timeout(5):
                with pytest.raises(PdfTooHeavy):
                    await in_pdf_process(never_ends_by_itself, tmp_path / "started", limit_s=0.5)
            took.append(time.monotonic() - begun)
            assert gone(first)
            assert await child() != first
        assert 0.5 <= min(took) < 1, took  # the quickest: a busy machine may hold up the others

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    lines = _said(caplog)
    assert len(lines) == 3
    for line in lines:
        assert "over its time limit of 0.5 s" in line and str(tmp_path) not in line


def test_a_child_that_dies_is_replaced():
    async def scenario():
        first = await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(os._exit, 1, limit_s=5)
        assert gone(first)
        assert await child() != first

    asyncio.run(scenario())


def test_a_call_that_finds_no_memory_is_too_heavy_and_the_child_is_replaced(tmp_path):
    """PyMuPDF says it in its own way, Python with a MemoryError, and the drawing of a page wraps both."""
    from helpers import untitled_pdf

    (tmp_path / "book.pdf").write_bytes(untitled_pdf())

    async def scenario():
        no_room = (
            (no_room_for_a_picture,),
            (eval, "(_ for _ in ()).throw(MemoryError())"),
            (no_room_while_a_page_is_drawn, tmp_path / "book.pdf"),
        )
        for work in no_room:
            before = await child()
            with pytest.raises(PdfTooHeavy):
                await in_pdf_process(*work, limit_s=5)
            assert gone(before)

    asyncio.run(scenario())


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_memory_is_limited():
    async def scenario():
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(fill_the_memory, limit_s=5)
        assert await child()

    asyncio.run(scenario())


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_beside_the_most_a_child_may_keep_there_is_room_for_a_large_page():
    async def scenario():
        first, _ = await in_pdf_process(keep, 450, limit_s=5)
        assert await in_pdf_process(take, 600, limit_s=5) == first  # its first try: the same child
        second, _ = await in_pdf_process(keep, 450, limit_s=5)
        assert await in_pdf_process(take, 1100, limit_s=5) not in (first, second)  # too much beside 450, and not alone

    asyncio.run(scenario())


@pytest.mark.parametrize("answer", [bytes(20_000_000), ValueError("no such page")], ids=["an answer", "an error"])
def test_a_child_that_has_used_much_memory_is_replaced_once_it_has_answered(monkeypatch, caplog, answer):
    monkeypatch.setattr(pdf_process, "RETIRE_ABOVE_MB", 150)

    async def scenario():
        first = await child()
        assert (await in_pdf_process(keep, 20, limit_s=5))[0] == first == await child()  # not for a little
        if isinstance(answer, Exception):
            with pytest.raises(ValueError, match="no such page"):
                await in_pdf_process(keep, 200, answer, limit_s=5)
        else:
            assert await in_pdf_process(keep, 200, answer, limit_s=5) == (first, answer)
        assert gone(first)  # already now, and not when the next call comes
        second = await child()
        assert second != first and await child() == second

    with caplog.at_level(logging.INFO, logger="app.pdf_process"):
        asyncio.run(scenario())
    assert not _said(caplog)  # nothing went wrong
    assert len([r for r in caplog.records if "is replaced" in r.getMessage()]) == 1


async def _and_the_next_one(call, next_one: str) -> tuple:
    """The answer (or the error) of this call and that of another one, which waits already or is asked right after."""
    if next_one == "waits already":
        return tuple(await asyncio.gather(call, child(), return_exceptions=True))
    [answer] = await asyncio.gather(call, return_exceptions=True)
    return answer, await child()


NEXT_ONE = pytest.mark.parametrize("next_one", ["waits already", "is asked right after"])


@NEXT_ONE
def test_a_child_that_cannot_count_its_memory_goes_on(next_one):
    """It is not replaced after every page."""

    async def scenario():
        first = await child()
        answers = await _and_the_next_one(in_pdf_process(memory_that_cannot_be_counted, limit_s=5), next_one)
        assert answers == (first, first)
        assert await child() == first

    asyncio.run(scenario())


def test_that_the_memory_cannot_be_counted_is_told_once(caplog):
    """Not with every page, nor with every child."""

    async def scenario():
        await child()
        assert not told()
        for _ in range(2):
            first = await in_pdf_process(memory_that_cannot_be_counted, limit_s=5)
            assert await child() == first
            with pytest.raises(PdfProcessDied):
                await in_pdf_process(os._exit, 1, limit_s=5)

    def told():
        return [r.getMessage() for r in caplog.records if "counted" in r.getMessage()]

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    assert told() == ["the memory of the PDF process cannot be counted: it is not replaced when it has used a lot"]


@NEXT_ONE
@pytest.mark.parametrize("error", [None, ValueError("no such page")], ids=["an answer", "an error"])
def test_a_child_that_ends_after_its_answer_takes_no_other_call(next_one, error):
    async def scenario():
        first = await child()
        answer, other = await _and_the_next_one(in_pdf_process(answer_and_end, error, limit_s=5), next_one)
        assert answer == first if error is None else str(answer) == "no such page"
        assert isinstance(other, int) and other != first
        assert gone(first)

    asyncio.run(scenario())


def test_the_memory_of_the_service_itself_does_not_count(monkeypatch):
    """Linux starts the count of ``ru_maxrss`` for a new program with what the one that started it has used."""
    monkeypatch.setattr(pdf_process, "RETIRE_ABOVE_MB", 150)
    ours = b"x" * (250 << 20)

    async def scenario():
        assert await child() == await child()

    asyncio.run(scenario())
    assert len(ours)


def test_a_call_that_finds_the_memory_used_up_is_tried_once_more_in_a_fresh_child(tmp_path):
    async def scenario():
        first, _ = await in_pdf_process(keep, 60, limit_s=5)
        second = await in_pdf_process(with_no_room_left, tmp_path / "tries", 50, 0, os.getpid, limit_s=5)
        assert second != first and gone(first)
        assert await child() == second

    asyncio.run(scenario())
    assert len((tmp_path / "tries").read_text().split()) == 2


@pytest.mark.parametrize("before, tries", [("nothing", 1), ("another call", 2)])
def test_what_finds_no_memory_in_a_fresh_child_is_too_heavy(tmp_path, before, tries):
    async def scenario():
        if before == "another call":
            await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(with_no_room_left, tmp_path / "tries", -1, 0, os.getpid, limit_s=5)
        assert await child()

    asyncio.run(scenario())
    assert len((tmp_path / "tries").read_text().split()) == tries


def test_both_tries_together_have_the_time_of_one_call(tmp_path, caplog):
    async def scenario():
        await in_pdf_process(keep, 60, limit_s=5)
        work = (with_no_room_left, tmp_path / "tries", 50, 1.2, never_ends_by_itself, tmp_path / "started")
        async with asyncio.timeout(5):
            with pytest.raises(PdfTooHeavy):
                await in_pdf_process(*work, limit_s=2)

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    first, second = _said(caplog)
    assert "over its memory limit" in first and "over its time limit of 2 s" in second
    took = float(second.partition(" after ")[2].partition(" s")[0])
    assert took < 1.6  # it had 0.8 s left, and not two seconds


def test_a_caller_that_goes_away_in_the_second_try_leaves_nothing_stuck(tmp_path):
    async def scenario():
        await in_pdf_process(keep, 60, limit_s=5)
        work = (with_no_room_left, tmp_path / "tries", 50, 0, never_ends, tmp_path / "started")
        running = asyncio.create_task(in_pdf_process(*work, limit_s=60))
        await there(tmp_path / "started")
        second = pdf_process._LINE._child.process.pid
        running.cancel()
        assert await child() != second and gone(second)

    asyncio.run(scenario())


def test_a_stop_between_the_two_tries_ends_the_fresh_child(tmp_path, monkeypatch):
    """At that moment there is no child to end."""
    pids = []

    async def scenario():
        await in_pdf_process(keep, 60, limit_s=5)
        real = pdf_process._Child

        def started_during_a_stop():
            assert pdf_process._LINE._child is None
            fresh = real()
            pids.append(fresh.process.pid)
            pdf_process.stop()
            return fresh

        monkeypatch.setattr(pdf_process, "_Child", started_during_a_stop)
        with pytest.raises(PdfBusy):
            await in_pdf_process(with_no_room_left, tmp_path / "tries", 50, 0, os.getpid, limit_s=5)

    asyncio.run(scenario())
    [fresh] = pids
    assert gone(fresh)
    assert len((tmp_path / "tries").read_text().split()) == 1


def test_a_child_that_dies_gets_no_second_try(tmp_path):
    """Whatever ended it is most likely still there: the server is short of memory, or the PDF crashes the reader."""

    async def scenario():
        await in_pdf_process(keep, 60, limit_s=5)
        with pytest.raises(PdfProcessDied):
            await in_pdf_process(with_no_room_left, tmp_path / "tries", 99, 0, ended_by_the_system, limit_s=5)

    asyncio.run(scenario())
    assert len((tmp_path / "tries").read_text().split()) == 1


@pytest.mark.skipif(LINUX, reason="Linux takes the limit")
def test_a_system_that_refuses_the_memory_limit_is_told_of_once(caplog):
    async def scenario():
        first = await child()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(os._exit, 1, limit_s=5)
        assert await child() != first

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    assert len([r for r in caplog.records if "memory" in r.getMessage()]) == 1


# --- the answer ---


def _said(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if "was ended" in r.getMessage()]


def test_an_answer_that_is_too_large_is_not_sent(monkeypatch, caplog):
    """The child says so instead. What fits still comes through whole."""
    monkeypatch.setattr(pdf_process, "MAX_ANSWER_MB", 1)

    async def scenario():
        first = await child()
        assert await in_pdf_process(bytes, 1_000_000, limit_s=5) == bytes(1_000_000)
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(bytes, 1_100_000, limit_s=5)
        assert gone(first) and await child()

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [line] = _said(caplog)
    assert "its answer is over 1 MB" in line


def test_an_answer_that_is_too_large_is_not_taken(monkeypatch, caplog):
    """A child that sends it all the same is ended before the first byte of it is read."""
    monkeypatch.setattr(pdf_process, "MAX_ANSWER_MB", 1)

    async def scenario():
        first, begun = await child(), time.monotonic()
        with pytest.raises(PdfTooHeavy):
            await in_pdf_process(begin_an_answer, 100_000_000, 0, limit_s=60)
        assert time.monotonic() - begun < 2
        assert gone(first) and await child()

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [line] = _said(caplog)
    assert "its answer is over 1 MB" in line


@pytest.mark.parametrize("sent", [0, 10])
def test_the_time_limit_is_for_the_whole_answer(caplog, sent):
    async def scenario():
        first, begun = await child(), time.monotonic()
        answer = asyncio.create_task(in_pdf_process(begin_an_answer, 1000, sent, limit_s=0.5))
        done, _ = await asyncio.wait({answer}, timeout=5)
        if not done:
            os.kill(first, signal.SIGKILL)  # or the thread waits for ever
        assert done, "the answer never ended"
        with pytest.raises(PdfTooHeavy):
            await answer
        assert time.monotonic() - begun >= 0.5
        assert gone(first) and await child()

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    assert "over its time limit of 0.5 s" in _said(caplog)[0]


def test_after_an_answer_that_cannot_be_read_the_next_call_gets_its_own():
    async def scenario():
        first = await child()
        with pytest.raises(pickle.UnpicklingError):
            await in_pdf_process(answer_twice, limit_s=5)
        assert await child() not in (None, first)

    asyncio.run(scenario())


def test_a_call_that_ends_in_time_leaves_no_time_limit_behind(tmp_path):
    """The limit of one call must never end the child in the middle of the next one."""

    async def scenario():
        first = await child()
        assert await in_pdf_process(os.getpid, limit_s=0.3) == first
        assert await in_pdf_process(note, tmp_path / "notes", "one", limit_s=5) == first
        await in_pdf_process(time.sleep, 0.5, limit_s=5)
        assert await child() == first

    asyncio.run(scenario())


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

    asyncio.run(scenario())


def test_after_a_stop_nothing_joins_the_line_until_the_service_works_again():
    """A request that was still busy with the database when the service was told to stop."""

    async def scenario():
        first = await child()
        pdf_process.stop()
        for _ in range(2):
            with pytest.raises(PdfBusy):
                await child()
        assert gone(first) and not pdf_process._LINE._child.usable()  # nor was another one started
        with pdf_process.stopped_with_the_service():
            assert await child() != first
        with pytest.raises(PdfBusy):
            await child()

    asyncio.run(scenario())


def test_a_stop_in_the_middle_of_joining_is_not_missed(monkeypatch):
    """The signal comes in the thread that joins, between any two steps of it."""

    class Joined(deque):
        def __init__(self, when):
            super().__init__()
            self.when = when

        def append(self, call):
            if self.when == "just before":
                pdf_process.stop()
            super().append(call)
            if self.when == "just after":
                pdf_process.stop()

    async def scenario(when):
        new_line(monkeypatch)
        pdf_process._LINE._waiting = Joined(when)
        with pytest.raises(PdfBusy):
            await child()

    for when in ("just before", "just after"):
        asyncio.run(scenario(when))


def test_a_child_told_to_stop_alone_is_replaced():
    async def scenario():
        first = await child()
        os.kill(first, signal.SIGTERM)
        pdf_process._LINE._child.process.wait(timeout=2)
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
    a second after the call's limit. That limit also has to hold what comes before the work begins, on a busy machine
    too: the child first loads this module."""
    limit = 60 if LINUX else 5
    within = 2.5 if LINUX or state == "idle" else limit + 2.5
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
        assert gone(pid, within=within)
    finally:
        parent.kill()
        parent.wait()
        parent.stdout.close()
        if pid is not None and not gone(pid, within=0):
            os.kill(pid, signal.SIGKILL)


@pytest.mark.parametrize("python", [shutil.which("false"), "/nowhere/python"], ids=["ends at once", "is not there"])
def test_a_child_that_cannot_start_is_not_a_heavy_pdf(monkeypatch, python):
    with monkeypatch.context() as patch:
        patch.setattr(sys, "executable", python)
        with pytest.raises(PdfProcessDown):
            asyncio.run(child())
    assert asyncio.run(child())


@pytest.fixture()
def never_reports(monkeypatch, tmp_path) -> Path:
    """In place of Python, a program that starts and says nothing. Answers the file its process id is in."""
    monkeypatch.chdir(tmp_path)
    Path("app.pdf_child").write_text("echo $$ > part && mv part pid\nexec sleep 60\n")
    monkeypatch.setattr(sys, "executable", "/bin/sh")  # it runs the file of this name for "-m app.pdf_child"
    return tmp_path / "pid"


def test_a_child_that_starts_and_never_reports_is_ended(monkeypatch, never_reports):
    monkeypatch.setattr(pdf_process, "START_LIMIT_S", 1)
    begun = time.monotonic()
    with pytest.raises(PdfProcessDown):
        asyncio.run(child())
    assert 1 <= time.monotonic() - begun < 2
    assert gone(int(never_reports.read_text()))


def test_a_stop_while_the_child_starts_is_no_fault(never_reports):
    async def scenario():
        calls = [asyncio.create_task(child()) for _ in range(2)]
        await there(never_reports)
        begun = time.monotonic()
        pdf_process.stop()
        answers = await asyncio.gather(*calls, return_exceptions=True)
        assert [type(answer) for answer in answers] == [PdfBusy] * 2 and time.monotonic() - begun < 1
        assert gone(int(never_reports.read_text()))

    asyncio.run(scenario())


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
        "app", "app.pdf_pages", "app.pdf_process", "app.sources", "app.sources.pdf_names", "app.sources.pdf_source"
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
