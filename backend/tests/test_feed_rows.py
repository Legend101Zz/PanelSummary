"""What a book row says about the feed: since when it is in it, with which edition, and whether the site owner hid it.

The runs use the fake worker of test_free_run.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL; skipped if
none is reachable.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId
from pymongo.errors import AutoReconnect, WriteError

import test_generate_journey as journey
from helpers import api_client, claim_next, make_user, owner_client, run_scenario, sign_in
from test_busy import _job, _pages, _until
from test_free_run import PAGE, _die, _edition, _go_on, _press, _redraw, _run_in, _states, _work
from test_ownership import _insert_book

pytestmark = journey.pytestmark

OWNER = "owner@example.test"
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
LANES = ["owner", "free"]
OLD, MIDDLE, NEW = "a" * 24, "b" * 24, "c" * 24  # edition ids, in the order of their time


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_feed_rows", OWNER_EMAIL=OWNER)


async def _row(book_id) -> dict | None:
    from app.documents import LibraryBook

    return await LibraryBook.get_motor_collection().find_one({"_id": ObjectId(str(book_id))})


async def _feed(book_id) -> tuple:
    row = await _row(book_id)
    return row.get("feed_edition_id"), row.get("feed_at")


async def _with_page_1(edition_id) -> tuple:
    """What the row must say of an edition: its id, and when its page 1 was accepted."""
    return edition_id, (await _pages(edition_id))[0].updated_at


async def _when(true, seconds: float = 10) -> None:
    for _ in range(int(seconds / 0.01)):
        if await true():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


async def _runner_takes_it() -> asyncio.Task:
    from app.jobs.runner import execute

    return asyncio.create_task(execute(await claim_next()))


# --- the one write ---


def test_a_book_goes_into_the_feed_with_a_newer_edition_only(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.feed import enter_feed

        books = LibraryBook.get_motor_collection()
        book = await _insert_book(await make_user("owner"), feed_at=None)
        other = await _insert_book(None, feed_at=None)
        assert await _feed(book.id) == (None, None)
        await books.update_one({"_id": book.id}, {"$unset": {"feed_at": "", "feed_edition_id": ""}})  # as older rows are
        for edition_id, minutes, then in (
            (MIDDLE, 0, (MIDDLE, 0)),
            (MIDDLE, 5, (MIDDLE, 0)),  # its page 1 is drawn again
            (OLD, 6, (MIDDLE, 0)),  # an older part is gone on with
            (NEW, 7, (NEW, 7)),
            (MIDDLE, 8, (NEW, 7)),
        ):
            await enter_feed(str(book.id), edition_id, NOW + timedelta(minutes=minutes))
            assert await _feed(book.id) == (then[0], NOW + timedelta(minutes=then[1])), (edition_id, minutes)
        assert await _feed(other.id) == (None, None)

        ids = [f"{n:024x}" for n in range(20)]
        await asyncio.gather(*(enter_feed(str(other.id), one, NOW + timedelta(minutes=n)) for n, one in enumerate(ids)))
        assert await _feed(other.id) == (ids[-1], NOW + timedelta(minutes=19))  # in whatever order they came

    _run(monkeypatch, tmp_path, scenario)


def test_nothing_else_of_the_row_is_written(monkeypatch, tmp_path):
    async def scenario():
        from app.feed import enter_feed

        book = await _insert_book(await make_user("owner"), "private", hidden_at=NOW)
        before = await _row(book.id)
        await enter_feed(str(book.id), NEW, NOW)
        assert await _row(book.id) == {**before, "feed_edition_id": NEW, "feed_at": NOW}

    _run(monkeypatch, tmp_path, scenario)


def test_a_deleted_book_does_not_come_back(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.feed import enter_feed

        book = await _insert_book(await make_user("owner"))
        await book.delete()
        await enter_feed(str(book.id), NEW, NOW)
        assert await LibraryBook.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


def test_the_index_of_the_feed(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook

        index = (await LibraryBook.get_motor_collection().index_information())["feed_order"]
        assert index["key"] == [("visibility", 1), ("hidden_at", 1), ("feed_at", -1), ("_id", -1)]
        assert not index.get("unique")

    _run(monkeypatch, tmp_path, scenario)


# --- a run ---


@pytest.mark.parametrize("lane", LANES)
def test_page_1_puts_the_book_in_the_feed_at_once(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()

        async def in_the_feed():
            return (await _feed(book_id))[0] is not None

        await _when(in_the_feed)
        now = await _feed(book_id)
        assert now == await _with_page_1(edition_id)
        assert ((await _job(edition_id)).status, (await _states(edition_id))[1]) == ("running", "drawing")
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert (await _edition(edition_id)).status == "complete"
        assert await _feed(book_id) == now  # the end of the run does not move it

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_the_other_pages_do_not(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PAGE, 1): 2}  # all its tries
        worker.waits = {(PAGE, 1)}
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()

        async def the_others_are_drawn():
            return await _states(edition_id) == ["drawing", "accepted", "accepted"]

        await _when(the_others_are_drawn)
        assert await _feed(book_id) == (None, None)
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert await _states(edition_id) == ["failed", "accepted", "accepted"]
        assert await _feed(book_id) == (None, None)  # nor at the end of the run
        await _go_on(api, edition_id)
        assert await _states(edition_id) == ["accepted"] * 3
        assert await _feed(book_id) == await _with_page_1(edition_id)

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_a_new_edition_takes_the_place_when_its_page_1_is_there(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        first = await _press(api, book_id)
        await _work()
        before = await _feed(book_id)
        assert before == await _with_page_1(first)

        worker.waits = {(PAGE, 1)}
        second = await _press(api, book_id)
        assert second > first
        task = await _runner_takes_it()

        async def page_2_is_drawn():
            return "accepted" in await _states(second)

        await _when(page_2_is_drawn)
        assert await _feed(book_id) == before
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        after = await _feed(book_id)
        assert after == await _with_page_1(second) and after[1] > before[1]

    _run_in(lane, tmp_path, monkeypatch, scenario, FREE_RUNS_PER_DAY="5")


@pytest.mark.parametrize("lane", LANES)
def test_drawing_page_1_again_does_not_move_the_book_up(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _work()
        before, picture = await _feed(book_id), (await _pages(edition_id))[0].svg
        await _redraw(api, edition_id, 1)
        await _work()
        page = (await _pages(edition_id))[0]
        assert page.status == "accepted" and page.svg != picture and page.updated_at > before[1]
        assert await _feed(book_id) == before

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_an_old_part_that_is_gone_on_with_does_not_replace_a_newer_one(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PAGE, 1): 2}
        old = await _press(api, book_id)
        await _work()
        new = await _press(api, book_id)
        await _work()
        before = await _feed(book_id)
        assert before == await _with_page_1(new)
        await _go_on(api, old)
        assert await _states(old) == ["accepted"] * 3
        assert await _feed(book_id) == before

    _run_in(lane, tmp_path, monkeypatch, scenario, FREE_RUNS_PER_DAY="5")


@pytest.mark.parametrize("lane", LANES)
def test_a_book_that_is_removed_while_page_1_is_drawn_stays_away(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        worker.waits = {(PAGE, 1)}
        await _press(api, book_id)
        task = await _runner_takes_it()
        await _until(lambda: (PAGE, 1) in worker.asked)
        assert (await api.post(f"/books/{book_id}/remove")).status_code == 200
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert await _row(book_id) is None

    _run_in(lane, tmp_path, monkeypatch, scenario)


# --- the write at page 1 gets lost: the end of the run makes up for it ---


async def _away(*_args) -> None:
    raise AutoReconnect("the database is away")


@pytest.mark.parametrize("lane", LANES)
@pytest.mark.parametrize("ending", ["complete", "failed pages", "refused", "cancelled"])
def test_a_lost_write_costs_no_page_and_the_end_of_the_run_makes_up_for_it(tmp_path, monkeypatch, ending, lane):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate

        monkeypatch.setattr(generate, "enter_feed", _away)
        if ending == "failed pages":
            worker.fails = {(PAGE, 2): 2}
        elif ending == "refused":
            worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        elif ending == "cancelled":
            worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()

        async def page_1_is_drawn():
            return (await _states(edition_id))[:1] == ["accepted"]

        await _when(page_1_is_drawn)
        if ending == "cancelled":
            assert await _feed(book_id) == (None, None)
            assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        await asyncio.wait_for(task, 20)
        status = {"complete": "complete", "failed pages": "completed_with_failures", "refused": "failed", "cancelled": "cancelled"}
        assert (await _edition(edition_id)).status == status[ending]
        assert worker.pages_asked().count(1) == 1  # it is paid for, and not asked for again
        assert await _feed(book_id) == await _with_page_1(edition_id)

    # One page at a time: page 1 is drawn before the call about page 2 is refused. The short lease: Stop is seen soon.
    _run_in(lane, tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1", JOB_LEASE_SECONDS="2")


@pytest.mark.parametrize("lane", LANES)
def test_a_runner_that_dies_between_page_1_and_the_feed(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate

        real, reached = generate.enter_feed, asyncio.Event()

        async def dies(*_args):
            reached.set()
            await asyncio.sleep(60)

        monkeypatch.setattr(generate, "enter_feed", dies)
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()
        await asyncio.wait_for(reached.wait(), 10)
        await _die(task)
        assert (await _states(edition_id))[0] == "accepted" and await _feed(book_id) == (None, None)
        monkeypatch.setattr(generate, "enter_feed", real)
        await _work()  # the next runner has no reason to draw page 1
        assert worker.pages_asked().count(1) == 1
        assert await _feed(book_id) == await _with_page_1(edition_id)

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
@pytest.mark.parametrize("how", ["the runner dies", "the database is away"])
def test_the_job_is_not_over_before_the_book_is_in_the_feed(tmp_path, monkeypatch, how, lane):
    """Both writes are lost, and the edition has ended: the job is taken up once more, and only for this."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate, runner

        real, reached = runner.make_sure_of_the_feed, asyncio.Event()

        async def lost(*_args):
            reached.set()
            if how == "the runner dies":
                await asyncio.sleep(60)
            await _away()

        monkeypatch.setattr(generate, "enter_feed", _away)
        monkeypatch.setattr(runner, "make_sure_of_the_feed", lost)
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()
        await asyncio.wait_for(reached.wait(), 10)
        await _die(task)
        assert ((await _edition(edition_id)).status, (await _job(edition_id)).status) == ("complete", "running")
        assert await _feed(book_id) == (None, None)
        monkeypatch.setattr(runner, "make_sure_of_the_feed", real)
        paid = len(worker.paid)
        await _work()
        assert (len(worker.paid), (await _job(edition_id)).status) == (paid, "succeeded")
        assert await _feed(book_id) == await _with_page_1(edition_id)

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_an_entry_that_is_always_refused_holds_no_run_open(tmp_path, monkeypatch, lane):
    """The job is taken up once more, and that is the end of it. While it is open its person can start no other run, and
    one of the site owner's closes the free lane."""

    async def scenario(api, worker, book_id, user):
        from app.documents import LibraryBook
        from app.lanes import claimable
        from app.migrate import step3

        database = LibraryBook.get_motor_collection().database
        await database.command("collMod", "library_books", validator={"feed_edition_id": None})
        edition_id = await _press(api, book_id)
        task = await _runner_takes_it()
        await asyncio.wait({task}, timeout=20)
        assert isinstance(task.exception(), WriteError)
        await _die(task)
        assert ((await _edition(edition_id)).status, (await _job(edition_id)).status) == ("complete", "running")

        paid = len(worker.paid)
        await _work()
        assert (len(worker.paid), (await _job(edition_id)).status) == (paid, "succeeded")
        assert await claim_next() is None and await claimable("free")
        assert await _feed(book_id) == (None, None)
        assert await _press(api, book_id) != edition_id

        await database.command("collMod", "library_books", validator={})
        assert (await step3(apply=True))["books_put_in_feed"] == 1
        assert await _feed(book_id) == (edition_id, (await _edition(edition_id)).finished_at)

    _run_in(lane, tmp_path, monkeypatch, scenario, FREE_RUNS_PER_DAY="5")


