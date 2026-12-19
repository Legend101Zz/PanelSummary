"""Shared helpers for tests that call the API as a signed-in person."""

from __future__ import annotations

from typing import Optional

import httpx

ORIGIN = "http://localhost:3100"

_SAMPLE_PEOPLE = {
    "owner": {"name": "Sample Owner", "email": "owner@example.test", "handle": "sample_owner"},
    "member": {"name": "Sample Reader", "email": "reader@example.test", "handle": "sample"},
}


def api_client(app, *, token: Optional[str] = None, origin: Optional[str] = ORIGIN) -> httpx.AsyncClient:
    """A client for the ASGI app: base ``http://api``, an ``Origin`` header unless ``origin`` is None,
    and the ``ps_session`` cookie when a token is given."""
    headers = {"Origin": origin} if origin is not None else {}
    cookies = {"ps_session": token} if token is not None else None
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://api", headers=headers, cookies=cookies)


async def make_user(role: str = "member", **fields):
    """Insert a person. The defaults are the two sample people by role; keyword fields override them."""
    from app.documents import User

    values = {**_SAMPLE_PEOPLE[role], "role": role, **fields}
    user = User(**values)
    await user.insert()
    return user


async def sign_in(user) -> str:
    """Start a session for a person; return the cookie token (only its hash is stored)."""
    from app.documents import utcnow
    from app.sessions import create_session

    return await create_session(str(user.id), utcnow())
