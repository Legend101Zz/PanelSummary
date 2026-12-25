"""Others see a book only once its first page is drawn: until then it is to them as a private one (``access.is_private``).

The runs use the fake worker of test_free_run.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL; skipped if
none is reachable.
"""

from __future__ import annotations

import asyncio
import itertools

import pytest
from bson import ObjectId

import test_generate_journey as journey
from helpers import api_client, make_user, run_scenario, sign_in
from test_access_matrix import ROWS, _make_edition, _send
from test_busy import _job
from test_feed import NOW, _ask, _maker, _manga
from test_feed_rows import LANES, _feed, _row, _runner_takes_it, _when, _with_the_owner
from test_free_run import PAGE, PLAN, _edition, _press, _run_in, _states, _work
from test_ownership import _insert_book
from test_reports import _whole
from test_saves import NOT_FOUND, _as

pytestmark = journey.pytestmark

OWNER = "owner@example.test"
NOWHERE = {"read": False, "shelf": False, "feed": False}
EVERYWHERE = {"read": True, "shelf": True, "feed": True}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_first_page", OWNER_EMAIL=OWNER, MAKING="open")


async def _a_reader() -> str:
    """The token of a member who has made nothing."""
    return await sign_in(await _maker("another-reader"))


async def _seen(book_id: str, reader: str) -> dict:
    """Where a guest and a member who did not make the book find it, and that the two find the same."""
    from app.documents import Edition, GenerationJob
    from app.main import app

    editions = [str(row["_id"]) async for row in Edition.get_motor_collection().find({"book_id": book_id}, {"_id": 1})]
    jobs = [str(row["_id"]) async for row in GenerationJob.get_motor_collection().find({"book_id": book_id}, {"_id": 1})]
    paths = [f"/books/{book_id}", f"/books/{book_id}/editions", f"/books/{book_id}/parts"]
    paths += [f"/editions/{one}" for one in editions] + [f"/jobs/{one}" for one in jobs]
    found = []
    for token in (None, reader):
        async with api_client(app, token=token) as api:
            answers = {(await api.get(path)).status_code for path in paths}
            assert answers in ({200}, {404}), answers
            shelf = (await api.get("/books", params={"scope": "public"})).json()
            feed, from_it = await _ask(api), await _ask(api, start=book_id)
            in_the_feed = book_id in [item["book_id"] for item in feed["items"]]
            assert in_the_feed == (book_id in [item["book_id"] for item in from_it["items"]])
            found.append({"read": answers == {200}, "shelf": book_id in [view["id"] for view in shelf], "feed": in_the_feed})
    assert found[0] == found[1]
    return found[0]


async def _nobody_can(book_id: str, reader: str) -> None:
    """Save it, or report it."""
    from app.documents import BookReport, Save
    from app.main import app

    async with api_client(app, token=reader) as api, api_client(app) as guest:
        for one, path, body in ((api, "save", {"saved": True}), (api, "report", {"reason": "other"}), (guest, "report", {"reason": "other"})):
            answer = await one.post(f"/books/{book_id}/{path}", json=body)
            assert (answer.status_code, answer.json()) == (404, NOT_FOUND), path
    assert await Save.find_all().count() == 0 == await BookReport.find_all().count()


async def _upload(api, tmp_path) -> str:
    pdf = tmp_path / "another.pdf"
    journey._make_three_chapter_pdf(pdf)
    answer = await api.post("/upload", files={"file": ("another.pdf", pdf.read_bytes(), "application/pdf")})
    assert answer.status_code == 200 and answer.json()["cached"] is False, answer.text
    return answer.json()["book"]["id"]


async def _the_first_page_is_there(book_id) -> None:
    async def it_is():
        return (await _feed(book_id))[0] is not None

    await _when(it_is)


# --- the rule ---


