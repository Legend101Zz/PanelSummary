"""One person cannot fill the line of the PDF process (app/turns.py): two calls at a time, and twenty more wait outside.

A function that sleeps, or waits for the test, stands in for a heavy page. Needs a MongoDB at $TEST_MONGODB_URL
(throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections import Counter
from pathlib import Path

import pytest

from app.pdf_process import in_pdf_process
from helpers import api_client, make_user, owner_client, run_scenario, sign_in
from test_ownership import _insert_book
from test_pdf_process import count_that_is_noted, new_line, page_that_takes_long, page_that_waits
from test_preflight import needs_mongo

TOO_MANY = (503, {"detail": "Too many pages are being drawn right now. Try again in a moment."})


def _run(monkeypatch, tmp_path, scenario):
    new_line(monkeypatch)
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_turns", OWNER_EMAIL="owner@example.test")


@pytest.fixture(autouse=True)
def _nothing_is_left_behind():
    from app import turns

    yield
    assert turns._PEOPLE == {}


async def _until(true, within: float = 5.0) -> None:
    async with asyncio.timeout(within):
        while not true():
            await asyncio.sleep(0.005)


def _pages_in_place_of_drawing(monkeypatch, page):
    """``page`` draws, for books and samples. Answers a function that lists what was begun: "<cache folder> <page>"."""
    from app.api import library, samples
    from app.settings import get_settings

    begun = get_settings().pdf_dir / "begun"
    begun.parent.mkdir(parents=True, exist_ok=True)
    for module in (library, samples):
        monkeypatch.setattr(module, "draw_page", page)
    return lambda: begun.read_text().splitlines() if begun.exists() else []


async def _a_member_with_a_book(app, **fields):
    member = await make_user("member", **fields)
    book = await _insert_book(member, "private", with_pdf=True)
    await book.set({"page_count": 60})
    return api_client(app, token=await sign_in(member)), f"/books/{book.id}/pdf/page"


@contextlib.asynccontextmanager
async def _asked(api, url, pages):
    """These pages, asked for all at once. What is still open at the end is cancelled."""
    asked = [asyncio.create_task(api.get(f"{url}/{page}")) for page in pages]
    try:
        yield asked
    finally:
        for one in asked:
            one.cancel()
        await asyncio.gather(*asked, return_exceptions=True)


def _requests() -> Counter:
    from app import turns

    return Counter({who: person.requests for who, person in turns._PEOPLE.items()})


@needs_mongo
def test_one_person_with_41_requests_does_not_hold_up_another(monkeypatch, tmp_path):
    """The other one asks for a page of the same book: it counts who asks, not whose book it is."""

    async def scenario():
        from app.main import app

        begun = _pages_in_place_of_drawing(monkeypatch, page_that_takes_long)
        many, url = await _a_member_with_a_book(app)
        async with many, await owner_client(app) as other, _asked(many, url, range(1, 42)) as asked:
            await _until(lambda: len(begun()) == 2)
            answer = await other.get(f"{url}/60")
            assert answer.status_code == 200 and answer.content.startswith(b"\x89PNG")
            # the page that ran, one that waited in the line before, and then this one
            assert [line.split()[1] for line in begun()].index("60") <= 3, begun()
            refused = [one.result() for one in asked if one.done() and one.result().status_code != 200]
            assert [(one.status_code, one.json()) for one in refused] == [TOO_MANY] * (41 - 22)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_23rd_request_is_refused_until_another_one_is_done_or_cancelled(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.settings import get_settings

        begun = _pages_in_place_of_drawing(monkeypatch, page_that_waits)
        api, url = await _a_member_with_a_book(app)
        async with api, _asked(api, url, [1]) as asked:
            await _until(begun)
            for others in (range(2, 3), range(3, 23)):  # one after the other: who runs, who is in the line, who is not
                asked += [asyncio.create_task(api.get(f"{url}/{page}")) for page in others]
                await _until(lambda: sum(_requests().values()) == len(asked))
            for _ in range(2):
                answer = await api.get(f"{url}/23")
                assert (answer.status_code, answer.json()) == TOO_MANY

            for gone in (asked[-1], asked[0]):  # one that waits outside the line, and the one that runs
                gone.cancel()
                await _until(lambda: sum(_requests().values()) == 21)
                asked.append(asyncio.create_task(api.get(f"{url}/{30 + len(asked)}")))
                await _until(lambda: sum(_requests().values()) == 22)
                assert (await api.get(f"{url}/23")).status_code == 503
            (get_settings().pdf_dir / "go").touch()
            answers = await asyncio.gather(*asked, return_exceptions=True)
            assert Counter(getattr(answer, "status_code", "cancelled") for answer in answers) == {200: 22, "cancelled": 2}
            assert (await api.get(f"{url}/23")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_and_its_two_neighbours_all_come_back(monkeypatch, tmp_path):
    """What the source reader asks for. Never more than two of them are in the line."""

    async def scenario():
        from app.api import library
        from app.main import app

        _pages_in_place_of_drawing(monkeypatch, page_that_takes_long)
        in_line, most = [], []

        async def watched(*args, **kwargs):
            in_line.append(1)
            most.append(len(in_line))
            try:
                return await in_pdf_process(*args, **kwargs)
            finally:
                in_line.pop()

        monkeypatch.setattr(library, "in_pdf_process", watched)
        api, url = await _a_member_with_a_book(app)
        async with api, _asked(api, url, (7, 8, 6)) as asked:
            assert [answer.status_code for answer in await asyncio.gather(*asked)] == [200] * 3
        assert max(most) == 2

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_all_who_ask_for_the_sample_are_one_person(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.settings import get_settings

        begun = _pages_in_place_of_drawing(monkeypatch, page_that_waits)
        api, url = await _a_member_with_a_book(app)
        sample = "/samples/andersen/pdf/page"
        async with api, api_client(app) as guest, _asked(guest, sample, range(1, 23)):
            await _until(lambda: sum(_requests().values()) == 22 and begun())
            answer = await guest.get(f"{sample}/23")
            assert (answer.status_code, answer.json()) == TOO_MANY
            async with _asked(api, url, (1,)) as mine:
                await _until(lambda: sorted(_requests().values()) == [1, 22])
                (get_settings().pdf_dir / "go").touch()
                assert (await mine[0]).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_nobody_waits_for_any_more_is_not_drawn(monkeypatch, tmp_path):
    """The web server does not end the request of a browser that went away: it is asked when the turn comes."""

    async def scenario():
        from app.main import app
        from app.settings import get_settings
        from app.sessions import session_cookie_name

        begun = _pages_in_place_of_drawing(monkeypatch, page_that_waits)
        api, url = await _a_member_with_a_book(app)
        cookie = f"{session_cookie_name()}={api.cookies[session_cookie_name()]}".encode()
        async with api, _asked(api, url, (1, 2)) as asked:
            await _until(lambda: sum(_requests().values()) == 2 and begun())
            said = []

            async def left():
                return {"type": "http.disconnect"}

            async def answer(message):
                said.append(message)

            scope = {
                "type": "http", "http_version": "1.1", "method": "GET", "scheme": "http", "path": f"{url}/3",
                "raw_path": f"{url}/3".encode(), "query_string": b"", "root_path": "", "client": None, "server": ("api", 80),
                "headers": [(b"host", b"api"), (b"cookie", cookie)],
            }  # fmt: skip
            gone = asyncio.create_task(app(scope, left, answer))
            await _until(lambda: sum(_requests().values()) == 3)
            (get_settings().pdf_dir / "go").touch()
            assert [one.status_code for one in await asyncio.gather(*asked)] == [200] * 2
            await gone
        assert said[0]["status"] == 503 and sorted(line.split()[1] for line in begun()) == ["1", "2"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_drawn_while_a_request_waited_for_its_turn_takes_no_place_in_the_line(monkeypatch, tmp_path):
    async def scenario():
        from app.api import library
        from app.main import app

        calls = []

        async def counted(*args, **kwargs):
            calls.append(1)
            return await in_pdf_process(*args, **kwargs)

        monkeypatch.setattr(library, "in_pdf_process", counted)
        api, url = await _a_member_with_a_book(app)
        async with api, _asked(api, url, [1] * 20) as asked:
            assert {answer.status_code for answer in await asyncio.gather(*asked)} == {200}
        assert len(calls) == 2  # both that were let in at once

    _run(monkeypatch, tmp_path, scenario)


# --- a book that was never read is counted once ---


@needs_mongo
@pytest.mark.parametrize("pages", [0, 1])
def test_the_pages_of_a_failed_book_are_counted_once_and_shown_nowhere(monkeypatch, tmp_path, pages):
    """A PDF can be slow to open and have no page at all."""

    async def scenario():
        from app.api import library
        from app.documents import LibraryBook
        from app.main import app

        api, url = await _a_member_with_a_book(app)
        book = await LibraryBook.find_one()
        await book.set({"page_count": 0, "status": "failed", "error": "We could not read this PDF. It may be damaged."})
        tries = Path(book.pdf_path).with_suffix(".tries")
        monkeypatch.setattr(library, "count_pages", count_that_is_noted)
        if not pages:
            Path(book.pdf_path).write_bytes(b"%PDF-1.7\n1 0 obj\n<</Type/Catalog>>\nendobj\ntrailer\n<</Root 1 0 R>>\n")
        async with api:
            before = [(await api.get(path)).json() for path in ("/books", f"/books/{book.id}")]
            info = url.replace("/page", "/info")
            answers = await asyncio.gather(*(api.get(info) for _ in range(12)))
            assert [(a.status_code, a.json()["total_pages"]) for a in answers] == [(200, pages)] * 12
            assert len(tries.read_text().splitlines()) <= 2  # those that were let in at once
            tries.unlink()
            assert (await api.get(info)).json()["total_pages"] == pages
            assert (await api.get(f"{url}/2")).status_code == 404
            assert not tries.exists()
            assert [(await api.get(path)).json() for path in ("/books", f"/books/{book.id}")] == before

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("meanwhile", ["read", "deleted"])
def test_a_count_is_stored_only_on_a_row_that_still_needs_it(monkeypatch, tmp_path, meanwhile):
    async def scenario():
        from app.api import library
        from app.documents import LibraryBook
        from app.main import app

        api, url = await _a_member_with_a_book(app)
        book = await LibraryBook.find_one()
        await book.set({"page_count": 0, "status": "parsing"})

        async def then(*args, **kwargs):
            total = await in_pdf_process(*args, **kwargs)
            if meanwhile == "read":
                await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"page_count": 1, "status": "parsed"}})
            else:
                await LibraryBook.get_motor_collection().delete_one({"_id": book.id})
            return total

        monkeypatch.setattr(library, "in_pdf_process", then)
        async with api:
            answer = await api.get(url.replace("/page", "/info"))
        row = await LibraryBook.get_motor_collection().find_one({"_id": book.id})
        if meanwhile == "read":
            assert answer.json()["total_pages"] == 1 and (row["page_count"], row.get("counted_pages")) == (1, None)
        else:
            assert answer.status_code == 404 and row is None

    _run(monkeypatch, tmp_path, scenario)
