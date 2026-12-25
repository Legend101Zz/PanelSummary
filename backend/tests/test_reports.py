"""Reporting a manga, and what the site owner is told of it: one row for each book, and nothing about who reported.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import Counter
from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId

from helpers import api_client, make_user, run_scenario, sign_in
from test_feed import NOW, _maker, _manga
from test_kept_books import _processed_book
from test_ownership import _insert_book
from test_preflight import needs_mongo
from test_saves import NOT_FOUND, _as, _InOrder, _library, _press

OWNER = "owner@example.test"
NO_ROUTE = {"detail": "Not Found"}
NO_REPORT = {"detail": "Report not found"}
NEWER = {"detail": "A new report came in."}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_reports", OWNER_EMAIL=OWNER)


async def _send(api, book, reason: str = "other", **more):
    return await api.post(f"/books/{getattr(book, 'id', book)}/report", json={"reason": reason, **more})


async def _report(api, book, reason: str = "other", **more) -> None:
    answer = await _send(api, book, reason, **more)
    assert (answer.status_code, answer.json()) == (200, {"ok": True}), answer.text


async def _rows() -> list[dict]:
    from app.documents import BookReport

    return await BookReport.get_motor_collection().find().to_list(None)


async def _list(api) -> list[dict]:
    answer = await api.get("/reports")
    assert answer.status_code == 200, answer.text
    return answer.json()


async def _read(api, book) -> dict:
    """The report of this book, as the list has it now."""
    return next(one for one in await _list(api) if one["book_id"] == str(book.id))


async def _close(api, book, last_at: str):
    return await api.post(f"/reports/{getattr(book, 'id', book)}/close", json={"last_at": last_at})


def _whole(answer) -> tuple:
    """All that an answer says: two that are equal in this cannot be told apart."""
    return answer.status_code, answer.content, sorted(answer.headers.multi_items())


# --- the row ---


@needs_mongo
def test_many_reports_are_one_row(monkeypatch, tmp_path):
    async def scenario():
        book, other = await _manga(await _maker("writer")), await _manga(await _maker("another"))
        async with await _as(None) as guest, await _as(await _maker("reader")) as reader:
            for n in range(25):
                reason = ("copyright", "harmful", "other", "copyright", "other")[n % 5]
                await _report(guest if n % 2 else reader, book, reason, note=f"note {n}")
                if n == 0:
                    (first,) = await _rows()
            await _report(guest, other, "harmful")
        row, of_the_other = sorted(await _rows(), key=lambda one: one["book_id"] != str(book.id))
        assert sorted(row) == ["_id", "book_id", "first_at", "last_at", "notes", "open", "reasons"]
        assert (row["book_id"], row["open"]) == (str(book.id), True)
        assert row["reasons"] == {"copyright": 10, "harmful": 5, "other": 10}
        assert row["notes"] == [f"note {n}" for n in range(5, 25)]  # the newest 20, the newest last
        assert row["first_at"] == first["first_at"] == first["last_at"] < row["last_at"]
        assert (of_the_other["reasons"], of_the_other["notes"]) == ({"harmful": 1}, [])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_twenty_reports_at_once(monkeypatch, tmp_path):
    async def scenario():
        book = await _manga(await _maker("writer"))
        async with await _as(None) as guest:
            for round_ in (1, 2):  # the first one makes the row, the second one finds it
                reasons = ["copyright", "harmful"] * 10
                await asyncio.gather(*(_report(guest, book, reason, note=f"{n}") for n, reason in enumerate(reasons)))
                (row,) = await _rows()
                assert row["reasons"] == {"copyright": 10 * round_, "harmful": 10 * round_}
                assert sorted(row["notes"], key=int) == [str(n) for n in range(20)] and "expires_at" not in row

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_note_is_kept_as_it_was_sent(monkeypatch, tmp_path):
    async def scenario():
        book = await _manga(await _maker("writer"))
        notes = ["  <b>bold</b>\n\tand $set {{x}} \x00 ", "\U0001f600" * 300, "x" * 300, "é"]
        async with await _as(None) as guest, await _as(await make_user("owner")) as owner:
            for note in (*notes, "", "   \n", None):  # the last three say nothing, and push no note out
                await _report(guest, book, **({"note": note} if note is not None else {}))
            (row,) = await _rows()
            assert row["notes"] == notes and row["reasons"] == {"other": 7}
            (shown,) = await _list(owner)
            assert shown["notes"] == notes

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_is_no_report(monkeypatch, tmp_path):
    """Refused as it is for every book and every id, so the refusal says nothing about the book. The text that was sent is
    not in the answer."""

    async def scenario():
        writer = await _maker("writer")
        books = [await _manga(writer), await _manga(writer, hidden_at=NOW), "f" * 24, "nothing"]
        good = {"reason": "other"}
        bad = [
            {}, [], None, {"note": "x"}, {"reason": None}, {"reason": "spam"}, {"reason": ["other"]}, {**good, "note": None},
            {**good, "note": 5}, {**good, "note": "x" * 301}, {**good, "note": "\U0001f600" * 301}, {**good, "email": "reader@example.test"},
            {**good, "note": "half \ud800 a character"},
        ]  # fmt: skip
        async with await _as(None) as guest:
            for body in [*(json.dumps(one) for one in bad), "", "{", '{"reason": "other"', "reason=other"]:
                answers = [await guest.post(f"/books/{getattr(book, 'id', book)}/report", content=body) for book in books]
                assert answers[0].status_code == 422 and len({str(_whole(answer)) for answer in answers}) == 1, body
                assert not any(word in answers[0].text for word in ("xxx", "\U0001f600", "half", "example.test")), body
        assert await _rows() == []

    _run(monkeypatch, tmp_path, scenario)


# --- who may report what ---


@needs_mongo
def test_who_may_report_what(monkeypatch, tmp_path):
    """Whoever may read the book. For the others it is, to the byte, an id that nobody has."""

    async def scenario():
        people, books = await _library()
        readable = {who: {"public"} for who in people}
        readable["maker"] |= {"never drawn", "private", "hidden", "private and hidden"}
        readable["site owner"] |= {"never drawn", "private", "hidden", "private and hidden", "no owner"}
        sent = Counter()
        for who, person in people.items():
            async with await _as(person) as api:
                nobodys = _whole(await _send(api, "e" * 24))
                assert (nobodys[0], json.loads(nobodys[1])) == (404, NOT_FOUND)
                for kind, book in books.items():
                    answer = await _send(api, book, note="x")
                    if kind in readable[who]:
                        assert (answer.status_code, answer.json()) == (200, {"ok": True}), (who, kind)
                        sent[str(book.id)] += 1
                    else:
                        assert _whole(answer) == nobodys, (who, kind)
        assert {row["book_id"]: row["reasons"]["other"] for row in await _rows()} == sent

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_report_from_another_site_is_refused(monkeypatch, tmp_path):
    """As every other write of a guest and of a member (``app/origin.py``)."""

    async def scenario():
        from app.main import app

        book, reader = await _manga(await _maker("writer")), await _maker("reader")
        for token in (None, await sign_in(reader)):
            for origin in (None, "https://elsewhere.example", "null"):
                async with api_client(app, token=token, origin=origin) as api:
                    assert (await _send(api, book)).status_code == 403, origin
        assert await _rows() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nothing_is_kept_about_who_reported(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.documents import User

        reader, book = await _maker("reader"), await _manga(await _maker("writer"))
        token = await sign_in(reader)
        from app.main import app

        before = await User.get_motor_collection().find_one({"_id": reader.id})
        caplog.set_level(logging.DEBUG)
        async with api_client(app, token=token) as api:
            await _report(api, book, "harmful", note="a note with words of its own")
            assert (await _send(api, "f" * 24, note="a note with words of its own")).status_code == 404
        assert await User.get_motor_collection().find_one({"_id": reader.id}) == before
        lines = [record.getMessage() for record in caplog.records if record.name != "httpx"]
        about_it = [line for line in lines if str(book.id) in line]
        assert len(about_it) == 1 and "harmful" in about_it[0]
        for text in (json.dumps(await _rows(), default=str), "\n".join(lines)):
            for private in (str(reader.id), reader.handle, reader.email, reader.name, token):
                assert private not in text, private
        assert "words of its own" not in "\n".join(lines)

    _run(monkeypatch, tmp_path, scenario)


# --- the site owner's list ---


@needs_mongo
def test_the_list(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook

        site_owner, writer = await make_user("owner"), await _maker("writer")
        a = await _manga(writer, title="a", title_from_file=True)
        b, c, d = [await _manga(writer, title=title) for title in "bcd"]
        nobodys = await _manga(None, title="no owner")
        orphan, gone = await _manga(writer, title="its owner is gone"), await _manga(writer, title="gone")
        async with await _as(site_owner) as api, await _as(None) as guest:
            assert await _list(api) == []
            await _report(guest, a, "copyright", note="first")
            for book in (b, c, d, orphan, gone):
                await _report(guest, book)
            await _report(api, nobodys)
            await _report(guest, a, "harmful", note="second")
            for book in (b, d):
                assert (await _close(api, book, (await _read(api, book))["last_at"])).json() == {"ok": True}
            books = LibraryBook.get_motor_collection()
            await books.update_one({"_id": c.id}, {"$set": {"hidden_at": NOW}})
            await books.update_one({"_id": orphan.id}, {"$set": {"owner_id": str(ObjectId())}})
            await books.delete_one({"_id": gone.id})
            told = await _list(api)
            # the open ones first, and of each kind the one with the newest report
            open_or_not = [(one["title"], one["open"]) for one in told]
            assert open_or_not == [("a", True), ("no owner", True), ("c", True), ("d", False), ("b", False)]
            row = next(row for row in await _rows() if row["book_id"] == str(a.id))
            assert told[0] == {
                "book_id": str(a.id),
                "title": "a",  # also one that is made from the file name, which others are not told
                "owner_handle": "writer",
                "hidden": False,
                "reasons": {"copyright": 1, "harmful": 1},
                "notes": ["first", "second"],
                "first_at": row["first_at"].isoformat(),
                "last_at": row["last_at"].isoformat(),
                "open": True,
            }
            assert (told[1]["owner_handle"], told[1]["hidden"], told[2]["hidden"]) == (None, False, True)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_new_report_opens_a_closed_row_again(monkeypatch, tmp_path):
    async def scenario():
        book, quiet = await _manga(await _maker("writer")), await _manga(await _maker("another"))
        async with await _as(await make_user("owner")) as api, await _as(None) as guest:
            await _report(guest, book, note="one")
            last_at = (await _read(api, book))["last_at"]
            for _ in range(2):  # closing a closed one is fine
                assert (await _close(api, book, last_at)).json() == {"ok": True}
                assert [(one["open"], one["notes"]) for one in await _list(api)] == [(False, ["one"])]
            await _report(guest, book, note="two")
            assert [(one["open"], one["notes"], one["reasons"]) for one in await _list(api)] == [(True, ["one", "two"], {"other": 2})]
            for nothing, said in ((quiet.id, NO_REPORT), ("f" * 24, NOT_FOUND), ("nothing", NOT_FOUND)):
                answer = await _close(api, nothing, last_at)
                assert (answer.status_code, answer.json()) == (404, said)
        assert len(await _rows()) == 1  # and that made no row

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_what_the_site_owner_has_read_is_closed(monkeypatch, tmp_path):
    async def scenario():
        from app import access

        book = await _manga(await _maker("writer"))
        async with await _as(await make_user("owner")) as api, await _as(None) as guest:
            await _report(guest, book, note="one")
            one = await _read(api, book)
            await _report(guest, book, "harmful", note="two")
            before = await _rows()
            for moment in (one["last_at"], "2030-01-01T00:00:00Z"):
                answer = await _close(api, book, moment)
                assert (answer.status_code, answer.json()) == (409, NEWER)
            assert await _rows() == before and before[0]["open"]

            # one that comes while it is being closed
            two, real = await _read(api, book), access.book_for_read

            async def then_reported(*args):
                found = await real(*args)
                monkeypatch.setattr(access, "book_for_read", real)
                await _report(guest, book, note="three")
                return found

            monkeypatch.setattr(access, "book_for_read", then_reported)
            assert (await _close(api, book, two["last_at"])).status_code == 409
            three = await _read(api, book)
            assert (three["open"], three["notes"]) == (True, ["one", "two", "three"])

            # the same moment, however it is written
            moment = datetime.fromisoformat(three["last_at"]).astimezone(timezone(timedelta(hours=5, minutes=30)))
            assert (await _close(api, book, moment.isoformat())).json() == {"ok": True}
            assert (await _read(api, book))["open"] is False
            assert (await _close(api, book, two["last_at"])).status_code == 409  # a list from before says nothing about a closed one either

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_closing_needs_the_moment_that_was_read(monkeypatch, tmp_path):
    async def scenario():
        book = await _manga(await _maker("writer"))
        async with await _as(await make_user("owner")) as api, await _as(None) as guest:
            await _report(guest, book)
            good = json.dumps((await _read(api, book))["last_at"]).encode()
            bad = [b"", b"{", b"\xff", b"null", b"[]", b"{}", good, b'{"last_at": %s, "why": "x"}' % good]
            bad += [b'{"last_at": %s}' % one for one in (b"null", b"true", b"1766222222", b'""', b'"yesterday"', b'"2026-12-20T10:00:00"')]
            for body in bad:
                for book_id in (book.id, "f" * 24):
                    answer = await api.post(f"/reports/{book_id}/close", content=body)
                    assert answer.status_code == 422 and answer.json()["detail"][0]["loc"][0] == "body", body
            assert (await _read(api, book))["open"] is True

    _run(monkeypatch, tmp_path, scenario)


# --- the three routes of the site owner ---


@needs_mongo
def test_everybody_else_is_told_that_there_is_no_such_route(monkeypatch, tmp_path):
    """Whatever the book, the id and the body: byte for byte the answer to a path that nobody made."""

    async def scenario():
        from app.main import app

        writer = await _maker("writer")
        book = await _manga(writer)
        async with await _as(None) as guest:
            await _report(guest, book)
        before = await _rows()
        read = json.dumps({"last_at": before[0]["last_at"].isoformat()}).encode()
        bodies = [read, b'{"last_at": "2030-01-01T00:00:00Z"}', b'{"hidden": true}', b'{"hidden": "perhaps"}', b"{}", b"{", b"", b"\xff", b"x" * 70_000]
        tokens = {"guest": None, "a dead session": "x" * 43, "member": await sign_in(await _maker("reader")), "maker": await sign_in(writer)}
        for who, token in tokens.items():
            async with api_client(app, token=token) as api:
                nowhere = _whole(await api.get("/nothing-here"))
                assert (nowhere[0], json.loads(nowhere[1])) == (404, NO_ROUTE)
                assert _whole(await api.get("/reports")) == nowhere, who
                assert _whole(await api.get("/reports?x=1")) == nowhere, who
                for book_id in (str(book.id), "f" * 24, "nothing"):
                    for path in (f"/books/{book_id}/hidden", f"/reports/{book_id}/close"):
                        for body in bodies:
                            for headers in ({}, {"Content-Type": "application/json"}):
                                asked = _whole(await api.post(path, content=body, headers=headers))
                                assert asked == _whole(await api.post("/nothing-here", content=body, headers=headers)), (who, path, body)
        assert await _rows() == before
        assert (await _book(book))["hidden_at"] is None

    _run(monkeypatch, tmp_path, scenario)


async def _book(book) -> dict:
    from app.documents import LibraryBook

    return await LibraryBook.get_motor_collection().find_one({"_id": book.id})


# --- it goes with the book ---


@needs_mongo
@pytest.mark.parametrize("how", ["removed", "removed and kept", "the account is deleted"])
def test_a_report_goes_with_its_book(monkeypatch, tmp_path, how):
    async def scenario():
        from app.documents import KeptBook

        writer, other = await _maker("writer"), await _manga(await _maker("another"))
        book = await _insert_book(writer, with_pdf=True) if how == "removed" else (await _processed_book(writer))[0]
        async with await _as(None) as guest, await _as(writer) as api:
            await _report(guest, book, note="x")
            await _report(guest, other, note="y")
            if how == "the account is deleted":
                assert (await api.post("/auth/delete", json={"handle": "writer"})).json() == {"ok": True}
            else:
                assert (await api.post(f"/books/{book.id}/remove")).json() == {"ok": True}
            assert await KeptBook.find_all().count() == (how != "removed")
            assert [row["book_id"] for row in await _rows()] == [str(other.id)]
            assert (await _send(guest, book)).json() == NOT_FOUND
            assert len(await _rows()) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("press", ["report", "hide", "show"])
def test_a_book_that_goes_right_after_it_was_looked_up(monkeypatch, tmp_path, press):
    async def scenario():
        from app import access, deletion
        from app.documents import User

        site_owner, writer = await make_user("owner"), await _maker("writer")
        book = await _insert_book(writer, with_pdf=True, hidden_at=NOW if press == "show" else None)
        real = access.book_for_read

        async def then_removed(*args):
            found = await real(*args)
            await deletion.let_go(found)
            return found

        monkeypatch.setattr(access, "book_for_read", then_removed)
        async with await _as(site_owner) as api:
            if press == "report":
                answer = await _send(api, book, note="x")
            else:
                answer = await api.post(f"/books/{book.id}/hidden", json={"hidden": press == "hide"})
        assert (answer.status_code, answer.json()) == (404, NOT_FOUND)
        assert await _book(book) is None and await _rows() == []
        assert (await User.get(writer.id)).hidden_pdfs == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_reports_that_meet_a_removal(monkeypatch, tmp_path):
    """Really at the same time, with nobody cut off: nothing at all is left."""

    async def scenario():
        from app.documents import LibraryBook

        answered = Counter()
        async with await _as(None) as guest:
            for n in range(8):
                writer = await _maker(f"writer{n}")
                book = (await _processed_book(writer))[0] if n % 2 else await _insert_book(writer, with_pdf=True)
                async with await _as(writer) as api:
                    sent = [_send(guest, book, note="x") for _ in range(12)]
                    answers = await asyncio.gather(*sent[:4], api.post(f"/books/{book.id}/remove"), *sent[4:])
                answered.update(answer.status_code for answer in answers)
                assert await LibraryBook.find_all().count() == 0
                assert await _rows() == []
        assert set(answered) <= {200, 404}

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("how", ["removed", "removed and kept", "the account is deleted"])
def test_nobody_can_hold_a_removal_open(monkeypatch, tmp_path, how):
    """Twenty reports and saves are on their way at every moment, for as long as it takes. And in the middle of the removal
    its maker makes the book public again."""

    async def scenario():
        from app import deletion
        from app.documents import LibraryBook, Save

        writer = await _maker("writer")
        book = await _insert_book(writer, with_pdf=True) if how == "removed" else (await _processed_book(writer))[0]
        told, over = Counter(), asyncio.Event()

        async def again_and_again(press):
            while not over.is_set():
                told[(await press()).status_code] += 1

        async with await _as(None) as guest, await _as(await _maker("reader")) as reader, await _as(writer) as maker:
            presses = [lambda: _send(guest, book, note="x")] * 15 + [lambda: _press(reader, book)] * 5
            real = deletion.stop_jobs

            async def then_made_public(book):
                await real(book)
                assert (await maker.post(f"/books/{book.id}/visibility", json={"visibility": "public"})).status_code == 200

            monkeypatch.setattr(deletion, "stop_jobs", then_made_public)
            flood = [asyncio.create_task(again_and_again(press)) for press in presses]
            try:
                async with asyncio.timeout(15):
                    while told[200] < 40:
                        await asyncio.sleep(0.01)
                async with asyncio.timeout(15):  # a moment is enough
                    if how == "the account is deleted":
                        answer = await maker.post("/auth/delete", json={"handle": "writer"})
                    else:
                        answer = await maker.post(f"/books/{book.id}/remove")
                assert answer.json() == {"ok": True}
            finally:
                over.set()
                await asyncio.gather(*flood)
        assert set(told) == {200, 404} and await LibraryBook.find_all().count() == 0
        assert await _rows() == [] and await Save.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


_COMMANDS = {
    "book_reports.find_one_and_update", "book_reports.update_one", "book_reports.delete_one",
    "library_books.find_one_and_update", "library_books.update_one", "library_books.delete_one",
}  # fmt: skip


@needs_mongo
@pytest.mark.parametrize("reported_before", [False, True])
def test_a_report_and_a_removal_in_every_order(monkeypatch, tmp_path, reported_before):
    """Each cut off after each of its commands, too. A row that is left always has its book, or an end at which the database
    removes it, and a removal that is repeated leaves none."""

    async def scenario():
        from app import deletion, saves
        from app.api.reports import add_report
        from app.documents import BookReport, LibraryBook, utcnow
        from app.writes import RowGone

        monkeypatch.setattr(saves, "_TRIES", 1)  # as for a save
        writer, in_order, seen = await _maker("writer"), _InOrder(monkeypatch, _COMMANDS), Counter()
        orders = [""]
        for order in orders:  # it grows
            book = await _insert_book(writer)
            if reported_before:
                await add_report(str(book.id), "other", "before")

            async def look(tasks) -> list[str]:
                there, rows = await LibraryBook.get(book.id) is not None, await _rows()
                assert there or all("expires_at" in row for row in rows), order
                assert all(row["expires_at"] < utcnow() + timedelta(minutes=10) for row in rows if "expires_at" in row), order
                report, end = tasks["p"], tasks["d"]
                if report.done():
                    assert report.exception() is None or isinstance(report.exception(), RowGone), order
                    seen["refused"] += report.exception() is not None
                    seen["reported"] += report.exception() is None
                    assert not end.done() or not rows, order  # nobody was cut off: nothing waits to go by itself either
                    if "d" not in order:
                        (row,) = rows
                        assert "expires_at" not in row and row["reasons"]["other"] == 1 + reported_before
                seen["began again"] += order.count("d") > 4
                if there:
                    seen["repeated"] += 1
                    await deletion.let_go(book)
                    assert all("expires_at" in row for row in await _rows()), order
                return [who for who, task in tasks.items() if not task.done()]

            works = {"p": lambda: add_report(str(book.id), "other", "x"), "d": lambda: deletion.let_go(book)}
            orders += [order + who for who in await in_order.run(order, works, look)]
            await BookReport.get_motor_collection().delete_many({})
        assert min(seen[one] for one in ("refused", "reported", "began again", "repeated")) > 0, seen

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_report_is_sure_only_of_the_row_that_it_wrote(monkeypatch, tmp_path):
    """Two reports. The removal takes the row of "a" away, "b" makes a new one, and "b" is cut off: "a" looked for the book
    before that and must not vouch for the new row. It begins again, and finds no book."""

    async def scenario():
        from app import deletion
        from app.api.reports import add_report
        from app.writes import RowGone

        book = await _insert_book(await _maker("writer"))

        async def look(tasks):
            assert tasks["d"].done() and await _book(book) is None
            assert isinstance(tasks["a"].exception(), RowGone) and await _rows() == []

        works = {who: lambda: add_report(str(book.id), "other", "x") for who in "ab"} | {"d": lambda: deletion.let_go(book)}
        await _InOrder(monkeypatch, _COMMANDS).run("aadddbad" + "aaa", works, look)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("times, want", [(1, (200, {"ok": True})), (100, (404, NOT_FOUND))])
def test_a_report_whose_row_goes_before_it_is_sure(monkeypatch, tmp_path, times, want):
    """The row of a first report, which was cut off, comes to its end between the mark and the last write of the next one.
    Thanks are only said for a report that is kept, and it counts once."""

    async def scenario():
        from app import saves
        from app.documents import BookReport

        book, gone, real = await _manga(await _maker("writer")), [], saves.mark

        async def then_its_row_ends(model, object_id):
            await real(model, object_id)
            if len(gone) < times:
                gone.append((await BookReport.get_motor_collection().delete_many({})).deleted_count)

        monkeypatch.setattr(saves, "mark", then_its_row_ends)
        async with await _as(None) as guest:
            answer = await _send(guest, book, "harmful", note="why")
        assert (answer.status_code, answer.json()) == want
        assert set(gone) == {1} and len(gone) <= 5
        rows = await _rows()
        assert [(row["reasons"], row["notes"], row["open"], "expires_at" in row) for row in rows] == [({"harmful": 1}, ["why"], True, False)] * (times == 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_a_report_that_was_cut_off_leaves_goes_by_itself(monkeypatch, tmp_path):
    """And the next report of the book makes it a row that stays."""

    async def scenario():
        from app.api.reports import add_report
        from app.documents import BookReport

        book = await _manga(await _maker("writer"))

        async def look(_tasks):
            (row,) = await _rows()
            assert row["expires_at"] > datetime.now(timezone.utc)
            async with await _as(None) as guest:
                await _report(guest, book)
            (row,) = await _rows()
            assert "expires_at" not in row and row["reasons"] == {"other": 2}

        await _InOrder(monkeypatch, _COMMANDS).run("p", {"p": lambda: add_report(str(book.id), "other", "")}, look)
        indexes = {tuple(index["key"]): index for index in (await BookReport.get_motor_collection().index_information()).values()}
        assert indexes[(("expires_at", 1),)]["expireAfterSeconds"] == 0
        assert indexes[(("book_id", 1),)]["unique"] is True

    _run(monkeypatch, tmp_path, scenario)