def test_the_rule_and_the_filter_say_the_same(monkeypatch, tmp_path):
    """For every row that can be stored, also one that lacks a field: a release from before did not write it."""

    async def scenario():
        from app import access
        from app.documents import LibraryBook

        maker, rows, missing = await _maker("writer"), [], object()
        choices = itertools.product((str(maker.id), None, missing), ("public", "private", missing), (None, NOW, missing), (None, NOW, missing))
        for n, values in enumerate(choices):
            fields = dict(zip(("owner_id", "visibility", "hidden_at", "feed_at"), values))
            stored = {key: value for key, value in fields.items() if value is not missing}
            rows.append({"_id": ObjectId(), "title": "x", "pdf_hash": f"{n:064x}", "pdf_path": "x", "status": "parsed", **stored})
        await LibraryBook.get_motor_collection().insert_many(rows)
        everybodys = {
            row["_id"] for row in rows
            if row.get("owner_id") and row.get("visibility") != "private" and not row.get("hidden_at") and row.get("feed_at")
        }  # fmt: skip
        assert (len(rows), len(everybodys)) == (81, 4)
        assert {book.id for book in await LibraryBook.find_all().to_list() if not access.is_private(book)} == everybodys
        for scope, user in (("public", None), ("mine", None), ("public", maker)):
            assert {book.id for book in await access.books_for(user, scope)} == everybodys
        assert len(await access.books_for(maker, "mine")) == 27

    _run(monkeypatch, tmp_path, scenario)


def test_nobody_can_tell_it_from_a_private_one_or_from_none(monkeypatch, tmp_path):
    """Every route, byte for byte, and every list as if the book was not there."""

    async def scenario():
        from app.main import app

        writer = await _maker("writer")
        site_owner, reader = await sign_in(await make_user("owner")), await _a_reader()
        await _manga(writer, title="another")
        lists = ["/books?scope=public", "/books?scope=saved", "/feed", "/samples"]

        async def told() -> list:
            out = []
            for token in (None, reader, site_owner):
                async with api_client(app, token=token) as api:
                    out += [_whole(await api.get(path)) for path in lists]
            return out

        before = await told()
        undrawn = await _make_edition(await _insert_book(writer, title="no first page", feed_at=None, with_pdf=True), first="failed")
        assert await told() == before
        private = await _make_edition(await _insert_book(writer, "private", title="private", feed_at=NOW, with_pdf=True))
        assert await told() == before
        nothing = dict.fromkeys(undrawn, "f" * 24)
        about_a_book = [(method, path) for method, path, _ in ROWS if "{book_id}" in path or "{edition_id}" in path or "{job_id}" in path]
        assert len(about_a_book) > 20
        for token in (None, reader):
            async with api_client(app, token=token) as api:
                for method, path in about_a_book:
                    answers = [_whole(await _send(api, method, path, ids)) for ids in (undrawn, private, nothing)]
                    assert answers[0] == answers[1] == answers[2], (token is None, method, path)
                starts = [_whole(await api.get(f"/feed?start={ids['book_id']}")) for ids in (undrawn, private, nothing)]
                assert starts[0] == starts[1] == starts[2]
        assert await told() == before

    _run(monkeypatch, tmp_path, scenario)


def test_any_number_of_them_is_as_none(monkeypatch, tmp_path):
    """More than the feed and the shelf read at once: they are not even read, and no answer is short or cut off."""

    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        writer = await _maker("writer")
        shown = [str((await _manga(writer, -n)).id) for n in range(3)]
        async with api_client(app) as guest:
            before = [_whole(await guest.get(path)) for path in ("/feed", f"/feed?start={shown[1]}", "/books")]
            row = {"title": "x", "pdf_path": "x", "status": "parsed", "owner_id": str(writer.id), "visibility": "public"}
            rows = [{**row, "pdf_hash": f"{n:064x}", **({"feed_at": None} if n % 2 else {})} for n in range(150)]
            await LibraryBook.get_motor_collection().insert_many(rows)
            assert [_whole(await guest.get(path)) for path in ("/feed", f"/feed?start={shown[1]}", "/books")] == before
            feed = await _ask(guest)
            assert [item["book_id"] for item in feed["items"]] == shown and feed["next_cursor"] is None

    _run(monkeypatch, tmp_path, scenario)


