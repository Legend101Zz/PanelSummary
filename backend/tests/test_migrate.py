"""The migrations. Step 2 gives the books from before accounts to the owner (v0.4 step 2, task 13). Step 3 counts what
the new unique indexes cannot take, and puts the books that have a first page in the feed.

Old-style data is made with raw inserts (no `owner_id`, no `visibility`) and the old unique index on `pdf_hash` is
made by hand. Every test uses a throwaway database with a random name that is dropped at the end; the migration is
never pointed at any other database.

Needs a MongoDB at $TEST_MONGODB_URL; skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from bson import ObjectId
from pymongo import MongoClient

from helpers import heavy_pdf, run_scenario, untitled_pdf
from test_preflight import MONGO_URL, _env, needs_mongo

OWNER = "owner@example.test"
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_migrate", **{"OWNER_EMAIL": OWNER, **env})


def _sample_hash() -> str:
    from app.samples import sample_hashes

    return sorted(sample_hashes())[0]


def _old_book(title: str, pdf_hash: str) -> dict:
    """A book as the v0.3 code stored it: no owner_id, no visibility."""
    return {
        "title": title, "author": "", "original_filename": f"{title}.pdf", "pdf_hash": pdf_hash,
        "pdf_path": f"/old/{pdf_hash}.pdf", "status": "parsed", "error": None, "page_count": 3, "word_count": 90,
        "section_count": 1, "parser": "test", "parse_job_id": None, "created_at": NOW, "updated_at": NOW,
    }  # fmt: skip


async def _old_world() -> list[dict]:
    """Three old books (one of them the sample) and the old unique index on the PDF hash."""
    from app.documents import LibraryBook

    books = LibraryBook.get_motor_collection()
    await books.create_index([("pdf_hash", 1)], unique=True, name="pdf_hash_1")
    docs = [_old_book("sample", _sample_hash()), _old_book("mine", "aa" * 32), _old_book("another", "bb" * 32)]
    await books.insert_many(docs)
    return docs


async def _snapshot() -> dict:
    """Everything in the database: the names of the collections, every document and every index."""
    from app.documents import LibraryBook

    database = LibraryBook.get_motor_collection().database
    out = {}
    for name in sorted(await database.list_collection_names()):
        collection = database[name]
        out[name] = (await collection.find({}).sort("_id", 1).to_list(None), sorted((await collection.index_information()).keys()))
    return out


async def _lock_rows() -> list[dict]:
    from app.documents import LibraryBook

    return await LibraryBook.get_motor_collection().database["migration_locks"].find({}).to_list(None)


@needs_mongo
def test_dry_run_writes_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate

        await _old_world()
        before = await _snapshot()
        counts = await migrate.step2(apply=False)
        assert counts == {
            "owner_user": "created", "books_given_owner": 3, "books_made_private": 2, "books_left_public": 1,
            "old_index_dropped": True,  # in a dry run: "would be"
        }  # fmt: skip
        assert await _snapshot() == before  # no user, no book changed, no index dropped, no lock collection
        assert "migration_locks" not in before and await _lock_rows() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_dry_run_takes_no_lock_and_ignores_one(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import LibraryBook

        await _old_world()
        await LibraryBook.get_motor_collection().database["migration_locks"].insert_one({"_id": "step2"})
        counts = await migrate.step2(apply=False)
        assert counts["books_given_owner"] == 3
        assert [row["_id"] for row in await _lock_rows()] == ["step2"]  # the other run's lock is still there

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_apply_gives_every_book_to_the_owner_and_hides_all_but_the_sample(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.access import is_closed, is_site_owner, owns
        from app.documents import LibraryBook, User

        await _old_world()
        counts = await migrate.step2(apply=True)
        assert counts == {
            "owner_user": "created", "books_given_owner": 3, "books_made_private": 2, "books_left_public": 1,
            "old_index_dropped": True,
        }  # fmt: skip

        users = await User.find_all().to_list()
        assert len(users) == 1
        user = users[0]
        assert (user.email, user.role, user.google_sub, user.handle, user.welcomed) == (OWNER, "owner", None, "reader", False)
        assert is_site_owner(user)

        books = {book.title: book for book in await LibraryBook.find_all().to_list()}
        assert {title: book.owner_id for title, book in books.items()} == dict.fromkeys(books, str(user.id))
        assert all(isinstance(book.owner_id, str) for book in books.values())
        assert {title: book.visibility for title, book in books.items()} == {"sample": "public", "mine": "private", "another": "private"}
        assert not is_closed(books["sample"]) and is_closed(books["mine"]) and is_closed(books["another"])
        assert all(owns(book, user) for book in books.values())
        assert await _lock_rows() == []  # the lock is removed at the end

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_owner_row_is_never_made_from_the_email(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import User

        await _old_world()
        await migrate.step2(apply=True)
        user = await User.find_one(User.email == OWNER)
        assert user.handle == "reader" and "owner" not in user.handle and user.name == ""

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_owner_handle_is_a_free_one_when_reader_is_taken(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import User
        from helpers import make_user

        await make_user("member", handle="reader")
        await migrate.step2(apply=True)
        owner = await User.find_one(User.email == OWNER)
        assert owner.handle != "reader" and owner.handle.startswith("reader") and 3 <= len(owner.handle) <= 20

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_apply_drops_the_old_index_so_two_people_can_hold_one_pdf(monkeypatch, tmp_path):
    async def scenario():
        from pymongo.errors import DuplicateKeyError

        from app import migrate
        from app.documents import LibraryBook, User
        from helpers import make_user

        docs = await _old_world()
        books = LibraryBook.get_motor_collection()
        await make_user("member")
        member = await User.find_one(User.email == "reader@example.test")
        copy = {**_old_book("copy", docs[1]["pdf_hash"]), "owner_id": str(member.id), "visibility": "public"}
        with pytest.raises(DuplicateKeyError):  # before: the index lets one PDF in once
            await books.insert_one(dict(copy))

        counts = await migrate.step2(apply=True)
        assert counts["old_index_dropped"] is True and "pdf_hash_1" not in await books.index_information()
        await books.insert_one(dict(copy))  # after: another person may hold the same PDF
        assert await LibraryBook.find(LibraryBook.pdf_hash == docs[1]["pdf_hash"]).count() == 2
        with pytest.raises(DuplicateKeyError):  # but one person still holds it once
            await books.insert_one({**copy, "title": "twice"})

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_apply_twice_is_the_same_as_once(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate

        await _old_world()
        await migrate.step2(apply=True)
        once = await _snapshot()
        again = await migrate.step2(apply=True)
        assert again == {
            "owner_user": "exists", "books_given_owner": 0, "books_made_private": 0, "books_left_public": 0,
            "old_index_dropped": False,
        }  # fmt: skip
        assert await _snapshot() == once

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_existing_owner_row_gets_the_books_and_keeps_its_role(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import LibraryBook, User
        from helpers import make_user

        await _old_world()
        row = await make_user("member", email=OWNER, handle="kept", google_sub="sub-owner")  # stored role is left alone
        counts = await migrate.step2(apply=True)
        assert counts["owner_user"] == "exists"
        after = await User.get(row.id)
        assert (after.role, after.handle, after.google_sub, after.name) == ("member", "kept", "sub-owner", row.name)
        assert await User.find_all().count() == 1
        assert {book.owner_id for book in await LibraryBook.find_all().to_list()} == {str(row.id)}

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_books_that_already_have_an_owner_are_not_touched(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import LibraryBook
        from helpers import make_user

        await _old_world()
        member = await make_user("member")
        books = LibraryBook.get_motor_collection()
        kept = {**_old_book("theirs", "cc" * 32), "owner_id": str(member.id), "visibility": "public"}
        await books.insert_one(kept)
        counts = await migrate.step2(apply=True)
        assert counts["books_given_owner"] == 3
        theirs = await LibraryBook.find_one(LibraryBook.title == "theirs")
        assert (theirs.owner_id, theirs.visibility) == (str(member.id), "public")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_owner_row_is_claimed_at_first_sign_in(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.access import books_for, owns
        from app.accounts import person_from_google
        from app.documents import LibraryBook, User
        from app.google import GoogleClaims

        await _old_world()
        await migrate.step2(apply=True)
        made = await User.find_one(User.email == OWNER)
        claims = GoogleClaims(sub="sub-owner", email="Owner@Example.Test", email_verified=True, name="The Owner", picture=None)
        result = await person_from_google(claims, NOW)
        assert result.outcome == "ok" and result.user.id == made.id  # the same person: the books are theirs
        assert await User.find_all().count() == 1
        signed_in = await User.get(made.id)
        assert (signed_in.google_sub, signed_in.role, signed_in.handle) == ("sub-owner", "owner", "reader")
        books = await LibraryBook.find_all().to_list()
        assert len(books) == 3 and all(owns(book, signed_in) for book in books)
        assert len(await books_for(signed_in, "mine")) == 3
        assert await books_for(None, "public") == []  # step2 puts nothing in the feed: that is for step3
        for book in books:  # each of them has its manga
            await _add_edition(LibraryBook.get_motor_collection().database, book.id, 1, 5, ["accepted"])
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 3
        assert [book.title for book in await books_for(None, "public")] == ["sample"]  # a guest sees the sample only

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_lock_is_removed_when_the_run_fails(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import LibraryBook

        await _old_world()

        class Boom(RuntimeError):
            pass

        async def broken(*args, **kwargs):
            assert [row["_id"] for row in await _lock_rows()] == ["step2"]  # held while the run works
            raise Boom("the database went away")

        monkeypatch.setattr(migrate, "_apply", broken)
        with pytest.raises(Boom):
            await migrate.step2(apply=True)
        assert await _lock_rows() == []
        assert await LibraryBook.find({"owner_id": None}).count() == 3

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_run_that_holds_the_lock_stops_a_second_apply(monkeypatch, tmp_path):
    async def scenario():
        from app import migrate
        from app.documents import LibraryBook, User

        await _old_world()
        await LibraryBook.get_motor_collection().database["migration_locks"].insert_one({"_id": "step2"})
        before = await _snapshot()
        with pytest.raises(migrate.Refused, match="lock"):
            await migrate.step2(apply=True)
        assert await _snapshot() == before  # nothing written, and the other run's lock is not removed
        assert await User.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


# --- the command line: main(argv) runs its own event loop, so these tests do not run inside one ---


def _command_env(monkeypatch, tmp_path, **extra):
    name = f"ps_migrate_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, name, **extra)
    return name


@needs_mongo
def test_refuses_without_an_owner_email(monkeypatch, tmp_path, capsys):
    from app import migrate

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")
    client = MongoClient(MONGO_URL)
    try:
        for argv in (["step2"], ["step2", "--apply"]):
            assert migrate.main(argv) == 2
            captured = capsys.readouterr()
            assert captured.out == "" and len(captured.err.strip().splitlines()) == 1 and "OWNER_EMAIL" in captured.err
        assert name not in client.list_database_names()  # it did not even connect to write
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


@needs_mongo
def test_refuses_while_another_run_holds_the_lock(monkeypatch, tmp_path, capsys):
    from app import migrate

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL=OWNER)
    client = MongoClient(MONGO_URL)
    try:
        database = client[name]
        database["library_books"].insert_one(_old_book("mine", "aa" * 32))
        database["migration_locks"].insert_one({"_id": "step2"})
        assert migrate.main(["step2", "--apply"]) == 2
        captured = capsys.readouterr()
        assert captured.out == "" and len(captured.err.strip().splitlines()) == 1 and "lock" in captured.err
        assert database["library_books"].find_one({"title": "mine"}).get("owner_id") is None
        assert database["users"].count_documents({}) == 0
        assert database["migration_locks"].count_documents({"_id": "step2"}) == 1  # not ours: left alone
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


@needs_mongo
def test_the_command_prints_the_counts_as_lines(monkeypatch, tmp_path, capsys):
    from app import migrate

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL=OWNER)
    client = MongoClient(MONGO_URL)
    try:
        database = client[name]
        database["library_books"].insert_many([_old_book("sample", _sample_hash()), _old_book("mine", "aa" * 32)])
        assert migrate.main(["step2"]) == 0  # a dry run
        lines = capsys.readouterr().out.strip().splitlines()
        assert lines == [
            "owner_user: created", "books_given_owner: 2", "books_made_private: 1", "books_left_public: 1", "old_index_dropped: False",
        ]
        assert database["users"].count_documents({}) == 0 and database["migration_locks"].count_documents({}) == 0
        assert migrate.main(["step2", "--apply"]) == 0
        assert capsys.readouterr().out.strip().splitlines() == lines
        assert database["users"].count_documents({"email": OWNER}) == 1 and database["migration_locks"].count_documents({}) == 0
        assert migrate.main(["step2", "--apply"]) == 0
        assert capsys.readouterr().out.strip().splitlines()[:2] == ["owner_user: exists", "books_given_owner: 0"]
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


_NOBODY_MISSES = {"public_books_without_a_first_page": 0, "of_these_with_other_pages": 0}
_NONE_LOST = [f"{key}: {value}" for key, value in _NOBODY_MISSES.items()]


@needs_mongo
def test_step3_counts_what_the_new_indexes_cannot_take(monkeypatch, tmp_path, capsys, caplog):
    from pymongo.errors import OperationFailure

    from app import migrate
    from app.db import init_db

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")  # it gives nothing to anybody: no owner is needed
    client = MongoClient(MONGO_URL)
    try:
        database = client[name]
        old = {"created_at": NOW, "updated_at": NOW}
        editions = [("b1", "drawing"), ("b1", "awaiting_plan_review"), ("b1", "complete"), ("b2", "queued"), ("b2", "failed"), ("b3", "cancelled")]
        ids = [ObjectId() for _ in editions][::-1]  # stored the youngest first: the older one is named first all the same
        rows = [{"_id": one, "book_id": book, "status": status, **old} for one, (book, status) in zip(ids, editions)]
        kept = database["editions"].insert_many(rows).inserted_ids
        runs = [("u1", "free", "queued"), ("u1", "free", "running"), ("u1", "own_key", "queued"), ("u2", "free", "failed"), ("u2", "free", "queued")]
        runs += [("u3", "owner", "queued"), ("u3", "owner", "running"), (None, None, "queued"), (None, None, "running")]
        rows = [{"kind": "generate", "book_id": "b", "started_by": who, "lane": lane, "status": status, **old} for who, lane, status in runs]
        # Before accounts a job named nobody, with a null or with no field at all: to the index the two are one person.
        nobody = {"kind": "generate", "book_id": "b", "lane": "free", "status": "queued", **old}
        database["generation_jobs"].insert_many([*rows, {**nobody, "started_by": None}, nobody])
        manga = database["library_books"].insert_one(_old_book("mine", "aa" * 32)).inserted_id  # it could go into the feed
        drawn = database["editions"].insert_one({"book_id": str(manga), "status": "complete", **old}).inserted_id
        database["edition_pages"].insert_one({"edition_id": str(drawn), "page_number": 1, "status": "accepted"})
        before = {collection: list(database[collection].find()) for collection in database.list_collection_names()}
        for argv, code in ((["step3"], 0), (["step3", "--apply"], 2)):
            caplog.clear()
            assert migrate.main(argv) == code
            said = capsys.readouterr()
            if code == 0:
                counts = ["books_with_two_open_editions: 1", "people_with_two_open_runs: 2", "books_put_in_feed: 1", *_NONE_LOST]
                assert said.out.strip().splitlines() == counts
            else:  # one line that says why, and nothing that reads like a result
                assert said.out == "" and len(said.err.strip().splitlines()) == 1
                assert "books_with_two_open_editions: 1, people_with_two_open_runs: 2" in said.err
            assert f"book=b1 editions={kept[1]} {kept[0]}" in caplog.text and "user=u1 lane=free" in caplog.text
        assert {collection: list(database[collection].find()) for collection in database.list_collection_names()} == before

        def start():
            _forget_settings()
            asyncio.run(init_db())

        def refuses(index):  # what the API and the runner do first
            with pytest.raises(RuntimeError) as refused:
                start()
            assert str(refused.value).endswith("Run python -m app.migrate step3 to see which rows stand in the way.")
            assert isinstance(refused.value.__cause__, OperationFailure) and index in str(refused.value.__cause__)

        refuses("one_open_edition_per_book")
        database["editions"].update_one({"_id": kept[0]}, {"$set": {"status": "cancelled"}})
        refuses("one_run_per_person_and_lane")
        database["generation_jobs"].update_one({"started_by": "u1", "status": "queued", "lane": "free"}, {"$set": {"status": "cancelled"}})
        refuses("one_run_per_person_and_lane")
        database["generation_jobs"].update_one({"started_by": {"$exists": False}}, {"$set": {"status": "cancelled"}})
        start()
        _forget_settings()
        nothing = ["books_with_two_open_editions: 0", "people_with_two_open_runs: 0"]
        assert migrate.main(["step3"]) == 0
        said = capsys.readouterr()
        assert said.out.strip().splitlines() == [*nothing, "books_put_in_feed: 1", *_NONE_LOST] and "nothing was written" in said.err
        assert "before the new release starts" in said.err
        assert database["library_books"].count_documents({"feed_edition_id": {"$ne": None}}) == 0
        assert migrate.main(["step3", "--apply"]) == 0
        said = capsys.readouterr()
        assert said.out.strip().splitlines() == [*nothing, "books_put_in_feed: 1", *_NONE_LOST] and "nothing was written" not in said.err
        assert database["library_books"].find_one({"_id": manga})["feed_edition_id"] == str(drawn)
        assert migrate.main(["step3"]) == 0
        assert "before the new release starts" not in capsys.readouterr().err  # nothing is left to do
        with pytest.raises(SystemExit):
            migrate.main(["step3", "--help"])
        assert "BEFORE the new release starts" in " ".join(capsys.readouterr().out.split())
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


# --- step 3 fills the feed ---


def _on_its_own(monkeypatch, tmp_path, scenario):
    """``scenario(database)`` on a database that ``init_db`` never saw: no index, and no new field in any row."""
    from motor.motor_asyncio import AsyncIOMotorClient

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")

    async def main():
        client = AsyncIOMotorClient(MONGO_URL, tz_aware=True)
        try:
            await scenario(client[name])
        finally:
            await client.drop_database(name)
            client.close()

    try:
        asyncio.run(main())
    finally:
        _forget_settings()


def _at(minutes: int) -> datetime:
    return NOW + timedelta(minutes=minutes)


async def _add_edition(database, book_id, made: int, finished: int | None, pages: list[str], status="complete") -> str:
    """An edition made so many minutes after NOW, with an id of that time, and its pages."""
    edition_id = ObjectId(f"{int(_at(made).timestamp()):08x}" + uuid.uuid4().hex[:16])
    row = {"_id": edition_id, "book_id": str(book_id), "status": status, "created_at": _at(made), "updated_at": _at(made)}
    await database["editions"].insert_one(row | {"finished_at": _at(finished) if finished is not None else None})
    for number, state in enumerate(pages, 1):
        await database["edition_pages"].insert_one({"edition_id": str(edition_id), "page_number": number, "status": state})
    return str(edition_id)


async def _add_book(database, title: str, **fields):
    return (await database["library_books"].insert_one({**_old_book(title, title), **fields})).inserted_id


async def _all_rows(database) -> dict:
    return {name: await database[name].find({}).sort("_id", 1).to_list(None) for name in sorted(await database.list_collection_names())}


@needs_mongo
def test_step3_puts_every_book_with_a_first_page_in_the_feed(monkeypatch, tmp_path):
    async def scenario(database):
        from app import migrate

        want = {}
        two = await _add_book(database, "two finished editions")
        await _add_edition(database, two, 1, 5, ["accepted"])
        want["two finished editions"] = (await _add_edition(database, two, 10, 15, ["accepted", "failed"]), _at(15))
        at_work = await _add_book(database, "at work")
        want["at work"] = (await _add_edition(database, at_work, 20, None, ["accepted", "drawing"], "drawing"), _at(20))
        older = await _add_book(database, "the newest has no first page")
        want["the newest has no first page"] = (await _add_edition(database, older, 2, 6, ["accepted"]), _at(6))
        await _add_edition(database, older, 30, 35, ["failed", "accepted"], "completed_with_failures")
        # who may see it is not the feed fields' business
        private = await _add_book(database, "private and hidden", visibility="private", hidden_at=NOW)
        want["private and hidden"] = (await _add_edition(database, private, 3, 7, ["accepted"]), _at(7))
        nothing = await _add_book(database, "no first page")
        await _add_edition(database, nothing, 4, 8, ["pending"], "failed")
        await _add_book(database, "no edition")
        before = await _all_rows(database)

        counts = {"books_with_two_open_editions": 0, "people_with_two_open_runs": 0, "books_put_in_feed": 4}
        counts |= _NOBODY_MISSES  # none of them has an owner, so guests see none today
        for _ in range(2):
            assert await migrate.step3() == counts
        assert await _all_rows(database) == before  # the count writes nothing

        assert await migrate.step3(apply=True) == counts
        after = await _all_rows(database)
        books = after.pop("library_books")
        assert after == {name: rows for name, rows in before.items() if name != "library_books"}
        assert {b["title"]: (b["feed_edition_id"], b["feed_at"]) for b in books if "feed_at" in b} == want
        added = ("feed_edition_id", "feed_at")
        assert [{k: v for k, v in book.items() if k not in added} for book in books] == before["library_books"]

        for apply in (True, False, True):
            assert (await migrate.step3(apply=apply))["books_put_in_feed"] == 0
        assert (await _all_rows(database))["library_books"] == books

        # the old release was still running, and drew one more
        newer = await _add_edition(database, two, 40, 45, ["accepted"])
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 1
        row = await database["library_books"].find_one({"_id": two})
        assert (row["feed_edition_id"], row["feed_at"]) == (newer, _at(45))

    _on_its_own(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_step3_takes_the_time_of_the_id_when_an_edition_says_none(monkeypatch, tmp_path):
    async def scenario(database):
        from app import migrate

        book = await _add_book(database, "no time")
        edition_id = await _add_edition(database, book, 5, None, ["accepted"])
        await database["editions"].update_one({}, {"$unset": {"finished_at": "", "created_at": ""}})
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 1
        row = await database["library_books"].find_one({})
        assert (row["feed_edition_id"], row["feed_at"]) == (edition_id, _at(5))

    _on_its_own(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("in_the_way", ["books_with_two_open_editions", "people_with_two_open_runs"])
def test_step3_writes_nothing_while_one_of_the_two_counts_is_not_zero(monkeypatch, tmp_path, in_the_way):
    async def scenario(database):
        from app import migrate

        await _add_edition(database, await _add_book(database, "it could go into the feed"), 1, 5, ["accepted"])
        if in_the_way == "books_with_two_open_editions":
            for minute in (1, 2):
                await _add_edition(database, "b" * 24, minute, None, [], "drawing")
        else:
            run = {"kind": "generate", "started_by": "u1", "lane": "free", "status": "queued"}
            await database["generation_jobs"].insert_many([{**run, "book_id": book} for book in ("b1", "b2")])
        counts = {"books_with_two_open_editions": 0, "people_with_two_open_runs": 0, "books_put_in_feed": 1, in_the_way: 1, **_NOBODY_MISSES}
        before = await _all_rows(database)
        assert await migrate.step3() == counts
        with pytest.raises(migrate.Refused, match=f"{in_the_way}: 1"):
            await migrate.step3(apply=True)
        assert await _all_rows(database) == before

    _on_its_own(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_step3_finds_a_first_page_that_was_there_once(monkeypatch, tmp_path):
    """Others saw the book, and go on seeing it: its page 1 was being drawn again when the release came, or that failed. Its
    picture stays on the page (``generate.any_page_drawn``)."""

    async def scenario(database):
        from app import migrate

        async def once(book, made: int, status: str) -> str:
            edition_id = await _add_edition(database, book, made, made + 1, [status])
            await database["edition_pages"].update_one({"edition_id": edition_id}, {"$set": {"svg": "<svg/>"}})
            return edition_id

        want = {}
        for n, status in enumerate(("pending", "drawing", "failed")):
            book = await _add_book(database, status)
            await once(book, 10 * n, status)
            want[status] = (await once(book, 10 * n + 5, status), _at(10 * n + 6))
        mixed = await _add_book(database, "one that is there now is better")
        want["one that is there now is better"] = (await _add_edition(database, mixed, 1, 2, ["accepted"]), _at(2))
        newer = await once(mixed, 5, "failed")
        never = await _add_book(database, "never")
        await _add_edition(database, never, 1, 2, ["failed", "accepted"])
        await database["edition_pages"].update_many({"svg": None}, {"$set": {"svg": None}})

        assert (await migrate.step3())["books_put_in_feed"] == 4 == (await migrate.step3(apply=True))["books_put_in_feed"]
        rows = await database["library_books"].find({"feed_at": {"$exists": True}}).to_list(None)
        assert {row["title"]: (row["feed_edition_id"], row["feed_at"]) for row in rows} == want
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 0
        await database["edition_pages"].update_one({"edition_id": newer}, {"$set": {"status": "accepted"}})
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 1

    _on_its_own(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_step3_says_which_books_guests_will_not_see_any_more(monkeypatch, tmp_path, capsys, caplog):
    """Two counts, and the ids in the log: nothing that names a book or a person. The same before and after ``--apply``."""

    async def make(database) -> dict:
        maker = str((await database["users"].insert_one({"email": "writer@example.test", "handle": "writer"})).inserted_id)
        kinds = {
            "no edition": [], "no page 1": [["failed", "accepted"], ["pending"]], "nothing drawn": [["failed", "pending"]],
            "drawn": [["failed"], ["accepted"]], "private": [["failed", "accepted"]], "hidden": [], "no owner": [], "owner gone": [],
            "owner damaged": [],
        }  # fmt: skip
        ids = {}
        for n, (title, editions) in enumerate(kinds.items()):
            owner = {"no owner": None, "owner gone": str(ObjectId()), "owner damaged": "not an id"}.get(title, maker)
            fields = {"private": {"visibility": "private"}, "hidden": {"visibility": "public", "hidden_at": NOW}}.get(title, {"visibility": "public"})
            ids[title] = await _add_book(database, title, owner_id=owner, **fields)
            for m, pages in enumerate(editions):
                await _add_edition(database, ids[title], 10 * n + m, 10 * n + m, pages)
        once = await _add_book(database, "drawn once", owner_id=maker, visibility="public")
        edition_id = await _add_edition(database, once, 500, 501, ["failed"])
        await database["edition_pages"].update_one({"edition_id": edition_id}, {"$set": {"svg": "<svg/>"}})
        return ids

    from motor.motor_asyncio import AsyncIOMotorClient

    from app import migrate

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")
    client = MongoClient(MONGO_URL)

    async def main():
        motor = AsyncIOMotorClient(MONGO_URL, tz_aware=True)
        try:
            return await make(motor[name])
        finally:
            motor.close()

    try:
        ids = asyncio.run(main())
        lost = {str(ids["no edition"]): "no", str(ids["no page 1"]): "yes", str(ids["nothing drawn"]): "no"}
        for argv, put in ((["step3"], 2), (["step3", "--apply"], 2), (["step3"], 0)):
            caplog.clear()
            assert migrate.main(argv) == 0
            said = capsys.readouterr()
            assert said.out.strip().splitlines() == [
                "books_with_two_open_editions: 0", "people_with_two_open_runs: 0", f"books_put_in_feed: {put}",
                "public_books_without_a_first_page: 3", "of_these_with_other_pages: 1",
            ]  # fmt: skip
            named = [record.getMessage() for record in caplog.records if record.levelname == "WARNING"]
            assert sorted(named) == sorted(f"public book without a first page: book={one} other_pages={other}" for one, other in lost.items())
            assert not any(text in said.out + said.err + caplog.text for text in [*ids, "writer"])
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


def _pdf_named(pdf: bytes) -> str:
    return f"{hashlib.sha256(pdf).hexdigest()}.pdf"


@pytest.fixture
def leftovers(monkeypatch, tmp_path, capsys, caplog):
    """A database and an empty PDF folder. ``leftovers.look()`` runs the command: its lines, and what the log says."""
    from app import migrate
    from app.settings import get_settings

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")
    client = MongoClient(MONGO_URL)
    database, folder = client[name], get_settings().pdf_dir
    folder.mkdir(parents=True)

    def everything():
        files = {file.name: file.read_bytes() for file in folder.iterdir()}
        return files, {one: list(database[one].find()) for one in database.list_collection_names()}

    def look() -> tuple[list[str], str]:
        before = everything()
        caplog.clear()
        assert migrate.main(["leftovers"]) == 0
        assert everything() == before  # it only reads
        return capsys.readouterr().out.strip().splitlines(), caplog.text

    try:
        yield SimpleNamespace(database=database, folder=folder, look=look)
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


@needs_mongo
def test_step3_never_takes_a_newer_edition_away(monkeypatch, tmp_path):
    """The new release is running: it puts a book in the feed before the migration comes to it, and while it is at it."""

    async def scenario(database):
        from app import migrate

        # its newest edition is in the feed, and page 1 of that one is being drawn again
        redrawn = await _add_book(database, "drawn again")
        await _add_edition(database, redrawn, 1, 5, ["accepted"])
        in_the_feed = {"feed_edition_id": await _add_edition(database, redrawn, 10, None, ["drawing"], "drawing"), "feed_at": _at(12)}
        await database["library_books"].update_one({"_id": redrawn}, {"$set": in_the_feed})
        raced = await _add_book(database, "raced")
        await _add_edition(database, raced, 1, 5, ["accepted"])
        by_the_runner = {"feed_edition_id": "f" * 24, "feed_at": _at(50)}
        deleted = await _add_book(database, "deleted meanwhile")
        await _add_edition(database, deleted, 1, 5, ["accepted"])

        real = migrate.missing

        async def meanwhile(database):
            found = await real(database)
            await database["library_books"].update_one({"_id": raced}, {"$set": by_the_runner})
            await database["library_books"].delete_one({"_id": deleted})
            return found

        assert (await migrate.step3())["books_put_in_feed"] == 2
        monkeypatch.setattr(migrate, "missing", meanwhile)
        assert (await migrate.step3(apply=True))["books_put_in_feed"] == 0
        rows = {row["title"]: (row["feed_edition_id"], row["feed_at"]) async for row in database["library_books"].find({})}
        assert rows == {"drawn again": tuple(in_the_feed.values()), "raced": tuple(by_the_runner.values())}

    _on_its_own(monkeypatch, tmp_path, scenario)


def _numbers(files: int, unnamed: int, aside: int, books: int, gone: int) -> list[str]:
    return [
        f"pdf_files: {files}", f"pdf_files_that_no_row_names: {unnamed}", f"pdf_files_set_aside_that_a_book_needs: {aside}",
        f"books: {books}", f"books_whose_owner_is_gone: {gone}",
    ]  # fmt: skip


@needs_mongo
def test_leftovers_lists_files_and_books_and_changes_nothing(leftovers):
    """A row names a file by the hash or by the path: old rows, and those of the sample, need not agree."""
    person = leftovers.database["users"].insert_one({"email": "reader@example.test", "handle": "reader"}).inserted_id
    names = {who: _pdf_named(who.encode()) for who in ("both", "hash", "path", "kept hash", "kept path", "gone", "nobody", "part")}
    by_hash = lambda who: {"pdf_hash": names[who][:-4], "pdf_path": "/old/another.pdf"}  # noqa: E731
    by_path = lambda who: {"pdf_hash": "aa" * 32, "pdf_path": f"/old/{names[who]}"}  # noqa: E731
    old = _old_book("Mine", names["both"][:-4])
    books = [{**old, "owner_id": str(person)}, {**old, **by_hash("hash"), "owner_id": None}, {**old, **by_path("path"), "owner_id": str(person)}]
    books += [{**old, **by_hash("gone"), "title": "Secret name", "owner_id": "f" * 24, "visibility": "public"}]
    gone = leftovers.database["library_books"].insert_many([{**book, "_id": ObjectId()} for book in books]).inserted_ids[3]
    leftovers.database["kept_books"].insert_many([by_hash("kept hash"), by_path("kept path")])
    for who, name in names.items():
        (leftovers.folder / name).write_bytes(who.encode())
    part = f"{names['both']}.{'0' * 32}.part"  # an upload that was cut off
    (leftovers.folder / names["part"]).rename(leftovers.folder / part)
    (leftovers.folder / names["nobody"]).write_bytes(b" " * 2_000_000)
    said, log = leftovers.look()
    assert said == _numbers(8, 2, 0, 4, 1)
    assert f"no row names this file: {names['nobody']} 2.0 MB" in log and f"no row names this file: {part} " in log
    assert log.count("no row names this file") == 2
    assert f"the owner of this book is gone: {gone} public" in log and "Secret name" not in log


@needs_mongo
@pytest.mark.parametrize("in_its_place", ["nothing", "a part of it", "the whole PDF"])
@pytest.mark.parametrize("held_by", ["library_books", "kept_books", None])
def test_a_file_set_aside_is_no_leftover_while_a_book_needs_it(leftovers, in_its_place, held_by):
    """A removal that was stopped in the middle leaves it: it can be the only copy of a book that is there."""
    pdf = b"%PDF the only copy"
    name = _pdf_named(pdf)
    aside = f"{name}.{'0' * 32}.gone"
    (leftovers.folder / aside).write_bytes(pdf)
    if in_its_place != "nothing":
        (leftovers.folder / name).write_bytes(pdf if "whole" in in_its_place else pdf[:9])
    if held_by:
        leftovers.database[held_by].insert_one({"pdf_hash": name[:-4], "pdf_path": f"/old/{name}"})
    said, log = leftovers.look()
    needed = held_by is not None and in_its_place != "the whole PDF"
    there = 1 if in_its_place == "nothing" else 2
    assert said == _numbers(there, 0 if needed else 1 if held_by else there, 1 if needed else 0, 1 if held_by == "library_books" else 0, 0)
    assert (f"set aside, but a book still needs it: {aside} " in log) == needed
    assert (f"no row names this file: {aside} " in log) == (not needed)


@needs_mongo
def test_leftovers_does_not_list_the_file_of_an_upload_that_ends_meanwhile(leftovers, monkeypatch):
    """An upload stores the file and makes its row after that. So the files are read first."""
    real, name = Path.iterdir, _pdf_named(b"%PDF")

    def the_upload_ends(folder):
        (leftovers.folder / name).write_bytes(b"%PDF")
        found = list(real(folder))
        leftovers.database["library_books"].insert_one(_old_book("New", name[:-4]))
        return iter(found)

    from app import migrate

    monkeypatch.setattr(Path, "iterdir", the_upload_ends)
    counts = asyncio.run(migrate.leftovers())
    monkeypatch.undo()
    assert (counts["pdf_files"], counts["pdf_files_that_no_row_names"], counts["books"]) == (1, 0, 1)


@needs_mongo
def test_leftovers_refuses_without_the_folder(leftovers, capsys):
    """With another STORAGE_DIR than the service's no list would be true."""
    from app import migrate

    leftovers.folder.rmdir()
    assert migrate.main(["leftovers"]) == 2
    assert "STORAGE_DIR" in capsys.readouterr().err


