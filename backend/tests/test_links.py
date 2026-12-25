"""The secret link of a private manga: what it opens and what it does not, who is told of it, and when it ends.

Which routes a link opens for which book is in the table of test_access_matrix.py too, for every route of the app.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import contextlib
import gzip
import inspect
import json
import logging
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
from bson import ObjectId

from helpers import ORIGIN, api_client, make_user, run_scenario, sign_in
from test_access_matrix import ROWS, _expected, _make_edition, _send
from test_delete_account import _stop_before_write, _Stopped
from test_feed import NOW, _ask, _edition, _maker, _manga
from test_hiding import _hide, _row
from test_kept_books import _processed_book
from test_ownership import _insert_book
from test_preflight import MONGO_URL, needs_mongo
from test_reports import _whole
from test_saves import NOT_FOUND, _as, _press, _save

OWNER = "owner@example.test"
NOTHING = {"detail": "Nothing is here."}
PUBLIC = {"detail": "This manga is public. Share its normal link."}
NO_SECRET = {"link": None, "card": None}
A_LINK = re.compile(r"[A-Za-z0-9_-]{43}")
# The five that a link opens, and the one that says which book it is of.
OPENED = {
    ("GET", "/books/{book_id}"),
    ("GET", "/books/{book_id}/editions"),
    ("GET", "/editions/{edition_id}"),
    ("GET", "/editions/{edition_id}/pages/{page_number}"),
    ("POST", "/books/{book_id}/report"),
}
THE_LINK_ITSELF = ("GET", "/links/me")


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_links", OWNER_EMAIL=OWNER, **env)


def _with(link: str | bytes | None) -> dict:
    return {"X-Share-Link": link} if link is not None else {}


async def _turn(api, book, on: bool):
    return await api.post(f"/books/{getattr(book, 'id', book)}/link", json={"on": on})


async def _link(maker, book) -> str:
    """The maker turns the link of this book on."""
    async with await _as(maker) as api:
        answer = await _turn(api, book, True)
    assert answer.status_code == 200, answer.text
    return answer.json()["link"]


async def _turn_off(maker, book) -> None:
    async with await _as(maker) as api:
        answer = await _turn(api, book, False)
    assert (answer.status_code, answer.json()) == (200, NO_SECRET), answer.text


async def _switch(person, book, visibility: str) -> dict:
    async with await _as(person) as api:
        answer = await api.post(f"/books/{book.id}/visibility", json={"visibility": visibility})
    assert answer.status_code == 200, answer.text
    return answer.json()


async def _private(maker, **fields):
    return await _manga(maker, visibility="private", **fields)


async def _five(api, book_id: str, edition_id: str, link: str | bytes | None) -> list:
    """The answers of the five routes that a link opens."""
    headers = _with(link)
    return [
        await api.get(f"/books/{book_id}", headers=headers),
        await api.get(f"/books/{book_id}/editions", headers=headers),
        await api.get(f"/editions/{edition_id}", headers=headers),
        await api.get(f"/editions/{edition_id}/pages/1", headers=headers),
        await api.post(f"/books/{book_id}/report", headers=headers, json={"reason": "other"}),
    ]


async def _opens(api, book, link: str | None) -> bool:
    """Whether the link opens the book: all of the five, and the link's own address, or none of them."""
    said = {answer.status_code for answer in await _five(api, str(book.id), book.feed_edition_id, link)}
    of_the_link = await api.get("/links/me", headers=_with(link))
    if of_the_link.status_code == 200:
        assert of_the_link.json()["book_id"] == str(book.id)
    said.add(of_the_link.status_code)
    assert said in ({200}, {404}), said
    return said == {200}


# --- what it opens ---