def test_what_its_maker_and_the_site_owner_are_told(monkeypatch, tmp_path):
    """``visibility`` goes on to be what the switch says, so that it does not jump at the first page. ``undrawn`` says
    that nobody else sees the book yet."""

    async def scenario():
        from app.feed import enter_feed

        writer = await _maker("writer")
        book = await _insert_book(writer, feed_at=None)
        url = f"/books/{book.id}"
        async with await _as(writer) as maker, await _as(await make_user("owner")) as owner, await _as(None) as guest:

            async def told() -> tuple:
                views = [(await api.get(url)).json() for api in (maker, owner)] + (await maker.get("/books")).json()
                said = {(view["visibility"], view["undrawn"], view["hidden"]) for view in views}
                assert len(views) == 3 and len(said) == 1
                return said.pop()

            async def choose(visibility: str) -> None:
                answer = await maker.post(f"{url}/visibility", json={"visibility": visibility})
                assert answer.status_code == 200
                view = answer.json()
                assert (view["visibility"], view["undrawn"], view["hidden"]) == await told()

            assert await told() == ("public", True, False)
            await choose("private")
            assert await told() == ("private", True, False)
            await choose("public")
            assert await told() == ("public", True, False) and (await guest.get(url)).status_code == 404
            assert (await owner.post(f"{url}/hidden", json={"hidden": True})).status_code == 200
            assert await told() == ("private", True, True)
            assert (await owner.post(f"{url}/hidden", json={"hidden": False})).status_code == 200

            await enter_feed(str(book.id), "a" * 24, NOW)
            assert await told() == ("public", False, False)
            view = (await guest.get(url)).json()
            assert (view["visibility"], view["undrawn"], view["hidden"]) == ("public", False, False)
            await choose("private")
            assert await told() == ("private", False, False) and (await guest.get(url)).status_code == 404

    _run(monkeypatch, tmp_path, scenario)


def test_the_site_owner_can_open_it_and_not_save_it(monkeypatch, tmp_path):
    """As a private one. A save from before, whatever made it, shows nothing either."""

    async def scenario():
        from app import saves

        site_owner, book = await make_user("owner"), await _insert_book(await _maker("writer"), feed_at=None)
        async with await _as(site_owner) as api:
            assert (await api.get(f"/books/{book.id}")).status_code == 200
            answer = await api.post(f"/books/{book.id}/save", json={"saved": True})
            assert (answer.status_code, answer.json()) == (404, NOT_FOUND)
            await saves.set_saved(str(site_owner.id), str(book.id), True)
            assert (await api.get("/books", params={"scope": "saved"})).json() == []

    _run(monkeypatch, tmp_path, scenario)


# --- from the upload to the first page, and after it ---


