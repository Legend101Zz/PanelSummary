"""Saving somebody else's manga: who may, who is told, and that no save stays of a person or a book that is gone.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import functools
import logging
from collections import Counter
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable, Optional

import pytest
from bson import ObjectId
from motor.motor_asyncio import AsyncIOMotorCollection

from helpers import api_client, make_user, run_scenario, sign_in
from test_feed import NOW, _ask, _Commands, _edition, _maker, _manga
from test_kept_books import _processed_book
from test_ownership import _insert_book
from test_preflight import needs_mongo

OWNER = "owner@example.test"
SIGN_IN = {"detail": "Sign in first."}
NOT_FOUND = {"detail": "Book not found"}
MINE_ALREADY = {"detail": "This manga is already on your shelf."}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_saves", OWNER_EMAIL=OWNER)


async def _as(person):
    from app.main import app

    return api_client(app, token=await sign_in(person) if person is not None else None)


async def _press(api, book, saved: bool = True):
    return await api.post(f"/books/{getattr(book, 'id', book)}/save", json={"saved": saved})


async def _save(api, *books) -> None:
    for book in books:
        answer = await _press(api, book)
        assert (answer.status_code, answer.json()) == (200, {"saved": True}), answer.text


async def _shelf(api) -> list[str]:
    """The titles under "Saved", in their order."""
    answer = await api.get("/books", params={"scope": "saved"})
    assert answer.status_code == 200, answer.text
    assert all(view["saved"] is True and view["mine"] is False for view in answer.json())
    return [view["title"] for view in answer.json()]


async def _rows(**where) -> list[dict]:
    from app.documents import Save

    return await Save.get_motor_collection().find(where).to_list(None)


async def _set(book, **fields) -> None:
    from app.documents import LibraryBook

    await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": fields})


# --- one row ---


@needs_mongo
def test_a_save_is_one_row(monkeypatch, tmp_path):
    async def scenario():
        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        async with await _as(reader) as api:
            await _save(api, book)
            (row,) = await _rows()
            assert sorted(row) == ["_id", "book_id", "created_at", "user_id"]
            assert (row["user_id"], row["book_id"]) == (str(reader.id), str(book.id))
            await _save(api, book)
            assert await _rows() == [row]  # a second press changes nothing
            for _ in range(2):  # and taking away what is not there is fine
                answer = await _press(api, book, False)
                assert (answer.status_code, answer.json()) == (200, {"saved": False})
                assert await _rows() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_ten_at_once(monkeypatch, tmp_path):
    async def scenario():
        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        async with await _as(reader) as api:
            for saved, rows in ((True, 1), (True, 1), (False, 0), (True, 1)):
                answers = await asyncio.gather(*(_press(api, book, saved) for _ in range(10)))
                assert [(a.status_code, a.json()) for a in answers] == [(200, {"saved": saved})] * 10
                assert len(await _rows()) == rows == len(await _shelf(api))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_body(monkeypatch, tmp_path):
    async def scenario():
        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        async with await _as(reader) as api:
            for body in ({}, {"saved": None}, {"saved": "perhaps"}, {"saved": True, "user_id": "x"}, []):
                assert (await api.post(f"/books/{book.id}/save", json=body)).status_code == 422, body
        assert await _rows() == []

    _run(monkeypatch, tmp_path, scenario)


# --- who may save what ---


async def _library() -> tuple[dict, dict]:
    """The people, and one book of each kind."""
    maker = await _maker("writer")
    people = {"guest": None, "member": await _maker("reader"), "maker": maker, "site owner": await make_user("owner")}
    books = {
        "public": await _manga(maker, title="public"),
        "never drawn": await _insert_book(maker, title="never drawn", feed_at=None),
        "private": await _manga(maker, visibility="private", title="private"),
        "hidden": await _manga(maker, hidden_at=NOW, title="hidden"),
        "private and hidden": await _manga(maker, visibility="private", hidden_at=NOW, title="private and hidden"),
        "no owner": await _manga(None, title="no owner"),
        "owner gone": await _manga(str(ObjectId()), title="owner gone"),
        "nobody's id": "f" * 24,
        "no id": "nothing",
    }
    return people, books


@needs_mongo
def test_who_may_save_what(monkeypatch, tmp_path):
    async def scenario():
        people, books = await _library()
        for_all = {"public"}
        ones_own = {"maker": {*for_all, "never drawn", "private", "hidden", "private and hidden"}, "site owner": {"no owner"}}
        for who, person in people.items():
            async with await _as(person) as api:
                for kind, book in books.items():
                    if who == "guest":
                        want = (401, SIGN_IN)
                    elif kind in ones_own.get(who, ()):
                        want = (409, MINE_ALREADY)
                    elif kind in for_all:
                        want = (200, {"saved": True})
                    else:
                        want = (404, NOT_FOUND)
                    answer = await _press(api, book)
                    assert (answer.status_code, answer.json()) == want, (who, kind)
        saved = {(row["user_id"], row["book_id"]) for row in await _rows()}
        assert saved == {(str(people[who].id), str(books[kind].id)) for who in ("member", "site owner") for kind in for_all}

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_taking_a_save_away_says_nothing_of_the_book(monkeypatch, tmp_path):
    """One answer for every book, and for an id that nobody has. A guest gets the other one, also for every book."""

    async def scenario():
        people, books = await _library()
        for who, person in people.items():
            async with await _as(person) as api:
                answers = [await _press(api, book, False) for book in books.values()]
            told = {(answer.status_code, answer.text, str(sorted(answer.headers.items()))) for answer in answers}
            assert len(told) == 1, who
            want = (401, SIGN_IN) if who == "guest" else (200, {"saved": False})
            assert (answers[0].status_code, answers[0].json()) == want

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("now", [{"visibility": "private"}, {"hidden_at": NOW}, {"owner_id": None}, {"feed_at": None}])
def test_ones_own_save_can_always_be_taken_away(monkeypatch, tmp_path, now):
    async def scenario():
        reader, other = await _maker("reader"), await _maker("other")
        book = await _manga(await _maker("writer"))
        async with await _as(reader) as api, await _as(other) as others:
            await _save(api, book)
            await _save(others, book)
            await _set(book, **now)
            assert (await _press(api, book)).status_code == 404  # it is no new save, and says no more than that
            assert len(await _rows()) == 2
            assert (await _press(api, book, False)).json() == {"saved": False}
        assert [row["user_id"] for row in await _rows()] == [str(other.id)]  # nobody else's

    _run(monkeypatch, tmp_path, scenario)


# --- the list ---


@needs_mongo
def test_the_saved_shelf(monkeypatch, tmp_path):
    async def scenario():
        reader, other, writer = await _maker("reader"), await _maker("other"), await _maker("writer")
        a, b, c = [await _manga(writer, n, title=title) for n, title in enumerate("abc")]
        await _manga(reader, title="own")
        async with await _as(None) as guest:
            answer = await guest.get("/books", params={"scope": "saved"})
            assert (answer.status_code, answer.json()) == (401, SIGN_IN)
        async with await _as(reader) as api, await _as(other) as others:
            assert await _shelf(api) == []
            await _save(api, b, c, a)
            await _save(others, c)
            assert await _shelf(api) == ["a", "c", "b"]  # the last one saved is first
            assert await _shelf(others) == ["c"]
            await _save(api, b)  # it is there already, and stays in its place
            assert await _shelf(api) == ["a", "c", "b"]
            await _press(api, b, False)
            await _save(api, b)
            assert await _shelf(api) == ["b", "a", "c"]
            # the other lists are as they were
            mine = (await api.get("/books")).json()
            assert [(view["title"], view["saved"]) for view in mine] == [("own", False)]
            public = {view["title"]: view["saved"] for view in (await api.get("/books", params={"scope": "public"})).json()}
            assert public == {"a": True, "b": True, "c": True, "own": False}
            (_, view, _) = (await api.get("/books", params={"scope": "saved"})).json()
            assert (view["id"], view["owner_handle"], view["latest_edition"]["id"]) == (str(a.id), "writer", a.feed_edition_id)

    _run(monkeypatch, tmp_path, scenario)


async def _next_part(book, status: str) -> str:
    """A newer edition with nothing to read yet: its page 1 is not accepted."""
    from app.documents import Edition

    edition_id = await _edition(book, status, {1: "pending"} if status == "drawing" else {})
    await Edition.get_motor_collection().update_one(
        {"_id": ObjectId(edition_id)}, {"$set": {"page_total": 9, "created_at": datetime.now(timezone.utc) + timedelta(minutes=1)}}
    )
    return edition_id


async def _on_the_list(api, scope: str) -> dict[str, dict]:
    """The edition that each title stands there with."""
    answer = await api.get("/books", params={"scope": scope})
    assert answer.status_code == 200, answer.text
    return {view["title"]: view["latest_edition"] for view in answer.json()}


@needs_mongo
@pytest.mark.parametrize("status", ["queued", "drawing", "failed"])
def test_a_manga_of_others_stands_there_with_what_is_drawn_while_the_next_part_is_made(monkeypatch, tmp_path, status):
    """As in the feed. Its maker, and nobody else, has the next part on the shelf."""

    async def scenario():
        from app.documents import Edition

        people, _ = await _library()
        book = await _manga(people["maker"], title="two parts")
        await Edition.get_motor_collection().update_one(
            {"_id": ObjectId(book.feed_edition_id)}, {"$set": {"page_total": 6, "pages_accepted": 6}}
        )
        async with await _as(people["member"]) as api:
            await _save(api, book)
        newer = await _next_part(book, status)
        for who, scope in ((None, "public"), ("member", "public"), ("member", "saved"), ("site owner", "public")):
            async with await _as(people.get(who)) as api:
                shown = (await _on_the_list(api, scope))["two parts"]
            told = {key: shown[key] for key in ("id", "status", "page_total", "pages_accepted")}
            assert told == {"id": book.feed_edition_id, "status": "complete", "page_total": 6, "pages_accepted": 6}, (who, scope)
        async with await _as(people["maker"]) as api:
            for scope in ("mine", "public"):
                shown = (await _on_the_list(api, scope))["two parts"]
                assert (shown["id"], shown["status"], shown["page_total"]) == (newer, status, 9), scope

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_manga_whose_drawn_edition_is_gone_or_another_books_stands_there_with_its_newest(monkeypatch, tmp_path):
    async def scenario():
        reader, writer = await _maker("reader"), await _maker("writer")
        other = await _manga(writer, title="other")
        books = {"gone": str(ObjectId()), "of another book": other.feed_edition_id, "no id": "x"}
        async with await _as(reader) as api:
            await _save(api, other)
            for title, edition_id in books.items():
                books[title] = await _manga(writer, title=title)
                await _save(api, books[title])
                newest = books[title].feed_edition_id
                await _set(books[title], feed_edition_id=edition_id)
                shown = await _on_the_list(api, "saved")
                assert (shown[title]["id"], shown["other"]["id"]) == (newest, other.feed_edition_id), title

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_a_list_of_others_manga_costs(monkeypatch, tmp_path):
    """One question for the editions of all of them."""
    commands = _Commands(monkeypatch)

    async def scenario():
        reader, writer = await _maker("reader"), await _maker("writer")
        async with await _as(reader) as api, await _as(None) as guest:
            for count in range(1, 6):
                await _save(api, await _manga(writer, -count, title=f"{count}"))
                for asks, scope in ((api, "saved"), (guest, "public")):
                    shown, sent = await commands.of(_on_the_list(asks, scope))
                    assert len(shown) == count
                    assert [command["find"] for command in sent if "find" in command].count("editions") == 1, (scope, count)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("who", ["member", "site owner"])
def test_a_saved_book_that_is_closed_leaves_the_shelf_without_a_word(monkeypatch, tmp_path, who):
    """The answer is what it would be had the book never been saved. The site owner, who can read such a book, does not
    find it here either."""

    async def scenario():
        people, _ = await _library()
        maker = people["maker"]
        stays, goes = await _manga(maker, title="stays"), await _manga(maker, title="goes")
        async with await _as(people[who]) as api:
            await _save(api, stays)
            without = await api.get("/books", params={"scope": "saved"})
            await _save(api, goes)
            assert await _shelf(api) == ["goes", "stays"]
            private, hidden = {"visibility": "private"}, {"hidden_at": NOW}
            closed = (private, hidden, {**private, **hidden}, {"owner_id": None}, {"owner_id": str(ObjectId())}, {"feed_at": None})
            for fields in closed:
                await _set(goes, **fields)
                now = await api.get("/books", params={"scope": "saved"})
                assert (now.text, now.headers) == (without.text, without.headers), fields
                await _set(goes, visibility="public", hidden_at=None, owner_id=str(maker.id), feed_at=goes.feed_at)
                assert await _shelf(api) == ["goes", "stays"], fields  # it comes back, in its place
        async with await _as(maker) as api:
            assert (await api.post(f"/books/{goes.id}/remove")).json() == {"ok": True}
        async with await _as(people[who]) as api:
            assert await _shelf(api) == ["stays"]
        assert [row["book_id"] for row in await _rows()] == [str(stays.id)]

    _run(monkeypatch, tmp_path, scenario)


# --- "saved" is about the person who asks ---


@needs_mongo
def test_saved_is_about_the_person_who_asks(monkeypatch, tmp_path):
    async def scenario():
        people = {"guest": None, "site owner": await make_user("owner")}
        people |= {who: await _maker(who) for who in ("reader", "other", "maker")}
        book = await _manga(people["maker"], title="a book")
        async with await _as(people["reader"]) as api:
            await _save(api, book)
        for who, person in people.items():
            async with await _as(person) as api:
                views = [
                    (await api.get(f"/books/{book.id}")).json(),
                    *(await api.get("/books", params={"scope": "public"})).json(),
                    *(await _ask(api))["items"],
                    *(await _ask(api, start=str(book.id)))["items"],
                ]
            assert [view["saved"] for view in views] == [who == "reader"] * 4, who

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_site_owner_is_told_of_a_save_that_the_shelf_does_not_show(monkeypatch, tmp_path):
    """The one person who can open a book that was closed after they saved it: told that it is saved, they can take it off."""

    async def scenario():
        site_owner, book = await make_user("owner"), await _manga(await _maker("writer"))
        async with await _as(site_owner) as api:
            await _save(api, book)
            closed = await api.post(f"/books/{book.id}/visibility", json={"visibility": "private"})
            assert (closed.json()["saved"], await _shelf(api)) == (True, [])
            assert (await api.get(f"/books/{book.id}")).json()["saved"] is True
            assert (await _press(api, book, False)).json() == {"saved": False}
            assert (await api.get(f"/books/{book.id}")).json()["saved"] is False
            assert (await _press(api, book)).json() == NOT_FOUND

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_a_feed_answer_costs(monkeypatch, tmp_path):
    """One command more for the whole answer, however many manga it has, and none for a guest."""
    commands = _Commands(monkeypatch)

    async def scenario():
        reader = await _maker("reader")
        makers = [await _maker(f"maker{n}") for n in range(8)]
        async with await _as(reader) as api, await _as(None) as guest:
            for count in range(1, 21):
                book = await _manga(makers[count % 8], -count)
                if count % 2:
                    await _save(api, book)
                if count in (2, 8, 9, 20):
                    of_guest = (await commands.of(_ask(guest)))[1]
                    answer, of_reader = await commands.of(_ask(api))
                    assert sum(item["saved"] for item in answer["items"]) == min(count, 8) // 2
                    assert [next(iter(command)) for command in of_guest] == ["find", "find", "find", "aggregate"]
                    # who asks is two commands; the saves are the last one
                    assert [next(iter(command)) for command in of_reader] == ["find"] * 5 + ["aggregate", "find"]
                    assert [command["find"] for command in of_reader if "find" in command][-1] == "saves"

    _run(monkeypatch, tmp_path, scenario)


# --- nobody counts them ---


@needs_mongo
def test_nobody_is_told_how_many_saved_a_manga(monkeypatch, tmp_path, caplog):
    """Everything that the maker, the site owner, another member and a guest can ask is the same before and after."""

    async def scenario():
        from app.main import app

        site_owner, other, maker = await make_user("owner"), await _maker("other"), await _maker("writer")
        book = await _manga(maker, title="a book")
        paths = ["/books", "/books?scope=public", "/feed", "/status", "/auth/me", f"/books/{book.id}", f"/books/{book.id}/editions"]

        async def everything() -> list[str]:
            told = []
            for person in (site_owner, other, maker, None):
                async with await _as(person) as api:
                    for path in paths:
                        answer = await api.get(path)
                        assert answer.status_code == 200, path
                        told.append(answer.text)
            return told

        before = await everything()
        caplog.set_level(logging.DEBUG, logger="app")
        readers = [await _maker(f"reader{n}") for n in range(3)]
        for reader in readers:
            async with await _as(reader) as api:
                await _save(api, book)
        assert len(await _rows()) == 3 and await everything() == before
        async with api_client(app, token=await sign_in(readers[0])) as api:
            await _press(api, book, False)
            assert (await api.post("/auth/delete", json={"handle": "reader0"})).json() == {"ok": True}
        async with await _as(maker) as api:
            assert (await api.post(f"/books/{book.id}/remove")).json() == {"ok": True}
        lines = [record.getMessage() for record in caplog.records if record.name.startswith("app")]
        assert lines and not [line for line in lines if "save" in line.lower() or str(book.id) in line]

    _run(monkeypatch, tmp_path, scenario)


# --- what a deletion takes with it ---


@needs_mongo
def test_an_account_takes_its_saves_and_the_saves_of_its_books(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import KeptBook, LibraryBook, User

        leaver, reader, writer = await _maker("leaver"), await _maker("reader"), await _maker("writer")
        kept = (await _processed_book(leaver, title="kept"))[0]
        deleted = await _insert_book(leaver, title="deleted", with_pdf=True)
        theirs = await _manga(writer, title="theirs")
        async with await _as(reader) as api:
            await _save(api, kept, deleted, theirs)
        async with await _as(writer) as api:
            await _save(api, kept, deleted)
        async with await _as(leaver) as api:
            await _save(api, theirs)
            assert len(await _rows()) == 6
            assert (await api.post("/auth/delete", json={"handle": "leaver"})).json() == {"ok": True}
        assert await User.get(leaver.id) is None and await LibraryBook.find_all().count() == 1
        assert await KeptBook.get(kept.id) is not None
        (left,) = await _rows()
        assert (left["user_id"], left["book_id"]) == (str(reader.id), str(theirs.id))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("read", [True, False])
def test_a_removed_book_takes_its_saves(monkeypatch, tmp_path, read):
    async def scenario():
        from app.documents import KeptBook

        writer, reader = await _maker("writer"), await _maker("reader")
        book = (await _processed_book(writer))[0] if read else await _insert_book(writer, with_pdf=True)
        other = await _manga(writer, title="the other")
        async with await _as(reader) as api:
            await _save(api, book, other)
            async with await _as(writer) as maker:
                assert (await maker.post(f"/books/{book.id}/remove")).json() == {"ok": True}
            assert await KeptBook.find_all().count() == int(read)
            assert [row["book_id"] for row in await _rows()] == [str(other.id)]
            assert await _shelf(api) == ["the other"]
            assert (await _press(api, book)).json() == NOT_FOUND

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_saves_that_meet_a_deletion(monkeypatch, tmp_path):
    """Really at the same time, with nobody cut off: nothing at all is left."""

    async def scenario():
        from app.documents import LibraryBook, User

        for n in range(6):
            writer = await _maker(f"writer{n}")
            readers = [await _maker(f"reader{n}{m}") for m in range(4)]
            books = [(await _processed_book(writer))[0], await _insert_book(writer, with_pdf=True), await _manga(writer)]
            clients = [await _as(reader) for reader in readers]
            leaves = await _as(readers[0])
            removes = await _as(writer)
            presses = [_press(api, book) for api in clients for book in books]
            ends = [leaves.post("/auth/delete", json={"handle": readers[0].handle})]
            if n % 2:
                ends += [removes.post(f"/books/{book.id}/remove") for book in books]
            else:
                ends += [removes.post("/auth/delete", json={"handle": writer.handle})]
            answers = await asyncio.gather(*presses[:4], *ends, *presses[4:])
            assert {answer.status_code for answer in answers} <= {200, 401, 404}
            assert await LibraryBook.find_all().count() == 0 and await User.get(readers[0].id) is None
            assert await _rows() == []
            for api in (*clients, leaves, removes):
                await api.aclose()

    _run(monkeypatch, tmp_path, scenario)


# --- every order of events ---

_WHO: ContextVar[Optional[str]] = ContextVar("who", default=None)


class _InOrder:
    """Runs pieces of work that go on at the same time in an order that it is told: one letter, one command to the
    database by the work of that name. When the order ends, each of them stays where it is, as in a process that was
    killed there. Only the commands that matter wait for their turn: ``commands``, or those that matter to a save."""

    OF_A_SAVE = {
        f"{rows}.{command}"
        for rows in ("saves", "users", "library_books")
        for command in ("update_one", "delete_one", "delete_many", "find_one", "find_one_and_update", "find_one_and_delete")
    }

    def __init__(self, monkeypatch, commands: set[str] = OF_A_SAVE):
        self._asks: dict[str, asyncio.Queue] = {}
        self._commands = commands
        for name in {one.split(".")[1] for one in commands}:
            monkeypatch.setattr(AsyncIOMotorCollection, name, self._in_turn(name, getattr(AsyncIOMotorCollection, name)))

    def _in_turn(self, name: str, command):
        async def waits(collection, *args, **kwargs):
            who = _WHO.get()
            if who is not None and f"{collection.name}.{name}" in self._commands:
                turn = asyncio.get_running_loop().create_future()
                self._asks[who].put_nowait(turn)
                await turn
            return await command(collection, *args, **kwargs)

        return waits

    async def run(self, order: str, works: dict[str, Callable[[], Awaitable]], look: Callable[[dict], Awaitable]):
        """What ``look`` returns: it is given the works as they are at the end of the order."""
        tasks: dict[str, asyncio.Task] = {}
        turns: dict[str, asyncio.Future] = {}

        async def named(who: str):
            _WHO.set(who)
            return await works[who]()

        async def until_it_waits(who: str) -> None:
            asks = asyncio.ensure_future(self._asks[who].get())
            await asyncio.wait({tasks[who], asks}, return_when=asyncio.FIRST_COMPLETED)
            if asks.done():
                turns[who] = asks.result()
            else:
                asks.cancel()

        try:
            for who in works:
                self._asks[who] = asyncio.Queue()
                tasks[who] = asyncio.create_task(named(who))
                await until_it_waits(who)
            for who in order:
                turns.pop(who).set_result(None)
                await until_it_waits(who)
            return await look(tasks)
        finally:
            for task in tasks.values():
                task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)


@needs_mongo
@pytest.mark.parametrize("what", ["a book is deleted", "a book is kept", "the person goes"])
def test_a_save_and_a_deletion_in_every_order(monkeypatch, tmp_path, what):
    """Each cut off after each of its commands, too. A save that is left always has its person and its book; what a save
    that was cut off has left is no save, and goes by itself; and a deletion that is repeated leaves none."""

    async def scenario():
        from app import deletion, saves
        from app.documents import Edition, EditionArtifact, LibraryBook, Save, User, utcnow
        from app.writes import RowGone

        # The second try of a press whose row went is a press like the first, and doubles the orders again and again.
        monkeypatch.setattr(saves, "_TRIES", 1)
        writer, in_order, seen = await _maker("writer"), _InOrder(monkeypatch), Counter()
        another = str((await _insert_book(writer)).id)
        orders = [""]
        for n, order in enumerate(orders):  # it grows
            reader, book = await _maker(f"reader{n}"), await _insert_book(writer)
            if what == "a book is kept":
                edition = Edition(book_id=str(book.id), status="complete")
                await edition.insert()
                notes = {"schema_id": "s", "content": {}, "content_hash": "h", "receipt": {}}
                await EditionArtifact(edition_id=str(edition.id), kind="plan", **notes).insert()

            # for neither of the two it is the first save
            await saves.set_saved(str(reader.id), another, True)
            await saves.set_saved(str(writer.id), str(book.id), True)
            await Save.get_motor_collection().delete_many({})

            async def goes():
                if what == "the person goes":
                    return await deletion.delete_account(reader)
                return await deletion.let_go(book)

            async def look(tasks) -> list[str]:
                there = [await LibraryBook.get(book.id) is not None, await User.get(reader.id) is not None]
                rows = await _rows()
                sure = [row for row in rows if "expires_at" not in row]
                assert all(there) or not sure, order
                soon = utcnow() + timedelta(minutes=10)
                assert all(utcnow() < row["expires_at"] < soon for row in rows if row not in sure), order
                save, end = tasks["s"], tasks["d"]
                if end.done():
                    assert end.exception() is None and not all(there), order
                if save.done():
                    assert save.exception() is None or isinstance(save.exception(), RowGone), order
                    seen["refused"] += save.exception() is not None
                    seen["saved"] += save.exception() is None
                    assert "d" in order or len(sure) == 1, order
                    assert not end.done() or not rows, order  # with nobody cut off, nothing waits to go by itself either
                seen["began again"] += order.count("d") > (3 if what == "the person goes" else 4)
                if all(there):
                    seen["repeated"] += 1
                    await goes()
                    assert all("expires_at" in row for row in await _rows()), order
                return [who for who, task in tasks.items() if not task.done()]

            left = await in_order.run(order, {"s": lambda: saves.set_saved(str(reader.id), str(book.id), True), "d": goes}, look)
            orders += [order + who for who in left]
            await Save.get_motor_collection().delete_many({})
        assert len(orders) > 100 and min(seen[one] for one in ("refused", "saved", "began again", "repeated")) > 0, seen

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_press_is_sure_only_of_the_row_that_it_saw(monkeypatch, tmp_path):
    """Two presses of one person. The deletion takes the row of "a" away, "b" makes a new one, and "b" is cut off: "a"
    looked for the person before the deletion and must not vouch for that new row. It begins again, and finds nobody."""

    async def scenario():
        from app import deletion, saves
        from app.documents import User
        from app.writes import RowGone

        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        press = functools.partial(saves.set_saved, str(reader.id), str(book.id), True)

        async def look(tasks):
            assert tasks["d"].done() and await User.get(reader.id) is None
            assert isinstance(tasks["a"].exception(), RowGone) and await _rows() == []

        works = {"a": press, "b": press, "d": lambda: deletion.delete_account(reader)}
        await _InOrder(monkeypatch).run("daaddddabad" + "aaa", works, look)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("times, want", [(1, (200, {"saved": True})), (100, (404, NOT_FOUND))])
def test_a_press_whose_row_goes_before_it_is_sure(monkeypatch, tmp_path, times, want):
    """The row of an earlier press, which was cut off, comes to its end between the marks and the last write. Saved is only
    said when it is; and a press whose row is taken away each time gives up."""

    async def scenario():
        from app import saves
        from app.documents import LibraryBook, Save

        reader, book, gone = await _maker("reader"), await _manga(await _maker("writer")), []
        real = saves.mark

        async def then_its_row_ends(model, object_id):
            await real(model, object_id)
            if model is LibraryBook and len(gone) < times:
                gone.append((await Save.get_motor_collection().delete_many({})).deleted_count)

        monkeypatch.setattr(saves, "mark", then_its_row_ends)
        async with await _as(reader) as api:
            answer = await _press(api, book)
            assert (answer.status_code, answer.json()) == want
            assert set(gone) == {1} and len(gone) <= 5
            assert [sorted(row) for row in await _rows()] == [["_id", "book_id", "created_at", "user_id"]] * (times == 1)
            assert len(await _shelf(api)) == (times == 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_save_of_a_book_that_goes_at_that_moment(monkeypatch, tmp_path):
    """After the request has read it. The answer is that to an id that nobody has."""

    async def scenario():
        from app import access

        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        real = access.book_for_read

        async def then_removed(book_id, user):
            found = await real(book_id, user)
            await found.delete()
            return found

        async with await _as(reader) as api:
            nobodys = await _press(api, "f" * 24)
            monkeypatch.setattr(access, "book_for_read", then_removed)
            answer = await _press(api, book)
        assert (answer.status_code, answer.content, answer.headers) == (404, nobodys.content, nobodys.headers)
        assert answer.json() == NOT_FOUND and await _rows() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_save_that_was_cut_off_is_no_save(monkeypatch, tmp_path):
    """Its row is not shown, the database takes it away when its time is over, and a second press makes it a save."""

    async def scenario():
        from app import saves
        from app.documents import Save

        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        in_order = _InOrder(monkeypatch)

        async def look(_tasks):
            async with await _as(reader) as api:
                (row,) = await _rows()
                assert row["expires_at"] > datetime.now(timezone.utc)
                assert await _shelf(api) == [] and (await api.get(f"/books/{book.id}")).json()["saved"] is False
                await _save(api, book)
                assert await _rows() == [{key: value for key, value in row.items() if key != "expires_at"}]
                assert len(await _shelf(api)) == 1

        await in_order.run("s", {"s": lambda: saves.set_saved(str(reader.id), str(book.id), True)}, look)
        indexes = {tuple(index["key"]): index for index in (await Save.get_motor_collection().index_information()).values()}
        assert indexes[(("expires_at", 1),)]["expireAfterSeconds"] == 0
        assert indexes[(("user_id", 1), ("book_id", 1))]["unique"] is True and (("book_id", 1),) in indexes

    _run(monkeypatch, tmp_path, scenario)