# --- the sample ---


def _with_the_owner(monkeypatch, tmp_path, scenario):
    async def main():
        from app.main import app

        async with await owner_client(app) as api:
            await scenario(api)

    _run(monkeypatch, tmp_path, main)


def test_an_installed_sample_is_in_the_feed(monkeypatch, tmp_path):
    async def scenario(api):
        from app.documents import LibraryBook, utcnow

        before = utcnow() - timedelta(seconds=1)
        both = await asyncio.gather(api.post("/samples/andersen"), api.post("/samples/andersen"))
        assert [answer.status_code for answer in both] == [200, 200]
        ids = both[0].json()
        assert await LibraryBook.find_all().count() == 1
        edition_id, at = await _feed(ids["book_id"])
        assert edition_id in {answer.json()["edition_id"] for answer in both} and before < at <= utcnow()
        assert (await api.post("/samples/andersen")).status_code == 200
        assert await _feed(ids["book_id"]) == (edition_id, at)  # installing it again does not move it up

        # its first install stopped right before the feed
        await LibraryBook.get_motor_collection().update_one({}, {"$set": {"feed_at": None, "feed_edition_id": None}})
        again = (await api.post("/samples/andersen")).json()
        found, later = await _feed(ids["book_id"])
        assert found == again["edition_id"] and later > at

    _with_the_owner(monkeypatch, tmp_path, scenario)