@needs_mongo
def test_a_link_opens_its_book_and_no_other(monkeypatch, tmp_path):
    async def scenario():
        writer, reader = await _maker("writer"), await _maker("reader")
        a, b, of_the_reader = await _private(writer, title="a"), await _private(writer, title="b"), await _private(reader)
        older = await _edition(a)  # A's other edition is A's too
        link, link_of_b = await _link(writer, a), await _link(writer, b)
        assert A_LINK.fullmatch(link) and link != link_of_b
        for person in (None, reader, await make_user("owner")):
            async with await _as(person) as api:
                answers = await _five(api, str(a.id), a.feed_edition_id, link)
                assert [answer.status_code for answer in answers] == [200] * 5
                assert answers[0].json()["title"] == "a" and answers[2].json()["book_id"] == str(a.id)
                assert (await api.get(f"/editions/{older}", headers=_with(link))).status_code == 200
                me = await api.get("/links/me", headers=_with(link))
                assert (me.status_code, me.json()) == (200, {"book_id": str(a.id), "card": (await _row(a))["share_card"]})
        async with await _as(None) as guest, await _as(reader) as member:
            for api in (guest, member):
                for book in (b, *([of_the_reader] if api is guest else [])):
                    answers = await _five(api, str(book.id), book.feed_edition_id, link)
                    assert [answer.status_code for answer in answers] == [404] * 5
            assert await _opens(guest, b, link_of_b) and not await _opens(guest, a, None)
            assert (await guest.get(f"/books/{a.id}")).status_code == 404  # nothing of it stays with who read with it

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_parts_that_a_page_chooses_from_are_the_books_alone(monkeypatch, tmp_path):
    """A shared address can name a part (``?part=``). The page opens it when it is in this list, which a guest, a member, the maker
    and who has the link get of this very book. A part of another private manga is read with no link but that one's, and the words
    after the "?" change no answer of the API: not of a manga that one may read, nor of one that is closed."""

    async def scenario():
        writer, reader = await _maker("writer"), await _maker("reader")
        public, private, other = await _manga(writer), await _private(writer), await _private(writer)
        parts = {book.id: {book.feed_edition_id, await _edition(book)} for book in (public, private, other)}
        link, link_of_other = await _link(writer, private), await _link(writer, other)
        for person, book, sent in (
            (None, public, None), (reader, public, None), (writer, public, None), (None, private, link), (reader, private, link), (writer, private, None),
        ):  # fmt: skip
            async with await _as(person) as api:
                headers = _with(sent)
                listed = (await api.get(f"/books/{book.id}/editions", headers=headers)).json()
                assert {edition["id"] for edition in listed} == parts[book.id]
                for part in (*parts[book.id], *parts[other.id], "f" * 24, "", "%00", "x" * 5000):
                    for path in (f"/books/{book.id}", f"/books/{book.id}/editions", f"/editions/{book.feed_edition_id}", f"/editions/{book.feed_edition_id}/pages/1"):
                        want, got = await api.get(path, headers=headers), await api.get(f"{path}?part={part}", headers=headers)
                        assert want.status_code == 200 and _whole(got) == _whole(want), (path, part)
        for person in (None, reader):
            async with await _as(person) as api:
                unknown = [_whole(answer) for answer in await _five(api, "f" * 24, "f" * 24, None)][:4]
                for part in parts[private.id]:
                    for sent in (None, link_of_other):
                        paths = (f"/books/{private.id}", f"/books/{private.id}/editions", f"/editions/{part}", f"/editions/{part}/pages/1")
                        for query in ("", f"?part={part}", f"?part={public.feed_edition_id}"):
                            assert [_whole(await api.get(path + query, headers=_with(sent))) for path in paths] == unknown, (part, query)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_book_tells_everybody_who_may_read_it_which_edition_is_in_the_feed(monkeypatch, tmp_path):
    """The preview picture is of that one, so a shared page opens it too, also while a newer one is being drawn."""

    async def scenario():
        writer, reader = await _maker("writer"), await _maker("reader")
        public, private = await _manga(writer), await _private(writer)
        undrawn = await _insert_book(writer, visibility="public", feed_at=None)
        newer = {str(book.id): await _edition(book, "drawing", {1: "pending", 2: "accepted"}) for book in (public, private, undrawn)}
        link = await _link(writer, private)

        async def told(person, book, sent=None) -> tuple[dict, list[str]]:
            async with await _as(person) as api:
                view = await api.get(f"/books/{book.id}", headers=_with(sent))
                editions = await api.get(f"/books/{book.id}/editions", headers=_with(sent))
            assert (view.status_code, editions.status_code) == (200, 200)
            return view.json(), [edition["id"] for edition in editions.json()]

        for person, book, sent in (
            (None, public, None), (reader, public, None), (writer, public, None),
            (None, private, link), (reader, private, link), (writer, private, None),
        ):  # fmt: skip
            view, listed = await told(person, book, sent)
            assert view["feed_edition_id"] == book.feed_edition_id
            assert sorted(listed) == sorted([book.feed_edition_id, newer[str(book.id)]])
        view, listed = await told(writer, undrawn)
        assert (view["feed_edition_id"], listed) == (None, [newer[str(undrawn.id)]])

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_edition_in_the_feed_that_is_none_of_the_books_is_told_as_it_is_kept(monkeypatch, tmp_path):
    """An edition goes only when its book goes, so this comes of a change by hand. The view does not look it up: whoever reads
    it finds it in the list of the editions, or takes another of that list."""

    async def scenario():
        writer = await _maker("writer")
        other = await _manga(writer, title="other")
        for kept in (str(ObjectId()), other.feed_edition_id, "x"):
            book = await _manga(writer)
            own = book.feed_edition_id
            await book.set({"feed_edition_id": kept})
            async with await _as(None) as api:
                assert (await api.get(f"/books/{book.id}")).json()["feed_edition_id"] == kept
                assert [edition["id"] for edition in (await api.get(f"/books/{book.id}/editions")).json()] == [own]

    _run(monkeypatch, tmp_path, scenario)

@needs_mongo
def test_no_link_and_a_wrong_link_get_the_answer_of_an_unknown_id(monkeypatch, tmp_path):
    async def scenario():
        writer, reader = await _maker("writer"), await _maker("reader")
        book, other, hidden = await _private(writer), await _private(writer), await _private(writer, hidden_at=NOW)
        off = await _link(writer, book)
        await _turn_off(writer, book)
        link, of_another, of_the_hidden = await _link(writer, book), await _link(writer, other), await _link(writer, hidden)
        card = (await _row(book))["share_card"]
        malformed = ["", " ", "x", link[:-1], link + "A", f"{link}=", f"{link}, {link}", f'"{link}"', "*" * 43, "é" * 43, "x" * 5000]
        swapped = link.swapcase()
        wrong = [None, off, of_another, card, swapped, "A" * 43, str(book.id), *malformed]
        for person in (None, reader):
            async with await _as(person) as api:
                unknown = [_whole(answer) for answer in await _five(api, "f" * 24, "f" * 24, None)]
                assert [(status, json.loads(body)) for status, body, _ in unknown] == [
                    (404, {"detail": f"{what} not found"}) for what in ("Book", "Book", "Edition", "Edition", "Book")
                ]
                for one in wrong:
                    sent = one.encode() if one is not None else None
                    for ids in ((str(book.id), book.feed_edition_id), ("f" * 24, "f" * 24), ("nothing", "nothing")):
                        assert [_whole(answer) for answer in await _five(api, *ids, sent)] == unknown, (one, ids)
                for one in (link, of_the_hidden):  # a good one is no help with an id that is not its book's, nor while hidden
                    for ids in (("f" * 24, "f" * 24), (str(hidden.id), hidden.feed_edition_id)):
                        assert [_whole(answer) for answer in await _five(api, *ids, one)] == unknown
                nothing = _whole(await api.get("/links/me"))
                assert (nothing[0], json.loads(nothing[1])) == (404, NOTHING)
                for one in (off, card, swapped, "A" * 43, of_the_hidden, *malformed):
                    assert _whole(await api.get("/links/me", headers=_with(one.encode()))) == nothing, one
                assert await _opens(api, book, link)  # and the right one opens it all the while

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("viewer", ["guest", "member"])
def test_every_other_route_refuses_the_link(monkeypatch, tmp_path, viewer):
    """All the routes of the app, from the table of the access matrix, which has a row for each of them. The answer about a
    private book, its edition or its job is the same to the last header as without the link."""

    async def scenario():
        writer, reader = await _maker("writer"), await _maker("reader")
        book = await _insert_book(writer, "private", with_pdf=True)
        ids = await _make_edition(book)
        link = await _link(writer, book)
        ids["share_card"] = (await _row(book))["share_card"]
        others = [row for row in ROWS if (row[0], row[1]) not in OPENED | {THE_LINK_ITSELF}]
        assert len(others) == len(ROWS) - 6
        async with await _as(None if viewer == "guest" else reader) as plain, await _as(None if viewer == "guest" else reader) as linked:
            linked.headers["X-Share-Link"] = link
            assert (await linked.get(f"/books/{book.id}")).status_code == 200
            for method, path, rule in others:
                want, got = await _send(plain, method, path, ids), await _send(linked, method, path, ids)
                assert want.status_code == got.status_code == _expected(rule, viewer, "private", "owner"), (method, path)
                if "_id}" in path:
                    assert _whole(got) == _whole(want), (method, path)
                assert str(book.id) not in got.text and link not in got.text, (method, path)

    _run(monkeypatch, tmp_path, scenario, AGENT_WORKER_URL="http://127.0.0.1:9")


