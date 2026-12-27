"""``GET /feed``: which manga it shows, in which order, and what it says of them.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); the tests that ask the API are skipped if none is reachable.
"""

from __future__ import annotations

import base64
import functools
import itertools
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId
from pymongo import monitoring

from helpers import api_client, make_user, run_scenario, sign_in
from test_ownership import _insert_book
from test_preflight import needs_mongo

OWNER = "owner@example.test"
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
BAD_CURSOR = {"detail": "This place in the feed is not valid."}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_feed", OWNER_EMAIL=OWNER)


async def _maker(handle: str):
    return await make_user("member", name=f"Sample {handle}", email=f"{handle}@example.test", handle=handle)


async def _edition(book, status: str = "complete", pages: dict[int, str] | None = None) -> str:
    from app.documents import Edition, EditionPage

    edition = Edition(book_id=str(book.id), status=status)
    await edition.insert()
    edition_id = str(edition.id)
    states = {1: "accepted"} if pages is None else pages
    rows = [EditionPage(edition_id=edition_id, page_number=n, section_id="s1", status=state) for n, state in states.items()]
    if rows:
        await EditionPage.insert_many(rows)
    return edition_id


async def _manga(owner, minutes: float = 0, *, at=None, status="complete", pages=None, edition_id=None, **book):
    """A book that is in the feed since so many minutes after NOW. ``owner``: a person, None, or the text of an id that
    nobody has. ``edition_id``: in place of one of its own."""
    from app.documents import LibraryBook

    row = await _insert_book(None if isinstance(owner, str) else owner, feed_at=at or NOW + timedelta(minutes=minutes), **book)
    row.feed_edition_id = edition_id or await _edition(row, status, pages)
    row.owner_id = owner if isinstance(owner, str) else row.owner_id
    fields = {"feed_edition_id": row.feed_edition_id, "owner_id": row.owner_id}
    await LibraryBook.get_motor_collection().update_one({"_id": row.id}, {"$set": fields})
    return row


async def _ask(api, **params) -> dict:
    answer = await api.get("/feed", params=params)
    assert answer.status_code == 200, answer.text
    return answer.json()


async def _walk(api, **params) -> list[dict]:
    """Every answer from here to the end of the feed."""
    answers = [await _ask(api, **params)]
    while answers[-1]["next_cursor"] is not None:
        assert len(answers) < 40, "the feed does not end"
        answers.append(await _ask(api, cursor=answers[-1]["next_cursor"]))
    return answers


def _ids(*answers: dict) -> list[str]:
    return [item["book_id"] for answer in answers for item in answer["items"]]


def _named_by_the_cursors(*answers: dict) -> set[str]:
    from app.feed import read_cursor

    return {str(read_cursor(answer["next_cursor"])[1]) for answer in answers if answer["next_cursor"]}


class _Commands(monitoring.CommandListener):
    """Every command that the app sends to the database."""

    def __init__(self, monkeypatch):
        from app import db

        self.sent: list[dict] = []
        monkeypatch.setattr(db, "AsyncIOMotorClient", functools.partial(db.AsyncIOMotorClient, event_listeners=[self]))

    def started(self, event):
        self.sent.append(event.command)

    def succeeded(self, event):
        pass

    def failed(self, event):
        pass

    async def of(self, asked) -> tuple[dict, list[dict]]:
        """What this returned, and the commands that it took."""
        self.sent.clear()
        answer = await asked
        return answer, list(self.sent)


# --- the cursor ---


def test_a_cursor_keeps_the_moment_and_the_id():
    from app.feed import read_cursor, write_cursor

    for n in range(2000):
        at, book_id = NOW + timedelta(milliseconds=n * 7, microseconds=n % 3), ObjectId()
        assert read_cursor(write_cursor(at, book_id)) == (at, book_id)
    text = write_cursor(NOW, ObjectId("f" * 24))
    assert set(text) <= set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
    assert write_cursor(NOW.replace(tzinfo=None), ObjectId("f" * 24)) == text  # as some drivers hand it back