def test_installing_the_sample_again_does_not_show_a_hidden_one(monkeypatch, tmp_path):
    async def scenario(api):
        from app.documents import LibraryBook
        from app.main import app

        books = LibraryBook.get_motor_collection()
        ids = (await api.post("/samples/andersen")).json()
        await books.update_one({}, {"$set": {"hidden_at": NOW}})
        assert (await api.post("/samples/andersen")).json() == ids
        assert (await _row(ids["book_id"]))["hidden_at"] == NOW
        guest = api_client(app)
        assert (await guest.get(f"/books/{ids['book_id']}")).status_code == 404
        assert (await guest.get("/samples")).json() == [
            {"id": "andersen", "title": "Four Tales by Hans Christian Andersen", "installed": True}  # and no ids
        ]

    _with_the_owner(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("has_an_owner", [True, False])
def test_a_hidden_copy_that_becomes_the_sample_stays_hidden(monkeypatch, tmp_path, has_an_owner):
    async def scenario(api):
        from app.documents import User
        from app.samples import sample_hashes

        owner = await User.find_one(User.email == OWNER) if has_an_owner else None
        copy = await _insert_book(owner, pdf_hash=sorted(sample_hashes())[0], hidden_at=NOW)
        ids = (await api.post("/samples/andersen")).json()
        assert ids["book_id"] == str(copy.id)
        row = await _row(copy.id)
        assert (row["hidden_at"], row["visibility"], row["feed_edition_id"]) == (NOW, "public", ids["edition_id"])

    _with_the_owner(monkeypatch, tmp_path, scenario)


def test_what_a_package_says_about_the_feed_is_not_taken(monkeypatch, tmp_path):
    """A package is exported from a book row, and a row has these fields now."""

    async def scenario(api):
        from app import samples
        from app.documents import User

        real = samples._load

        def exported_later(sample_id):
            data = real(sample_id)
            data["book"] |= {"feed_at": "2026-10-09T10:14:46+00:00", "feed_edition_id": "f" * 24, "hidden_at": None}
            return data

        monkeypatch.setattr(samples, "_load", exported_later)
        owner = await User.find_one(User.email == OWNER)
        copy = await _insert_book(owner, pdf_hash=sorted(samples.sample_hashes())[0], hidden_at=NOW)
        ids = (await api.post("/samples/andersen")).json()
        row = await _row(copy.id)
        assert (row["hidden_at"], row["feed_edition_id"]) == (NOW, ids["edition_id"])

    _with_the_owner(monkeypatch, tmp_path, scenario)


# --- hidden ---


def test_a_hidden_book_is_there_for_its_maker_and_the_site_owner_only(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, EditionPage, LibraryBook
        from app.main import app

        site_owner, reader = await make_user("owner"), await make_user("member")
        writer = await make_user("member", name="Sample Writer", email="writer@example.test", handle="writer")
        book = await _insert_book(writer, title="Hidden or not")
        edition = Edition(book_id=str(book.id), status="complete", page_total=1, pages_accepted=1)
        await edition.insert()
        await EditionPage(edition_id=str(edition.id), page_number=1, section_id="s1", status="accepted", svg="<svg/>").insert()
        urls = [f"/books/{book.id}", f"/editions/{edition.id}", f"/editions/{edition.id}/pages/1"]

        async def seen() -> dict:
            out = {}
            for name, user in {"guest": None, "reader": reader, "writer": writer, "site owner": site_owner}.items():
                async with api_client(app, token=await sign_in(user) if user else None) as api:
                    answers = [(await api.get(url)).status_code for url in urls]
                    public = [one["title"] for one in (await api.get("/books", params={"scope": "public"})).json()]
                    mine = [one["hidden"] for one in (await api.get("/books")).json()] if name == "writer" else []
                    out[name] = (answers, public, mine)
            return out

        everybody = ([200] * 3, ["Hidden or not"])
        assert await seen() == {
            "guest": (*everybody, []), "reader": (*everybody, []), "writer": (*everybody, [False]), "site owner": (*everybody, []),
        }  # fmt: skip
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"hidden_at": NOW}})
        assert await seen() == {
            "guest": ([404] * 3, [], []), "reader": ([404] * 3, [], []), "writer": ([200] * 3, [], [True]), "site owner": ([200] * 3, [], []),
        }  # fmt: skip
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"hidden_at": None}})
        assert (await seen())["guest"] == (*everybody, [])

    _run(monkeypatch, tmp_path, scenario)


def test_making_a_hidden_book_public_does_not_show_it(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        writer = await make_user("member", name="Sample Writer", email="writer@example.test", handle="writer")
        book = await _insert_book(writer, hidden_at=NOW)
        async with api_client(app, token=await sign_in(writer)) as api, api_client(app) as guest:
            for asked in ("private", "public"):
                answer = await api.post(f"/books/{book.id}/visibility", json={"visibility": asked})
                assert answer.status_code == 200
                assert (answer.json()["visibility"], answer.json()["hidden"]) == ("private", True)  # as it is for others
                row = await _row(book.id)
                assert (row["visibility"], row["hidden_at"]) == (asked, NOW)
                assert (await guest.get(f"/books/{book.id}")).status_code == 404

    _run(monkeypatch, tmp_path, scenario)