def test_only_these_routes_look_at_the_header():
    """A new route opens nothing with a link until it asks for one, and then it is a new line here."""
    from fastapi.routing import APIRoute

    from app.links import link_of
    from app.main import app

    def asks(dependant) -> bool:
        return any(one.call is link_of or asks(one) for one in dependant.dependencies)

    routes = [route for route in app.routes if isinstance(route, APIRoute)]
    assert {(method, route.path) for route in routes if asks(route.dependant) for method in route.methods} == OPENED | {THE_LINK_ITSELF}


def test_the_header_is_read_without_a_thread_of_its_own():
    """Every read of a page asks for the link. A plain function would run in FastAPI's thread pool, and wait when that is full."""
    from app import links

    assert inspect.iscoroutinefunction(links.link_of) and inspect.iscoroutinefunction(links.kept_by_no_cache)


@needs_mongo
def test_what_a_book_must_be_for_its_link_to_open_it(monkeypatch, tmp_path):
    async def scenario():
        from app import access

        writer, site_owner = await _maker("writer"), await make_user("owner")
        link = "a" * 43

        async def one(owner=writer, visibility="private", **fields):
            book = await _insert_book(owner, visibility, **{"share_link": link, **fields})
            await book.delete()  # the row is not needed, and no two have the same link
            return book

        assert access.opened_by(await one(), link) and access.opened_by(await one(visibility="public"), link)
        for closed in (one(owner=None), one(hidden_at=NOW), one(feed_at=None), one(share_link=None), one(share_link="b" * 43)):
            book = await closed
            assert not access.opened_by(book, link) and not access.can_read(book, None, link)
        book = await one()
        for other in (None, "", "a" * 42, "a" * 44, "é" * 43):
            assert not access.opened_by(book, other) and not access.can_read(book, None, other)
        assert access.can_read(book, None, link) and not access.can_read(book, None)
        assert access.can_read(book, writer) and access.can_read(book, site_owner)
        # with a link a person may read, and nothing else
        assert not access.can_edit(book, None) and not access.can_save(book, await _maker("reader"))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_link_tells_what_its_page_shows_and_less_than_a_public_manga(monkeypatch, tmp_path):
    """The same book, first private and read with its link, then public and read without one."""

    async def scenario():
        from app.documents import BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, JobEvent, LibraryBook, Totals

        writer, reader = await _maker("writer"), await _maker("reader")
        secret = "nobody else reads this"
        day = datetime(2025, 3, 4, tzinfo=timezone.utc)
        book = await _private(writer, created_at=day, parser="a", parse_job_id="b", title=secret, title_from_file=True, error=secret, original_filename=f"{secret}.pdf")
        book_id, edition_id = str(book.id), book.feed_edition_id
        job = GenerationJob(
            kind="generate", book_id=book_id, edition_id=edition_id, status="failed", message=secret, error=secret,
            events=[JobEvent(stage="drawing", message=secret)],
        )  # fmt: skip
        await job.insert()
        section = {"id": "s1", "title": "One", "page_start": 1, "page_end": 1, "word_count": 3, "text": secret}
        not_drawn = {**section, "id": "s2", "title": "A chapter that is not drawn"}
        units = [{"id": "s1u1", "section_id": "s1", "text": secret, "page_start": 1, "page_end": 1, "word_count": 3}]
        await BookSource(book_id=book_id, parser="test", content_hash="c", sections=[section, not_drawn], units=units).insert()
        fields = {
            "status": "failed", "job_id": str(job.id), "error": secret, "totals": Totals(calls=3, cost_usd=0.5).model_dump(),
            "policy": {"harness": secret}, "provider_stop": {"code": "limit", "message": secret, "stage": "drawing"},
            "lane": "free", "own_key_cost_usd": 0.5, "started_by": str(writer.id), "active_seconds": 61.0,
            "scope": {"section_ids": ["s1"]}, "created_at": day, "finished_at": day,
            "coverage": {"claims_total": 2, "omitted_by_plan": [{"claim": "c2", "reason": "why it is left out"}]},
        }  # fmt: skip
        await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": fields})
        where = [{"unit": "s1u1", "page": 1}]  # in the PDF
        notes = {
            "title": secret, "author": "A. Writer", "logline": "the story in one line", "kind": "a diary",
            "claims": [{"id": "c1", "text": "a claim", "source": where}, {"id": "c2", "text": "a point that is left out"}],
            "sections": [{"id": "s1", "title": "One"}, {"id": "s2", "title": "A chapter that is not drawn"}],
            "cast": [{"id": "p1", "name": "Somebody of the book"}, {"id": "p2", "name": "Somebody who says nothing"}],
        }  # fmt: skip
        only_when_public = [
            "why it is left out", "a point that is left out", "the story in one line", "a diary", "A chapter that is not drawn",
            "Somebody who says nothing", "what the page tells", "2025-03-04", "s1u1",
        ]  # fmt: skip
        page_1 = {
            "beat": "what the page tells", "spec": {"claims": ["c1"], "panels": [{"id": "p1", "source": where}]},
            "texts": [{"panel": "p1", "index": 0, "kind": "speech", "speaker": "p1", "text": "a line", "source": where[0]}],
        }  # fmt: skip
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 1}, {"$set": page_1})
        await EditionArtifact(edition_id=edition_id, kind="understanding", schema_id="s", content=notes, content_hash="h", receipt={"x": secret}).insert()
        failed = {"code": "x", "message": secret}
        await EditionPage(edition_id=edition_id, page_number=2, section_id="s1", status="failed", error=failed, receipts=[{"x": secret}]).insert()

        async def told(api, link) -> list:
            answers = (await _five(api, book_id, edition_id, link))[:4]
            answers.append(await api.get(f"/editions/{edition_id}/pages/2", headers=_with(link)))
            assert [answer.status_code for answer in answers] == [200] * 5
            return [answer.json() for answer in answers]

        link = await _link(writer, book)
        async with await _as(None) as guest, await _as(reader) as member:
            with_the_link = await told(guest, link)
            assert await told(member, link) == with_the_link
            assert secret not in json.dumps(with_the_link) and link not in json.dumps(with_the_link)
            view, (edition,), whole, *_ = with_the_link
            assert (view["title"], view["error"], view["visibility"]) == ("Untitled book", None, "private")
            assert not any(view[may] for may in ("mine", "can_edit", "can_make", "can_see_source", "saved", "hidden"))
            assert not {"link", "can_remove", "title_for_others"} & set(view)
            words = json.dumps(with_the_link)
            assert [one for one in only_when_public if one in words] == []
            # what the page of a link shows: the notes of a page in "Sources", and the names of the parts that have pages
            assert [claim["text"] for claim in with_the_link[3]["claim_details"]] == ["a claim"]
            assert with_the_link[3]["speakers"] == {"p1": "Somebody of the book"} and with_the_link[3]["texts"][0]["text"] == "a line"
            assert whole["book"]["sections"] == [{"id": "s1", "title": "One"}]
            for one in (edition, whole):
                assert one["reduced"] is True and one["totals"]["cost_usd"] == 0 and one["policy"] == {}
            assert whole["job"]["reduced"] is True and whole["job"]["events"] == []
            await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"visibility": "public"}})
            as_public = await told(guest, None)
            words = json.dumps(as_public)
            assert [one for one in only_when_public if one not in words] == [] and secret not in words
            assert await told(guest, link) == as_public  # public by itself, so the link takes nothing away

            def other(a, b) -> set[str]:
                assert set(a) >= set(b), set(b) - set(a)  # the same shape, but for the claims, which are not always there
                return {name for name in a if a[name] != b.get(name)}

            dates = {"coverage", "scope", "created_at", "finished_at", "active_seconds"}
            assert other(as_public[0], view) == {
                "visibility", "page_count", "word_count", "section_count", "parser", "parse_job_id", "created_at", "sections", "page_words",
            }  # fmt: skip
            assert other(as_public[1][0], edition) == dates and other(as_public[2], whole) == dates | {"book", "job", "pages"}
            assert other(as_public[2]["job"], whole["job"]) == {"created_at"}
            assert other(as_public[3], with_the_link[3]) == {"beat", "claim_details", "sources", "texts"} and as_public[4] == with_the_link[4]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("who", ["the maker", "the site owner"])