@pytest.mark.parametrize("lane", LANES)
def test_from_the_upload_to_the_first_page(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, _, user):
        reader = await _a_reader()
        book_id = await _upload(api, tmp_path)

        async def nobody_yet() -> None:
            assert await _seen(book_id, reader) == NOWHERE
            await _nobody_can(book_id, reader)
            view = (await api.get(f"/books/{book_id}")).json()
            assert (view["visibility"], view["undrawn"]) == ("public", True)

        await nobody_yet()
        await _work()  # it is read
        assert (await api.get(f"/books/{book_id}")).json()["status"] == "parsed"
        await nobody_yet()
        worker.waits = {(PAGE, 1), (PAGE, 3)}
        edition_id = await _press(api, book_id)
        await nobody_yet()
        task = await _runner_takes_it()

        async def the_second_page_is_drawn():
            return await _states(edition_id) == ["drawing", "accepted", "drawing"]

        await _when(the_second_page_is_drawn)
        await nobody_yet()

        worker.waits.discard((PAGE, 1))
        await _the_first_page_is_there(book_id)
        assert await _states(edition_id) == ["accepted", "accepted", "drawing"]
        assert await _seen(book_id, reader) == EVERYWHERE  # with a page that is not there yet
        assert (await api.get(f"/books/{book_id}")).json()["undrawn"] is False
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert (await _edition(edition_id)).status == "complete"
        assert await _seen(book_id, reader) == EVERYWHERE

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_a_run_without_a_first_page_shows_nothing(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        reader = await _a_reader()
        worker.fails = {(PAGE, 1): 2}  # all its tries
        edition_id = await _press(api, book_id)
        await _work()
        assert await _states(edition_id) == ["failed", "accepted", "accepted"]
        assert await _seen(book_id, reader) == NOWHERE
        await _nobody_can(book_id, reader)

    _run_in(lane, tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", LANES)
def test_it_stays_seen_whatever_comes_after(tmp_path, monkeypatch, lane):
    async def scenario(api, worker, book_id, user):
        reader = await _a_reader()
        first = await _press(api, book_id)
        await _work()
        assert await _seen(book_id, reader) == EVERYWHERE

        worker.fails = {(PAGE, 1): 2}  # its first page is drawn again, and that fails
        answer = await api.post(f"/editions/{first}/pages/1/redraw")
        assert answer.status_code == 200, answer.text
        assert (await _states(first))[0] == "pending"
        assert await _seen(book_id, reader) == {**EVERYWHERE, "feed": False}  # there it is passed over meanwhile
        await _work()
        # a free run shows the page again as it was; the site owner's stays failed
        assert (await _states(first))[0] == ("accepted" if lane == "free" else "failed")
        assert await _seen(book_id, reader) == {**EVERYWHERE, "feed": lane == "free"}

        worker.waits = {(PAGE, 1), (PAGE, 2), (PAGE, 3)}  # a new one is stopped before it has a page
        stopped = await _press(api, book_id)
        assert (await _seen(book_id, reader))["read"] is True
        task = await _runner_takes_it()

        async def it_draws():
            return "drawing" in await _states(stopped)

        await _when(it_draws)
        assert (await api.post(f"/editions/{stopped}/cancel")).status_code == 200
        await asyncio.wait_for(task, 20)
        worker.waits.clear()
        assert ((await _edition(stopped)).status, (await _job(stopped)).status) == ("cancelled", "cancelled")
        assert await _seen(book_id, reader) == {**EVERYWHERE, "feed": lane == "free"}

        worker.fails = {(PLAN, None): 9}  # and one fails
        failed = await _press(api, book_id)
        await _work()
        assert (await _edition(failed)).status == "failed"
        assert await _seen(book_id, reader) == {**EVERYWHERE, "feed": lane == "free"}

    _run_in(lane, tmp_path, monkeypatch, scenario, FREE_RUNS_PER_DAY="9", JOB_LEASE_SECONDS="2")


STAGES = ["uploaded", "read", "queued", "its first page is at work", "its first page is there", "complete"]


@pytest.mark.parametrize("how", ["the book is removed", "the account is deleted"])
@pytest.mark.parametrize("stage", STAGES)
def test_a_book_that_goes_at_each_stage(tmp_path, monkeypatch, stage, how):
    async def scenario(api, worker, _, user):
        from app.documents import BookReport, LibraryBook, Save
        from app.main import app

        reader, task = await _a_reader(), None
        book_id = await _upload(api, tmp_path)
        reached = STAGES.index(stage)
        if reached >= STAGES.index("read"):
            await _work()
        if reached >= STAGES.index("queued"):
            worker.waits = {(PAGE, 1), (PAGE, 2)} if reached < STAGES.index("complete") else set()
            await _press(api, book_id)
        if reached >= STAGES.index("its first page is at work"):
            task = await _runner_takes_it()

            async def it_is_at_work():
                return (PAGE, 1) in worker.asked

            await _when(it_is_at_work)
        if reached >= STAGES.index("its first page is there"):
            worker.waits.discard((PAGE, 1))
            await _the_first_page_is_there(book_id)
            if stage == "complete":
                await asyncio.wait_for(task, 10)
            async with api_client(app, token=reader) as other:
                assert (await other.post(f"/books/{book_id}/save", json={"saved": True})).status_code == 200
                assert (await other.post(f"/books/{book_id}/report", json={"reason": "other"})).status_code == 200
            assert await _seen(book_id, reader) == EVERYWHERE
        else:
            await _nobody_can(book_id, reader)
            assert await _seen(book_id, reader) == NOWHERE

        if how == "the book is removed":
            assert (await api.post(f"/books/{book_id}/remove")).json() == {"ok": True}
        else:
            assert (await api.post("/auth/delete", json={"handle": user.handle})).json() == {"ok": True}
        assert await _seen(book_id, reader) == NOWHERE
        worker.waits.clear()
        if task is not None:
            await asyncio.wait_for(task, 20)  # what it still drew brings nothing back
        assert await _row(book_id) is None and await _seen(book_id, reader) == NOWHERE
        await _nobody_can(book_id, reader)
        assert await LibraryBook.find(LibraryBook.owner_id == str(user.id)).count() == (how == "the book is removed")  # the first one
        assert await Save.find_all().count() == 0 == await BookReport.find_all().count()

    _run_in("free", tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2")


# --- the sample ---


@pytest.mark.parametrize("a_copy", [False, True])
def test_the_sample_is_there_for_a_guest_right_after_the_install(monkeypatch, tmp_path, a_copy):
    """And not before all of it is there: the feed is the last write of an install."""

    async def scenario(api):
        from app import samples
        from app.documents import User
        from app.main import app

        reader = await _a_reader()
        if a_copy:  # the site owner added the PDF once, and drew nothing
            owner = await User.find_one(User.email == OWNER)
            await _insert_book(owner, pdf_hash=sorted(samples.sample_hashes())[0], feed_at=None)
        name = {"id": "andersen", "title": "Four Tales by Hans Christian Andersen"}
        real, looked = samples.enter_feed, []

        async def look_first(book_id, edition_id, at):
            async with api_client(app) as guest:
                assert (await guest.get("/samples")).json() == [{**name, "installed": True}]  # and no ids
            assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "complete"
            looked.append(await _seen(book_id, reader))
            await real(book_id, edition_id, at)

        monkeypatch.setattr(samples, "enter_feed", look_first)
        ids = (await api.post("/samples/andersen")).json()
        assert looked == [NOWHERE]
        assert await _seen(ids["book_id"], reader) == EVERYWHERE
        async with api_client(app) as guest:
            assert (await guest.get("/samples")).json() == [{**name, "installed": True, **ids}]
            assert (await guest.get(f"/editions/{ids['edition_id']}/pages/1")).json()["svg"].startswith("<svg")

    _with_the_owner(monkeypatch, tmp_path, scenario)


def test_a_sample_from_before_the_release(monkeypatch, tmp_path):
    """Installed by the release before, which wrote no feed: it needs ``step3 --apply``, or another press on Install."""

    async def scenario(api):
        from app.documents import LibraryBook
        from app.migrate import step3

        reader = await _a_reader()
        ids = (await api.post("/samples/andersen")).json()

        async def as_it_was() -> None:
            fields = {"feed_at": "", "feed_edition_id": ""}
            await LibraryBook.get_motor_collection().update_one({"_id": ObjectId(ids["book_id"])}, {"$unset": fields})
            assert await _seen(ids["book_id"], reader) == NOWHERE
            assert "book_id" not in (await api.get("/samples")).json()[0]

        await as_it_was()
        assert (await step3(apply=True))["books_put_in_feed"] == 1
        assert await _seen(ids["book_id"], reader) == EVERYWHERE
        await as_it_was()
        assert (await api.post("/samples/andersen")).json() == ids
        assert await _seen(ids["book_id"], reader) == EVERYWHERE

    _with_the_owner(monkeypatch, tmp_path, scenario)
