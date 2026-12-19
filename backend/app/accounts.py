"""People and handles: the pure rules that sign-in builds on.

A handle is the public name of a person: 3 to 20 characters from a-z, 0-9 and _.
The first change is free; after that a person may change it once in 30 days.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal

from pymongo.errors import DuplicateKeyError

from app.documents import User
from app.settings import get_settings

HANDLE_CHANGE_DAYS = 30
RESERVED_HANDLES = frozenset(
    {
        "owner", "admin", "panelsummary", "me", "you", "settings", "feed", "upload", "books",
        "api", "auth", "welcome", "dev", "about", "help", "support",
    }
)  # fmt: skip

_HANDLE = re.compile(r"[a-z0-9_]{3,20}")
_WORD = re.compile(r"[A-Za-z0-9]+")
_LENGTH_SENTENCE = "A handle has 3 to 20 characters: letters a to z, numbers and _."
_UNAVAILABLE_SENTENCE = "This handle is not available."
_SEED_MAX = 16  # leaves room for up to 4 random digits inside the 20-character limit
_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)  # fmt: skip


class HandleError(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def normalize_handle(raw: str) -> str:
    handle = raw.strip()
    if handle.startswith("@"):
        handle = handle[1:]
    return handle.lower()


def handle_problem(handle: str) -> str | None:
    if not _HANDLE.fullmatch(handle):
        return _LENGTH_SENTENCE
    if handle in RESERVED_HANDLES:
        return _UNAVAILABLE_SENTENCE
    return None


def handle_seed(name: str) -> str:
    """A first handle for a new person: the ASCII words of the name, joined by _, at most 16 characters.
    Letters outside ASCII are dropped, not transliterated."""
    seed = "_".join(word.lower() for word in _WORD.findall(name))[:_SEED_MAX].rstrip("_")
    if len(seed) < 3 or seed in RESERVED_HANDLES:
        return "reader"
    return seed


async def free_handle(seed: str) -> str:
    """The seed if nobody has it, else the seed with 2 to 4 random digits, until one is free."""
    if handle_problem(seed):
        seed = "reader"
    if not await User.find_one(User.handle == seed):
        return seed
    while True:
        digits = "".join(secrets.choice("0123456789") for _ in range(secrets.choice((2, 3, 4))))
        candidate = seed + digits
        if not await User.find_one(User.handle == candidate):
            return candidate


def role_for(email: str) -> Literal["owner", "member"]:
    owner = get_settings().owner_email.strip().lower()
    return "owner" if owner and email.strip().lower() == owner else "member"


def _utc(moment: datetime) -> datetime:
    """A moment as timezone-aware UTC. MongoDB drivers may hand back naive datetimes: those are UTC."""
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def _change_allowed_from(user: User) -> datetime | None:
    if user.handle_changed_at is None:
        return None
    return _utc(user.handle_changed_at) + timedelta(days=HANDLE_CHANGE_DAYS)


async def change_handle(user: User, raw: str, now: datetime) -> None:
    handle = normalize_handle(raw)
    if handle == user.handle:
        return
    problem = handle_problem(handle)
    if problem:
        raise HandleError(problem)
    allowed_from = _change_allowed_from(user)
    if allowed_from is not None and _utc(now) < allowed_from:
        raise HandleError(f"You can change your handle again on {allowed_from.day} {_MONTHS[allowed_from.month - 1]} {allowed_from.year}.")
    if await User.find_one(User.handle == handle):
        raise HandleError("This handle is taken.")
    previous = (user.handle, user.handle_changed_at)
    user.handle = handle
    user.handle_changed_at = _utc(now)
    try:
        await user.save()
    except DuplicateKeyError:  # someone took it between the check and the save
        user.handle, user.handle_changed_at = previous
        raise HandleError("This handle is taken.") from None


def user_view(user: User, now: datetime) -> dict:
    allowed_from = _change_allowed_from(user)
    can_change_on = allowed_from.date().isoformat() if allowed_from is not None and _utc(now) < allowed_from else None
    return {
        "id": str(user.id),
        "name": user.name,
        "handle": user.handle,
        "email": user.email,
        "role": user.role,
        "default_visibility": user.default_visibility,
        "welcomed": user.welcomed,
        "handle_can_change_on": can_change_on,
    }