def test_who_may_read_without_the_link_is_told_all_with_it(monkeypatch, tmp_path, who):
    async def scenario():
        from app.documents import Edition, EditionArtifact

        writer = await _maker("writer")
        book = await _private(writer)
        omitted = {"coverage": {"omitted_by_plan": [{"claim": "c1", "reason": "why"}]}}
        await Edition.get_motor_collection().update_one({"_id": ObjectId(book.feed_edition_id)}, {"$set": omitted})
        notes = {"title": "T", "logline": "in one line", "claims": [{"id": "c1", "text": "left out"}], "sections": [], "cast": []}
        await EditionArtifact(edition_id=book.feed_edition_id, kind="understanding", schema_id="s", content=notes, content_hash="h", receipt={}).insert()
        link = await _link(writer, book)
        async with await _as(writer if who == "the maker" else await make_user("owner")) as api:
            with_it, without = [[a.json() for a in (await _five(api, str(book.id), book.feed_edition_id, sent))[:4]] for sent in (link, None)]
        assert with_it == without and with_it[0]["word_count"] == book.word_count > 0 and with_it[1][0]["coverage"] == omitted["coverage"]
        assert with_it[2]["book"]["logline"] == "in one line" and with_it[2]["book"]["claims"][0]["text"] == "left out"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_plan_that_waits_for_its_maker_is_not_told_with_a_link(monkeypatch, tmp_path):
    """A later part, of which only the plan is there: a link opens every edition of its book."""

    async def scenario():
        from app.documents import EditionArtifact

        writer = await _maker("writer")
        book = await _private(writer)
        waits = await _edition(book, "awaiting_plan_review", {})
        notes = {"title": "T", "claims": [{"id": "c1", "text": "left out"}], "sections": [], "cast": []}
        for kind, content in (("understanding", notes), ("plan", {"omitted": [{"claim": "c1", "reason": "why"}]})):
            await EditionArtifact(edition_id=waits, kind=kind, schema_id="s", content=content, content_hash="h", receipt={}).insert()
        link = await _link(writer, book)
        async with await _as(None) as guest, await _as(writer) as maker:
            told, own = [(await api.get(f"/editions/{waits}", headers=_with(link))).json() for api in (guest, maker)]
        assert own["plan_omitted"] == [{"claim": "c1", "reason": "why"}] and own["book"]["claims"][0]["text"] == "left out"
        assert told["plan_omitted"] is None and "claims" not in told["book"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_link_opens_what_is_drawn_later_too(monkeypatch, tmp_path):
    """The Privacy page says so."""

    async def scenario():
        from app.documents import LibraryBook

        writer = await _maker("writer")
        book = await _private(writer)
        first, link = book.feed_edition_id, await _link(writer, book)
        later = await _edition(book)
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"feed_edition_id": later}})
        async with await _as(None) as guest:
            answers = [(await _five(guest, str(book.id), one, link))[:4] for one in (first, later)]
        assert all(answer.status_code == 200 for four in answers for answer in four)
        assert answers[0][0].json()["feed_edition_id"] == later and {one["id"] for one in answers[0][1].json()} == {first, later}

    _run(monkeypatch, tmp_path, scenario)


