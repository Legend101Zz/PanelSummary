"""Sessions: a random token in an HttpOnly cookie; only its SHA-256 hash is stored.

A session lasts 30 days from the last day the person was seen: a visit more than a day after the
last one moves the end date forward. An unknown, expired or user-less token is nobody (a guest).
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Optional

from beanie import PydanticObjectId
from bson.errors import InvalidId
from starlette.responses import Response

from app.documents import Session, User, as_utc
from app.settings import get_settings

SESSION_COOKIE = "ps_session"
SESSION_DAYS = 30
_SLIDE_AFTER = timedelta(days=1)


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_id(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


async def create_session(user_id: str, now: datetime) -> str:
    """Start a session for a person; return the cookie token. Only its hash is stored."""
    token = new_token()
    now = as_utc(now)
    await Session(
        id=token_id(token),
        user_id=user_id,
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(days=SESSION_DAYS),
    ).insert()
    return token


async def session_user(token: Optional[str], now: datetime) -> Optional[User]:
    if not token:
        return None
    now = as_utc(now)
    session = await Session.get(token_id(token))
    if session is None or as_utc(session.expires_at) <= now:
        return None
    try:
        user_id = PydanticObjectId(session.user_id)
    except (InvalidId, TypeError, ValueError):  # a user id that is not an object id belongs to nobody
        return None
    user = await User.get(user_id)  # outside the try: a database failure is an error, not a guest
    if user is None:
        return None
    if now - as_utc(session.last_seen_at) > _SLIDE_AFTER:
        await Session.get_motor_collection().update_one(
            {"_id": session.id},
            {"$set": {"last_seen_at": now, "expires_at": now + timedelta(days=SESSION_DAYS)}},
        )
    return user


async def end_session(token: Optional[str]) -> None:
    if token:
        await Session.get_motor_collection().delete_one({"_id": token_id(token)})


async def end_all_sessions(user_id: str) -> None:
    await Session.get_motor_collection().delete_many({"user_id": user_id})


def set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_DAYS * 24 * 60 * 60,
        path="/",
        secure=get_settings().cookie_secure,
        httponly=True,
        samesite="lax",
    )


def clear_session_cookie(response: Response) -> None:
    """Drop the cookie with the attributes it was set with, so the browser matches and removes it."""
    response.delete_cookie(
        SESSION_COOKIE,
        path="/",
        secure=get_settings().cookie_secure,
        httponly=True,
        samesite="lax",
    )