def _not_cursors() -> list[str]:
    from app.feed import write_cursor

    good = write_cursor(NOW, ObjectId("a" * 24))
    beyond = base64.urlsafe_b64encode(b"\x7f" + b"\xff" * 19).decode().rstrip("=")  # a time after the year 9999
    before = base64.urlsafe_b64encode(b"\x80" + b"\x00" * 19).decode().rstrip("=")
    last = good[:-1] + chr(ord(good[-1]) + 1)  # the same bytes in other letters
    return ["", "x", "null", good[:-1], good + "A", good + "=", f" {good}", f"{good[:5]}!{good[5:]}", last, beyond, before, "é" * 27, "a" * 24, "A" * 5000]


def test_nothing_else_is_a_cursor():
    from app.feed import read_cursor

    for text in _not_cursors():
        with pytest.raises(ValueError):
            pytest.fail(f"read as a cursor: {text!r} {read_cursor(text)}")


@needs_mongo
def test_a_bad_cursor(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        book = await _manga(await _maker("writer"))
        async with api_client(app) as api:
            for text in _not_cursors():
                for more in ({}, {"start": str(book.id)}):
                    answer = await api.get("/feed", params={"cursor": text, **more})
                    assert (answer.status_code, answer.json()) == (422, BAD_CURSOR), text

    _run(monkeypatch, tmp_path, scenario)


# --- the order ---


@needs_mongo
def test_a_guest_sees_every_public_manga_once(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        makers = [await _maker(name) for name in ("one", "two", "three")]
        minutes = [n * 37 % 20 for n in range(20)]  # not in the order in which they were added
        books = {minute: await _manga(makers[minute % 7 % 3], minute, title=f"Book {minute}") for minute in minutes}
        newest_first = [str(books[minute].id) for minute in range(19, -1, -1)]
        async with api_client(app) as api:
            answers = await _walk(api)
        assert [len(answer["items"]) for answer in answers] == [8, 8, 4]
        for n, answer in enumerate(answers):
            part = newest_first[n * 8 : n * 8 + 8]
            assert sorted(_ids(answer), key=newest_first.index) == part
            by_maker = {maker.handle: [i["book_id"] for i in answer["items"] if i["owner_handle"] == maker.handle] for maker in makers}
            assert all(ids == sorted(ids, key=newest_first.index) for ids in by_maker.values())
            assert answer["has_newer"] is False

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("count", [0, 1, 8, 9, 16])
def test_the_feed_ends_where_it_ends(monkeypatch, tmp_path, count):
    """No empty answer at the end, also when the last one is full."""

    async def scenario():
        from app.main import app

        maker = await _maker("writer")
        books = [await _manga(maker, -n) for n in range(count)]
        async with api_client(app) as api:
            answers = await _walk(api)
        assert _ids(*answers) == [str(book.id) for book in books]
        assert [len(answer["items"]) for answer in answers] == ({0: [0], 1: [1], 8: [8], 9: [8, 1], 16: [8, 8]}[count])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_new_manga_while_scrolling(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        one, two = await _maker("one"), await _maker("two")
        books = [await _manga(one, -n) for n in range(12)]
        async with api_client(app) as api:
            first = await _ask(api)
            for minutes in (1, 2):
                await _manga(two, minutes)
            second = await _ask(api, cursor=first["next_cursor"])
        assert _ids(first, second) == [str(book.id) for book in books]
        assert second["next_cursor"] is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("apart", ["not at all", "by a microsecond", "by a millisecond"])
def test_two_books_of_the_same_moment(monkeypatch, tmp_path, apart):
    """The database keeps milliseconds: moments that are a microsecond apart are one there."""
    step = {"not at all": timedelta(0), "by a microsecond": timedelta(microseconds=1), "by a millisecond": timedelta(milliseconds=1)}

    async def scenario():
        from app.main import app

        maker = await _maker("writer")
        books = [await _manga(maker, at=NOW + timedelta(microseconds=999_990) + n * step[apart]) for n in range(20)]
        async with api_client(app) as api:
            answers = await _walk(api)
            for n in (0, 7, 8, 19):
                assert _ids(*await _walk(api, start=str(books[n].id))) == [str(book.id) for book in reversed(books[: n + 1])]
        assert _ids(*answers) == [str(book.id) for book in reversed(books)]

    _run(monkeypatch, tmp_path, scenario)


# --- mixing ---


def _mixed(makers: str, **kwargs) -> str:
    from app.feed import mix

    out = mix(list(enumerate(makers)), lambda item: item[1], **kwargs)
    assert sorted(out) == list(enumerate(makers)), makers
    for maker in set(makers):
        assert [n for n, one in out if one == maker] == sorted(n for n, one in out if one == maker)  # newest first
    return "".join(one for _, one in out)


def _neighbours(makers: str) -> int:
    return sum(a == b for a, b in itertools.pairwise(makers))


def test_makers_are_mixed():
    assert _mixed("AAABC") == "ABACA"
    assert _mixed("AAAA") == "AAAA"
    assert _mixed("") == ""
    assert _mixed("ABCABC") == "ABCABC"  # nothing to do
    assert _mixed("ABBCA") == "ABCBA"  # the second B goes down one place, and nothing else
    assert _mixed("ABBBBB") == "ABBBBB"  # no order would do
    assert _mixed("BAA") == "ABA"  # the B has to go down although nothing of its maker is before it
    assert _mixed("ABB", before="A") == "BAB"
    assert _mixed("AAB", before="A") == "BAA"  # after an A: no order would do


def test_one_makers_manga_are_never_neighbours_when_another_order_is_possible():
    """Every order of up to six manga by three makers, next to what trying all orders finds."""

    @functools.lru_cache(maxsize=None)
    def possible(counts: tuple, before: str) -> bool:
        return not sum(n for _, n in counts) or any(
            n and maker != before and possible(tuple((m, k - (m == maker)) for m, k in counts), maker) for maker, n in counts
        )

    for length in range(1, 7):
        for makers in map("".join, itertools.product("ABC", repeat=length)):
            for before in ("", "A"):
                mixed = _mixed(makers, before=before or None)
                if possible(tuple(sorted(Counter(makers).items())), before):
                    assert _neighbours(before + mixed) == 0, (before, makers, mixed)


@needs_mongo
def test_an_answer_is_mixed_and_the_place_is_not(monkeypatch, tmp_path):
    async def scenario():
        from app.feed import write_cursor
        from app.main import app

        makers = {name: await _maker(name) for name in ("aa", "bb")}
        books = [await _manga(makers[name], -n) for n, name in enumerate(["aa"] * 6 + ["bb"] * 6)]
        async with api_client(app) as api:
            first, second = await _walk(api)
        assert [item["owner_handle"] for item in first["items"]] == ["aa", "bb", "aa", "bb", "aa", "aa", "aa", "aa"]
        assert set(_ids(first)) == {str(book.id) for book in books[:8]}
        assert first["next_cursor"] == write_cursor(books[7].feed_at, books[7].id)  # the oldest, not the last on the screen
        assert _ids(second) == [str(book.id) for book in books[8:]]

    _run(monkeypatch, tmp_path, scenario)


# --- who sees what ---


async def _never_shown(site_owner, writer) -> dict[str, object]:
    """Books that are in nobody's feed. All but the last three have a place in it."""
    of_another = await _insert_book(writer, title="Never: another book", feed_at=None)
    another = await _edition(of_another)
    return {
        "private": await _manga(writer, 1, visibility="private", title="Never: private"),
        "the site owner's private one": await _manga(site_owner, 2, visibility="private", title="Never: owner's"),
        "hidden": await _manga(writer, 3, hidden_at=NOW, title="Never: hidden"),
        "private and hidden": await _manga(writer, 4, visibility="private", hidden_at=NOW, title="Never: both"),
        "no owner": await _manga(None, 5, title="Never: no owner"),
        "owner gone": await _manga(str(ObjectId()), 6, title="Never: owner gone"),
        "an owner that is no id": await _manga("nobody", 7, title="Never: no id"),
        "page 1 is drawn again": await _manga(writer, 8, pages={1: "pending", 2: "accepted"}, title="Never: pending"),
        "page 1 failed": await _manga(writer, 9, pages={1: "failed", 2: "accepted"}, title="Never: failed"),
        "no page 1": await _manga(writer, 10, pages={2: "accepted"}, title="Never: no page 1"),
        "the edition is gone": await _manga(writer, 11, edition_id="e" * 24, title="Never: no edition"),
        "the edition is another book's": await _manga(writer, 12, edition_id=another, title="Never: another's"),
        "the edition is no id": await _manga(writer, 13, edition_id="nothing", title="Never: no edition id"),
        "drawn, but not in the feed": of_another,
        "the PDF could not be read": await _insert_book(writer, title="Never: unreadable", feed_at=None),
        "never drawn": await _insert_book(writer, title="Never: not drawn", feed_at=None),
    }


@needs_mongo
@pytest.mark.parametrize("viewer", ["guest", "member", "maker", "site owner"])
def test_what_never_shows(monkeypatch, tmp_path, viewer):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        site_owner, member, writer = await make_user("owner"), await _maker("reader"), await _maker("writer")
        never = await _never_shown(site_owner, writer)
        await LibraryBook.get_motor_collection().update_one({"_id": never["the PDF could not be read"].id}, {"$set": {"status": "failed"}})
        editions = {book.feed_edition_id for book in never.values() if book.feed_edition_id}
        shown = [str((await _manga(writer, -n, title=f"Shown {n}")).id) for n in range(4)]
        shown += [str((await _manga(writer, 20 - n / 10, title=f"Shown {n}")).id) for n in range(6)]
        who = {"guest": None, "member": member, "maker": writer, "site owner": site_owner}[viewer]
        nowhere = [{}, {"start": "f" * 24}, {"start": "nothing"}, {"start": ""}, {"start": "A" * 24}, {"start": "a" * 24 + "\n"}, {"start": "a " * 12}]
        async with api_client(app, token=await sign_in(who) if who else None) as api:
            answers = await _walk(api)
            assert set(_ids(*answers)) == set(shown) and len(_ids(*answers)) == len(shown)
            text = str(answers)
            assert "Never" not in text and not any(str(book.id) in text for book in never.values())
            assert not any(edition in text for edition in editions)
            assert _named_by_the_cursors(*answers) <= set(shown)
            # asked for by its id, each of them is answered as an id that nobody has
            for ask in nowhere + [{"start": str(book.id)} for book in never.values()]:
                assert await _ask(api, **ask) == answers[0], ask

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_feed_asks_the_one_rule_for_a_private_book(monkeypatch, tmp_path):
    """Its query names the fields of today's rule. A rule that is stricter one day holds here too."""

    async def scenario():
        from app import access
        from app.main import app

        writer, real = await _maker("writer"), access.is_private
        closed, shown = await _manga(writer, 1, title="closed by a new rule"), await _manga(writer, 0)
        async with api_client(app) as api:
            assert _ids(await _ask(api)) == [str(closed.id), str(shown.id)]
            monkeypatch.setattr(access, "is_private", lambda book: book.title == closed.title or real(book))
            assert _ids(await _ask(api)) == _ids(await _ask(api, start=str(closed.id))) == [str(shown.id)]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nobody_learns_that_something_is_not_shown(monkeypatch, tmp_path):
    """With eight manga in the feed, books that nobody sees change no answer, wherever they stand."""

    async def scenario():
        from app.main import app

        site_owner, writer = await make_user("owner"), await _maker("writer")
        books = [await _manga(writer, 100 - n * 20) for n in range(8)]  # newer, between and older
        async with api_client(app) as api:
            asked = [{}, {"start": str(books[0].id)}, {"start": str(books[3].id)}, {"start": str(books[7].id)}]
            before = [await _walk(api, **ask) for ask in asked]
            assert [answers[0]["has_newer"] for answers in before] == [False, False, True, True]
            await _never_shown(site_owner, writer)
            for minutes in (-200, 200):
                await _manga(str(ObjectId()), minutes)
                await _manga(writer, minutes, hidden_at=NOW)
                await _manga(writer, minutes, visibility="private")
            assert [await _walk(api, **ask) for ask in asked] == before

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_leaves_the_feed_between_two_answers(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        rows, maker = LibraryBook.get_motor_collection(), await _maker("writer")
        books = [await _manga(maker, -n) for n in range(14)]
        async with api_client(app) as api:
            first = await _ask(api)
            # the one that the cursor names, and two that come next
            await books[7].delete()
            await rows.update_one({"_id": books[8].id}, {"$set": {"visibility": "private"}})
            await rows.update_one({"_id": books[10].id}, {"$set": {"hidden_at": NOW}})
            second = await _ask(api, cursor=first["next_cursor"])
        assert _ids(second) == [str(books[n].id) for n in (9, 11, 12, 13)]

    _run(monkeypatch, tmp_path, scenario)


# --- books that are passed over ---


async def _passed_over(owner_id: str | None, minutes: float, count: int, apart: int = 1) -> None:
    """So many public books, one behind the other or all of one moment, whose edition is gone."""
    from app.documents import LibraryBook

    rows = [
        LibraryBook(
            title="Never", pdf_hash=uuid.uuid4().hex, pdf_path="x", owner_id=owner_id,
            feed_at=NOW + timedelta(minutes=minutes, seconds=-n * apart), feed_edition_id="e" * 24,
        )
        for n in range(count)
    ]  # fmt: skip
    await LibraryBook.insert_many(rows)


@needs_mongo
@pytest.mark.parametrize("apart", [0, 1])
def test_books_that_are_passed_over_make_no_answer_short(monkeypatch, tmp_path, apart):
    async def scenario():
        from app.main import app

        maker = await _maker("writer")
        books = [await _manga(maker, -10 * n) for n in range(18)]
        for after, count in ((0, 1), (3, 20), (7, 1), (8, 12), (17, 5)):
            await _passed_over(str(maker.id), -10 * after - 1, count, apart)
        async with api_client(app) as api:
            answers = await _walk(api)
            again = await _walk(api, start=str(books[3].id))
        assert [len(answer["items"]) for answer in answers] == [8, 8, 2]
        assert _ids(*answers) == [str(book.id) for book in books]
        assert _ids(*again) == [str(book.id) for book in books[3:]] and len(again[0]["items"]) == 8

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("apart", [0, 1])
@pytest.mark.parametrize("of", ["a maker who is there", "an account that is gone", "nobody"])
def test_one_request_reads_so_much_and_no_more(monkeypatch, tmp_path, of, apart):
    """More of them in a row than one request reads: the walk goes on from there, comes to its end, and tells nobody
    the id of a book whose owner is gone. (The books of nobody are not read at all.)"""
    commands = _Commands(monkeypatch)

    async def scenario():
        from app.main import app

        maker = await _maker("writer")
        owner_id = {"a maker who is there": str(maker.id), "an account that is gone": str(ObjectId()), "nobody": None}[of]
        await _passed_over(owner_id, 0, 150, apart)
        last = [await _manga(maker, -10 - n) for n in range(3)]
        async with api_client(app) as api:
            answers, taken = [], []
            params: dict = {}
            while True:
                answer, sent = await commands.of(_ask(api, **params))
                answers.append(answer)
                taken.append(len(sent))
                if answer["next_cursor"] is None:
                    break
                assert len(answers) < 10
                params = {"cursor": answer["next_cursor"]}
        assert _ids(*answers) == [str(book.id) for book in last]
        assert max(taken) <= 24
        if of == "a maker who is there":
            assert len(answers) == 3
        elif of == "nobody":
            assert len(answers) == 1
        else:  # a place among books of one moment can only be told by an id: without one, the rest of that moment is passed over
            assert len(answers) == (3 if apart else 2)
            assert _named_by_the_cursors(*answers) == {"0" * 24}

    _run(monkeypatch, tmp_path, scenario)


# --- start ---


@needs_mongo
def test_start_and_has_newer(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        one, two = await _maker("one"), await _maker("two")
        books = [await _manga(two if n in (3, 9) else one, -n) for n in range(12)]
        ids = [str(book.id) for book in books]
        async with api_client(app) as api:
            top = await _ask(api, start=ids[0])
            assert top == await _ask(api) and top["has_newer"] is False

            answer = await _ask(api, start=ids[2])
            assert answer["has_newer"] is True
            assert answer["items"][0]["book_id"] == ids[2]
            assert sorted(_ids(answer), key=ids.index) == ids[2:10]
            assert _ids(answer)[1:3] == [ids[3], ids[4]]
            rest = await _walk(api, cursor=answer["next_cursor"])
            assert _ids(*rest) == ids[10:]
            assert [part["has_newer"] for part in rest] == [False]

            # it is first also where mixing alone would put another before it: one, two, one
            assert _ids(await _ask(api, start=ids[9])) == [ids[9], ids[10], ids[11]]
            last = await _ask(api, start=ids[11])
            assert (_ids(last), last["next_cursor"], last["has_newer"]) == ([ids[11]], None, True)
            # a place wins over a start
            assert await _ask(api, start=ids[0], cursor=answer["next_cursor"]) == rest[0]

    _run(monkeypatch, tmp_path, scenario)


# --- what an item says ---


@needs_mongo
def test_what_an_item_says(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        writer = await _maker("writer")
        pages = {3: "accepted", 1: "accepted", 2: "failed", 5: "pending", 4: "accepted"}
        book = await _manga(writer, title="Four Tales", author="Hans Christian Andersen", pages=pages, status="completed_with_failures")
        await _edition(book, "drawing")  # a newer one, with no page 1 in the feed yet: it is not the card's
        async with api_client(app) as api:
            assert await _ask(api) == {
                "items": [
                    {
                        "book_id": str(book.id), "edition_id": book.feed_edition_id, "title": "Four Tales",
                        "author": "Hans Christian Andersen", "owner_handle": "writer", "pages": [1, 3, 4],
                        "drawing": False, "mine": False, "saved": False,
                    }
                ],
                "next_cursor": None,
                "has_newer": False,
            }  # fmt: skip

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_drawing_is_an_edition_that_is_at_work(monkeypatch, tmp_path):
    async def scenario():
        from typing import get_args

        from app.documents import EditionStatus
        from app.main import app

        maker = await _maker("writer")
        books = {status: await _manga(maker, status=status) for status in get_args(EditionStatus)}
        async with api_client(app) as api:
            drawing = {item["book_id"] for answer in await _walk(api) for item in answer["items"] if item["drawing"]}
        assert {status for status, book in books.items() if str(book.id) in drawing} == {"queued", "understanding", "planning", "drawing"}

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_differs_from_person_to_person(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        site_owner, reader, writer = await make_user("owner"), await _maker("reader"), await _maker("writer")
        await _manga(writer, 1, title="sample reader cv", title_from_file=True)
        await _manga(reader, 0, title="A title")
        seen = {}
        for name, user in {"guest": None, "reader": reader, "writer": writer, "site owner": site_owner}.items():
            async with api_client(app, token=await sign_in(user) if user else None) as api:
                answer = await api.get("/feed")
                assert answer.headers["cache-control"] == "private, no-cache"  # as a page picture: no shared cache keeps it
                assert "cookie" in answer.headers["vary"].lower()
                seen[name] = answer.json()
        # the third: how others read the title. It is there only for who may edit the book.
        told = {
            name: [(item.pop("title"), item.pop("mine"), item.pop("title_for_others", "not told")) for item in answer["items"]]
            for name, answer in seen.items()
        }
        assert told == {
            "guest": [("Untitled book", False, "not told"), ("A title", False, "not told")],
            "reader": [("Untitled book", False, "not told"), ("A title", True, "A title")],
            "writer": [("sample reader cv", True, "Untitled book"), ("A title", False, "not told")],
            "site owner": [("sample reader cv", False, "Untitled book"), ("A title", False, "A title")],
        }
        assert all(answer == seen["guest"] for answer in seen.values())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_answer_names_nobody(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        people = [await make_user("owner", google_sub="sub-1", picture_url="https://pictures.example.test/1"), await _maker("writer")]
        for n in range(10):
            await _manga(people[n % 2], n)
        async with api_client(app, token=await sign_in(people[1])) as api:
            answers = [await api.get("/feed"), await api.get("/feed", params={"cursor": (await _ask(api))["next_cursor"]})]
        for answer in answers:
            assert len(answer.json()["items"]) in (8, 2)
            for person in people:
                assert person.handle in answer.text
                for secret in (str(person.id), person.email, person.name, "sub-1", "pictures.example.test"):
                    assert secret not in answer.text

    _run(monkeypatch, tmp_path, scenario)


# --- what it costs ---


@needs_mongo
def test_the_feed_is_a_fixed_number_of_queries(monkeypatch, tmp_path):
    commands = _Commands(monkeypatch)

    async def scenario():
        from app.main import app

        makers = [await _maker(f"maker{n}") for n in range(8)]
        async with api_client(app) as api:
            taken = {}
            for count in range(1, 21):
                await _manga(makers[count % 8], -count, pages={n: "accepted" for n in range(1, 31)})
                if count in (2, 8, 9, 20):
                    answer, sent = await commands.of(_ask(api))
                    assert len(answer["items"]) == min(count, 8) and answer["items"][0]["pages"] == list(range(1, 31))
                    taken[count] = [next(iter(command)) for command in sent]
        # the books, their owners, the editions and the page numbers: no "getMore" for 240 pages either
        assert taken == dict.fromkeys((2, 8, 9, 20), ["find", "find", "find", "aggregate"])

    _run(monkeypatch, tmp_path, scenario)


def _all(key: str, plan) -> list:
    """Every value under this key in an explained plan: its form differs from one MongoDB version to the next."""
    if isinstance(plan, list):
        return [value for one in plan for value in _all(key, one)]
    if not isinstance(plan, dict):
        return []
    return ([plan[key]] if key in plan else []) + [value for one in plan.values() for value in _all(key, one)]


async def _explain(command: dict) -> dict:
    from app.documents import LibraryBook

    asked = {key: value for key, value in command.items() if key in ("find", "filter", "sort", "limit", "aggregate", "pipeline", "cursor")}
    return await LibraryBook.get_motor_collection().database.command("explain", asked, verbosity="executionStats")


@needs_mongo
def test_the_index_gives_the_order(monkeypatch, tmp_path):
    """For the very commands that a request sends: no sort in memory, and nothing read of the books that are not shown."""
    commands = _Commands(monkeypatch)

    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        maker = await _maker("writer")
        books = [await _manga(maker, -n // 2) for n in range(30)]
        others = [{"visibility": "private"}, {"hidden_at": NOW}, {"feed_at": None, "feed_edition_id": None}, {"visibility": "private", "hidden_at": NOW}]
        rows = [
            LibraryBook(**{"title": "x", "pdf_hash": uuid.uuid4().hex, "pdf_path": "x", "owner_id": str(maker.id),
                           "feed_at": NOW - timedelta(seconds=n), "feed_edition_id": "e" * 24, **others[n % 4]})
            for n in range(1200)
        ]  # fmt: skip
        await LibraryBook.insert_many(rows)
        async with api_client(app) as api:
            first, top = await commands.of(_ask(api))
            _, further = await commands.of(_ask(api, cursor=first["next_cursor"]))
            _, started = await commands.of(_ask(api, start=str(books[12].id)))
        asked = [command for command in top + further + started if command.get("find") == "library_books"]
        assert len(asked) == 5  # one each, and for a start: that book, the newest one, and the ones after it
        for command in asked:
            plan = await _explain(command)
            used, done = plan["queryPlanner"]["winningPlan"], plan["executionStats"]
            if "_id" in command["filter"]:
                assert done["totalKeysExamined"] <= 1
                continue
            assert set(_all("indexName", used)) == {"feed_order"} and "SORT" not in _all("stage", used)
            assert done["nReturned"] == 9 and done["totalKeysExamined"] <= 20, done["totalKeysExamined"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_no_page_is_read_to_know_that_it_is_drawn(monkeypatch, tmp_path):
    """The row of a page holds its art, some hundred kilobytes: the index alone answers."""
    commands = _Commands(monkeypatch)

    async def scenario():
        from app.main import app

        maker = await _maker("writer")
        for n in range(3):
            await _manga(maker, n, pages={1: "accepted", 2: "failed", 3: "accepted"})
        async with api_client(app) as api:
            answer, sent = await commands.of(_ask(api))
        assert [item["pages"] for item in answer["items"]] == [[1, 3]] * 3
        (asked,) = [command for command in sent if "aggregate" in command]
        plan = await _explain(asked)
        assert set(_all("indexName", _all("winningPlan", plan))) == {"drawn_pages"}
        assert set(_all("totalDocsExamined", plan)) == {0}

    _run(monkeypatch, tmp_path, scenario)
