"""Who is asking, and what they may do.

``current_user`` works as a FastAPI dependency and can be called directly. The ``require_*`` rules are
plain functions called inside handlers. The role is the one stored on the person; the owner address
setting is only used when someone signs up.
"""

from __future__ import annotations

from typing import Optional

from fastapi import HTTPException, Request

from app.documents import User, utcnow
from app.sessions import session_cookie_name, session_user

_CACHE = "session_user"


async def current_user(request: Request) -> Optional[User]:
    """The signed-in person, or None for a guest. A bad, expired or unknown cookie is a guest, never an error.
    The answer is kept on the request, so a second call does no database work."""
    if hasattr(request.state, _CACHE):
        return getattr(request.state, _CACHE)
    user = await session_user(request.cookies.get(session_cookie_name()), utcnow())
    setattr(request.state, _CACHE, user)
    return user


def is_site_owner(user: Optional[User]) -> bool:
    return user is not None and user.role == "owner"


def can_make(user: Optional[User]) -> bool:
    return user is not None and user.role == "owner"


def require_user(user: Optional[User]) -> User:
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in first.")
    return user


def require_maker(user: Optional[User]) -> User:
    user = require_user(user)
    if not can_make(user):
        raise HTTPException(status_code=403, detail="Making your own manga opens soon.")
    return user


def require_site_owner(user: Optional[User]) -> User:
    user = require_user(user)
    if not is_site_owner(user):
        raise HTTPException(status_code=404, detail="Not found")
    return user