HIDDEN_TITLE, HIDDEN_AUTHOR = "Microsoft Word - quarrel with my landlord final.docx", "Sam Machine"


def _pdf_with(word: str, *lines: str, outline: tuple[str, ...] = ()) -> bytes:
    """A readable PDF that is like no other, with these lines on its first page (the first one in large letters), and a page for
    each name in its outline. Its data has the hidden names."""
    import fitz

    with fitz.open(stream=untitled_pdf(word)) as doc, fitz.open(stream=untitled_pdf(word)) as more:
        for row, line in enumerate(lines):
            doc[0].insert_text((72, 400 + 40 * row), line, fontsize=11 if row else 20)
        for _ in outline[1:]:
            doc.insert_pdf(more)
        doc.set_toc([[1, name, page] for page, name in enumerate(outline, 1)])
        doc.set_metadata({"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR})
        return doc.tobytes()


@pytest.fixture
def names(monkeypatch, tmp_path, capsys, caplog):
    """``names.add()`` stores a book as an earlier release read it, ``names.run()`` runs the command and gives its counts,
    and ``names.rows()`` is everything that is stored."""
    from app import migrate

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")
    client = MongoClient(MONGO_URL)
    database = client[name]

    def add(pdf: bytes, title: str = HIDDEN_TITLE, author: str = HIDDEN_AUTHOR, *, source_title: str | None = None, sections: list[dict] = (), **fields) -> ObjectId:
        path = tmp_path / _pdf_named(pdf)
        path.write_bytes(pdf)
        row = _old_book(title, path.stem) | {"author": author, "pdf_path": str(path), "original_filename": "my-old_tale.pdf", **fields}
        book_id = database["library_books"].insert_one(row).inserted_id
        read = {"title": title if source_title is None else source_title, "author": author, "sections": list(sections), "units": []}
        database["book_sources"].insert_one({"book_id": str(book_id), "parser": "test", "content_hash": path.stem, **read})
        return book_id

    def run(*more: str) -> tuple[dict[str, int], str]:
        caplog.clear()
        assert migrate.main(["names", *more]) == 0
        said = capsys.readouterr()
        assert not any(word in said.out + said.err + caplog.text for word in ("Machine", "landlord", "Jane", "Mill", "tale", str(tmp_path)))
        return {key: int(value) for key, value in (line.split(": ") for line in said.out.strip().splitlines())}, caplog.text

    def rows() -> dict:
        return {one: {row["_id"]: row for row in database[one].find()} for one in sorted(database.list_collection_names())}

    try:
        yield SimpleNamespace(database=database, add=add, run=run, rows=rows)
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


def _found(books: int, titles: int, authors: int, sections: int = 0, *, right: int = 0, skipped: int = 0, at_work: int = 0, not_read: int = 0) -> dict[str, int]:
    return {
        "books": books, "books_with_a_hidden_title": titles, "books_with_a_hidden_author": authors,
        "books_with_a_file_as_a_section_name": sections, "books_put_right": right, "books_skipped": skipped,
        "books_at_work_left_alone": at_work, "books_not_read": not_read,
    }  # fmt: skip


def _section(number: int, title: str, page: int, last_page: int | None = None) -> dict:
    return {"id": f"s{number}", "title": title, "page_start": page, "page_end": last_page or page, "word_count": 200, "unit_ids": [f"s{number}u1"]}


@needs_mongo
def test_names_puts_the_names_of_books_from_before_right(names):
    """The book row, what was read from the PDF, and the reading notes, which the model made with those names."""
    nameless = names.add(_pdf_with("green"))
    named = names.add(_pdf_with("grey", "The Old Mill", "by Jane Example"))
    author_only = names.add(_pdf_with("white", "The Old Mill", "Max Sample"), "The Old Mill")
    notes = {"title": HIDDEN_TITLE, "author": HIDDEN_AUTHOR, "logline": "A quarrel."}
    edition = names.database["editions"].insert_one({"book_id": str(nameless), "status": "complete"}).inserted_id
    for kind, content in (("understanding", notes), ("plan", {"title": "stays"})):
        names.database["edition_artifacts"].insert_one({"edition_id": str(edition), "kind": kind, "content": content})
    names.database["book_understandings"].insert_one({"book_id": str(nameless), "edition_id": str(edition), "understanding": notes})

    before = names.rows()
    counts, log = names.run()
    assert counts == _found(3, 2, 3) and names.rows() == before
    assert f"book={nameless} title=goes author=goes" in log and f"book={author_only} title=stays author=goes" in log
    assert f"book={named} title=another author=another" in log

    counts, _ = names.run("--write")
    assert counts == _found(3, 2, 3, right=3)
    want = before  # and nothing else is changed, or gone
    want["library_books"][nameless] |= {"title": "my old tale", "title_from_file": True, "author": ""}
    want["library_books"][named] |= {"title": "The Old Mill", "title_from_file": False, "author": "Jane Example"}
    want["library_books"][author_only] |= {"author": ""}
    read = {row["book_id"]: row for row in want["book_sources"].values()}
    read[str(nameless)] |= {"title": "", "author": ""}
    read[str(named)] |= {"title": "The Old Mill", "author": "Jane Example"}
    read[str(author_only)] |= {"author": ""}
    for row in [*want["edition_artifacts"].values(), *want["book_understandings"].values()]:
        if row.get("kind") != "plan":
            row["content" if "content" in row else "understanding"] |= {"title": "Untitled", "author": ""}
    assert names.rows() == want

    # As the other commands call it. "Max Sample" does not get the empty place: the PDF names an author, though no page does.
    assert names.run("--apply")[0] == _found(3, 0, 0) and names.rows() == want


@needs_mongo
def test_names_puts_the_names_of_sections_right_and_nothing_else_of_them(names):
    """In what was read from the PDF and in the reading notes, by the id of the section. The notes of a part of the book have
    only some of the sections."""
    outline = ("landlord 1.pdf", "Part Two", "landlord 3.pdf", "landlord 4.pdf")
    old = [_section(1, outline[0], 1), _section(2, outline[1], 2), _section(3, outline[2], 3), _section(4, outline[3], 4, last_page=9)]
    book = names.add(_pdf_with("green", outline=outline), "my old tale", "", source_title="", title_from_file=True, sections=old)
    edition = names.database["editions"].insert_one({"book_id": str(book), "status": "complete"}).inserted_id
    notes = {"title": "stays", "author": "stays", "sections": [{"id": "s2", "title": "Part Two"}, {"id": "s3", "title": outline[2], "summary": "stays"}]}
    names.database["edition_artifacts"].insert_one({"edition_id": str(edition), "kind": "understanding", "content": notes})
    names.database["book_understandings"].insert_one({"book_id": str(book), "edition_id": str(edition), "understanding": notes})
    names.database["book_understandings"].insert_one({"book_id": str(book), "edition_id": "another", "understanding": {"title": "stays"}})

    want = names.rows()
    counts, log = names.run()
    assert counts == _found(1, 0, 0, 1) and names.rows() == want and f"book={book} title=stays author=stays sections=2 at_work=no" in log
    assert names.run("--apply")[0] == _found(1, 0, 0, 1, right=1)
    [source] = want["book_sources"].values()
    source["sections"][0]["title"], source["sections"][2]["title"] = "Section 1", "Section 3"  # the fourth has other borders
    for row in [*want["edition_artifacts"].values(), *want["book_understandings"].values()]:
        for section in row.get("content", row.get("understanding")).get("sections", []):
            section["title"] = {"s2": "Part Two", "s3": "Section 3"}[section["id"]]
    assert names.rows() == want
    assert names.run("--apply")[0] == _found(1, 0, 0) and names.rows() == want


@needs_mongo
def test_names_leaves_the_names_alone_that_the_pages_show(names):
    """Also the sample, a title from a file name that only its maker sees, and one that the site owner has closed by hand."""
    from app.samples import SAMPLES_DIR, _load

    names.add(_pdf_with("green", "THE OLD MILL", "by Jane Example"), "The Old Mill", "Example, Jane")
    names.add(_pdf_with("grey"), "my old tale", "", source_title="", title_from_file=True)
    names.add(_pdf_with("white", "The Old Mill"), "my old tale", "", source_title="The Old Mill", title_from_file=True)
    sample = (SAMPLES_DIR / "andersen/andersen-four-tales.pdf").read_bytes()
    sections = _load("andersen")["book_source"]["sections"]
    names.add(sample, "Four Tales by Hans Christian Andersen", "Hans Christian Andersen (Project Gutenberg eBook #1597)", sections=sections)
    names.database["library_books"].insert_one(_old_book("never read", "ab" * 32) | {"status": "failed"})
    before = names.rows()
    assert names.run("--write")[0] == _found(4, 0, 0) and names.rows() == before


@needs_mongo
def test_names_fills_no_empty_place(names):
    """It takes away what the pages do not show. A new upload of these PDFs would find a title and an author on page 1."""
    import fitz

    with fitz.open(stream=_pdf_with("green", "The Old Mill", "Max Sample")) as doc:
        doc.set_metadata({})
        pdf = doc.tobytes()
    names.add(pdf, "The Old Mill", "")
    names.add(pdf, "my old tale", "", source_title="", title_from_file=True)
    before = names.rows()
    assert names.run("--apply")[0] == _found(2, 0, 0) and names.rows() == before


@needs_mongo
def test_names_leaves_an_empty_author_empty_beside_a_hidden_one(names):
    """Each of the four places by itself: the row, what was read, and the two copies of the notes."""
    pdf = _pdf_with("green", "The Old Mill", "by Jane Example")
    for source, row, notes in ((HIDDEN_AUTHOR, "", ""), ("", HIDDEN_AUTHOR, HIDDEN_AUTHOR), (HIDDEN_AUTHOR, HIDDEN_AUTHOR, "")):
        for name in names.database.list_collection_names():
            names.database[name].delete_many({})
        book = str(names.add(pdf, "The Old Mill", source))
        names.database["library_books"].update_one({}, {"$set": {"author": row}})
        edition = names.database["editions"].insert_one({"book_id": book, "status": "complete"}).inserted_id
        content = {"title": "The Old Mill", "author": notes}
        names.database["edition_artifacts"].insert_one({"edition_id": str(edition), "kind": "understanding", "content": content})
        names.database["book_understandings"].insert_one({"book_id": book, "understanding": content})
        assert names.run("--apply")[0] == _found(1, 0, 1, right=1)
        now = [names.database["book_sources"].find_one()["author"], names.database["library_books"].find_one()["author"]]
        now += [names.database["edition_artifacts"].find_one()["content"]["author"], names.database["book_understandings"].find_one()["understanding"]["author"]]
        assert now == ["Jane Example" if one else "" for one in (source, row, notes, notes)]
        assert names.run()[0] == _found(1, 0, 0)


@needs_mongo
def test_names_closes_a_file_name_that_an_earlier_release_showed_to_all(names):
    book = names.add(_pdf_with("green"), "my old tale", "", source_title="")
    assert names.run("--write")[0] == _found(1, 1, 0, right=1)
    assert names.database["library_books"].find_one({"_id": book})["title_from_file"] is True


@needs_mongo
def test_names_never_touches_a_book_that_is_read_or_drawn_nor_one_it_cannot_read(names):
    names.add(_pdf_with("green"), status="parsing")
    names.add(_pdf_with("blue"), status="uploaded")
    for word, collection, row in (
        ("grey", "editions", {"status": "drawing"}),
        ("white", "editions", {"status": "awaiting_plan_review"}),
        ("brown", "generation_jobs", {"status": "queued", "kind": "generate"}),
    ):
        names.database[collection].insert_one({"book_id": str(names.add(_pdf_with(word)))} | row)
    broken, gone = names.add(b"%PDF " + HIDDEN_AUTHOR.encode()), names.add(_pdf_with("black"))
    Path(names.database["library_books"].find_one({"_id": gone})["pdf_path"]).unlink()
    before = names.rows()
    counts, log = names.run("--write")
    assert counts == _found(7, 5, 5, at_work=5, not_read=2) and names.rows() == before
    assert f"not read: book={broken}" in log and f"not read: book={gone}" in log


@needs_mongo
def test_names_takes_no_name_away_because_of_a_file_that_is_not_the_one_that_was_added(names):
    """A PDF that lost its end can still be opened, and has empty pages. Then every name seems to be hidden."""
    pdf = _pdf_with("green", "The Old Mill", "by Jane Example")
    book = names.add(pdf, "The Old Mill", "Jane Example")
    Path(names.database["library_books"].find_one({"_id": book})["pdf_path"]).write_bytes(_pdf_with("grey"))
    before = names.rows()
    counts, log = names.run("--apply")
    assert counts == _found(1, 0, 0, not_read=1) and names.rows() == before and f"not read: book={book}" in log


@needs_mongo
def test_names_skips_the_books_whose_names_are_right(names, capsys):
    """A cover can be a picture, and a name can have been put right by hand."""
    from app import migrate

    right, also_right, wrong = (names.add(_pdf_with(word)) for word in ("green", "grey", "white"))
    skip = ["--skip", str(right), "--skip", str(also_right)]
    before = names.rows()
    counts, log = names.run("--apply", *skip)
    assert counts == _found(3, 1, 1, right=1, skipped=2) and str(right) not in log
    after = names.rows()
    assert after["library_books"].pop(wrong) != before["library_books"].pop(wrong) and after["library_books"] == before["library_books"]
    assert names.run(*skip)[0] == _found(3, 0, 0, skipped=2)
    for mistake in (str(right)[:-1], "ab" * 12):
        assert migrate.main(["names", "--apply", "--skip", mistake]) == 2
        assert mistake in capsys.readouterr().err
    assert names.database["library_books"].find_one({"_id": right})["author"] == HIDDEN_AUTHOR


@needs_mongo
def test_names_puts_a_book_right_whose_last_reading_failed(names):
    """Nothing goes on with it by itself, so it is not at work."""
    names.add(_pdf_with("green"), status="failed")
    assert names.run("--apply")[0] == _found(1, 1, 1, right=1)
    assert names.run()[0] == _found(1, 0, 0)


@needs_mongo
def test_names_takes_an_address_away_that_an_earlier_release_found_on_page_1(names):
    pdf = _pdf_with("green", "jane@example.test", "12 Mill Street, Milltown 4711")
    book = names.add(pdf, "jane@example.test", "12 Mill Street, Milltown 4711")
    assert names.run("--apply")[0] == _found(1, 1, 1, right=1)
    row = names.database["library_books"].find_one({"_id": book})
    assert (row["title"], row["title_from_file"], row["author"]) == ("my old tale", True, "")
    assert names.run()[0] == _found(1, 0, 0)


@needs_mongo
def test_names_reads_a_pdf_with_the_limits_of_an_upload(names, monkeypatch):
    """In the PDF process, and for as long as the parse job may."""
    from app import migrate

    monkeypatch.setattr(migrate, "READ_LIMIT_S", 1.0)
    names.add(heavy_pdf())
    assert names.run("--write")[0] == _found(1, 0, 0, not_read=1)


def _forget_settings():
    from app import db as db_module
    from app.settings import get_settings

    get_settings.cache_clear()
    db_module.close_db()
