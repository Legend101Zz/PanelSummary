"""The site owner hides a manga: what changes, what stays, and that its maker cannot undo it.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import hashlib
import itertools
import json
from collections import Counter

import pytest

from helpers import api_client, make_user, run_scenario, sign_in
from test_delete_account import _stop_before_write, _Stopped
from test_feed import NOW, _ask, _edition, _maker, _manga
from test_kept_books import _processed_book
from test_ownership import _file, _insert_book, _pdf
from test_preflight import needs_mongo
from test_reports import NO_REPORT, _close, _list, _report
from test_saves import NOT_FOUND, _as, _InOrder, _save, _shelf

OWNER = "owner@example.test"
DATA = _pdf("the book that is hidden")
HASH = hashlib.sha256(DATA).hexdigest()


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_hiding", OWNER_EMAIL=OWNER, MAKING="open", UPLOADS_PER_DAY="1000")


async def _hide(api, book, hidden: bool = True) -> None:
    answer = await api.post(f"/books/{getattr(book, 'id', book)}/hidden", json={"hidden": hidden})
    assert (answer.status_code, answer.json()) == (200, {"hidden": hidden}), answer.text


async def _upload(api, data: bytes = DATA) -> dict:
    answer = await api.post("/upload", files=_file(data))
    assert answer.status_code == 200, answer.text
    return answer.json()["book"]


async def _remove(api, book) -> None:
    answer = await api.post(f"/books/{getattr(book, 'id', book)}/remove")
    assert (answer.status_code, answer.json()) == (200, {"ok": True}), answer.text


async def _row(book) -> dict | None:
    from bson import ObjectId

    from app.documents import LibraryBook

    return await LibraryBook.get_motor_collection().find_one({"_id": ObjectId(str(getattr(book, "id", book)))})


async def _remembered(person) -> list[str]:
    """The hashes on the person's row."""
    from app.documents import User

    return (await User.get_motor_collection().find_one({"_id": person.id})).get("hidden_pdfs", [])


# --- what hiding changes ---