# --- who makes one, and who is told ---


@needs_mongo
def test_who_can_make_a_link(monkeypatch, tmp_path):
    async def scenario():
        site_owner, writer, reader = await make_user("owner"), await _maker("writer"), await _maker("reader")
        private, public = await _private(writer), await _manga(writer)
        hidden = await _manga(writer, hidden_at=NOW)
        async with await _as(None) as guest, await _as(reader) as member, await _as(writer) as maker, await _as(site_owner) as owner:
            for on in (True, False):
                for api, book, status in (
                    (guest, private, 404), (member, private, 404), (owner, private, 403),
                    (guest, public, 401), (member, public, 403), (owner, public, 403),
                    (maker, "f" * 24, 404), (maker, "nothing", 404),
                ):  # fmt: skip
                    answer = await _turn(api, book, on)
                    assert answer.status_code == status and "link" not in answer.json(), (status, on)
                answer = await _turn(maker, public, on)
                assert (answer.status_code, answer.json()) == (409, PUBLIC)
            for body in ({}, {"on": None}, {"on": "perhaps"}, {"on": True, "link": "a" * 43}, []):
                assert (await maker.post(f"/books/{private.id}/link", json=body)).status_code == 422, body
            assert (await _row(private))["share_link"] is None and (await _row(public))["share_link"] is None

            made = (await _turn(maker, private, True)).json()
            assert sorted(made) == ["card", "link"] and made["link"] != made["card"]
            assert A_LINK.fullmatch(made["link"]) and A_LINK.fullmatch(made["card"])
            assert (await _turn(maker, private, True)).json() == made  # on again: the same
            assert (await _turn(maker, private, False)).json() == (await _turn(maker, private, False)).json() == NO_SECRET
            again = (await _turn(maker, private, True)).json()
            assert not {again["link"], again["card"]} & {made["link"], made["card"], None}
            # hidden by the site owner: its switch says "private" to its maker, and its normal link opens for nobody
            assert (await _turn(maker, hidden, True)).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_view_names_the_link_to_the_owner_only(monkeypatch, tmp_path):
    async def scenario():
        site_owner, writer, reader = await make_user("owner"), await _maker("writer"), await _maker("reader")
        book, of_the_site_owner = await _private(writer), await _private(site_owner)
        async with await _as(None) as guest, await _as(reader) as member, await _as(writer) as maker, await _as(site_owner) as owner:
            assert (await maker.get(f"/books/{book.id}")).json()["link"] is None
            secrets = (await _turn(maker, book, True)).json()
            link = secrets["link"]
            assert (await maker.get(f"/books/{book.id}")).json()["link"] == link
            for api in (guest, member, owner):
                view = (await api.get(f"/books/{book.id}", headers=_with(link))).json()
                assert view["id"] == str(book.id) and "link" not in view
            own = (await _turn(owner, of_the_site_owner, True)).json()["link"]
            assert (await owner.get(f"/books/{of_the_site_owner.id}")).json()["link"] == own

            # The maker made it public with the link still there: the maker is told of it, and nobody else, wherever they look.
            assert (await maker.post(f"/books/{book.id}/visibility", json={"visibility": "public"})).json()["link"] == link
            await _save(member, book)
            assert (await guest.post(f"/books/{book.id}/report", json={"reason": "other"})).status_code == 200
            looks = ["/books", "/books?scope=public", "/feed", f"/feed?start={book.id}", f"/books/{book.id}/editions",
                     f"/editions/{book.feed_edition_id}", f"/editions/{book.feed_edition_id}/pages/1", f"/books/{book.id}/parts"]  # fmt: skip
            for api in (guest, member, owner, maker):
                for path in [*looks, *([f"/books/{book.id}"] if api is not maker else [])]:
                    text = (await api.get(path)).text
                    assert text and link not in text and secrets["card"] not in text, path
            for path, api in (("/books?scope=saved", member), ("/reports", owner)):
                text = (await api.get(path)).text
                assert str(book.id) in text and link not in text and secrets["card"] not in text, path
            assert not any("link" in one for one in (await maker.get("/books")).json())  # a list names none, also not one's own
            # The site owner makes it private: the answer names no link, and there is none any more.
            assert "link" not in (await owner.post(f"/books/{book.id}/visibility", json={"visibility": "private"})).json()

    _run(monkeypatch, tmp_path, scenario)


# --- when it ends ---


