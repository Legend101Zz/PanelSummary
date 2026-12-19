"""Sessions: a cookie token that maps to a person (v0.4 step 2, task 2).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable. The cookie test needs no database.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from starlette.responses import Response

from app.documents import as_utc
from helpers import make_user
from test_preflight import _env, needs_mongo


def _run(monkeypatch, tmp_path, scenario, **env):
    db_name = f"ps_sessions_{uuid.uuid4().hex[:8]}"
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


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


@needs_mongo
def test_a_session_finds_its_user(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, session_user

        user = await make_user("member")
        now = _now()
        token = await create_session(str(user.id), now)
        found = await session_user(token, now + timedelta(minutes=5))
        assert found is not None and str(found.id) == str(user.id)
        assert await session_user("not-a-token", now) is None
        assert await session_user(None, now) is None
        assert await session_user("", now) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_the_hash_is_stored(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session
        from app.sessions import create_session, new_token, token_id

        assert new_token() != new_token() and len(new_token()) >= 43
        user = await make_user("member")
        token = await create_session(str(user.id), _now())
        stored = await Session.get_motor_collection().find_one({})
        assert stored["_id"] == token_id(token) and len(stored["_id"]) == 64 and stored["_id"] != token
        assert token not in [value for value in stored.values() if isinstance(value, str)]
        assert await Session.get_motor_collection().count_documents({}) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_expired_session_is_nobody(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import SESSION_DAYS, create_session, session_user

        user = await make_user("member")
        now = _now()
        # one second before the end it still works; seeing it that late also moves the end forward
        token = await create_session(str(user.id), now)
        assert await session_user(token, now + timedelta(days=SESSION_DAYS) - timedelta(seconds=1)) is not None
        # at the end, and after it, it is nobody
        for after in (timedelta(days=SESSION_DAYS), timedelta(days=SESSION_DAYS + 1)):
            token = await create_session(str(user.id), now)
            assert await session_user(token, now + after) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_session_of_a_deleted_user_is_nobody(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, session_user

        user = await make_user("member")
        now = _now()
        token = await create_session(str(user.id), now)
        await user.delete()
        assert await session_user(token, now) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_session_slides_once_a_day(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session
        from app.sessions import SESSION_DAYS, create_session, session_user, token_id

        user = await make_user("member")
        start = _now()
        token = await create_session(str(user.id), start)
        before = as_utc((await Session.get(token_id(token))).expires_at)
        assert before == start + timedelta(days=SESSION_DAYS)

        # seen 2 hours ago: nothing changes
        assert await session_user(token, start + timedelta(hours=2)) is not None
        row = await Session.get(token_id(token))
        assert as_utc(row.expires_at) == before and as_utc(row.last_seen_at) == start

        # seen 25 hours ago: the clock restarts
        later = start + timedelta(hours=25)
        assert await session_user(token, later) is not None
        row = await Session.get(token_id(token))
        assert as_utc(row.last_seen_at) == later
        assert as_utc(row.expires_at) == later + timedelta(days=SESSION_DAYS)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_sign_out_ends_one_session(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, end_session, session_user

        user = await make_user("member")
        now = _now()
        first = await create_session(str(user.id), now)
        second = await create_session(str(user.id), now)
        await end_session(first)
        assert await session_user(first, now) is None
        assert await session_user(second, now) is not None
        await end_session(None)  # nothing to end, no error
        await end_session("not-a-token")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_end_all_sessions(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, end_all_sessions, session_user

        owner = await make_user("owner")
        reader = await make_user("member")
        now = _now()
        mine = [await create_session(str(reader.id), now) for _ in range(3)]
        theirs = await create_session(str(owner.id), now)
        await end_all_sessions(str(reader.id))
        assert [await session_user(token, now) for token in mine] == [None, None, None]
        assert await session_user(theirs, now) is not None

    _run(monkeypatch, tmp_path, scenario)


def _set_cookie(monkeypatch, secure: str) -> list[str]:
    monkeypatch.setenv("COOKIE_SECURE", secure)
    from app.settings import get_settings

    get_settings.cache_clear()
    try:
        from app.sessions import clear_session_cookie, set_session_cookie

        response = Response()
        set_session_cookie(response, "abc")
        cleared = Response()
        clear_session_cookie(cleared)
        return [response.headers["set-cookie"], cleared.headers["set-cookie"]]
    finally:
        get_settings.cache_clear()


@pytest.mark.parametrize("secure", ["true", "false"])
def test_cookie_flags(monkeypatch, secure):
    set_text, clear_text = _set_cookie(monkeypatch, secure)
    assert set_text.startswith("ps_session=abc;")
    for text in (set_text, clear_text):
        assert "HttpOnly" in text and "SameSite=lax" in text and "Path=/" in text
        assert ("Secure" in text.replace("; ", ";").split(";")) == (secure == "true")
    assert "Max-Age=2592000" in set_text
    # clearing uses the same attributes, so a browser really drops it
    assert clear_text.startswith("ps_session=;") or clear_text.startswith('ps_session="";')
    assert "Max-Age=0" in clear_text
