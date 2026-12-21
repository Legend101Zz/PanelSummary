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
import stat
from datetime import datetime, timezone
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
    assert set(tokens) == {"owner", "member"} and tokens["owner"] != tokens["member"]
    assert [s["_id"] for s in sessions] == [token_id(tokens["owner"]), token_id(tokens["member"])]
    assert [s["user_id"] for s in sessions] == [str(u["_id"]) for u in users]
    assert all(len(s["_id"]) == 64 and s["_id"] != t for s, t in zip(sessions, tokens.values()))


def test_tokens_are_fresh_unless_given(seed):
    first = seed.people_and_sessions(NOW)[2]
    second = seed.people_and_sessions(NOW)[2]
    assert first["owner"] != second["owner"] and first["member"] != second["member"]
    kept = seed.people_and_sessions(NOW, first)
    assert kept[2] == first
    from app.sessions import token_id

    assert [s["_id"] for s in kept[1]] == [token_id(first["owner"]), token_id(first["member"])]


def test_a_token_file_is_reused_only_when_it_holds_both_people_and_the_cookie_name(seed, tmp_path):
    f = tmp_path / "fixture-sessions.json"
    good = {"cookie": "ps_session", "owner": "o" * 43, "member": "m" * 43}
    f.write_text(json.dumps(good))
    assert seed.reusable_tokens(f) == {"owner": "o" * 43, "member": "m" * 43}
    for bad in (
        {"cookie": "ps_session", "owner": "o" * 43},  # one person missing
        {"cookie": "ps_session", "owner": "o" * 43, "member": ""},
        {"cookie": "ps_session", "owner": "x" * 43, "member": "x" * 43},  # the same token twice
        {"cookie": "__Host-ps_session", "owner": "o" * 43, "member": "m" * 43},  # not this stack's cookie
        {"owner": "o" * 43, "member": "m" * 43},
        ["owner", "member"],
    ):
        f.write_text(json.dumps(bad))
        assert seed.reusable_tokens(f) is None, bad
    f.write_text("{not json")
    assert seed.reusable_tokens(f) is None
    assert seed.reusable_tokens(tmp_path / "missing.json") is None


def test_the_people_are_the_sample_people_with_every_field(seed):
    users, _, _ = seed.people_and_sessions(NOW)
    owner, reader = users
    assert (owner["name"], owner["email"], owner["handle"], owner["role"]) == ("Sample Owner", "owner@example.test", "sample_owner", "owner")
    assert (reader["name"], reader["email"], reader["handle"], reader["role"]) == ("Sample Reader", "reader@example.test", "sample", "member")
    assert owner["welcomed"] is True and reader["welcomed"] is True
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

        for role, name, handle, can_make in (("owner", "Sample Owner", "sample_owner", True), ("member", "Sample Reader", "sample", False)):
            async with api_client(app, token=tokens[role]) as api:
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
        assert set(written) == {"cookie", "owner", "member"} and written["cookie"] == "ps_session"

        client = MongoClient(MONGO_URL, tz_aware=True)
        try:
            db = client[db_name]
            for role, handle in (("owner", "sample_owner"), ("member", "sample")):
                session = db["sessions"].find_one({"_id": token_id(written[role])})
                person = db["users"].find_one({"_id": ObjectId(session["user_id"])})
                assert (person["handle"], person["role"], person["welcomed"]) == (handle, role, True)
            assert db["users"].count_documents({}) == 2 and db["sessions"].count_documents({}) == 2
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
            assert client[db_name]["sessions"].count_documents({}) == 2 and client[db_name]["users"].count_documents({}) == 2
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
            assert client[db_name]["users"].count_documents({}) == 2  # the people are there, the file is not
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
            assert sorted(str(u["_id"]) for u in db["users"].find()) == ["5a3b00000000000000000001", "5a3b00000000000000000002"]
            assert sorted(s["_id"] for s in db["sessions"].find()) == sorted(token_id(first[r]) for r in ("owner", "member"))
            assert db["users"].count_documents({"email": "stranger@example.test"}) == 0

            # a token file with one person missing: fresh tokens for both, written to the file; the old sessions go
            target.write_text(json.dumps({"cookie": "ps_session", "owner": first["owner"]}))
            fresh = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
            capsys.readouterr()
            made = json.loads(fresh.read_text())
            assert set(made) == {"cookie", "owner", "member"} and made["owner"] != first["owner"] and made["member"] != first["member"]
            assert sorted(s["_id"] for s in db["sessions"].find()) == sorted(token_id(made[r]) for r in ("owner", "member"))
            assert db["users"].count_documents({}) == 2

            # a file that is not there at all: fresh tokens, the file is written (mode 600)
            target.unlink()
            third = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
            capsys.readouterr()
            assert json.loads(third.read_text())["owner"] != made["owner"] and stat.S_IMODE(os.stat(third).st_mode) == 0o600
            assert db["sessions"].count_documents({}) == 2
        finally:
            client.close()
    finally:
        _drop(db_name)


def test_strangers_go_before_the_sample_rows_are_written_and_never_the_sample_ids(seed):
    """The reseed removes every other person and session first (the unique email and handle indexes would refuse the upsert while a
    stranger holds a sample email or handle), then upserts the two people and their sessions. The delete never matches the sample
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
            }
            assert db["sessions"].count_documents({}) == 2 and db["sessions"].count_documents({"_id": "s" * 64}) == 0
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


# The repository is public: no script may name a machine path (it would carry a person's folder name). Every file under
# these two folders is scanned. A file may hold such a path only where it is a list of paths to REFUSE; each is named here
# with its reason, and the test below fails when an entry no longer holds one (so the list cannot go stale).
SCANNED_SCRIPT_DIRS = ("scripts", "apps/agent-worker/scripts")
MACHINE_PATHS = (b"/Volumes/", b"/Users/")
ALLOWED_MACHINE_PATHS = {
    "scripts/fixtures/export_sample.py": "its FORBIDDEN tuple is the list of paths the sample export refuses to write",
}


def _script_files(repo: Path):
    for rel in SCANNED_SCRIPT_DIRS:
        for root, dirs, files in os.walk(repo / rel):
            dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__")]
            for name in files:
                yield Path(root) / name


def _holds_machine_path(path: Path) -> bool:
    data = path.read_bytes()
    return any(pattern in data for pattern in MACHINE_PATHS)


def test_every_scanned_script_folder_exists_and_holds_a_file():
    repo = Path(__file__).resolve().parents[2]
    for rel in SCANNED_SCRIPT_DIRS:
        folder = repo / rel
        assert folder.is_dir(), f"{rel} is scanned for machine paths but is not a folder: was it moved or mistyped?"
        held = [name for _root, _dirs, names in os.walk(folder) for name in names]
        assert held, f"{rel} is scanned for machine paths but holds no file"


def test_scripts_hold_no_machine_path():
    repo = Path(__file__).resolve().parents[2]
    files = list(_script_files(repo))
    assert len(files) > 50, "the scan found too few files: is it looking in the right place?"
    found = sorted(path.relative_to(repo).as_posix() for path in files if _holds_machine_path(path))
    assert [rel for rel in found if rel not in ALLOWED_MACHINE_PATHS] == []


def test_the_machine_path_allow_list_is_not_stale():
    repo = Path(__file__).resolve().parents[2]
    for rel, reason in ALLOWED_MACHINE_PATHS.items():
        assert reason
        assert (repo / rel).is_file(), f"{rel} is allow-listed but gone"
        assert _holds_machine_path(repo / rel), f"{rel} is allow-listed but holds no machine path: remove it from the list"
