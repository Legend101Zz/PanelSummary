"""People, handles and the settings for sign-in (v0.4 step 2, task 1).

The rule tests need no database. The rest need a MongoDB at $TEST_MONGODB_URL, use a throwaway
database and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from pymongo.errors import DuplicateKeyError

from app.accounts import (
    HANDLE_CHANGE_DAYS,
    RESERVED_HANDLES,
    HandleError,
    change_handle,
    free_handle,
    handle_problem,
    handle_seed,
    normalize_handle,
    role_for,
    user_view,
)
from app.settings import Settings
from helpers import make_user
from test_preflight import _env, needs_mongo

LENGTH_SENTENCE = "A handle has 3 to 20 characters: letters a to z, numbers and _."
START = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


def _run(monkeypatch, tmp_path, scenario, **env):
    db_name = f"ps_accounts_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, **env)
    from app import db as db_module
    from app.settings import get_settings

    async def wrapper():
        from app.db import init_db

        client_db = await init_db()
        try:
            await scenario()
        finally:
            await client_db.drop_database(db_name)

    try:
        asyncio.run(wrapper())
    finally:
        get_settings.cache_clear()
        db_module._client = None


# --- settings ---


def test_sign_in_settings_defaults():
    s = Settings(_env_file=None)
    assert s.google_client_id == "" and s.google_client_secret == ""
    assert s.google_redirect_uri == "http://localhost:8000/api/auth/google/callback"
    assert s.web_origin == "http://localhost:3100"
    assert s.owner_email == ""
    assert s.signup_mode == "owner"
    assert s.cookie_secure is True
    assert s.api_docs is False
    assert s.google_configured is False
    assert Settings(_env_file=None, google_client_id="id").google_configured is False
    assert Settings(_env_file=None, google_client_id="id", google_client_secret="secret").google_configured is True


# --- pure rules ---


def test_handle_rules():
    for bad in ("ab", "a" * 21, "Has Space", "naïve"):
        assert handle_problem(bad) == LENGTH_SENTENCE
    assert handle_problem("admin") == "This handle is not available."
    assert all(handle_problem(word) for word in RESERVED_HANDLES)  # none of them can be taken
    assert handle_problem("owner") == handle_problem("support") == "This handle is not available."
    assert handle_problem("sample_1") is None
    assert handle_problem("a" * 20) is None
    assert normalize_handle(" @Sample ") == "sample"
    assert HANDLE_CHANGE_DAYS == 30


def test_handle_seed():
    assert handle_seed("Sample Reader") == "sample_reader"
    assert handle_seed("李") == "reader"
    assert handle_seed("Admin") == "reader"
    assert handle_seed("ab") == "reader"
    assert handle_seed("José Núñez") == "jos_n_ez"  # non-ASCII letters are dropped, not transliterated
    long = handle_seed("a" * 40)
    assert long == "a" * 16
    assert handle_problem(handle_seed("Mary-Jane O'Neil the Third")) is None


def test_role_for(monkeypatch):
    from app.settings import get_settings

    monkeypatch.setenv("OWNER_EMAIL", "owner@example.test")
    get_settings.cache_clear()
    try:
        assert role_for("Owner@Example.Test") == "owner"
        assert role_for("reader@example.test") == "member"
        monkeypatch.setenv("OWNER_EMAIL", "")
        get_settings.cache_clear()
        assert role_for("owner@example.test") == "member"
        assert role_for("") == "member"
    finally:
        get_settings.cache_clear()


# --- with a database ---


@needs_mongo
def test_the_sample_people_and_the_view(tmp_path, monkeypatch):
    async def scenario():
        owner = await make_user("owner")
        reader = await make_user()
        assert (owner.name, owner.email, owner.handle, owner.role) == ("Sample Owner", "owner@example.test", "sample_owner", "owner")
        assert (reader.name, reader.email, reader.handle, reader.role) == ("Sample Reader", "reader@example.test", "sample", "member")
        assert (reader.default_visibility, reader.welcomed, reader.free_pages_used, reader.google_sub) == ("public", False, 0, None)
        custom = await make_user(email="two@example.test", handle="two", google_sub="g-2", welcomed=True)
        assert (custom.email, custom.handle, custom.google_sub, custom.welcomed) == ("two@example.test", "two", "g-2", True)
        assert user_view(reader, START) == {
            "id": str(reader.id),
            "name": "Sample Reader",
            "handle": "sample",
            "email": "reader@example.test",
            "role": "member",
            "default_visibility": "public",
            "welcomed": False,
            "handle_can_change_on": None,
        }

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_free_handle_skips_a_taken_one(tmp_path, monkeypatch):
    async def scenario():
        assert await free_handle("sample") == "sample"
        await make_user()  # takes "sample"
        for _ in range(20):
            handle = await free_handle("sample")
            assert handle != "sample" and handle.startswith("sample")
            assert 2 <= len(handle) - len("sample") <= 4 and handle[len("sample"):].isdigit()
            assert handle_problem(handle) is None
        await make_user(email="long@example.test", handle="a" * 16)
        for _ in range(20):
            handle = await free_handle("a" * 16)
            assert len(handle) <= 20 and handle_problem(handle) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_two_users_cannot_share_a_handle_or_an_email(tmp_path, monkeypatch):
    async def scenario():
        await make_user()
        with pytest.raises(DuplicateKeyError):
            await make_user(email="other@example.test")  # same handle
        with pytest.raises(DuplicateKeyError):
            await make_user(handle="other")  # same email
        # people without a Google id do not collide on it; two with the same id do
        await make_user(email="a@example.test", handle="aaa")
        await make_user(email="b@example.test", handle="bbb", google_sub="g-1")
        with pytest.raises(DuplicateKeyError):
            await make_user(email="c@example.test", handle="ccc", google_sub="g-1")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_other_collections_exist_with_their_indexes(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import AuthFlow, Session, User

        flows = await AuthFlow.get_motor_collection().index_information()
        assert any(i.get("expireAfterSeconds") == 600 for i in flows.values())
        sessions = await Session.get_motor_collection().index_information()
        assert any(i.get("expireAfterSeconds") == 0 and i["key"] == [("expires_at", 1)] for i in sessions.values())
        assert any(i["key"] == [("user_id", 1)] for i in sessions.values())
        users = await User.get_motor_collection().index_information()
        assert {tuple(i["key"][0]) for i in users.values() if i.get("unique")} == {("email", 1), ("handle", 1), ("google_sub", 1)}

        await Session(id="a" * 64, user_id="u1", expires_at=START).insert()
        await AuthFlow(id="state", flow_hash="h", code_verifier="v", nonce="n", next="/").insert()
        assert (await Session.get("a" * 64)).user_id == "u1"
        assert (await AuthFlow.get("state")).next == "/"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import User

        user = await make_user()
        await make_user("owner")
        assert user.handle_changed_at is None

        await change_handle(user, "sample", START)  # the same handle: nothing happens
        assert user.handle_changed_at is None

        await change_handle(user, " @Sample_Two ", START)  # the first change is free
        assert user.handle == "sample_two" and user.handle_changed_at == START
        stored = await User.get(user.id)  # read back from the database
        assert stored.handle == "sample_two"
        assert user_view(stored, START)["handle_can_change_on"] == "2027-01-19"

        for person in (user, stored):  # a fresh object and one read back behave the same
            with pytest.raises(HandleError) as same_day:
                await change_handle(person, "sample_three", START)
            assert same_day.value.reason == "You can change your handle again on 19 January 2027."
            with pytest.raises(HandleError) as day_29:
                await change_handle(person, "sample_three", START + timedelta(days=29, hours=23))
            assert day_29.value.reason == "You can change your handle again on 19 January 2027."
        assert (await User.get(user.id)).handle == "sample_two"

        day_30 = START + timedelta(days=30)
        assert user_view(stored, day_30)["handle_can_change_on"] is None
        with pytest.raises(HandleError) as taken:
            await change_handle(stored, "sample_owner", day_30)
        assert taken.value.reason == "This handle is taken."
        with pytest.raises(HandleError) as reserved:
            await change_handle(stored, "admin", day_30)
        assert reserved.value.reason == "This handle is not available."
        with pytest.raises(HandleError) as short:
            await change_handle(stored, "ab", day_30)
        assert short.value.reason == LENGTH_SENTENCE
        assert stored.handle == "sample_two"

        await change_handle(stored, "sample_three", day_30)  # day 30 is allowed
        assert stored.handle == "sample_three" and stored.handle_changed_at == day_30
        again = await User.get(user.id)
        assert again.handle == "sample_three" and again.handle_changed_at == day_30
        assert again.handle_changed_at.tzinfo is not None

    _run(monkeypatch, tmp_path, scenario)


def test_change_handle_accepts_a_naive_date_read_back(monkeypatch):
    # A driver that is not told to return aware datetimes gives naive ones: they are UTC.
    from app.documents import User

    user = User.model_construct(handle="sample", handle_changed_at=datetime(2026, 12, 20, 12, 0), id=None)
    assert user_view(user, START)["handle_can_change_on"] == "2027-01-19"
