"""The feed heals itself: each start of the job runner looks for manga whose place in the feed was lost, beside its work.

The runs use the fake worker of test_free_run.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL; skipped if
none is reachable.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
from datetime import timedelta

import pytest
from bson import ObjectId

import test_generate_journey as journey
from helpers import run_scenario
from test_busy import _job
from test_feed import NOW, _Commands, _maker, _manga
from test_feed_rows import LANES, _away, _feed, _row, _runner_takes_it, _when, _with_page_1
from test_first_page import EVERYWHERE, NOWHERE, _a_reader, _seen
from test_free_run import _die, _edition, _press, _run_in, _states, _work
from test_ownership import _insert_book

pytestmark = journey.pytestmark

OWNER = "owner@example.test"


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_feed_heals", OWNER_EMAIL=OWNER)


def _at(minutes: float):
    return NOW + timedelta(minutes=minutes)


def _database():
    from app.documents import LibraryBook

    return LibraryBook.get_motor_collection().database


@contextlib.asynccontextmanager
async def _a_runner():
    from app.jobs.runner import run_forever

    task = asyncio.create_task(run_forever())
    try:
        yield task
        assert not task.done(), task.exception()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _an_edition(book, minutes: float, *, page_1="accepted", finished=None, status="complete") -> str:
    """Made so many minutes after NOW, with an id of that time. Its page 1 was accepted (or not) one minute later."""
    from app.documents import Edition, EditionPage

    edition_id = ObjectId(f"{int(_at(minutes).timestamp()):08x}" + str(ObjectId())[8:])
    ended = _at(finished) if finished is not None else None
    await Edition(id=edition_id, book_id=str(book.id), status=status, created_at=_at(minutes), finished_at=ended).insert()
    svg = "<svg/>" if page_1 == "accepted" else None
    page = {"page_number": 1, "section_id": "s1", "status": page_1, "svg": svg, "updated_at": _at(minutes + 1)}
    await EditionPage(edition_id=str(edition_id), **page).insert()
    return str(edition_id)


async def _lose_both_writes(monkeypatch, api, book_id) -> str:
    """A run that ends well and leaves its book out of the feed: the runner gave it up."""
    from app.jobs import generate, runner

    monkeypatch.setattr(generate, "enter_feed", _away)
    monkeypatch.setattr(runner, "make_sure_of_the_feed", _away)
    edition_id = await _press(api, book_id)
    task = await _runner_takes_it()
    await asyncio.wait({task}, timeout=20)
    await _die(task)
    await _work()
    assert ((await _edition(edition_id)).status, (await _job(edition_id)).status) == ("complete", "succeeded")
    assert await _feed(book_id) == (None, None)
    return edition_id


# --- the start of a runner ---


@pytest.mark.parametrize("lane", LANES)
def test_a_manga_whose_place_was_lost_is_found_at_the_next_start(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        reader = await _a_reader()
        edition_id = await _lose_both_writes(monkeypatch, api, book_id)
        assert await _seen(book_id, reader) == NOWHERE
        paid, job = len(worker.paid), await _job(edition_id)
        async with _a_runner():

            async def it_is_there():
                return (await _feed(book_id))[0] is not None

            await _when(it_is_there)
        assert await _feed(book_id) == (edition_id, (await _edition(edition_id)).finished_at)
        assert await _seen(book_id, reader) == EVERYWHERE
        assert (len(worker.paid), await _job(edition_id)) == (paid, job)  # no run was woken for it

    _run_in(lane, tmp_path, monkeypatch, scenario, JOB_POLL_SECONDS="0.02")


@pytest.mark.parametrize("how", ["it takes for ever", "an error", "every write is refused"])
def test_nothing_of_it_keeps_the_runner_from_its_work(tmp_path, monkeypatch, caplog, how):
    async def scenario(api, worker, book_id, user):
        from app import feed

        lost = await _insert_book(user, title="lost", feed_at=None)
        await _an_edition(lost, 0, finished=5)
        reached = asyncio.Event()

        async def missing(_database):
            reached.set()
            if how == "it takes for ever":
                await asyncio.Event().wait()
            raise ConnectionError("mongo.internal is away")

        if how == "every write is refused":
            await _database().command("collMod", "library_books", validator={"title": {"$ne": "lost"}})
            reached.set()
        else:
            monkeypatch.setattr(feed, "missing", missing)
        async with _a_runner():
            await asyncio.wait_for(reached.wait(), 10)
            for _ in range(2):  # also one that comes long after
                edition_id = await _press(api, book_id)

                async def it_is_drawn():
                    return (await _job(edition_id)).status == "succeeded"

                await _when(it_is_drawn)
                assert await _feed(book_id) == await _with_page_1(edition_id)
        assert await _feed(lost.id) == (None, None)

    with caplog.at_level("INFO"):
        _run_in("free", tmp_path, monkeypatch, scenario, JOB_POLL_SECONDS="0.02", FREE_RUNS_PER_DAY="5")
    said = [record for record in caplog.records if "the feed" in record.getMessage()]  # "feed" alone can be a part of an id
    assert len(said) == (how != "it takes for ever") and "mongo.internal" not in caplog.text
    assert all(record.levelname == "WARNING" and record.exc_info is None for record in said)


def test_a_stop_of_the_runner_ends_it_at_once(monkeypatch, tmp_path):
    async def scenario():
        from app import feed
        from app.jobs.runner import run_forever

        book = await _insert_book(await _maker("writer"), feed_at=None)
        await _an_edition(book, 0)
        real, read, before = feed.missing, asyncio.Event(), asyncio.all_tasks()

        async def missing(database):
            found = await real(database)
            assert len(found) == 1
            read.set()
            await asyncio.sleep(1)
            return found

        monkeypatch.setattr(feed, "missing", missing)
        runner = asyncio.create_task(run_forever())
        await asyncio.wait_for(read.wait(), 10)
        runner.cancel()
        await asyncio.wait({runner}, timeout=0.5)
        assert runner.cancelled() and asyncio.all_tasks() == before
        await asyncio.sleep(1.2)  # it would have written by now
        assert await _feed(book.id) == (None, None)

    _run(monkeypatch, tmp_path, scenario)


# --- beside a run ---


@pytest.mark.parametrize("lane", LANES)
def test_a_look_right_between_page_1_and_its_place(tmp_path, monkeypatch, lane):
    """The runner that starts is there first, and writes what the run would have: also for an edition that was stopped long
    ago and is gone on with now."""

    async def scenario(api, worker, book_id, user):
        from app.documents import Edition
        from app.jobs import generate, runner

        real, looked = generate.enter_feed, []

        async def enter_feed(*entry):
            await asyncio.gather(runner.heal_the_feed(), runner.heal_the_feed())  # two of them, as in a restart
            looked.append(await _feed(book_id))
            await real(*entry)

        monkeypatch.setattr(generate, "enter_feed", enter_feed)
        edition_id = await _press(api, book_id)
        await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": {"finished_at": _at(-9999)}})
        await _work()
        assert await _states(edition_id) == ["accepted"] * 3
        assert looked == [await _with_page_1(edition_id)] == [await _feed(book_id)]

    _run_in(lane, tmp_path, monkeypatch, scenario)


class _Between:
    """The database, as the look for lost places sees it. Before each of its commands somebody else gets their turn."""

    def __init__(self, database, turn):
        self._database, self._turn, self.commands = database, turn, []

    def __getitem__(self, name):
        rows, between = self._database[name], self

        class Rows:
            async def find(self, *args, **kwargs):
                await between._next(f"{name}.find")
                async for row in rows.find(*args, **kwargs):
                    yield row

            async def bulk_write(self, *args, **kwargs):
                await between._next(f"{name}.bulk_write")
                return await rows.bulk_write(*args, **kwargs)

        return Rows()

    async def _next(self, command: str) -> None:
        await self._turn(len(self.commands))
        self.commands.append(command)


@pytest.mark.parametrize("before", ["lost", "in the feed", "never drawn"])
@pytest.mark.parametrize("who", ["a run", "a run that is gone on with", "a removal", "another look", "a redraw"])
def test_somebody_else_between_any_two_of_its_commands(monkeypatch, tmp_path, who, before):
    async def scenario():
        from app.documents import EditionPage, LibraryBook
        from app.feed import enter_feed, fill_the_feed

        writer, pages = await _maker("writer"), EditionPage.get_motor_collection()
        books = LibraryBook.get_motor_collection()
        orders = [order for order in itertools.combinations_with_replacement(range(5), 2)]
        for first, second in orders:  # before which command each of the two steps comes; 4: after the last one
            book = await _insert_book(writer, feed_at=None)
            old = await _an_edition(book, 0, finished=5, page_1="failed" if before == "never drawn" else "accepted")
            if before == "in the feed":
                await enter_feed(str(book.id), old, _at(1))
            as_it_was = {"lost": (old, _at(5)), "in the feed": (old, _at(1)), "never drawn": (None, None)}[before]
            new = None
            if who.startswith("a run"):  # an older end: it was stopped then
                new = await _an_edition(book, 20, page_1="drawing", status="drawing", finished=20.5 if "gone on" in who else None)

            async def accepted():
                await pages.update_one({"edition_id": new}, {"$set": {"status": "accepted", "svg": "<svg/>", "updated_at": _at(30)}})

            steps, want = {
                "a run": ([accepted, lambda: enter_feed(str(book.id), new, _at(30))], (new, _at(30))),
                "a run that is gone on with": ([accepted, lambda: enter_feed(str(book.id), new, _at(30))], (new, _at(30))),
                "a removal": (
                    [lambda: books.update_one({"_id": book.id}, {"$set": {"visibility": "private"}}), lambda: books.delete_one({"_id": book.id})],
                    None,
                ),
                "another look": ([lambda: fill_the_feed(_database())] * 2, as_it_was),
                "a redraw": (
                    [
                        lambda: pages.update_one({"edition_id": old}, {"$set": {"status": "pending", "updated_at": _at(40)}}),
                        lambda: pages.update_one({"edition_id": old}, {"$set": {"status": "failed", "updated_at": _at(41)}}),
                    ],
                    as_it_was,
                ),
            }[who]
            left = list(zip((first, second), steps))

            async def turn(n: int) -> None:
                while left and left[0][0] <= n:
                    await left.pop(0)[1]()

            seen_by_it = _Between(_database(), turn)
            await fill_the_feed(seen_by_it)
            assert seen_by_it.commands[0] == "library_books.find" and len(seen_by_it.commands) <= 4
            await turn(99)
            row = await _row(book.id)
            assert (row and (row["feed_edition_id"], row["feed_at"])) == want, (first, second)
            await fill_the_feed(_database())  # and the next one has nothing to do
            assert await _row(book.id) == row, (first, second)
            await books.delete_many({})

    _run(monkeypatch, tmp_path, scenario)


# --- what it asks for ---


def test_it_looks_only_at_books_that_can_be_missing(monkeypatch, tmp_path):
    """Three small reads for all the books, however many they are, and one write. Of the pages, which hold the art, it asks
    only for those of editions that are newer than what the feed has."""
    commands = _Commands(monkeypatch)

    async def scenario():
        from app.feed import fill_the_feed

        writer = await _maker("writer")
        for n in range(30):
            await _manga(writer, n)
        undrawn, lost = [await _insert_book(writer, feed_at=None) for _ in range(2)]
        newer = await _manga(writer, 0)
        asked = {await _an_edition(undrawn, 1, page_1="failed"), await _an_edition(lost, 2), await _an_edition(newer, 9999999)}
        put, sent = await commands.of(fill_the_feed(_database()))
        assert put == 2
        assert [next(iter(one)) for one in sent] == ["find", "find", "find", "update"]
        assert [one["find"] for one in sent[:3]] == ["library_books", "editions", "edition_pages"]
        assert set(sent[2]["filter"]["edition_id"]["$in"]) == asked
        assert not {"svg", "spec", "texts"} & {key for one in sent[:3] for key in one["projection"]}
        put, sent = await commands.of(fill_the_feed(_database()))
        assert put == 0 and [next(iter(one)) for one in sent] == ["find"] * 3

    _run(monkeypatch, tmp_path, scenario)


def test_one_book_that_can_not_be_written_does_not_keep_the_others_out(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import heal_the_feed

        writer = await _maker("writer")
        books = [await _insert_book(writer, title=title, feed_at=None) for title in ("a", "refused", "b")]
        editions = [await _an_edition(book, n, finished=n + 5) for n, book in enumerate(books)]
        await _database().command("collMod", "library_books", validator={"title": {"$ne": "refused"}})
        await heal_the_feed()
        assert [await _feed(book.id) for book in books] == [(editions[0], _at(5)), (None, None), (editions[2], _at(7))]

    _run(monkeypatch, tmp_path, scenario)
