"""Sessions: a cookie token that maps to a person (v0.4 step 2, task 2).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable. The cookie test needs no database.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from starlette.responses import Response

from app.documents import as_utc
from helpers import make_user, run_scenario
from test_preflight import needs_mongo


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


@needs_mongo
def test_a_session_of_a_deleted_user_is_nobody(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, session_user

        user = await make_user("member")
        now = _now()
        token = await create_session(str(user.id), now)
        await user.delete()
        assert await session_user(token, now) is None

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


@needs_mongo
def test_a_user_id_that_is_not_an_object_id_is_nobody(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, session_user

        now = _now()
        for bad in ("not-an-object-id", ""):
            token = await create_session(bad, now)
            assert await session_user(token, now) is None

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


@needs_mongo
def test_a_database_failure_is_not_a_guest(monkeypatch, tmp_path):
    async def scenario():
        from app.sessions import create_session, session_user

        user = await make_user("member")
        now = _now()
        token = await create_session(str(user.id), now)

        async def broken(*_args, **_kwargs):
            raise ConnectionError("the database went away")

        monkeypatch.setattr("app.sessions.User.get", broken)
        with pytest.raises(ConnectionError):
            await session_user(token, now)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_sessions")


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


COOKIE_NAMES = [("true", "__Host-ps_session"), ("false", "ps_session")]


@pytest.mark.parametrize("secure, name", COOKIE_NAMES)
def test_cookie_flags(monkeypatch, secure, name):
    set_text, clear_text = _set_cookie(monkeypatch, secure)
    assert set_text.startswith(f"{name}=abc;")
    for text in (set_text, clear_text):
        assert "HttpOnly" in text and "SameSite=lax" in text and "Path=/" in text
        assert ("Secure" in text.replace("; ", ";").split(";")) == (secure == "true")
        assert "domain" not in text.lower()  # a __Host- cookie must have no Domain
    assert "Max-Age=2592000" in set_text
    # clearing uses the same name and attributes, so a browser really drops it
    assert clear_text.startswith(f"{name}=;") or clear_text.startswith(f'{name}="";')
    assert "Max-Age=0" in clear_text


@pytest.mark.parametrize("secure, name", COOKIE_NAMES)
def test_cookie_names_follow_the_setting_at_call_time(monkeypatch, secure, name):
    from app.sessions import flow_cookie_name, session_cookie_name
    from app.settings import get_settings

    monkeypatch.setenv("COOKIE_SECURE", secure)
    get_settings.cache_clear()
    try:
        assert session_cookie_name() == name
        assert flow_cookie_name() == name.replace("ps_session", "ps_flow")
        monkeypatch.setenv("COOKIE_SECURE", "false" if secure == "true" else "true")  # and again, after a change
        get_settings.cache_clear()
        assert session_cookie_name() != name
    finally:
        get_settings.cache_clear()
