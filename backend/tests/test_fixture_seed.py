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