@needs_mongo
def test_a_link_that_is_turned_off_opens_nothing(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _private(writer)
        first = await _link(writer, book)
        async with await _as(None) as guest:
            assert await _opens(guest, book, first)
            await _turn_off(writer, book)
            assert not await _opens(guest, book, first)
            second = await _link(writer, book)
            assert await _opens(guest, book, second) and not await _opens(guest, book, first)
        async with await _as(writer) as maker:
            assert (await maker.get(f"/books/{book.id}")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_keep_private_again_ends_the_link(monkeypatch, tmp_path):
    async def scenario():
        site_owner, writer = await make_user("owner"), await _maker("writer")
        book = await _private(writer)
        async with await _as(None) as guest:
            for who_closes_it in (writer, site_owner):
                link = await _link(writer, book)
                assert (await _switch(writer, book, "public"))["link"] == link
                assert await _opens(guest, book, link)  # everybody may read it now, and those with the old link too
                view = await _switch(who_closes_it, book, "private")
                assert view["visibility"] == "private" and view.get("link") is None
                row = await _row(book)
                assert (row["share_link"], row["share_card"]) == (None, None)
                assert not await _opens(guest, book, link)
                await _switch(writer, book, "public"), await _switch(writer, book, "private")
                assert not await _opens(guest, book, link)
            link = await _link(writer, book)
            await _switch(writer, book, "private")  # "Keep private" on a private one says the same
            assert not await _opens(guest, book, link)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_switch_and_the_end_of_the_link_are_one_write(monkeypatch, tmp_path):
    """A stop after the first write of "Keep private" leaves no private book with a link that still opens it."""

    async def scenario():
        writer = await _maker("writer")
        book = await _private(writer)
        link = await _link(writer, book)
        await _switch(writer, book, "public")
        async with await _as(writer) as api, await _as(None) as guest:
            with monkeypatch.context() as patched:
                writes = _stop_before_write(patched, 2)
                with contextlib.suppress(_Stopped):
                    await api.post(f"/books/{book.id}/visibility", json={"visibility": "private"})
                assert writes[0] == "LibraryBook.update_one"
            row = await _row(book)
            assert (row["visibility"], row["share_link"], row["share_card"]) == ("private", None, None)
            assert not await _opens(guest, book, link)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_migration_that_makes_a_book_private_ends_its_link(monkeypatch, tmp_path):
    """The site owner can make a link for a book from before accounts. It opens nothing, and must not begin to when step 2
    gives the book an owner."""

    async def scenario():
        from app import migrate

        site_owner = await make_user("owner")
        book = await _manga(None, visibility="private")
        link = await _link(site_owner, book)
        async with await _as(None) as guest:
            assert not await _opens(guest, book, link)
            assert (await migrate.step2(apply=True))["books_made_private"] == 1
            row = await _row(book)
            assert (row["owner_id"], row["share_link"], row["share_card"]) == (str(site_owner.id), None, None)
            assert not await _opens(guest, book, link)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_hidden_closes_and_shown_opens_again(monkeypatch, tmp_path):
    async def scenario():
        site_owner, writer = await make_user("owner"), await _maker("writer")
        book = await _private(writer)
        link = await _link(writer, book)
        async with await _as(None) as guest, await _as(site_owner) as owner, await _as(writer) as maker:
            await _hide(owner, book)
            assert not await _opens(guest, book, link)
            assert (await _turn(maker, book, True)).json()["link"] == link  # on again changes nothing: it stays closed
            assert not await _opens(guest, book, link)
            await _hide(owner, book, False)
            assert await _opens(guest, book, link)
            await _hide(owner, book)
            await _turn_off(writer, book)  # while hidden: then it stays off
            await _hide(owner, book, False)
            assert not await _opens(guest, book, link)

    _run(monkeypatch, tmp_path, scenario)


async def _everything_stored() -> str:
    """Every row of the database, as text."""
    from app.documents import LibraryBook

    database = LibraryBook.get_motor_collection().database
    return str([await database[name].find().to_list(None) for name in await database.list_collection_names()])


@needs_mongo
def test_an_account_that_goes_takes_its_links_along(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import KeptBook, LibraryBook

        leaver = await _maker("leaver")
        kept = (await _processed_book(leaver, title="kept"))[0]  # kept with no owner, with its editions
        deleted = await _private(leaver, title="deleted", with_pdf=True)
        await LibraryBook.get_motor_collection().update_one({"_id": kept.id}, {"$set": {"visibility": "private"}})
        async with await _as(leaver) as api:
            secrets = [(await _turn(api, book, True)).json() for book in (kept, deleted)]
        async with await _as(None) as guest:
            for book, one in zip((kept, deleted), secrets):
                assert (await guest.get(f"/books/{book.id}", headers=_with(one["link"]))).status_code == 200
            async with await _as(leaver) as api:
                assert (await api.post("/auth/delete", json={"handle": "leaver"})).json() == {"ok": True}
            assert await KeptBook.get(kept.id) is not None
            for book, one in zip((kept, deleted), secrets):
                assert (await guest.get(f"/books/{book.id}", headers=_with(one["link"]))).json() == NOT_FOUND
                assert (await guest.get("/links/me", headers=_with(one["link"]))).json() == NOTHING
        stored = await _everything_stored()
        assert not any(text in stored for one in secrets for text in one.values())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("read", [True, False])
def test_the_first_write_of_a_removal_ends_the_link(monkeypatch, tmp_path, read):
    """A removal that breaks off leaves the book, private and without its link."""

    async def scenario():
        from app import deletion
        from app.documents import LibraryBook

        writer = await _maker("writer")
        book = (await _processed_book(writer))[0] if read else await _manga(writer, with_pdf=True)
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"visibility": "private"}})
        link = await _link(writer, book)
        with monkeypatch.context() as patched:
            _stop_before_write(patched, 2)
            with pytest.raises(_Stopped):
                await deletion.let_go(book)
        row = await _row(book)
        assert (row["visibility"], row["share_link"], row["share_card"]) == ("private", None, None)
        async with await _as(None) as guest:
            assert (await guest.get(f"/books/{book.id}", headers=_with(link))).json() == NOT_FOUND

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_whose_owner_s_row_is_gone_is_not_opened(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _private(writer)
        link = await _link(writer, book)
        async with await _as(None) as guest:
            assert await _opens(guest, book, link)
            await writer.delete()
            assert not await _opens(guest, book, link)

    _run(monkeypatch, tmp_path, scenario)


# --- at the same time ---


@needs_mongo
def test_many_presses_at_once_make_one_link(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _private(writer)
        async with await _as(writer) as api:
            for _ in range(3):
                answers = [answer.json() for answer in await asyncio.gather(*(_turn(api, book, True) for _ in range(20)))]
                row = await _row(book)
                assert answers == [{"link": row["share_link"], "card": row["share_card"]}] * 20
                assert A_LINK.fullmatch(row["share_link"]) and A_LINK.fullmatch(row["share_card"])
                off = await asyncio.gather(*(_turn(api, book, False) for _ in range(5)))
                assert [answer.json() for answer in off] == [NO_SECRET] * 5
            # On and off at once: whatever wins, the two texts are there together or not at all, and nobody is told half.
            mixed = await asyncio.gather(*(_turn(api, book, n % 2 == 0) for n in range(20)))
            row = await _row(book)
            for one in [*(answer.json() for answer in mixed), {"link": row["share_link"], "card": row["share_card"]}]:
                assert (one["link"] is None) == (one["card"] is None)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nothing_writes_a_link_back_that_was_turned_off(monkeypatch, tmp_path):
    """Whoever writes to the row of a book read it before, with its link. Each of them does so here after the link was turned
    off."""

    async def scenario():
        from app import hiding, saves
        from app.documents import LibraryBook, utcnow
        from app.feed import enter_feed
        from app.jobs.parse import _update_book, end_reading
        from app.writes import write_fields

        writer, reader = await _maker("writer"), await _maker("reader")
        book = await _private(writer)
        edition_id = await _edition(book)

        async def report(seen):
            from app.api.reports import add_report

            await add_report(str(seen.id), "other", "")

        writers = [
            lambda seen: hiding.set_hidden(seen, True),
            lambda seen: hiding.set_hidden(seen, False),
            lambda seen: write_fields(seen, visibility="public", updated_at=utcnow()),
            lambda seen: _update_book(seen, status="parsed", word_count=11),
            lambda seen: end_reading(str(seen.id), seen.parse_job_id),
            lambda seen: enter_feed(str(seen.id), edition_id, utcnow()),
            lambda seen: saves.set_saved(str(reader.id), str(seen.id), True),
            report,
        ]
        for n, write in enumerate(writers):
            await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"visibility": "private"}})
            link = await _link(writer, book)
            seen = await LibraryBook.get(book.id)
            assert seen.share_link == link
            await _turn_off(writer, book)
            await write(seen)
            row = await _row(book)
            assert (row["share_link"], row["share_card"]) == (None, None), n

    _run(monkeypatch, tmp_path, scenario)


