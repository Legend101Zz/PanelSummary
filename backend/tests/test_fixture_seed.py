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


def test_each_reseed_makes_fresh_tokens(seed):
    first = seed.people_and_sessions(NOW)[2]
    second = seed.people_and_sessions(NOW)[2]
    assert first["owner"] != second["owner"] and first["member"] != second["member"]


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_fixseed", COOKIE_SECURE="false")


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
        monkeypatch.setattr(seed, "FIXTURE_URL", MONGO_URL)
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

        # a second run makes fresh tokens, rewrites the file (also when it was loosened) and keeps two rows each
        target.chmod(0o644)
        again = _run_insert(seed, monkeypatch, tmp_path, db_name=db_name, as_fixture=True)
        capsys.readouterr()
        rewritten = json.loads(again.read_text())
        assert rewritten["owner"] != written["owner"] and rewritten["member"] != written["member"]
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