@needs_mongo
def test_hiding_closes_the_book_to_others_and_changes_nothing_else(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, GenerationJob, Save

        site_owner, writer, reader = await make_user("owner"), await _maker("writer"), await _maker("reader")
        book = await _manga(writer, 5, status="drawing", title="hidden or not")
        await _manga(reader, 0, title="another"), await _manga(reader, 10, title="newer")
        job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=book.feed_edition_id, status="running", started_by=str(writer.id))
        await job.insert()
        urls = [f"/books/{book.id}", f"/editions/{book.feed_edition_id}", f"/editions/{book.feed_edition_id}/pages/1", f"/jobs/{job.id}"]

        async def rows() -> list:
            found = [await model.get_motor_collection().find().to_list(None) for model in (Edition, GenerationJob, Save)]
            return [*found, {key: value for key, value in (await _row(book)).items() if key not in ("hidden_at", "updated_at")}]

        async with await _as(site_owner) as owner, await _as(writer) as maker, await _as(reader) as other, await _as(None) as guest:
            await _save(other, book)
            before, feed, shelf = await rows(), await _ask(guest), await _shelf(other)
            assert [item["title"] for item in feed["items"]] == ["newer", "hidden or not", "another"]
            for _ in range(2):  # hiding what is hidden is fine
                await _hide(owner, book)
                assert (await _row(book))["hidden_at"] is not None and await rows() == before
                assert [[(await api.get(url)).status_code for url in urls] for api in (guest, other)] == [[404] * 4] * 2
                assert [[(await api.get(url)).status_code for url in urls] for api in (maker, owner)] == [[200] * 4] * 2
                assert [item["title"] for item in (await _ask(guest))["items"]] == ["newer", "another"]
                assert await _shelf(other) == []
            for _ in range(2):
                await _hide(owner, book, False)
                assert (await _row(book))["hidden_at"] is None and await rows() == before
                assert await _ask(guest) == feed and await _shelf(other) == shelf == ["hidden or not"]  # in its old place
            assert await _remembered(writer) == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_part_that_is_drawn_while_the_book_is_hidden(monkeypatch, tmp_path):
    """The run goes on: when the book is shown again, it stands where the new part puts it."""

    async def scenario():
        from app.feed import enter_feed

        writer = await _maker("writer")
        book, _ = await _manga(writer, 0, title="hidden"), await _manga(writer, 5, title="another")
        async with await _as(await make_user("owner")) as owner, await _as(None) as guest:
            await _hide(owner, book)
            part = await _edition(book)
            await enter_feed(str(book.id), part, NOW.replace(hour=20))
            assert [item["title"] for item in (await _ask(guest))["items"]] == ["another"]
            await _hide(owner, book, False)
            assert [(item["title"], item["edition_id"] == part) for item in (await _ask(guest))["items"]] == [("hidden", True), ("another", False)]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_maker_can_choose_but_not_show(monkeypatch, tmp_path):
    """Public or private is theirs to say, and holds when the book is shown again. Until then the view of the book tells
    them: private, and hidden."""

    async def scenario():
        writer = await _maker("writer")
        book = await _manga(writer)
        async with await _as(await make_user("owner")) as owner, await _as(writer) as maker, await _as(None) as guest:
            for choice, later in (("private", 404), ("public", 200)):
                await _hide(owner, book)
                hidden_at = (await _row(book))["hidden_at"]
                answer = await maker.post(f"/books/{book.id}/visibility", json={"visibility": choice})
                assert answer.status_code == 200
                for view in (answer.json(), (await maker.get(f"/books/{book.id}")).json(), (await maker.get("/books")).json()[0]):
                    assert (view["visibility"], view["hidden"]) == ("private", True)
                assert (await _row(book))["hidden_at"] == hidden_at and (await guest.get(f"/books/{book.id}")).status_code == 404
                await _hide(owner, book, False)
                assert (await guest.get(f"/books/{book.id}")).status_code == later

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_hiding_closes_the_report(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book, quiet = await _manga(writer, title="reported"), await _manga(writer, title="not reported")
        async with await _as(await make_user("owner")) as owner, await _as(None) as guest, await _as(writer) as maker:
            await _report(guest, book, "harmful")
            await _hide(owner, book)
            assert [(one["open"], one["hidden"]) for one in await _list(owner)] == [(False, True)]
            await _hide(owner, book, False)  # which opens nothing
            assert [(one["open"], one["hidden"]) for one in await _list(owner)] == [(False, False)]
            await _hide(owner, quiet)
            assert len(await _list(owner)) == 1  # and hiding makes no report
            assert (await _close(owner, quiet, NOW.isoformat())).json() == NO_REPORT
            await _report(maker, quiet, note="why?")  # its maker can still read it, so they can write to the site owner
            assert [(one["title"], one["open"], one["hidden"]) for one in await _list(owner)][0] == ("not reported", True, True)
            await _hide(owner, quiet, False)  # which closes nothing either
            assert [(one["title"], one["open"], one["hidden"]) for one in await _list(owner)][0] == ("not reported", True, False)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_what_the_site_owner_may_send(monkeypatch, tmp_path):
    async def scenario():
        writer = await _maker("writer")
        book = await _manga(writer)
        async with await _as(await make_user("owner")) as owner:
            for body in (b"", b"{", b"\xff", b"null", b"[]", b"{}", b'{"hidden": null}', b'{"hidden": "perhaps"}', b'{"hidden": true, "why": "x"}'):
                answer = await owner.post(f"/books/{book.id}/hidden", content=body)
                assert answer.status_code == 422 and answer.json()["detail"][0]["loc"][0] == "body", body
            assert (await _row(book))["hidden_at"] is None
            for nobodys in ("f" * 24, "nothing"):
                answer = await owner.post(f"/books/{nobodys}/hidden", json={"hidden": True})
                assert (answer.status_code, answer.json()) == (404, NOT_FOUND)

    _run(monkeypatch, tmp_path, scenario)


# --- hiding outlives a removal ---


@needs_mongo
@pytest.mark.parametrize("processed", [False, True])
def test_a_hidden_book_that_is_removed_and_added_again_is_hidden(monkeypatch, tmp_path, processed):
    async def scenario():
        from app.documents import LibraryBook
        from app.feed import enter_feed

        site_owner, writer, other = await make_user("owner"), await _maker("writer"), await _maker("other")
        inserted, real_insert = [], LibraryBook.insert

        async def seen(book, *args, **kwargs):
            inserted.append(book.hidden_at)
            return await real_insert(book, *args, **kwargs)

        monkeypatch.setattr(LibraryBook, "insert", seen)
        async with await _as(site_owner) as owner, await _as(writer) as maker, await _as(other) as somebody, await _as(None) as guest:
            if processed:
                first = (await _processed_book(writer, pdf_hash=HASH))[0]
            else:
                first = (await _upload(maker))["id"]
            await _hide(owner, first)
            assert await _remembered(writer) == []  # the book itself says it, as long as it is there
            await _remove(maker, first)
            assert await _remembered(writer) == [HASH]

            inserted.clear()
            again = await _upload(maker)
            assert (again["visibility"], again["hidden"]) == ("private", True)
            assert len(inserted) == 1 and inserted[0] is not None  # from the very first write
            assert (await guest.get(f"/books/{again['id']}")).status_code == 404
            await enter_feed(again["id"], await _edition(await LibraryBook.get(again["id"])), NOW)
            assert (await _ask(guest))["items"] == [] and (await _ask(maker))["items"] == []
            assert (await maker.post(f"/books/{again['id']}/visibility", json={"visibility": "public"})).json()["hidden"] is True

            theirs = await _upload(somebody)  # another person's copy of that PDF
            assert (theirs["visibility"], theirs["hidden"]) == ("public", False) and await _remembered(other) == []
            await enter_feed(theirs["id"], await _edition(await LibraryBook.get(theirs["id"])), NOW)
            assert (await guest.get(f"/books/{theirs['id']}")).status_code == 200

            await _remove(maker, again["id"])  # a second time
            assert await _remembered(writer) == [HASH]
            again = await _upload(maker)
            assert again["hidden"] is True
            await enter_feed(again["id"], await _edition(await LibraryBook.get(again["id"])), NOW)
            assert (await guest.get(f"/books/{again['id']}")).status_code == 404

            await _hide(owner, again["id"], False)
            assert await _remembered(writer) == [] and (await guest.get(f"/books/{again['id']}")).status_code == 200
            await _remove(maker, again["id"])
            assert await _remembered(writer) == []  # what is not hidden leaves nothing
            assert (await _upload(maker))["hidden"] is False

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_each_pdf_is_remembered_for_itself(monkeypatch, tmp_path):
    async def scenario():
        writer, others = await _maker("writer"), [_pdf("a second book"), _pdf("a third book")]
        async with await _as(await make_user("owner")) as owner, await _as(writer) as maker:
            for data in (DATA, others[0]):
                book = await _upload(maker, data)
                await _hide(owner, book["id"])
                await _remove(maker, book["id"])
            assert (await _upload(maker, others[1]))["hidden"] is False  # a book that nobody hid
            await _hide(owner, (await _upload(maker))["id"], False)
            assert await _remembered(writer) == [hashlib.sha256(others[0]).hexdigest()]
            assert (await _upload(maker, others[0]))["hidden"] is True

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_maker_is_told_by_the_view_of_the_book_alone(monkeypatch, tmp_path):
    """Every answer to the maker and to others is the same with the hash on the maker's row and without it."""

    async def scenario():
        writer = await _maker("writer")
        book = await _insert_book(writer, pdf_hash=HASH, with_pdf=True)
        async with await _as(await make_user("owner")) as owner, await _as(writer) as maker, await _as(None) as guest:
            paths = ["/auth/me", "/books", "/books?scope=public", "/books?scope=saved", "/feed", "/status"]

            async def everything() -> list[str]:
                return [(await api.get(path)).text for api in (owner, maker) for path in paths]

            await _hide(owner, book)
            await _remove(maker, book)
            with_it = await everything()
            await _hide_nothing_any_more(writer)
            assert await everything() == with_it and HASH not in str(with_it)
            assert (await guest.get(f"/books/{book.id}")).json() == NOT_FOUND

    _run(monkeypatch, tmp_path, scenario)


async def _hide_nothing_any_more(person) -> None:
    from app.documents import User

    done = await User.get_motor_collection().update_one({"_id": person.id, "hidden_pdfs": HASH}, {"$set": {"hidden_pdfs": []}})
    assert done.matched_count == 1


@needs_mongo
@pytest.mark.parametrize("processed", [False, True])
def test_a_removal_that_stops_before_any_write_undoes_no_hiding(monkeypatch, tmp_path, processed):
    """Stopped, repeated when the book is still there, and the PDF added again: hidden each time."""

    async def scenario():
        from app.deletion import let_go
        from app.documents import LibraryBook

        site_owner, stopped_at = await make_user("owner"), []
        async with await _as(site_owner) as owner:
            for number in itertools.count(1):
                writer = await _maker(f"writer{number}")
                if processed:
                    book = (await _processed_book(writer, pdf_hash=HASH))[0]
                else:
                    book = await _insert_book(writer, pdf_hash=HASH, with_pdf=True)
                await _hide(owner, book)
                with monkeypatch.context() as patched:
                    writes = _stop_before_write(patched, number)
                    try:
                        await let_go(await LibraryBook.get(book.id))
                    except _Stopped:
                        stopped_at.append(writes[-1])
                    else:
                        break
                async with await _as(writer) as maker:
                    if (row := await _row(book)) is not None:
                        assert row["hidden_at"] is not None, stopped_at[-1]
                        await _remove(maker, book)
                    assert await _remembered(writer) == [HASH], stopped_at[-1]
                    assert (await _upload(maker))["hidden"] is True, stopped_at[-1]
        assert {"User.update_one", "LibraryBook.delete_one"} <= set(stopped_at)

    _run(monkeypatch, tmp_path, scenario)


# --- every order of events ---

_OF_A_REMOVAL = {"library_books.find_one_and_update", "library_books.delete_one", "library_books.update_one", "users.update_one"}


async def _presses_and_removals(in_order: _InOrder, hidden_before: bool, presses: str, removals: int) -> Counter:
    """The site owner presses, one after the other, while the maker removes the book, once or more at the same moment. All
    orders, each cut off after each command, too. A book that is hidden when it goes is remembered, always."""
    from app import deletion, hiding
    from app.documents import User
    from app.writes import RowGone

    seen, orders = Counter(), [""]
    for n, order in enumerate(orders):  # it grows
        writer = await _maker(f"writer{n}")
        book = await _insert_book(writer, hidden_at=NOW if hidden_before else None)
        done: list[str] = []

        async def owner():
            for press in presses.split():
                await hiding.set_hidden(book.model_copy(), press == "hide")  # as a request that read the book long ago
                done.append(press)

        async def look(tasks) -> list[str]:
            there, press = await _row(book), tasks["o"]
            refused = press.exception() if press.done() else None
            assert refused is None or isinstance(refused, RowGone), order
            assert all(task.exception() is None for who, task in tasks.items() if who != "o" and task.done()), order
            if there is not None:  # it was cut off: the maker removes the book again, as it is now
                hidden = there["hidden_at"] is not None
                await deletion.let_go(book)
                assert await _row(book) is None
                seen["removed again"] += 1
            else:
                last = [hidden_before, *(one == "hide" for one in done)][-1]
                # Showing takes two writes. Cut off between them, or refused at the second, it has shown nothing, but
                # the hash is gone: that is what the site owner wanted.
                half_shown = len(done) < len(presses.split()) and presses.split()[len(done)] == "show"
                hidden = last and not half_shown
            remembered = await _remembered(writer) == [book.pdf_hash]
            assert remembered or not hidden, (order, done)
            assert not remembered or hidden_before or "hide" in done, (order, done)  # it was hidden at some time
            assert (await hiding.from_the_start(writer, book.pdf_hash) is not None) == remembered
            seen["hidden"] += hidden
            seen["refused"] += refused is not None
            seen["shown, and still remembered"] += remembered and done[-1:] == ["show"]
            return [who for who, task in tasks.items() if not task.done()]

        works = {"o": owner} | {str(n): lambda: deletion.let_go(book) for n in range(removals)}
        orders += [order + who for who in await in_order.run(order, works, look)]
        await User.get_motor_collection().delete_one({"_id": writer.id})
    seen["orders"] = len(orders)
    return seen


@needs_mongo
@pytest.mark.parametrize(
    "hidden_before, presses, removals",
    [(False, "hide", 1), (True, "hide", 1), (True, "show", 1), (True, "show hide", 1), (False, "hide show", 1)],
)
def test_the_site_owner_and_a_removal_in_every_order(monkeypatch, tmp_path, hidden_before, presses, removals):
    async def scenario():
        seen = await _presses_and_removals(_InOrder(monkeypatch, _OF_A_REMOVAL), hidden_before, presses, removals)
        assert seen["orders"] > 10 and seen["hidden"] and seen["refused"] and seen["removed again"], seen

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_showing_that_is_cut_off(monkeypatch, tmp_path):
    """The book is still hidden then, and says so: another press shows it, and nothing is left on the maker's row."""

    async def scenario():
        from app import hiding
        from app.documents import LibraryBook

        writer = await _maker("writer")
        async with await _as(await make_user("owner")) as owner, await _as(writer) as maker:
            first = await _upload(maker)
            await _hide(owner, first["id"])
            await _remove(maker, first["id"])
            book = await LibraryBook.get((await _upload(maker))["id"])

            async def look(_tasks):
                assert (await maker.get(f"/books/{book.id}")).json()["hidden"] is True
                await _hide(owner, book, False)
                assert (await maker.get(f"/books/{book.id}")).json()["hidden"] is False and await _remembered(writer) == []

            await _InOrder(monkeypatch, _OF_A_REMOVAL).run("o", {"o": lambda: hiding.set_hidden(book, False)}, look)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_upload_and_a_removal_in_every_order(monkeypatch, tmp_path):
    """The maker removes the hidden book and adds its PDF again at the same moment: the book that they have is hidden."""

    async def scenario():
        from app import deletion
        from app.documents import LibraryBook, User

        that_matter = {
            "library_books.find_one", "library_books.find_one_and_update", "library_books.insert_one", "library_books.delete_one",
            "users.update_one", "users.count_documents",
        }  # fmt: skip
        in_order, seen = _InOrder(monkeypatch, that_matter), Counter()
        orders = [""]
        for n, order in enumerate(orders):  # it grows
            writer = await _maker(f"writer{n}")
            book = await _insert_book(writer, pdf_hash=HASH, hidden_at=NOW)

            async with await _as(writer) as maker:

                async def look(tasks) -> list[str]:
                    rows = await LibraryBook.get_motor_collection().find({"owner_id": str(writer.id)}).to_list(None)
                    assert all(row["hidden_at"] is not None for row in rows) and len(rows) <= 1, order
                    if tasks["u"].done():
                        assert tasks["u"].result()["hidden"] is True, order
                        seen["cached" if tasks["u"].result()["id"] == str(book.id) else "new"] += 1
                    return [who for who, task in tasks.items() if not task.done()]

                orders += [order + who for who in await in_order.run(order, {"u": lambda: _upload(maker), "r": lambda: deletion.let_go(book)}, look)]
            await LibraryBook.get_motor_collection().delete_many({})
            await User.get_motor_collection().delete_one({"_id": writer.id})
        assert seen["cached"] and seen["new"], seen

    _run(monkeypatch, tmp_path, scenario)


# --- really at the same time ---


@needs_mongo
def test_presses_that_meet(monkeypatch, tmp_path):
    async def scenario():
        async with await _as(await make_user("owner")) as owner, await _as(None) as guest:
            for n in range(12):
                writer = await _maker(f"writer{n}")
                data = _pdf(f"book {n}")
                async with await _as(writer) as maker:
                    book = (await _upload(maker, data))["id"]
                    if n % 2:  # the site owner hides it while it is removed
                        press = owner.post(f"/books/{book}/hidden", json={"hidden": True})
                        answers = await asyncio.gather(*([press, maker.post(f"/books/{book}/remove")][:: 1 if n % 4 == 1 else -1]))
                        hidden = {answer.request.url.path[-6:]: answer.status_code for answer in answers}["hidden"] == 200
                    else:  # it is hidden, and is removed and added at once
                        await _hide(owner, book)
                        hidden = True
                        sent = [maker.post(f"/books/{book}/remove"), *(maker.post("/upload", files=_file(data)) for _ in range(3))]
                        answers = await asyncio.gather(*sent)
                    assert {answer.status_code for answer in answers} <= {200, 404, 429}
                    now = await _upload(maker, data)
                    assert now["hidden"] is hidden, n
                    assert (await guest.get(f"/books/{now['id']}")).status_code == (404 if hidden else 200)

    _run(monkeypatch, tmp_path, scenario)


# --- it goes with the account ---


async def _everything_stored() -> str:
    from app.documents import User

    database = User.get_motor_collection().database
    return json.dumps({name: await database[name].find().to_list(None) for name in await database.list_collection_names()}, default=str)


@needs_mongo
def test_an_account_takes_it_along(monkeypatch, tmp_path):
    """Also one that ends while the PDF is added again. Who comes back with the same Google account is a new person: the
    book that they add is not hidden."""

    async def scenario():
        async with await _as(await make_user("owner")) as owner:
            for n in range(6):
                writer = await _maker("writer")
                async with await _as(writer) as maker:
                    book = await _upload(maker)
                    await _hide(owner, book["id"])
                    await _remove(maker, book["id"])
                    assert await _remembered(writer) == [HASH]
                    leaves = maker.post("/auth/delete", json={"handle": "writer"})
                    if n:
                        answers = await asyncio.gather(*([leaves, maker.post("/upload", files=_file(DATA))][:: 1 if n % 2 else -1]))
                        assert {answer.status_code for answer in answers} <= {200, 401, 404}
                    else:
                        assert (await leaves).json() == {"ok": True}
                left = await _everything_stored()
                assert str(writer.id) not in left and HASH not in left
            async with api_client((await _app()), token=await sign_in(await _maker("writer"))) as maker:
                assert (await _upload(maker))["hidden"] is False

    _run(monkeypatch, tmp_path, scenario)


async def _app():
    from app.main import app

    return app


@needs_mongo
def test_a_removal_for_a_person_who_is_gone_writes_nothing_about_them(monkeypatch, tmp_path):
    """The last pass of an account deletion, and an upload that finds its person gone, remove a hidden book too."""

    async def scenario():
        from app.deletion import let_go
        from app.documents import User

        writer = await _maker("writer")
        books = [await _insert_book(writer, hidden_at=NOW), (await _processed_book(writer, hidden_at=NOW))[0]]
        nobodys = await _insert_book(None, hidden_at=NOW)
        await User.get_motor_collection().delete_one({"_id": writer.id})
        for book in (*books, nobodys):
            await let_go(book)
        assert await User.find_all().count() == 0 and str(writer.id) not in await _everything_stored()

    _run(monkeypatch, tmp_path, scenario)