# --- no log and no cache has it ---


@needs_mongo
def test_a_link_is_in_no_log(monkeypatch, tmp_path, caplog):
    """The whole life of a link, with every logger at DEBUG."""

    async def scenario():
        writer = await _maker("writer")
        book = await _private(writer)
        async with await _as(None) as guest, await _as(writer) as maker:
            secrets = [(await _turn(maker, book, True)).json()]
            link = secrets[0]["link"]
            assert await _opens(guest, book, link)
            assert (await guest.get(f"/editions/{book.feed_edition_id}/pages/99", headers=_with(link))).status_code == 404
            assert (await guest.post(f"/books/{book.id}/report", headers=_with(link), json={"reason": link})).status_code == 422
            assert (await _press(guest, book)).status_code == 401
            await _turn_off(writer, book)
            assert not await _opens(guest, book, link)
            secrets.append((await _turn(maker, book, True)).json())
            await _switch(writer, book, "private")
            secrets.append((await _turn(maker, book, True)).json())
            assert (await maker.post(f"/books/{book.id}/remove")).json() == {"ok": True}
        said = [record.getMessage() + str(record.__dict__) for record in caplog.records]
        assert any("a manga was reported" in one for one in said)  # the log was listened to
        texts = [text for one in secrets for text in one.values()]
        assert len(set(texts)) == 6 and not [one for one in said if any(text in one for text in texts)]

    with caplog.at_level(logging.DEBUG):
        _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_refusal_and_a_fault_do_not_quote_the_link(monkeypatch, tmp_path):
    """A 422 names no value that was sent, and a row that can't be read is not quoted in the text of the error, which would
    stand in the log of the server."""

    async def scenario():
        from pydantic import ValidationError

        from app.documents import LibraryBook

        writer = await _maker("writer")
        book = await _private(writer)
        link = await _link(writer, book)
        card = (await _row(book))["share_card"]
        async with await _as(writer) as api:
            for path in (f"/books/{book.id}/link", f"/books/{book.id}/report"):
                answer = await api.post(path, headers=_with(link), json={"on": link, "reason": link})
                assert answer.status_code == 422 and link not in answer.text
        assert link not in repr(await LibraryBook.get(book.id)) and card not in repr(await LibraryBook.get(book.id))
        # The two last fields of an old row are the ones that came last: the end of a row is what such a text shows of it.
        fields = {"title": "", "share_link": "", "share_card": ""}
        rows = LibraryBook.get_motor_collection()
        await rows.update_one({"_id": book.id}, {"$unset": fields})
        await rows.update_one({"_id": book.id}, {"$set": {"share_card": card}})
        await rows.update_one({"_id": book.id}, {"$set": {"share_link": link}})
        with pytest.raises(ValidationError) as fault:
            await LibraryBook.get(book.id)
        assert "title" in str(fault.value)
        assert not any(text[n : n + 8] in str(fault.value) for text in (link, card) for n in range(36))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_no_cache_keeps_an_answer_that_a_link_can_change(monkeypatch, tmp_path):
    """Also not the refusals, and also not to who sends none: the headers do not tell the one from the other."""

    async def scenario():
        writer = await _maker("writer")
        private, public = await _private(writer), await _manga(writer)
        link = await _link(writer, private)
        async with await _as(None) as guest:
            for book, sent in ((private, link), (private, None), (private, "A" * 43), (public, None), (public, link)):
                answers = await _five(guest, str(book.id), book.feed_edition_id, sent)
                answers += [await guest.get("/links/me", headers=_with(sent))]
                answers += [await guest.get(f"/editions/{book.feed_edition_id}/pages/99", headers=_with(sent))]
                assert [answer.headers.get("cache-control") for answer in answers] == ["no-store"] * 7
            async with await _as(writer) as maker:  # the maker is told the link by these two, and a refusal is no exception
                for way, body in (("link", {"on": True}), ("visibility", {"visibility": "public"}), ("visibility", {"visibility": "private"})):
                    for api, status in ((maker, 200), (guest, 404)):
                        answer = await api.post(f"/books/{private.id if api is maker else 'f' * 24}/{way}", json=body)
                        assert (answer.status_code, answer.headers.get("cache-control")) == (status, "no-store"), (way, body)
            # the others say what they said before
            assert (await guest.get("/feed", headers=_with(link))).headers["cache-control"] == "private, no-cache"
            assert "cache-control" not in (await guest.get(f"/books/{public.id}/parts", headers=_with(link))).headers

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_of_the_site_may_send_the_header(monkeypatch, tmp_path):
    """On a local stack the pages and the API are two origins."""

    async def scenario():
        from app.main import app

        ask = {"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-share-link"}
        async with api_client(app, origin=None) as api:
            answer = await api.options("/links/me", headers={"Origin": ORIGIN, **ask})
            assert answer.status_code == 200 and "x-share-link" in answer.headers["access-control-allow-headers"].lower()
            other = await api.options("/links/me", headers={"Origin": "http://elsewhere.example.test", **ask})
            assert other.status_code == 400 and "access-control-allow-origin" not in other.headers

    _run(monkeypatch, tmp_path, scenario)


