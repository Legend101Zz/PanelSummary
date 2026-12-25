"""Deleting an account keeps the processed books, with no owner and seen by nobody (v0.4 step 3, task 4).

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import json
import logging

import pytest

from helpers import api_client, claim_next, make_user, run_scenario, sign_in
from test_ownership import _insert_book, _pdf
from test_preflight import needs_mongo

OWNER = "owner@example.test"
SUB = "google-sub-sample-reader"
FILE_NAME = "Sample_Reader-private-notes.pdf"
FILE_TITLE = "Sample Reader private notes"  # what the upload makes of the file name


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_kept", OWNER_EMAIL=OWNER)


async def _leaver(**fields):
    return await make_user("member", **{"google_sub": SUB, "handle": "leaving_reader", **fields})


async def _processed_book(owner, *, pdf_hash=None, title="A book", **fields):
    """A book with an edition that has reading notes (and one that has none), jobs, a page cache and its PDF."""
    from app.documents import BookSource, BookUnderstanding, Edition, EditionArtifact, EditionPage, GenerationJob
    from app.settings import get_settings

    me = str(owner.id)
    book = await _insert_book(owner, "public", title=title, pdf_hash=pdf_hash, with_pdf=True, parser="test", **fields)
    book_id = str(book.id)
    await BookSource(book_id=book_id, parser="test", content_hash="c").insert()
    edition = Edition(book_id=book_id, status="drawing", started_by=me)
    await edition.insert()
    job = GenerationJob(kind="generate", book_id=book_id, edition_id=str(edition.id), status="running", started_by=me)
    await job.insert()
    await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"job_id": str(job.id)}})
    await GenerationJob(kind="parse", book_id=book_id, status="succeeded", started_by=me).insert()
    for kind in ("understanding", "plan"):
        await EditionArtifact(edition_id=str(edition.id), kind=kind, schema_id="s", content={}, content_hash="h", receipt={}).insert()
    await BookUnderstanding(book_id=book_id, version=1, understanding={}, edition_id=str(edition.id)).insert()
    await EditionPage(edition_id=str(edition.id), page_number=1, section_id="s1", status="accepted", svg="<svg/>", spec={"a": 1}).insert()
    unread = Edition(book_id=book_id, status="failed", started_by=me)
    await unread.insert()
    await EditionPage(edition_id=str(unread.id), page_number=1, section_id="s1").insert()
    cache = get_settings().cache_dir / book_id
    cache.mkdir(parents=True)
    (cache / "page-1-2.0.png").write_bytes(b"png")
    return book, edition, unread, job


async def _assert_kept(book, edition, unread) -> None:
    """The book is cut loose: what was read and drawn is there, and nothing that leads to a person."""
    from app.documents import (
        BookSource,
        BookUnderstanding,
        Edition,
        EditionArtifact,
        EditionPage,
        GenerationJob,
        KeptBook,
        LibraryBook,
    )
    from app.settings import get_settings

    book_id, edition_id = str(book.id), str(edition.id)
    assert await LibraryBook.get(book.id) is None
    row = await KeptBook.get_motor_collection().find_one({"_id": book.id})
    assert sorted(row) == ["_id", "kept_at", "page_count", "parser", "pdf_hash", "pdf_path", "word_count"]
    assert (row["pdf_hash"], row["pdf_path"], row["parser"]) == (book.pdf_hash, book.pdf_path, "test")
    assert (row["page_count"], row["word_count"]) == (1, 10)
    assert [str(e.id) for e in await Edition.find(Edition.book_id == book_id).to_list()] == [edition_id]
    kept = await Edition.get(edition.id)
    assert (kept.started_by, kept.job_id, kept.status) == (None, None, "cancelled")
    page = await EditionPage.find_one(EditionPage.edition_id == edition_id)
    assert (page.svg, page.spec) == ("<svg/>", {"a": 1})
    assert await EditionArtifact.find(EditionArtifact.edition_id == edition_id).count() == 2
    assert await BookUnderstanding.find(BookUnderstanding.book_id == book_id).count() == 1
    assert await BookSource.find(BookSource.book_id == book_id).count() == 1
    assert (get_settings().pdf_dir / f"{book.pdf_hash}.pdf").is_file()
    assert await GenerationJob.find(GenerationJob.book_id == book_id).count() == 0
    for model in (EditionPage, EditionArtifact):
        assert await model.find({"edition_id": str(unread.id)}).count() == 0
    assert not (get_settings().cache_dir / book_id).exists()


async def _delete_over_http(user):
    from app.main import app

    async with api_client(app, token=await sign_in(user)) as api:
        answer = await api.post("/auth/delete", json={"handle": user.handle})
    assert answer.status_code == 200, answer.text


@needs_mongo
def test_a_processed_book_is_kept_and_cut_loose(monkeypatch, tmp_path):
    async def scenario():
        me = await _leaver()
        book, edition, unread, _ = await _processed_book(me)
        await _delete_over_http(me)
        await _assert_kept(book, edition, unread)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nothing_kept_names_the_person(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.documents import User

        me = await _leaver(free_pages_used=3, picture_url="https://example.test/me.png")
        book, _, _, job = await _processed_book(me, title=FILE_TITLE, original_filename=FILE_NAME)
        await sign_in(me)
        caplog.set_level(logging.INFO)
        await _delete_over_http(me)

        database = User.get_motor_collection().database
        dump = {name: await database[name].find().to_list(None) for name in await database.list_collection_names()}
        assert dump["kept_books"] and dump["editions"] and dump["free_pages_records"]
        text = json.dumps(dump, default=str)
        for private in (str(me.id), me.email, me.name, me.handle, SUB, me.picture_url, FILE_NAME, FILE_TITLE, str(job.id)):
            assert private not in text, private
        # no log line links the person to what is kept
        for record in caplog.records:
            message = record.getMessage()
            assert not (str(me.id) in message and str(book.id) in message), message

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nobody_can_open_a_kept_book(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        me = await _leaver()
        reader = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        owner = await make_user("owner")
        book, edition, _, job = await _processed_book(me)
        await _delete_over_http(me)
        urls = (
            f"/books/{book.id}",
            f"/books/{book.id}/parts",
            f"/editions/{edition.id}",
            f"/jobs/{job.id}",
            f"/books/{book.id}/pdf/page/1",
            f"/books/{book.id}/pdf/info",
            f"/editions/{edition.id}/receipts",
        )
        for token in (None, await sign_in(reader), await sign_in(owner)):
            async with api_client(app, token=token) as api:
                for url in urls:
                    assert (await api.get(url)).status_code == 404, url
                for scope in ("mine", "public"):
                    listed = await api.get("/books", params={"scope": scope})
                    assert listed.status_code == 200 and str(book.id) not in listed.text

    _run(monkeypatch, tmp_path, scenario)


async def _assert_gone(book) -> None:
    from app.documents import BookSource, Edition, GenerationJob, KeptBook, LibraryBook
    from app.settings import get_settings

    assert await LibraryBook.find_all().count() == 0 and await KeptBook.find_all().count() == 0
    for model in (BookSource, Edition, GenerationJob):
        assert await model.find_all().count() == 0, model.__name__
    assert not (get_settings().pdf_dir / f"{book.pdf_hash}.pdf").exists()


@needs_mongo
def test_an_upload_only_book_is_deleted(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_account
        from app.documents import BookSource, Edition, GenerationJob

        me = await _leaver()
        book = await _insert_book(me, "public", with_pdf=True)
        await BookSource(book_id=str(book.id), parser="test", content_hash="c").insert()
        await GenerationJob(kind="parse", book_id=str(book.id)).insert()
        await Edition(book_id=str(book.id), status="queued").insert()  # asked for, never read
        assert await delete_account(me) == {"kept": 0, "deleted": 1, "sessions": 0}
        await _assert_gone(book)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_unreadable_book_is_deleted(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import is_processed, let_go
        from app.documents import LibraryBook

        me = await _leaver()
        book = await _insert_book(me, "public", with_pdf=True)
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"status": "failed", "error": "no text"}})
        assert not await is_processed(book)
        assert await let_go(book) == "deleted"
        await _assert_gone(book)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_two_deleted_people_with_one_pdf_are_both_kept(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import KeptBook

        first = await _leaver()
        second = await make_user("member", email="writer@example.test", handle="writer", google_sub="sub-writer")
        shared = "ab" * 32
        one = await _processed_book(first, pdf_hash=shared)
        two = await _processed_book(second, pdf_hash=shared)
        await _delete_over_http(first)
        await _delete_over_http(second)
        await _assert_kept(*one[:3])
        await _assert_kept(*two[:3])
        assert await KeptBook.find(KeptBook.pdf_hash == shared).count() == 2

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_pdf_stays_while_a_kept_book_needs_it(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_book, let_go

        me = await _leaver()
        other = await make_user("member", email="writer@example.test", handle="writer")
        shared = "cd" * 32
        kept = await _processed_book(me, pdf_hash=shared)
        assert await let_go(kept[0]) == "kept"
        theirs = await _insert_book(other, "public", pdf_hash=shared, with_pdf=True)
        await delete_book(theirs)
        assert (tmp_path / "storage" / "pdfs" / f"{shared}.pdf").is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_running_job_of_a_kept_book_stops_and_sweeps_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_account, sweep_leftovers
        from app.documents import GenerationJob
        from app.jobs.runner import execute

        me = await _leaver()
        book, edition, unread, job = await _processed_book(me)
        await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": {"status": "queued"}})
        claimed = await claim_next()
        assert claimed.id == job.id
        await delete_account(me)
        assert await GenerationJob.get(job.id) is None
        assert await sweep_leftovers(claimed) is False
        await execute(claimed)  # no exception
        assert await GenerationJob.find_all().count() == 0
        await _assert_kept(book, edition, unread)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_crash_half_way_can_be_run_again(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.documents import KeptBook, LibraryBook, User

        me = await _leaver()
        book, edition, unread, _ = await _processed_book(me)
        real = deletion._cut_loose

        async def stop_here(*args):
            raise RuntimeError("the process stopped")

        monkeypatch.setattr(deletion, "_cut_loose", stop_here)
        with pytest.raises(RuntimeError):
            await _delete_over_http(me)
        assert await KeptBook.find_all().count() == 1 and await LibraryBook.get(book.id) is not None
        first_kept_at = (await KeptBook.get(book.id)).kept_at
        monkeypatch.setattr(deletion, "_cut_loose", real)
        await _delete_over_http(me)
        assert await KeptBook.find_all().count() == 1 and (await KeptBook.get(book.id)).kept_at == first_kept_at
        assert await User.get(me.id) is None
        await _assert_kept(book, edition, unread)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_writes_that_were_on_their_way_are_cleaned_after_the_book_row_is_gone(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.documents import Edition, EditionArtifact, GenerationJob

        me = await _leaver()
        book, edition, unread, _ = await _processed_book(me)
        real = deletion._cut_loose
        calls = []

        async def late_writes_after_the_first_pass(*args):
            removed = await real(*args)
            calls.append(args)
            if len(calls) == 1:
                # a runner and a request that had not noticed yet
                await Edition.get_motor_collection().update_one(
                    {"_id": edition.id}, {"$set": {"status": "planning", "started_by": str(me.id), "job_id": "late"}}
                )
                await GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), started_by=str(me.id)).insert()
                await Edition(book_id=str(book.id), status="failed", started_by=str(me.id)).insert()
                await EditionArtifact(edition_id=str(unread.id), kind="plan", schema_id="s", content={}, content_hash="l", receipt={}).insert()
            return removed

        monkeypatch.setattr(deletion, "_cut_loose", late_writes_after_the_first_pass)
        await deletion.keep_book(book)
        assert len(calls) == 2
        await _assert_kept(book, edition, unread)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_upload_between_the_sweeps_and_the_user_row_is_let_go_too(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.documents import FreePagesRecord, LibraryBook, User

        me = await _leaver(free_pages_used=2)
        real = deletion._record_free_pages
        calls = []

        async def late_arrivals(*args):
            await real(*args)
            calls.append(args)
            if len(calls) == 1:  # both sweeps are over, the user row is still there
                await _insert_book(me, "public", with_pdf=True)
                await User.get_motor_collection().update_one({"_id": me.id}, {"$set": {"free_pages_used": 5}})

        monkeypatch.setattr(deletion, "_record_free_pages", late_arrivals)
        assert await deletion.delete_account(me) == {"kept": 0, "deleted": 1, "sessions": 0}
        assert await LibraryBook.find_all().count() == 0 and await User.get(me.id) is None
        assert [r.pages_used for r in await FreePagesRecord.find_all().to_list()] == [5]  # the deleted row's final number

    _run(monkeypatch, tmp_path, scenario)


# --- the shared PDF and an upload that lands while it is being removed ---


@needs_mongo
def test_a_pdf_that_a_new_row_needs_is_put_back(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion

        me = await _leaver()
        book = await _insert_book(me, "public", with_pdf=True)
        await book.delete()
        file = tmp_path / "storage" / "pdfs" / f"{book.pdf_hash}.pdf"
        real = deletion._pdf_is_held
        calls = []

        async def a_row_arrives_after_the_first_count(target, leaving=None):
            held = await real(target)
            calls.append(held)
            if len(calls) == 1:  # its upload saw the file there and did not write it
                await _insert_book(me, "public", pdf_hash=book.pdf_hash)
            return held

        monkeypatch.setattr(deletion, "_pdf_is_held", a_row_arrives_after_the_first_count)
        await deletion.remove_pdf_if_unused(book)
        assert calls == [False, True]
        assert file.is_file() and [p.name for p in file.parent.iterdir()] == [file.name]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_new_file_in_its_place_is_left_and_the_old_one_removed(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion

        me = await _leaver()
        book = await _insert_book(me, "public", with_pdf=True)
        await book.delete()
        file = tmp_path / "storage" / "pdfs" / f"{book.pdf_hash}.pdf"
        newer = _pdf("new")
        real = deletion._pdf_is_held
        calls = []

        async def an_upload_writes_it_again(target, leaving=None):
            calls.append(None)
            if len(calls) == 2:  # the file is aside: a new upload of the same PDF writes it again
                assert not file.exists() and len(list(file.parent.glob("*.gone"))) == 1
                await _insert_book(me, "public", pdf_hash=book.pdf_hash)
                file.write_bytes(newer)
            return await real(target)

        monkeypatch.setattr(deletion, "_pdf_is_held", an_upload_writes_it_again)
        await deletion.remove_pdf_if_unused(book)
        assert file.read_bytes() == newer and [p.name for p in file.parent.iterdir()] == [file.name]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_in_use_is_never_moved_and_a_failed_second_count_puts_it_back(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion

        me = await _leaver()
        book = await _insert_book(me, "public", with_pdf=True)
        file = tmp_path / "storage" / "pdfs" / f"{book.pdf_hash}.pdf"
        real_rename = type(file).rename
        moved = []

        def spy(path, target):
            moved.append(path)
            return real_rename(path, target)

        monkeypatch.setattr(type(file), "rename", spy)
        await deletion.remove_pdf_if_unused(book)
        assert file.is_file() and moved == []

        await book.delete()
        counts = []

        async def the_database_stops(target, leaving=None):
            counts.append(None)
            if len(counts) == 2:
                raise RuntimeError("no database")
            return False

        monkeypatch.setattr(deletion, "_pdf_is_held", the_database_stops)
        with pytest.raises(RuntimeError):
            await deletion.remove_pdf_if_unused(book)
        assert moved == [file] and file.is_file() and [p.name for p in file.parent.iterdir()] == [file.name]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_start_that_meets_the_deletion_does_not_put_the_old_job_back(monkeypatch, tmp_path):
    monkeypatch.setenv("MAKING", "open")  # only the person who made a manga can start a run on it: here the one who leaves

    async def scenario():
        from app import access
        from app.deletion import keep_book
        from app.documents import Edition, GenerationJob
        from app.main import app

        me = await _leaver()
        book, edition, _, job = await _processed_book(me)
        # "owner": a lane the leaver's own run would not have, so that the put-back is seen
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "failed", "lane": "owner"}})
        real = access.edition_for_write

        async def load_then_keep(*args):
            found = await real(*args)
            await keep_book(found[1])
            return found

        monkeypatch.setattr(access, "edition_for_write", load_then_keep)
        async with api_client(app, token=await sign_in(me)) as api:
            assert (await api.post(f"/editions/{edition.id}/resume")).status_code == 404
        kept = await Edition.get(edition.id)
        assert (kept.job_id, kept.lane) == (None, "owner")
        assert await GenerationJob.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


# --- one book taken off the shelf: POST /books/{book_id}/remove ---

NOT_YOURS = "Only the person who made this manga can remove it."
SAMPLE_STAYS = "The sample book can't be removed."


async def _remove(user, book_id):
    from app.main import app

    async with api_client(app, token=await sign_in(user) if user is not None else None) as api:
        return await api.post(f"/books/{book_id}/remove")


@needs_mongo
def test_removing_a_processed_book_keeps_it_with_no_owner(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User, utcnow
        from app.main import app

        me = await _leaver(upload_day=utcnow().date().isoformat(), uploads_that_day=2)
        book, edition, unread, job = await _processed_book(me)
        answer = await _remove(me, book.id)
        assert (answer.status_code, answer.json()) == (200, {"ok": True})
        await _assert_kept(book, edition, unread)
        async with api_client(app, token=await sign_in(me)) as api:
            for url in (f"/books/{book.id}", f"/editions/{edition.id}", f"/jobs/{job.id}", f"/books/{book.id}/pdf/page/1"):
                assert (await api.get(url)).status_code == 404, url
            for scope in ("mine", "public"):
                assert str(book.id) not in (await api.get("/books", params={"scope": scope})).text
            assert (await api.post(f"/books/{book.id}/remove")).status_code == 404  # a second press
        person = await User.get(me.id)  # the person stays, and the books added today still count
        assert person.uploads_that_day == 2

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_removing_a_book_that_was_not_read_deletes_it(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, Edition, GenerationJob, User, utcnow

        me = await _leaver(upload_day=utcnow().date().isoformat(), uploads_that_day=2)
        book = await _insert_book(me, "private", with_pdf=True)
        await BookSource(book_id=str(book.id), parser="test", content_hash="c").insert()
        await GenerationJob(kind="parse", book_id=str(book.id)).insert()
        await Edition(book_id=str(book.id), status="queued").insert()
        assert (await _remove(me, book.id)).status_code == 200
        await _assert_gone(book)
        assert (await User.get(me.id)).uploads_that_day == 2

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_the_person_who_has_the_book_can_remove_it(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook

        me = await _leaver()
        other = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        owner = await make_user("owner")
        public = await _insert_book(me, "public", with_pdf=True)
        private = await _insert_book(me, "private", with_pdf=True)

        for who, book, want in (
            (None, public, (401, "Sign in first.")),
            (None, private, (404, "Book not found")),
            (other, public, (403, NOT_YOURS)),
            (other, private, (404, "Book not found")),
            # the site owner may see and change a member's book, but not take it off the member's shelf
            (owner, public, (403, NOT_YOURS)),
            (owner, private, (403, NOT_YOURS)),
        ):
            answer = await _remove(who, book.id)
            assert (answer.status_code, answer.json()["detail"]) == want, (who and who.handle, book.visibility)
        assert await LibraryBook.find_all().count() == 2

        # a book from before accounts is the site owner's
        ownerless = await _insert_book(None, "private", with_pdf=True)
        assert (await _remove(owner, ownerless.id)).status_code == 200
        assert await LibraryBook.get(ownerless.id) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_installed_sample_cannot_be_removed_by_anybody(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app
        from app.samples import sample_info
        from helpers import owner_client
        from test_delete_account import _the_address_moves_on, _the_old_owner_signs_in_again

        async with await owner_client(app) as api:
            book_id = (await api.post("/samples/andersen")).json()["book_id"]
            assert (await api.get(f"/books/{book_id}")).json()["can_remove"] is False
            answer = await api.post(f"/books/{book_id}/remove")
            assert (answer.status_code, answer.json()["detail"]) == (409, SAMPLE_STAYS)

        # after the owner address changes, the old owner is a member who still holds the sample
        holder = await User.find_one(User.email == OWNER)
        _the_address_moves_on(monkeypatch)
        await _the_old_owner_signs_in_again(holder)
        async with api_client(app, token=await sign_in(holder)) as api:
            seen = (await api.get(f"/books/{book_id}")).json()
            assert (seen["mine"], seen["is_sample"], seen["can_remove"]) == (True, False, False)
            answer = await api.post(f"/books/{book_id}/remove")
            assert (answer.status_code, answer.json()["detail"]) == (409, SAMPLE_STAYS)
        assert await LibraryBook.find_all().count() == 1

        # a member's own upload of the same PDF holds no sample edition
        me = await _leaver()
        copy = await _insert_book(me, "public", pdf_hash=sample_info("andersen").pdf_hash)
        async with api_client(app, token=await sign_in(me)) as api:
            assert (await api.get(f"/books/{copy.id}")).json()["can_remove"] is True
            assert (await api.post(f"/books/{copy.id}/remove")).status_code == 200
        assert [str(row.id) for row in await LibraryBook.find_all().to_list()] == [book_id]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_book_page_is_told_who_may_remove_the_book(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        me = await _leaver()
        other = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        owner = await make_user("owner")
        book = await _insert_book(me, "public", with_pdf=True)
        for who, want in ((me, True), (owner, False), (other, "not said"), (None, "not said")):
            async with api_client(app, token=await sign_in(who) if who is not None else None) as api:
                view = (await api.get(f"/books/{book.id}")).json()
            assert view.get("can_remove", "not said") == want, who and who.handle

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("read", [True, False], ids=["read", "not-read"])
def test_two_presses_at_once_both_end_well(monkeypatch, tmp_path, read):
    async def scenario():
        import asyncio

        from app.main import app

        me = await _leaver()
        if read:
            book, edition, unread, _ = await _processed_book(me)
        else:
            book = await _insert_book(me, "public", with_pdf=True)
        async with api_client(app, token=await sign_in(me)) as api:
            answers = await asyncio.gather(*(api.post(f"/books/{book.id}/remove") for _ in range(3)))
        assert {a.status_code for a in answers} <= {200, 404} and 200 in [a.status_code for a in answers], [a.text for a in answers]
        if read:
            await _assert_kept(book, edition, unread)
        else:
            await _assert_gone(book)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("last", ["the removal", "the account"])
def test_reading_notes_saved_between_two_deletions_leave_nothing(monkeypatch, tmp_path, last):
    """The book has no reading notes when it is removed, so it is deleted. Its drawing saves them then, and the account
    that is deleted at the same time keeps the book. Whichever ends last, no row is left that has nothing to keep."""

    async def scenario():
        import asyncio

        from app import deletion
        from app.documents import BookSource, Edition, EditionArtifact

        me = await _leaver()
        book = await _insert_book(me, "private", with_pdf=True)
        await BookSource(book_id=str(book.id), parser="test", content_hash="c").insert()
        edition = Edition(book_id=str(book.id), status="understanding")
        await edition.insert()
        to_delete, to_keep, go_on = asyncio.Event(), asyncio.Event(), asyncio.Event()
        real_delete, real_keep = deletion.delete_book, deletion.keep_book

        async def delete_book(found):
            to_delete.set()
            await (go_on if last == "the removal" else to_keep).wait()
            await real_delete(found)

        async def keep_book(found):
            to_keep.set()
            if last == "the account":
                await go_on.wait()
            await real_keep(found)

        monkeypatch.setattr(deletion, "delete_book", delete_book)
        monkeypatch.setattr(deletion, "keep_book", keep_book)
        async with asyncio.timeout(10):
            removal = asyncio.create_task(_remove(me, book.id))
            await to_delete.wait()
            await EditionArtifact(
                edition_id=str(edition.id), kind="understanding", schema_id="s", content={}, content_hash="h", receipt={}
            ).insert()
            account = asyncio.create_task(_delete_over_http(me))
            await (account if last == "the removal" else removal)
            assert to_keep.is_set()
            go_on.set()
            await asyncio.gather(account, removal)
        assert removal.result().status_code == 200
        await _assert_gone(book)
        assert await EditionArtifact.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize(
    ("during", "never_called", "kept"),
    [
        ("BOOK_UNDERSTANDING", "ADAPTATION_PLAN", False),  # nothing was stored of the reading yet
        ("ADAPTATION_PLAN", "MANGA_PAGE", True),
        ("MANGA_PAGE", None, True),
    ],
)
def test_removing_a_book_while_it_is_drawn_makes_no_further_call(monkeypatch, tmp_path, during, never_called, kept):
    """The real runner and the real route: the book is removed while one worker call is out."""
    import test_generate_journey as journey

    async def scenario(api, worker, book):
        from app.documents import BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, KeptBook, LibraryBook
        from app.jobs import generate
        from app.jobs.runner import execute

        real_run_goal = generate.run_goal
        calls_at_removal = []

        async def run_goal_then_remove(goal_type, *args, **kwargs):
            answer = await real_run_goal(goal_type, *args, **kwargs)
            if goal_type == during and not calls_at_removal:
                calls_at_removal.append(len(worker.calls))
                assert (await api.post(f"/books/{book['id']}/remove")).status_code == 200
            return answer

        monkeypatch.setattr(generate, "run_goal", run_goal_then_remove)
        assert (await api.post(f"/books/{book['id']}/editions")).status_code == 200
        await execute(await claim_next())  # no exception
        assert calls_at_removal
        after = [call["goal_type"] for call in worker.calls[calls_at_removal[0] :]]
        assert after == [], after
        assert never_called is None or never_called not in [call["goal_type"] for call in worker.calls]
        assert await LibraryBook.find_all().count() == 0 and await GenerationJob.find_all().count() == 0
        if kept:
            assert await KeptBook.find_all().count() == 1
            [edition] = await Edition.find_all().to_list()
            assert (edition.started_by, edition.job_id, edition.status) == (None, None, "cancelled")
            assert await EditionPage.find(EditionPage.status == "drawing").count() == 0
        else:
            for model in (KeptBook, BookSource, Edition, EditionPage, EditionArtifact):
                assert await model.find_all().count() == 0, model.__name__

    # one page at a time: a page drawn beside the one in hand would already be out when the book goes
    journey._run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")
