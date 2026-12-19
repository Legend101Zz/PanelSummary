"""Who is asking: ``current_user`` and the ``require_*`` rules (v0.4 step 2, task 2).

Built and tested here, enforced on routes in later tasks. Needs a MongoDB at $TEST_MONGODB_URL
(throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import timedelta

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request

from helpers import api_client, make_user, sign_in
from test_preflight import _env, needs_mongo


def _run(monkeypatch, tmp_path, scenario):
    db_name = f"ps_access_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name)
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


def _status(call, *args) -> tuple[int, str]:
    with pytest.raises(HTTPException) as caught:
        call(*args)
    return caught.value.status_code, caught.value.detail


@needs_mongo
def test_the_rules_for_each_role(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_make, is_site_owner, require_maker, require_site_owner, require_user

        owner = await make_user("owner")
        member = await make_user("member")
        assert is_site_owner(owner) and not is_site_owner(member) and not is_site_owner(None)
        assert can_make(owner) and not can_make(member) and not can_make(None)
        assert require_user(member) is member and require_maker(owner) is owner and require_site_owner(owner) is owner
        assert _status(require_user, None) == (401, "Sign in first.")
        assert _status(require_maker, None) == (401, "Sign in first.")
        assert _status(require_maker, member) == (403, "Making your own manga opens soon.")
        assert _status(require_site_owner, None) == (401, "Sign in first.")
        assert _status(require_site_owner, member)[0] == 404

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_role_comes_from_the_stored_person_not_the_owner_setting(monkeypatch, tmp_path):
    async def scenario():
        from app.access import is_site_owner

        monkeypatch.setenv("OWNER_EMAIL", "reader@example.test")
        from app.settings import get_settings

        get_settings.cache_clear()
        member = await make_user("member")  # their address is the OWNER_EMAIL, but they are stored as a member
        assert not is_site_owner(member)

    _run(monkeypatch, tmp_path, scenario)


def _probe():
    from app.access import current_user

    app = FastAPI()

    @app.get("/me")
    async def me(user=Depends(current_user)):
        return {"handle": user.handle if user else None}

    @app.get("/twice")
    async def twice(request: Request):
        first = await current_user(request)
        second = await current_user(request)
        return {"same": first is second, "handle": first.handle if first else None}

    return app


@needs_mongo
def test_current_user_reads_the_cookie_and_never_raises(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session
        from app.sessions import token_id

        member = await make_user("member")
        token = await sign_in(member)
        app = _probe()
        async with api_client(app, token=token) as api:
            assert (await api.get("/me")).json() == {"handle": "sample"}
        async with api_client(app) as api:
            assert (await api.get("/me")).json() == {"handle": None}
        async with api_client(app, token="garbage") as api:
            assert (await api.get("/me")).json() == {"handle": None}
        # an expired session is a guest, not an error
        await Session.get_motor_collection().update_one({"_id": token_id(token)}, {"$set": {"expires_at": member.created_at - timedelta(days=1)}})
        async with api_client(app, token=token) as api:
            assert (await api.get("/me")).json() == {"handle": None}

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_current_user_does_no_second_lookup_in_one_request(monkeypatch, tmp_path):
    async def scenario():
        import app.access as access

        member = await make_user("member")
        token = await sign_in(member)
        calls = []
        real = access.session_user

        async def counting(token_value, now):
            calls.append(token_value)
            return await real(token_value, now)

        monkeypatch.setattr(access, "session_user", counting)
        async with api_client(_probe(), token=token) as api:
            assert (await api.get("/twice")).json() == {"same": True, "handle": "sample"}
        assert len(calls) == 1
        async with api_client(_probe()) as api:  # a guest is cached too
            assert (await api.get("/twice")).json() == {"same": True, "handle": None}
        assert len(calls) == 2

    _run(monkeypatch, tmp_path, scenario)