# --- the rows from before ---


@needs_mongo
def test_rows_from_before_and_the_two_indexes(monkeypatch, tmp_path):
    async def scenario():
        from beanie import init_beanie

        from app.documents import DOCUMENTS, LibraryBook

        writer = await _maker("writer")
        books = [await _private(writer), await _manga(writer), await _private(writer)]
        rows = LibraryBook.get_motor_collection()
        await rows.drop_indexes()
        for book in books[:2]:  # as the release before wrote them; the third has the two fields, with nothing in them
            await rows.update_one({"_id": book.id}, {"$unset": {"share_link": "", "share_card": ""}})
        await init_beanie(database=rows.database, document_models=DOCUMENTS)
        indexes = [one for one in (await rows.index_information()).values() if one["key"][0][0] in ("share_link", "share_card")]
        assert len(indexes) == 2 and all(one["unique"] and "partialFilterExpression" in one for one in indexes)
        async with await _as(writer) as api, await _as(None) as guest:
            assert (await api.get(f"/books/{books[0].id}")).json()["link"] is None
            assert (await guest.get(f"/books/{books[0].id}")).status_code == 404
            assert (await guest.get(f"/books/{books[1].id}")).status_code == 200
            assert (await _turn(api, books[0], False)).json() == NO_SECRET
            links = [await _link(writer, book) for book in (books[0], books[2])]
            assert await _opens(guest, books[0], links[0]) and await _opens(guest, books[2], links[1])
        plan = str((await rows.find({"share_link": links[0]}).explain())["queryPlanner"]["winningPlan"])
        assert "share_link_1" in plan and "COLLSCAN" not in plan

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_sample_package_brings_no_link(monkeypatch, tmp_path):
    """A package is exported from the row of a book, and a row has these fields now."""

    async def scenario():
        from app import samples
        from app.documents import LibraryBook

        site_owner = await make_user("owner")
        real, theirs = samples._load, {"share_link": "a" * 43, "share_card": "b" * 43}

        def exported_later(sample_id):
            data = real(sample_id)
            data["book"] |= theirs
            return data

        monkeypatch.setattr(samples, "_load", exported_later)
        for a_copy_is_there in (False, True):  # a new row, and one that the package is written into
            if a_copy_is_there:
                await LibraryBook.find_all().delete()
                copy = await _insert_book(site_owner, "private", pdf_hash=sorted(samples.sample_hashes())[0])
            ids = await samples.install_sample("andersen", site_owner)
            assert not a_copy_is_there or ids["book_id"] == str(copy.id)
            row = await _row(ids["book_id"])
            assert (row["share_link"], row["share_card"]) == (None, None)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_export_of_a_sample_leaves_the_link_out(monkeypatch, tmp_path):
    """What the script writes is a file of the public repository."""
    repo = Path(__file__).resolve().parents[2]
    sample, script = repo / "backend/samples/andersen", repo / "scripts/fixtures/export_sample.py"

    async def scenario():
        from app.documents import LibraryBook

        stored = json.loads(gzip.decompress((sample / "sample.json.gz").read_bytes()))
        database = LibraryBook.get_motor_collection().database
        rows = {"library_books": [stored["book"] | {"pdf_path": "x", "share_link": "a" * 43, "share_card": "b" * 43}],
                "book_sources": [stored["book_source"]], "editions": [stored["edition"]], "edition_artifacts": stored["artifacts"],
                "edition_pages": stored["pages"], "generation_jobs": stored["jobs"]}  # fmt: skip
        for name, some in rows.items():
            await database[name].insert_many([{**row, "_id": ObjectId(row["_id"])} for row in some])
        given = {"--mongo-url": MONGO_URL, "--db": database.name, "--pdf": sample / "andersen-four-tales.pdf", "--out": tmp_path / "out"}
        command = [sys.executable, script, *(str(one) for pair in given.items() for one in pair)]
        await asyncio.to_thread(subprocess.run, command, check=True, stdout=subprocess.DEVNULL)
        assert json.loads(gzip.decompress((tmp_path / "out/sample.json.gz").read_bytes())) == stored

    _run(monkeypatch, tmp_path, scenario)
