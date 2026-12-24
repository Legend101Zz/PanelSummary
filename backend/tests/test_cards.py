"""The picture that a chat app shows beside a shared link (app/cards.py, app/card_child.py): who gets it, what is on it, and what
a page or a title made to do harm can do.

The page and the texts come from members, so the picture is drawn in a process of its own (``pdf_process.in_card_process``), with
a line of its own. What that process is, and how it ends, is in test_pdf_process.py: it is the same for both kinds of work.

The routes need a MongoDB at $TEST_MONGODB_URL (throwaway database); those tests are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal

import pytest

from app import pdf_process
from app.pdf_process import CARDS, PdfBusy, PdfTooHeavy, in_card_process, in_pdf_process
from test_pdf_process import LINUX, gone, keep, never_ends, new_line, there, wait_for


@pytest.fixture(autouse=True)
def _lines_of_their_own(monkeypatch):
    """Each test begins as a new process does, and leaves no child behind."""
    new_line(monkeypatch)
    monkeypatch.setattr(pdf_process, "_CARD_LINE", pdf_process._Line(CARDS))
    yield
    pdf_process.stop()


# --- the process: a second kind of work ---


async def card_child_pid() -> int:
    return await in_card_process(os.getpid, limit_s=5)


@pytest.mark.parametrize("held, free", [(in_pdf_process, in_card_process), (in_card_process, in_pdf_process)], ids=["a PDF", "a card"])
def test_neither_waits_for_the_other(tmp_path, held, free):
    async def scenario():
        ahead = asyncio.create_task(held(wait_for, tmp_path / "started", tmp_path / "go", limit_s=20))
        await there(tmp_path / "started")
        behind = asyncio.create_task(held(os.getpid, limit_s=20))
        async with asyncio.timeout(5):
            other = await free(os.getpid, limit_s=5)
        assert not ahead.done() and not behind.done()
        (tmp_path / "go").touch()
        assert await ahead == await behind != other

    asyncio.run(scenario())


def test_the_line_of_the_cards_is_short_and_that_of_the_pdfs_as_long_as_it_was(tmp_path):
    async def scenario():
        ahead = asyncio.create_task(in_card_process(wait_for, tmp_path / "started", tmp_path / "go", limit_s=20))
        await there(tmp_path / "started")
        waiting = [asyncio.create_task(card_child_pid()) for _ in range(10)]
        await asyncio.sleep(0)
        with pytest.raises(PdfBusy):
            await card_child_pid()
        pdfs = [asyncio.create_task(in_pdf_process(os.getpid, limit_s=5)) for _ in range(11)]
        assert len(set(await asyncio.gather(*pdfs))) == 1
        (tmp_path / "go").touch()
        assert {await ahead, *await asyncio.gather(*waiting)} == {await card_child_pid()}

    asyncio.run(scenario())


@pytest.mark.parametrize("how", ["stop", "the signal that stops the service"])
def test_a_stop_ends_both_children(tmp_path, how):
    async def scenario():
        with pdf_process.stopped_with_the_service():
            pids = [await in_pdf_process(os.getpid, limit_s=5), await card_child_pid()]
            work = [in_pdf_process(never_ends, tmp_path / "a", limit_s=60), in_card_process(never_ends, tmp_path / "b", limit_s=60)]
            calls = [asyncio.create_task(one) for one in work]
            await there(tmp_path / "a"), await there(tmp_path / "b")
            if how == "stop":
                pdf_process.stop()
            else:
                os.kill(os.getpid(), signal.SIGTERM)
            answers = await asyncio.gather(*calls, return_exceptions=True)
            assert [type(answer) for answer in answers] == [PdfBusy] * 2 and all(gone(pid) for pid in pids)
            with pytest.raises(PdfBusy):
                await card_child_pid()

    before = signal.signal(signal.SIGTERM, lambda *_: None)  # in place of the web server's, which the stop goes on with
    try:
        asyncio.run(scenario())
    finally:
        signal.signal(signal.SIGTERM, before)


def test_the_card_process_has_no_secret_and_says_what_it_is(monkeypatch, caplog):
    monkeypatch.setenv("MONGODB_URL", "not-for-the-child")

    async def scenario():
        assert "not-for-the-child" not in (await in_card_process(eval, "dict(__import__('os').environ)", limit_s=5)).values()
        with pytest.raises(PdfTooHeavy):
            await in_card_process(os._exit, 1, limit_s=5)

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [said] = [record.getMessage() for record in caplog.records if "was ended" in record.getMessage()]
    assert said.startswith("the card process was ended")


def test_a_card_child_that_has_used_much_memory_is_replaced():
    async def scenario():
        first = await card_child_pid()
        assert (await in_card_process(keep, 100, limit_s=5))[0] == first == await card_child_pid()
        await in_card_process(keep, 250, limit_s=5)
        assert gone(first) and await card_child_pid() != first

    asyncio.run(scenario())


@pytest.mark.skipif(not LINUX, reason="only Linux limits the memory of a process (RLIMIT_AS); CI runs this")
def test_the_memory_of_the_card_process_is_limited(caplog):
    """The PDF process may take more than twice as much."""

    async def scenario():
        with pytest.raises(PdfTooHeavy):
            await in_card_process(keep, 650, limit_s=5)
        assert await card_child_pid()
        assert await in_pdf_process(keep, 650, limit_s=5)

    with caplog.at_level(logging.WARNING, logger="app.pdf_process"):
        asyncio.run(scenario())
    [said] = [record.getMessage() for record in caplog.records if "was ended" in record.getMessage()]
    assert "over its memory limit of 600 MB" in said
