"""The two signed-in people the frontend fixture seed writes (v0.4 step 2, task 5).

The seed (frontend/scripts/seed_fixture_db.py) writes raw database rows, which skip validation, so these
tests pin that the rows are exactly what the server's own code writes and reads: the same fields as
`make_dev_session`, the same session row as `create_session`, the id of a session equal to `token_id(token)`,
and a working `GET /auth/me` for each token. The file with the tokens is private (mode 600).
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import stat
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from helpers import api_client, run_scenario
from test_preflight import needs_mongo

SEED = Path(__file__).resolve().parents[2] / "frontend" / "scripts" / "seed_fixture_db.py"


@pytest.fixture(scope="module")
def seed():
    spec = importlib.util.spec_from_file_location("seed_fixture_db", SEED)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def test_a_session_id_is_the_hash_of_its_token(seed):
    from app.sessions import token_id

    users, sessions, tokens = seed.people_and_sessions(NOW)
    assert set(tokens) == {"owner", "member", "writer"} and len(set(tokens.values())) == 3
    assert [s["_id"] for s in sessions] == [token_id(tokens[who]) for who in ("owner", "member", "writer")]
    assert [s["user_id"] for s in sessions] == [str(u["_id"]) for u in users]
    assert all(len(s["_id"]) == 64 and s["_id"] != t for s, t in zip(sessions, tokens.values()))


def test_tokens_are_fresh_unless_given(seed):
    first = seed.people_and_sessions(NOW)[2]
    second = seed.people_and_sessions(NOW)[2]
    assert first["owner"] != second["owner"] and first["member"] != second["member"]
    kept = seed.people_and_sessions(NOW, first)
    assert kept[2] == first
    from app.sessions import token_id

    assert [s["_id"] for s in kept[1]] == [token_id(first[who]) for who in ("owner", "member", "writer")]


def test_a_token_file_is_reused_only_when_it_holds_all_three_people_and_the_cookie_name(seed, tmp_path):
    f = tmp_path / "fixture-sessions.json"
    good = {"cookie": "ps_session", "owner": "o" * 43, "member": "m" * 43, "writer": "w" * 43}
    f.write_text(json.dumps(good))
    assert seed.reusable_tokens(f) == {"owner": "o" * 43, "member": "m" * 43, "writer": "w" * 43}
    for bad in (
        {"cookie": "ps_session", "owner": "o" * 43},  # two people missing
        {"cookie": "ps_session", "owner": "o" * 43, "member": "m" * 43},  # a file from before the writer
        {**good, "member": ""},
        {**good, "writer": "m" * 43},  # the same token twice
        {**good, "cookie": "__Host-ps_session"},  # not this stack's cookie
        {key: value for key, value in good.items() if key != "cookie"},
        ["owner", "member"],
    ):
        f.write_text(json.dumps(bad))
        assert seed.reusable_tokens(f) is None, bad
    f.write_text("{not json")
    assert seed.reusable_tokens(f) is None
    assert seed.reusable_tokens(tmp_path / "missing.json") is None


def test_the_people_are_the_sample_people_with_every_field(seed):
    users, _, _ = seed.people_and_sessions(NOW)
    owner, reader, writer = users
    assert (writer["name"], writer["email"], writer["handle"], writer["role"]) == ("Sample Writer", "writer@example.test", "writer", "member")
    assert (owner["name"], owner["email"], owner["handle"], owner["role"]) == ("Sample Owner", "owner@example.test", "sample_owner", "owner")
    assert (reader["name"], reader["email"], reader["handle"], reader["role"]) == ("Sample Reader", "reader@example.test", "sample", "member")
    assert owner["welcomed"] is True and reader["welcomed"] is True and writer["welcomed"] is True
    from app.documents import User

    needed = {name for name in User.model_fields if name not in ("id", "revision_id")}
    for row in users:
        assert needed <= set(row) - {"_id"}, needed - set(row)


def test_the_token_file_is_private_even_when_it_existed(seed, tmp_path):
    target = tmp_path / "sub" / "fixture-sessions.json"
    seed.write_private(target, '{"a": 1}\n')
    assert stat.S_IMODE(os.stat(target).st_mode) == 0o600
    target.chmod(0o644)
    seed.write_private(target, '{"a": 2}\n')
    assert stat.S_IMODE(os.stat(target).st_mode) == 0o600 and json.loads(target.read_text()) == {"a": 2}


def test_the_seed_names_the_plain_cookie(seed):
    assert seed.FIXTURE_COOKIE == "ps_session"
    assert seed.SESSIONS_FILE.parts[-2:] == (".dev", "fixture-sessions.json")


@needs_mongo
def test_the_rows_are_what_the_server_writes_and_reads(seed, monkeypatch, tmp_path):
    async def scenario():
        from app.dev_session import make_dev_session
        from app.documents import Session, User
        from app.main import app

        users, sessions, tokens = seed.people_and_sessions(datetime.now(timezone.utc))
        await User.get_motor_collection().insert_many(users)
        await Session.get_motor_collection().insert_many(sessions)

        for who, role, name, handle, can_make in (
            ("owner", "owner", "Sample Owner", "sample_owner", True),
            ("member", "member", "Sample Reader", "sample", False),
            ("writer", "member", "Sample Writer", "writer", False),
        ):
            async with api_client(app, token=tokens[who]) as api:
                body = (await api.get("/auth/me")).json()
            assert body["user"]["name"] == name and body["user"]["handle"] == handle and body["user"]["role"] == role
            assert body["user"]["welcomed"] is True and body["can_make"] is can_make

        # the same field set as the rows the server's own tool writes
        seeded = await User.get_motor_collection().find_one({"email": "owner@example.test"})
        seeded_session = await Session.get_motor_collection().find_one({"_id": sessions[0]["_id"]})
        await User.get_motor_collection().delete_many({})
        await Session.get_motor_collection().delete_many({})
        await make_dev_session("owner")
        made = await User.get_motor_collection().find_one({"email": "owner@example.test"})
        made_session = await Session.get_motor_collection().find_one({})
        assert set(seeded) == set(made) and set(seeded_session) == set(made_session)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


# --- the insert path itself (sync pymongo, a throwaway database on the test MongoDB) ---


def _run_insert(seed, monkeypatch, tmp_path, *, db_name, as_fixture):
    """Run `insert` with an empty shelf against the test MongoDB. With as_fixture the seed is told that this
    database is THE fixture one (its checks read the module's names when they run); the token file goes to tmp_path."""
    from test_preflight import MONGO_URL

    target = tmp_path / ".dev" / "fixture-sessions.json"
    monkeypatch.setenv("MONGODB_URL", MONGO_URL)
    monkeypatch.setenv("DB_NAME", db_name)
    monkeypatch.setattr(seed, "SESSIONS_FILE", target)
    if as_fixture:
        monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
        monkeypatch.setattr(seed, "FIXTURE_DB", db_name)
    seed.insert({"storage_dir": str(tmp_path / "storage"), "books": []})
    return target


def _drop(db_name):
    from pymongo import MongoClient

    from test_preflight import MONGO_URL

    client = MongoClient(MONGO_URL)
    try:
        client.drop_database(db_name)
    finally:
        client.close()


@needs_mongo
def test_insert_writes_the_token_file_and_the_rows_it_names(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from pymongo import MongoClient

    from bson import ObjectId

    from app.sessions import token_id
    from test_preflight import MONGO_URL

    db_name = f"ps_fixseed_{uuid.uuid4().hex[:8]}"
    try:
        target = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
        capsys.readouterr()
        assert stat.S_IMODE(os.stat(target).st_mode) == 0o600
        written = json.loads(target.read_text())
        assert set(written) == {"cookie", "owner", "member", "writer"} and written["cookie"] == "ps_session"

        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            db = client[db_name]
            for who, role, handle in (("owner", "owner", "sample_owner"), ("member", "member", "sample"), ("writer", "member", "writer")):
                session = db["sessions"].find_one({"_id": token_id(written[who])})
                person = db["users"].find_one({"_id": ObjectId(session["user_id"])})
                assert (person["handle"], person["role"], person["welcomed"]) == (handle, role, True)
            assert db["users"].count_documents({}) == 3 and db["sessions"].count_documents({}) == 3
            assert db["library_books"].count_documents({"owner_id": "5a3b00000000000000000003"}) == 0  # the writer has no book
        finally:
            client.close()

        # a second run keeps the same tokens (a browser signed in before stays signed in), tightens a loosened file and keeps two rows each
        target.chmod(0o644)
        again = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
        capsys.readouterr()
        assert json.loads(again.read_text()) == written
        assert stat.S_IMODE(os.stat(again).st_mode) == 0o600
        client = MongoClient(MONGO_URL)
        try:
            assert client[db_name]["sessions"].count_documents({}) == 3 and client[db_name]["users"].count_documents({}) == 3
        finally:
            client.close()
    finally:
        _drop(db_name)


@needs_mongo
def test_insert_into_a_launch_t5_database_writes_no_token_file(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from pymongo import MongoClient

    from test_preflight import MONGO_URL

    db_name = f"launch_t5_{uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(seed, "SHARED_TEST_URL", "")  # this test runs against the test MongoDB on purpose; the rule itself is tested by address below
    try:
        target = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=False)
        capsys.readouterr()
        assert not target.exists() and not target.parent.exists()
        client = MongoClient(MONGO_URL)
        try:
            assert client[db_name]["users"].count_documents({}) == 3  # the people are there, the file is not
        finally:
            client.close()
    finally:
        _drop(db_name)


def test_insert_still_refuses_any_other_database(seed, monkeypatch, tmp_path):
    target = tmp_path / ".dev" / "fixture-sessions.json"
    monkeypatch.setattr(seed, "SESSIONS_FILE", target)
    monkeypatch.setenv("MONGODB_URL", "mongodb://127.0.0.1:27028")
    monkeypatch.setenv("DB_NAME", "panelsummary")
    with pytest.raises(SystemExit):
        seed.insert({"storage_dir": str(tmp_path), "books": []})
    assert not target.exists()


@pytest.mark.parametrize(
    "url, name, allowed",
    [
        ("mongodb://127.0.0.1:27018", "ps_frontend_fixture", True),  # the first stack, as before
        ("mongodb://127.0.0.1:27018/", "ps_frontend_fixture", True),
        ("mongodb://127.0.0.1:27019", "ps_frontend_fixture", True),  # the second stack
        ("mongodb://127.0.0.1:27019/", "ps_frontend_fixture", True),
        ("mongodb://127.0.0.1:27020", "ps_frontend_fixture", False),  # no other port
        ("mongodb://127.0.0.1:27028", "ps_frontend_fixture", False),
        ("mongodb://127.0.0.1:27017", "ps_frontend_fixture", False),
        ("mongodb://10.0.0.5:27019", "ps_frontend_fixture", False),  # not this host
        ("mongodb://localhost:27019", "ps_frontend_fixture", False),  # not its name
        ("mongodb://localhost:27018", "ps_frontend_fixture", False),
        ("mongodb://127.0.0.1:27019", "panelsummary", False),  # not another database
        ("mongodb://127.0.0.1:27019", "ps_frontend_fixture2", False),
        ("mongodb://127.0.0.1:27018", "panelsummary", False),
        ("mongodb://user@127.0.0.1:27019", "ps_frontend_fixture", False),
        ("mongodb://127.0.0.1:27019,evil.example:27017", "ps_frontend_fixture", False),
        ("mongodb://127.0.0.1:27020", "launch_t5_x", True),  # the private launch database stays
        ("mongodb://127.0.0.1:27018", "launch_t5_x", False),
        ("mongodb://localhost:27020", "launch_t5_x", False),
        ("mongodb://127.0.0.1:27020,evil.example:27017", "launch_t5_x", False),  # a second host after the port
        ("mongodb://127.0.0.1:1@evil.example:27017", "launch_t5_x", False),  # "127.0.0.1:1" is a user name here
        ("mongodb://127.0.0.1:27028", "launch_t5_x", False),  # the shared test MongoDB is never wiped
        ("mongodb://127.0.0.1:27028/", "launch_t5_x", False),
        ("mongodb://127.0.0.1:27020/", "launch_t5_x", True),  # a trailing slash is used today
        ("mongodb://127.0.0.1:", "launch_t5_x", False),
        ("mongodb://127.0.0.1:27020/admin", "launch_t5_x", False),
        ("", "ps_frontend_fixture", False),
    ],
)
def test_the_seed_target_is_decided_by_exact_names(seed, url, name, allowed):
    """A pure decision (no connection): the two fixture stacks by exact url, or a private launch_t5* database on another local port."""
    assert seed.target_allowed(url, name) is allowed


def test_the_fixture_urls_are_a_tuple_of_the_two_exact_stacks(seed):
    assert seed.FIXTURE_URLS == ("mongodb://127.0.0.1:27018", "mongodb://127.0.0.1:27019")


@pytest.mark.parametrize(
    "url, name",
    [
        ("mongodb://127.0.0.1:27020", "ps_frontend_fixture"),
        ("mongodb://10.0.0.5:27019", "ps_frontend_fixture"),
        ("mongodb://127.0.0.1:27019", "panelsummary"),
        ("mongodb://localhost:27019", "ps_frontend_fixture"),
    ],
)
def test_insert_refuses_the_other_targets_before_any_connection(seed, monkeypatch, tmp_path, url, name):
    """A refused target never reaches pymongo: a connection attempt here would fail the test."""
    import pymongo

    def no_connection(*args, **kwargs):
        raise AssertionError("insert opened a connection to a refused target")

    monkeypatch.setattr(pymongo, "MongoClient", no_connection)
    target = tmp_path / ".dev" / "fixture-sessions.json"
    monkeypatch.setattr(seed, "SESSIONS_FILE", target)
    monkeypatch.setenv("MONGODB_URL", url)
    monkeypatch.setenv("DB_NAME", name)
    with pytest.raises(SystemExit) as refused:
        seed.insert({"storage_dir": str(tmp_path), "books": []})
    assert "27018" in str(refused.value) and "27019" in str(refused.value)  # the line names both targets
    assert not target.exists()


def test_the_token_file_is_per_worktree(seed):
    """Each worktree has its own .dev/fixture-sessions.json (the seed's REPO is the folder above frontend/), so the second stack signs in with its own sessions."""
    assert seed.SESSIONS_FILE == seed.REPO / ".dev" / "fixture-sessions.json"
    assert seed.REPO == SEED.parents[2]


@needs_mongo
def test_a_reseed_keeps_the_sample_sessions_and_removes_strangers(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from bson import ObjectId
    from pymongo import MongoClient

    from app.sessions import token_id
    from test_preflight import MONGO_URL

    db_name = f"ps_fixseed_{uuid.uuid4().hex[:8]}"
    try:
        target = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
        capsys.readouterr()
        first = json.loads(target.read_text())
        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            db = client[db_name]
            # a stranger: a person and a session that the dev tool (or a test) made
            stranger = ObjectId()
            db["users"].insert_one({"_id": stranger, "email": "stranger@example.test", "handle": "stranger"})
            db["sessions"].insert_one({"_id": token_id("stranger-token"), "user_id": str(stranger)})

            again = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
            capsys.readouterr()
            assert json.loads(again.read_text()) == first  # the same tokens
            assert sorted(str(u["_id"]) for u in db["users"].find()) == [f"5a3b0000000000000000000{n}" for n in (1, 2, 3)]
            assert sorted(s["_id"] for s in db["sessions"].find()) == sorted(token_id(first[r]) for r in ("owner", "member", "writer"))
            assert db["users"].count_documents({"email": "stranger@example.test"}) == 0

            # a token file with one person missing: fresh tokens for both, written to the file; the old sessions go
            target.write_text(json.dumps({"cookie": "ps_session", "owner": first["owner"]}))
            fresh = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
            capsys.readouterr()
            made = json.loads(fresh.read_text())
            assert set(made) == {"cookie", "owner", "member", "writer"} and made["owner"] != first["owner"] and made["member"] != first["member"]
            assert sorted(s["_id"] for s in db["sessions"].find()) == sorted(token_id(made[r]) for r in ("owner", "member", "writer"))
            assert db["users"].count_documents({}) == 3

            # a file that is not there at all: fresh tokens, the file is written (mode 600)
            target.unlink()
            third = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
            capsys.readouterr()
            assert json.loads(third.read_text())["owner"] != made["owner"] and stat.S_IMODE(os.stat(third).st_mode) == 0o600
            assert db["sessions"].count_documents({}) == 3
        finally:
            client.close()
    finally:
        _drop(db_name)


def test_strangers_go_before_the_sample_rows_are_written_and_never_the_sample_ids(seed):
    """The reseed removes every other person and session first (the unique email and handle indexes would refuse the upsert while a
    stranger holds a sample email or handle), then upserts the three people and their sessions. The delete never matches the sample
    ids, so the sample rows are not missing at any moment. Pinned on the source order and the filter."""
    source = SEED.read_text(encoding="utf-8")
    body = source[source.index("def insert(") :]
    delete_users = body.index('db["users"].delete_many({"_id": {"$nin"')
    delete_sessions = body.index('db["sessions"].delete_many({"_id": {"$nin"')
    assert max(delete_users, delete_sessions) < body.index("replace_one")
    assert '"users"' not in source[source.index("COLLECTIONS = [") : source.index("]", source.index("COLLECTIONS = ["))]


@needs_mongo
def test_a_stranger_holding_a_sample_email_or_handle_does_not_stop_a_reseed(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from bson import ObjectId
    from pymongo import MongoClient

    from test_preflight import MONGO_URL

    db_name = f"ps_fixseed_{uuid.uuid4().hex[:8]}"
    try:
        target = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
        capsys.readouterr()
        first = json.loads(target.read_text())
        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            db = client[db_name]
            # the sample people are gone from the database, so only strangers hold their names (as in a database that was mixed up)
            db["users"].delete_many({})
            # one stranger with a sample email, one with a sample handle (the unique indexes the server makes), one of them signed in
            db["users"].create_index("email", unique=True)
            db["users"].create_index("handle", unique=True)
            by_email, by_handle = ObjectId(), ObjectId()
            db["users"].insert_one({"_id": by_email, "email": "reader@example.test", "handle": "someone_else"})
            db["users"].insert_one({"_id": by_handle, "email": "other@example.test", "handle": "sample_owner"})
            db["sessions"].insert_one({"_id": "s" * 64, "user_id": str(by_email)})

            again = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)  # used to fail with E11000
            capsys.readouterr()
            assert json.loads(again.read_text()) == first
            people = {str(u["_id"]): (u["email"], u["handle"]) for u in db["users"].find()}
            assert people == {
                "5a3b00000000000000000001": ("owner@example.test", "sample_owner"),
                "5a3b00000000000000000002": ("reader@example.test", "sample"),
                "5a3b00000000000000000003": ("writer@example.test", "writer"),
            }
            assert db["sessions"].count_documents({}) == 3 and db["sessions"].count_documents({"_id": "s" * 64}) == 0
        finally:
            client.close()
    finally:
        _drop(db_name)


# --- the books belong to Sample Owner; the old single-field PDF index goes (v0.4 step 2, task 9) ---


def test_the_owner_id_the_books_get_is_the_id_of_sample_owner(seed):
    users, _, _ = seed.people_and_sessions(NOW)
    assert seed.SAMPLE_OWNER_ID == str(users[0]["_id"]) and users[0]["handle"] == "sample_owner"


def _book_payload(tmp_path, *, private):
    """Two tiny books as the TypeScript side sends them: the PDF source and a document without owner fields."""
    books = []
    for number in (1, 2):
        pdf = tmp_path / f"book{number}.pdf"
        pdf.write_bytes(b"%PDF-1.4 fixture " + str(number).encode())
        doc = {"_id": f"{number:024x}", "title": f"Book {number}", "status": "parsed"}
        if private and number == 2:
            doc["visibility"] = "private"
        books.append({"pdf_source": str(pdf), "doc": doc, "source": None})
    return {"storage_dir": str(tmp_path / "storage"), "books": books}


@needs_mongo
def test_every_fixture_book_belongs_to_sample_owner_and_the_old_pdf_index_goes(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from pymongo import MongoClient

    from test_preflight import MONGO_URL

    db_name = f"ps_fixseed_{uuid.uuid4().hex[:8]}"
    try:
        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            # a fixture database from before accounts: the old index, which would stop two people holding one PDF
            client[db_name]["library_books"].create_index("pdf_hash", unique=True)
            monkeypatch.setenv("MONGODB_URL", MONGO_URL)
            monkeypatch.setenv("DB_NAME", db_name)
            monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")
            monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
            monkeypatch.setattr(seed, "FIXTURE_DB", db_name)
            seed.insert(_book_payload(tmp_path, private=True))
            capsys.readouterr()
            rows = list(client[db_name]["library_books"].find().sort("title"))
            assert [r["owner_id"] for r in rows] == ["5a3b00000000000000000001"] * 2
            assert [r["visibility"] for r in rows] == ["public", "private"]
            keys = [v["key"] for v in client[db_name]["library_books"].index_information().values() if v.get("unique")]
            assert [("pdf_hash", 1)] not in keys
            # so another person can hold the same PDF now
            client[db_name]["library_books"].insert_one({**rows[0], "_id": __import__("bson").ObjectId(), "owner_id": "5a3b00000000000000000002"})
            # and a second run (the old index is already gone) works too
            seed.insert(_book_payload(tmp_path, private=False))
            capsys.readouterr()
            assert [r["visibility"] for r in client[db_name]["library_books"].find().sort("title")] == ["public", "public"]
        finally:
            client.close()
    finally:
        _drop(db_name)


@needs_mongo
def test_a_seed_can_give_the_writer_a_book_pages_a_start_and_a_day_and_the_next_one_takes_them_back(seed, monkeypatch, tmp_path, capsys):
    """The states with free pages. What the seed writes is read back by the server's own code, and nothing of it stays."""

    async def scenario():
        from app.documents import FreeStart, KeptBook, LibraryBook, SpendDay, User, utcnow
        from app.free_pages import committed_on, left_today, pages_left, utc_day

        from test_preflight import MONGO_URL

        name = os.environ["DB_NAME"]
        monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
        monkeypatch.setattr(seed, "FIXTURE_DB", name)
        monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")
        payload = _book_payload(tmp_path, private=False)
        payload["books"][0]["doc"]["owner_id"] = seed.SAMPLE_IDS["writer"]
        edition = "5a3b0000000000000000abcd"
        payload["people"] = {"writer": {"free_pages_used": 6, "welcomed": False}}
        payload["started_today"] = ["writer"]
        payload["spent_today"] = {edition: 10}
        seed.insert(payload)

        writer = await User.find_one(User.handle == "writer")
        member = await User.find_one(User.handle == "sample")
        assert sorted([b.owner_id async for b in LibraryBook.find()]) == [seed.SAMPLE_OWNER_ID, str(writer.id)]
        now = utcnow()
        assert (pages_left(writer), pages_left(member)) == (4, 10) and not writer.welcomed and member.welcomed
        assert await left_today(writer, now) == (0, 5) and await left_today(member, now) == (1, 5)
        assert await committed_on(utc_day(now)) == 10
        assert (await SpendDay.find_one()).runs[edition].open is False
        start = await FreeStart.find_one()
        assert timedelta(days=1) <= start.expires_at.replace(tzinfo=timezone.utc) - now <= timedelta(days=2)

        await KeptBook.get_motor_collection().insert_one({"pdf_hash": "x"})  # left by a removed book of the last use
        seed.insert({"storage_dir": str(tmp_path / "storage"), "books": []})
        writer = await User.get(writer.id)
        assert pages_left(writer) == 10 and writer.welcomed and await left_today(writer, now) == (1, 5)
        assert await committed_on(utc_day(now)) == 0 and await KeptBook.find_one() is None

        for wrong in ({"people": {"writer": {"role": "owner"}}}, {"people": {"nobody": {}}}, {"started_today": ["nobody"]}, {"books": _book_payload(tmp_path, private=False)["books"], "owner": "5a3b000000000000000000ff"}):
            if stranger := wrong.pop("owner", None):
                wrong["books"][1]["doc"]["owner_id"] = stranger
            with pytest.raises(SystemExit):
                seed.insert({"storage_dir": str(tmp_path / "storage"), "books": [], **wrong})
            assert await LibraryBook.count() == 0 and await User.count() == 3  # it said no before it wrote anything

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_copy_of_a_pdf_with_extra_bytes_is_a_second_book_with_its_own_hash(seed, monkeypatch, tmp_path, capsys):
    import uuid

    from pymongo import MongoClient

    from test_preflight import MONGO_URL

    db_name = f"ps_fixseed_{uuid.uuid4().hex[:8]}"
    try:
        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            monkeypatch.setenv("MONGODB_URL", MONGO_URL)
            monkeypatch.setenv("DB_NAME", db_name)
            monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")
            monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
            monkeypatch.setattr(seed, "FIXTURE_DB", db_name)
            payload = _book_payload(tmp_path, private=False)
            # book 2 is book 1's file with a marker added after its end
            payload["books"][1]["pdf_source"] = payload["books"][0]["pdf_source"]
            payload["books"][1]["pdf_extra"] = "\n% fixture copy: second\n"
            seed.insert(payload)
            capsys.readouterr()
            rows = list(client[db_name]["library_books"].find().sort("title"))
            assert len({r["pdf_hash"] for r in rows}) == 2
            assert Path(rows[1]["pdf_path"]).read_bytes() == Path(rows[0]["pdf_path"]).read_bytes() + b"\n% fixture copy: second\n"
        finally:
            client.close()
    finally:
        _drop(db_name)


@needs_mongo
def test_the_books_whose_first_page_is_drawn_are_in_the_feed_as_the_server_puts_them_there(seed, monkeypatch, tmp_path, capsys):
    """Without the two fields others see none of the seeded books (backend/app/access.py). The server's own code is the judge."""

    async def scenario():
        from app import access
        from app.documents import LibraryBook
        from app.feed import missing

        from test_preflight import MONGO_URL

        monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
        monkeypatch.setattr(seed, "FIXTURE_DB", os.environ["DB_NAME"])
        monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")
        payload = _book_payload(tmp_path, private=False)
        drawn, bare = (book["doc"]["_id"] for book in payload["books"])
        old, new, first = "5a3b0000000000000000000a", "5a3b0000000000000000000b", "5a3b0000000000000000000c"
        # the drawn book: two editions with an accepted page 1, the newer one written first; the other book: only its page 2 is accepted
        payload["editions"] = [{"_id": id, "book_id": book, "status": "complete"} for id, book in ((new, drawn), (old, drawn), (first, bare))]
        pages = [(new, 1, "accepted", 60), (new, 2, "accepted", 30), (old, 1, "accepted", 600), (first, 1, "failed", 60), (first, 2, "accepted", 60)]
        payload["edition_pages"] = [
            {"_id": f"5a3b0000000000000000{n:04d}", "edition_id": id, "page_number": number, "status": status, "svg": "<svg/>" if status == "accepted" else None, "updated_at": {"$ago": ago}}
            for n, (id, number, status, ago) in enumerate(pages, start=1)
        ]
        seed.insert(payload)
        capsys.readouterr()

        books = {str(book.id): book async for book in LibraryBook.find()}
        assert (books[drawn].feed_edition_id, access.is_undrawn(books[drawn])) == (new, False)
        rows = LibraryBook.get_motor_collection().database["edition_pages"]
        page_1 = await rows.find_one({"edition_id": new, "page_number": 1})
        assert books[drawn].feed_at == page_1["updated_at"]  # page 1's own time, not that of the seed
        assert (books[bare].feed_edition_id, books[bare].feed_at, access.is_undrawn(books[bare])) == (None, None, True)
        assert await missing(rows.database) == []  # `python -m app.migrate step3` has nothing left to write

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_seed_can_have_everybody_save_the_manga_of_the_others_and_the_next_one_takes_the_saves_back(seed, monkeypatch, tmp_path, capsys):
    async def scenario():
        from app.documents import Save, User
        from app.saves import saved_books, set_saved

        from test_preflight import MONGO_URL

        monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
        monkeypatch.setattr(seed, "FIXTURE_DB", os.environ["DB_NAME"])
        monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")

        def payload(**more):
            books = [*_book_payload(tmp_path, private=False)["books"], *_book_payload(tmp_path, private=True)["books"]]
            for number, book in enumerate(books):  # the owner's: drawn, not drawn, drawn and private; and the writer's: drawn
                book["doc"].update(_id=f"5a3b0000000000000000b{number:03d}", title="ABCD"[number])
                book["pdf_extra"] = str(number)
            books[2]["doc"]["visibility"], books[3]["doc"]["visibility"] = "private", "public"
            books[3]["doc"]["owner_id"] = seed.SAMPLE_IDS["writer"]
            editions = [{"_id": f"5a3b0000000000000000e{n:03d}", "book_id": books[n]["doc"]["_id"], "status": "complete"} for n in (0, 2, 3)]
            pages = [{"_id": one["_id"].replace("e", "f"), "edition_id": one["_id"], "page_number": 1, "status": "accepted", "updated_at": {"$ago": 60}} for one in editions]
            return {"storage_dir": str(tmp_path / "storage"), "books": books, "editions": editions, "edition_pages": pages, **more}

        async def on_the_shelf():
            people = {who: await User.find_one(User.handle == handle) for who, handle in (("owner", "sample_owner"), ("member", "sample"), ("writer", "writer"))}
            return {who: "".join([book.title for book in await saved_books(person)]) for who, person in people.items()}

        seed.insert(payload(with_saves=True))
        assert await on_the_shelf() == {"owner": "D", "member": "AD", "writer": "A"}  # never their own, a private one or one that is not drawn
        await set_saved(seed.SAMPLE_IDS["member"], "5a3b0000000000000000b000", False)
        await set_saved(seed.SAMPLE_IDS["member"], "5a3b0000000000000000b000", True)
        assert (await on_the_shelf())["member"] == "AD"  # saved again it is the newest
        seed.insert(payload())
        capsys.readouterr()
        assert await Save.count() == 0

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_feed_seed_can_have_a_fourth_maker_a_hidden_manga_and_the_saves_of_one_person(seed, monkeypatch, tmp_path, capsys):
    """What `--state feed` needs beside the other states. The server's own answers are the judge."""

    async def scenario():
        from app.api.feed import read_feed
        from app.documents import User
        from app.saves import saved_books
        from fastapi import Response

        from test_preflight import MONGO_URL

        monkeypatch.setattr(seed, "FIXTURE_URLS", (MONGO_URL,))
        monkeypatch.setattr(seed, "FIXTURE_DB", os.environ["DB_NAME"])
        monkeypatch.setattr(seed, "SESSIONS_FILE", tmp_path / ".dev" / "fixture-sessions.json")

        ids = {title: f"5a3b0000000000000000b{number:03d}" for number, title in enumerate("ABCD")}
        books = []
        for number, (title, whose) in enumerate({"A": seed.SAMPLE_OWNER_ID, "B": seed.SAMPLE_IDS["writer"], "C": seed.MAKER_ID, "D": seed.MAKER_ID}.items()):
            book = _book_payload(tmp_path, private=False)["books"][0]
            book["doc"].update(_id=ids[title], title=title, owner_id=whose)
            book["pdf_extra"] = str(number)
            books.append(book)
        books[3]["doc"]["hidden_at"] = {"$ago": 60}
        editions = [{"_id": f"5a3b0000000000000000e{n:03d}", "book_id": id, "status": "complete"} for n, id in enumerate(ids.values())]
        pages = [{"_id": one["_id"].replace("e", "f"), "edition_id": one["_id"], "page_number": 1, "status": "accepted", "updated_at": {"$ago": 60 * n + 60}} for n, one in enumerate(editions)]
        payload = {"storage_dir": str(tmp_path / "storage"), "books": books, "editions": editions, "edition_pages": pages}

        # D is hidden: nobody finds it, and nobody has saved it. Each person's saves are as told, the newest first.
        seed.insert({**json.loads(json.dumps(payload)), "saved": {"member": [ids["C"], ids["A"]]}})
        reader = await User.find_one(User.handle == "sample")
        items = (await read_feed(Response(), user=reader))["items"]
        assert [(one["title"], one["owner_handle"], one["saved"]) for one in items] == [("A", "sample_owner", True), ("B", "writer", False), ("C", "sample_maker", True)]
        assert [book.title for book in await saved_books(reader)] == ["C", "A"]
        maker = await User.get(seed.MAKER_ID)
        assert (maker.role, maker.email, maker.welcomed) == ("member", "maker@example.test", True)

        # everybody saves everything that others show: not the hidden one
        seed.insert({**json.loads(json.dumps(payload)), "with_saves": True})
        assert sorted(book.title for book in await saved_books(await User.find_one(User.handle == "sample"))) == ["A", "B", "C"]

        # a seed without that person's books takes them away again
        seed.insert({**payload, "books": books[:1], "editions": [], "edition_pages": []})
        capsys.readouterr()
        assert await User.get(seed.MAKER_ID) is None and await User.count() == 3

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


# The repository is public: no committed file may name a path on somebody's own computer (it would carry a person's
# folder name). Every tracked text file is scanned, in every folder. The guard matches the general SHAPE of such a path,
# never a real one, so it names nobody. A bare folder name with nothing after it (a list of folders to refuse, a regex) is
# not a path and does not match. A file may keep a match only if it is listed in ALLOWED_MACHINE_PATHS with its reason; the
# test below it fails when an entry no longer holds a match, so the list cannot go stale. No file needs an entry today.
# The test asks git for the tracked files, so it needs a git checkout (CI is one); anywhere else it skips.
_START = rb"(?<![\w.-])"  # a path starts a word: "example.com/home/x/" is a web address, not a path
_SEP = rb"(?:/|\\/|%2[Ff])"  # a slash as written in a path, in JSON, or in a web address
_NAME = rb"[A-Za-z0-9_]"
_ROOT = rb"(?:Users|USERS|Volumes|VOLUMES)"  # lower case is left alone: "/users/me" is an API route
MACHINE_PATH_SHAPES = {
    "a user folder (macOS or Linux home)": re.compile(_START + rb"/(?:Users|USERS)/(?!Shared\b)" + _NAME),  # Shared is nobody's own
    "a mounted volume": re.compile(_START + rb"/(?:Volumes|VOLUMES)/" + _NAME),
    "a Linux home folder": re.compile(_START + rb"/home/" + _NAME + rb"[\w.-]*/"),
    "a Windows user folder": re.compile(rb"[A-Za-z]:\\{1,2}Users\\{1,2}" + _NAME, re.IGNORECASE),
    "a scratch folder named after a path (the dashed form)": re.compile(
        rb"(?<![\w-])-(?:Users|Volumes|private-tmp|private-var)-" + _NAME
    ),
    "a machine's private temp folder": re.compile(_START + rb"/(?:private/(?:tmp|var)|var/folders)/" + _NAME),
    "a Linux mount of another disk (/mnt, /media)": re.compile(
        _START + rb"/(?:mnt/[A-Za-z]/Users/|media/" + _NAME + rb"[\w.-]*/)" + _NAME
    ),
    "an encoded or escaped path": re.compile(_START + rb"(?:%2[Ff]|\\/)" + _ROOT + _SEP + _NAME),
    # "/Users/" or "/Volumes/" ends a line and the name starts the next one (a hard-wrapped sentence, also in a quote or a list)
    "a path wrapped onto the next line": re.compile(
        _START + rb"/" + _ROOT + rb"/[ \t]*\r?\n[ \t]*(?:[>*+-][ \t]*)*(?P<at>" + _NAME + rb")"
    ),
}
ALLOWED_MACHINE_PATHS: dict[str, str] = {}
TEXT_SCAN_LIMIT = 8192  # a file with a NUL byte in its first bytes is binary and is skipped


def _tracked_files(repo: Path) -> list[str]:
    """Every file git tracks, as repo-relative paths. Skips the test when there is no git checkout to ask."""
    try:
        done = subprocess.run(["git", "-C", str(repo), "ls-files", "-z"], capture_output=True, check=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        pytest.skip("not a git checkout (or git is missing): there is no list of tracked files to scan")
    return [name for name in done.stdout.decode("utf-8", "surrogateescape").split("\0") if name]


def machine_path_hits(data: bytes, shapes: dict[str, re.Pattern[bytes]] | None = None) -> list[tuple[int, str]]:
    """(line number, kind of path) for each place that names a machine path. Nothing of the path itself is returned.
    The whole text is searched, so a path wrapped onto the next line is seen; its line is the one that holds the name."""
    if b"\0" in data[:TEXT_SCAN_LIMIT]:
        return []
    hits: set[tuple[int, str]] = set()
    for kind, shape in (MACHINE_PATH_SHAPES if shapes is None else shapes).items():
        for found in shape.finditer(data):
            at = found.start("at") if "at" in shape.groupindex else found.start()
            hits.add((data.count(b"\n", 0, at) + 1, kind))
    return sorted(hits)


def _scan_tracked_files(repo: Path) -> tuple[int, dict[str, list[tuple[int, str]]]]:
    scanned, found = 0, {}
    for rel in _tracked_files(repo):
        path = repo / rel
        if path.is_symlink() or not path.is_file():
            continue
        scanned += 1
        hits = machine_path_hits(path.read_bytes())
        if hits:
            found[rel] = hits
    return scanned, found


_SLASH, _BACK = "/", chr(92)


def _parts(*pieces: str) -> str:
    return "".join(pieces)


def _shape_cases() -> list[tuple[str, str, str]]:
    """(kind, label, text) built from parts, so this file holds no machine path itself. Each text is caught by exactly its kind."""
    s, b = _SLASH, _BACK
    users, volumes, home = _parts(s, "Users", s), _parts(s, "Volumes", s), _parts(s, "home", s)
    return [
        ("a user folder (macOS or Linux home)", "user folder", users + "someone" + s + "Desktop"),
        ("a user folder (macOS or Linux home)", "upper case", _parts(s, "USERS", s, "someone", s, "x")),
        ("a mounted volume", "volume", "Run it from " + volumes + "Some Disk" + s + "worktrees" + s + "x"),
        ("a mounted volume", "upper case", _parts(s, "VOLUMES", s, "Disk", s, "x")),
        ("a Linux home folder", "home", '"' + home + "someone" + s + 'work"'),
        ("a Windows user folder", "windows", _parts("C:", b, "Users", b, "someone", b, "work")),
        ("a Windows user folder", "windows, doubled", _parts("C:", b * 2, "Users", b * 2, "someone")),
        ("a Windows user folder", "windows, lower case", _parts("c:", b, "users", b, "someone", b, "x")),
        ("a scratch folder named after a path (the dashed form)", "dashed user", _parts("scratch", s, "-", "Users", "-someone-Desktop", s, "x")),
        ("a scratch folder named after a path (the dashed form)", "dashed volume", _parts("~", s, ".projects", s, "-", "Volumes", "-Disk-x-work")),
        ("a scratch folder named after a path (the dashed form)", "dashed tmp", _parts("x", s, "-private", "-tmp-abc", s, "y")),
        ("a scratch folder named after a path (the dashed form)", "dashed var", _parts("x", s, "-private", "-var-abc")),
        ("a machine's private temp folder", "private tmp", _parts(s, "private", s, "tmp", s, "abc", s, "out")),
        ("a Linux mount of another disk (/mnt, /media)", "wsl", _parts(s, "mnt", s, "c", s, "Users", s, "someone", s, "x")),
        ("a Linux mount of another disk (/mnt, /media)", "media", _parts(s, "media", s, "someone", s, "disk")),
        ("an encoded or escaped path", "url-encoded", _parts("?p=%2F", "Users", "%2Fsomeone")),
        ("an encoded or escaped path", "url-encoded, lower case", _parts("?p=%2f", "Volumes", "%2fDisk")),
        ("an encoded or escaped path", "json-escaped", _parts('"', b, "/Users", b, "/someone", '"')),
        ("a path wrapped onto the next line", "users", "see " + users + "\nsomeone" + s + "work"),
        ("a path wrapped onto the next line", "volumes, after a space", "from " + volumes + "  \nSome Disk" + s + "x"),
        ("a path wrapped onto the next line", "markdown quote", "> in " + volumes + "\n> Some Disk" + s + "x"),
        ("a path wrapped onto the next line", "markdown list", "- in " + volumes + "\n  - Some Disk"),
        ("a path wrapped onto the next line", "windows line end", "see " + users + "\r\nsomeone"),
    ]


def test_each_shape_catches_its_cases_and_only_its_own_shape_does():
    for kind, label, text in _shape_cases():
        assert {k for _n, k in machine_path_hits(text.encode())} == {kind}, (kind, label)
        without = {k: v for k, v in MACHINE_PATH_SHAPES.items() if k != kind}
        assert machine_path_hits(text.encode(), without) == [], f"{label}: another shape also catches it, so this case does not prove {kind}"
    assert {kind for kind, _l, _t in _shape_cases()} == set(MACHINE_PATH_SHAPES), "every shape needs a case"


def test_the_line_number_is_the_line_that_holds_the_name():
    users = _parts(_SLASH, "Users", _SLASH)
    assert machine_path_hits(("one\ntwo " + users + "\nsomeone\nfour").encode()) == [(3, "a path wrapped onto the next line")]
    assert [n for n, _k in machine_path_hits(("a\nb\n" + users + "someone").encode())] == [3]


def test_the_shapes_leave_alone_what_is_not_a_machine_path():
    s = _SLASH
    users, volumes = _parts(s, "Users", s), _parts(s, "Volumes", s)
    for harmless in (
        "a bare folder name: " + users,  # a list of folders to refuse, not a path
        '("' + users + '", "' + volumes + '")',
        users + "<name>" + s,  # a placeholder
        volumes + "<disk>" + s + "x",
        "see " + users + "\n<name>" + s + "x",  # a placeholder on the next line
        "<worktree>" + s + "docs",
        "https://example.com" + s + "home" + s + "writing-2" + s + "post",  # a web address
        "Many-Users-of-the-site",
        "Many-Volumes-of-it",
        users + "Shared" + s + "Library",  # the folder every account on a Mac shares: nobody's own
        users + "Shared",
        _parts(s, "users", s, "me"),  # an API route in lower case
        _parts(s, "media", s, "<name>"),
        _parts("%2F", "Users", "%2F<name>"),
        "see `" + users + "`\nsomeone",  # a bare folder name closed by a backtick, then a line
        'see "' + users + '"\nsomeone',
        "(" + volumes + ")\nSome",
        "folders " + users + ",\nsomeone",
        "see " + users + "\n\nsomeone",  # a blank line between: two sentences
    ):
        assert machine_path_hits(harmless.encode()) == [], harmless
    assert machine_path_hits(b"\0" + _parts(users, "someone").encode()) == []  # binary: skipped


def test_the_failure_message_says_what_to_do_and_names_no_path():
    message = _machine_path_message({"docs/a.md": [(3, "a mounted volume")]})
    assert "docs/a.md:3" in message and "a mounted volume" in message
    for word in ("<repo>", "<worktrees>/", "<scratch>/", "ALLOWED_MACHINE_PATHS", "reason", "environment variable"):
        assert word in message, word


def test_the_scan_reaches_every_kind_of_tracked_folder():
    repo = Path(__file__).resolve().parents[2]
    tracked = _tracked_files(repo)
    assert len(tracked) > 500, "git listed too few files: is the scan looking in the right place?"
    for folder in ("docs/", "scripts/", "backend/", "frontend/", "packages/manga-render/scripts/"):
        assert any(name.startswith(folder) for name in tracked), f"{folder} has no tracked file: was it moved?"


def _machine_path_message(unlisted: dict[str, list[tuple[int, str]]]) -> str:
    lines = [f"  {rel}:{number}  ({kind})" for rel, hits in sorted(unlisted.items()) for number, kind in hits]
    return (
        "These committed files name a path on somebody's own computer, and this repository is public:\n"
        + "\n".join(lines)
        + "\nFix each place: a file in this repository becomes its repo-relative path; a folder of this checkout becomes <repo>/... "
        "or <worktrees>/...; any other folder becomes a neutral placeholder in angle brackets (<scratch>/..., <books dir>), the same word "
        "for the same folder everywhere; in a script, read the folder from an argument or an environment variable and stop with a clear "
        "message when it is missing. A bare folder name with nothing after it is not a path and needs no change. If a file must keep "
        "one (a list of paths to refuse, say), add it to ALLOWED_MACHINE_PATHS in this test, with the reason."
    )


def test_no_committed_file_names_a_machine_path():
    repo = Path(__file__).resolve().parents[2]
    scanned, found = _scan_tracked_files(repo)
    assert scanned > 500
    unlisted = {rel: hits for rel, hits in found.items() if rel not in ALLOWED_MACHINE_PATHS}
    assert not unlisted, _machine_path_message(unlisted)


def test_the_machine_path_allow_list_is_not_stale():
    repo = Path(__file__).resolve().parents[2]
    for rel, reason in ALLOWED_MACHINE_PATHS.items():
        assert reason
        assert (repo / rel).is_file(), f"{rel} is allow-listed but gone"
        assert machine_path_hits((repo / rel).read_bytes()), f"{rel} is allow-listed but holds no machine path: remove it from the list"
