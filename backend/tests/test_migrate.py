"""The step 2 migration: the books that exist before accounts go to the owner (v0.4 step 2, task 13).

Old-style data is made with raw inserts (no `owner_id`, no `visibility`) and the old unique index on `pdf_hash` is
made by hand. Every test uses a throwaway database with a random name that is dropped at the end; the migration is
never pointed at any other database.

Needs a MongoDB at $TEST_MONGODB_URL; skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone

import pytest
from bson import ObjectId
from pymongo import MongoClient

from helpers import run_scenario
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
        from app.access import is_private, is_site_owner, owns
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
        assert not is_private(books["sample"]) and is_private(books["mine"]) and is_private(books["another"])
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
        before = {collection: list(database[collection].find()) for collection in ("editions", "generation_jobs")}
        for argv in (["step3"], ["step3", "--apply"]):
            caplog.clear()
            assert migrate.main(argv) == 0
            said = capsys.readouterr()
            assert said.out.strip().splitlines() == ["books_with_two_open_editions: 1", "people_with_two_open_runs: 2"]
            assert "--apply" not in said.err  # there is nothing to write, so it does not say how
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
        assert migrate.main(["step3"]) == 0
        assert capsys.readouterr().out.strip().splitlines() == ["books_with_two_open_editions: 0", "people_with_two_open_runs: 0"]
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


@needs_mongo
def test_leftovers_lists_files_and_books_and_changes_nothing(monkeypatch, tmp_path, capsys, caplog):
    from app import migrate
    from app.settings import get_settings

    name = _command_env(monkeypatch, tmp_path, OWNER_EMAIL="")
    client = MongoClient(MONGO_URL)
    try:
        database = client[name]
        assert migrate.main(["leftovers"]) == 2  # with another STORAGE_DIR than the service's, no list would be true
        assert "STORAGE_DIR" in capsys.readouterr().err
        person = database["users"].insert_one({"email": "reader@example.test", "handle": "reader"}).inserted_id
        books = [{**_old_book("Mine", "aa" * 32), "owner_id": str(person)}, {**_old_book("Moved", "bb" * 32), "owner_id": None}]
        books += [{**_old_book("Secret name", "cc" * 32), "owner_id": "f" * 24, "visibility": "public"}]
        gone = database["library_books"].insert_many(books).inserted_ids[2]
        database["kept_books"].insert_one({"pdf_hash": "dd" * 32, "pdf_path": f"/old/{'dd' * 32}.pdf"})
        folder = get_settings().pdf_dir
        folder.mkdir(parents=True)
        named, unnamed = [f"{two * 32}.pdf" for two in ("aa", "bb", "cc", "dd")], [f"{'ee' * 32}.pdf", f"{'aa' * 32}.pdf.{'0' * 32}.gone"]
        for file in named + unnamed:
            (folder / file).write_bytes(b"%PDF" + b" " * 2_000_000)
        rows = {collection: list(database[collection].find()) for collection in database.list_collection_names()}
        assert migrate.main(["leftovers"]) == 0
        said = capsys.readouterr().out.strip().splitlines()
        assert said == ["pdf_files: 6", "pdf_files_that_no_row_names: 2", "books: 3", "books_whose_owner_is_gone: 1"]
        for file in unnamed:
            assert f"no row names this file: {file} 2.0 MB" in caplog.text
        assert not any(f"file: {file} " in caplog.text for file in named)
        assert f"the owner of this book is gone: {gone} public" in caplog.text and "Secret name" not in caplog.text
        assert sorted(file.name for file in folder.iterdir()) == sorted(named + unnamed)
        assert {collection: list(database[collection].find()) for collection in database.list_collection_names()} == rows
    finally:
        client.drop_database(name)
        client.close()
        _forget_settings()


def _forget_settings():
    from app import db as db_module
    from app.settings import get_settings

    get_settings.cache_clear()
    db_module.close_db()
