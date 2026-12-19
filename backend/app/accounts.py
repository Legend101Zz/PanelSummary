"""People and handles: the pure rules that sign-in builds on.

A handle is the public name of a person: 3 to 20 characters from a-z, 0-9 and _.
The first change is free; after that a person may change it once in 30 days.
"""

from __future__ import annotations

import re
import secrets
from datetime import date, datetime, timedelta, timezone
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


async def _handle_taken(handle: str) -> bool:
    return await User.find_one(User.handle == handle) is not None


async def free_handle(seed: str) -> str:
    """A handle nobody has: the seed, or the seed with 2 to 4 random digits, always 3 to 20 characters.

    The seed is normalised first. A seed that is not a valid handle (too short, too long, characters
    outside a-z 0-9 _, reserved) is replaced by "reader". When digits are added the seed is cut to 16
    characters, so the result still fits in 20."""
    seed = normalize_handle(seed)
    if handle_problem(seed):
        seed = "reader"
    if not await _handle_taken(seed):
        return seed
    base = seed[:_SEED_MAX]
    while True:
        digits = "".join(secrets.choice("0123456789") for _ in range(secrets.choice((2, 3, 4))))
        candidate = base + digits
        if not await _handle_taken(candidate):
            return candidate


def role_for(email: str) -> Literal["owner", "member"]:
    owner = get_settings().owner_email.strip().lower()
    return "owner" if owner and email.strip().lower() == owner else "member"


def _utc(moment: datetime) -> datetime:
    """A moment as timezone-aware UTC. MongoDB drivers may hand back naive datetimes: those are UTC."""
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


def _change_allowed_on(user: User) -> date | None:
    """The UTC date from which the handle may change again (None: never changed). The whole day counts."""
    if user.handle_changed_at is None:
        return None
    return (_utc(user.handle_changed_at) + timedelta(days=HANDLE_CHANGE_DAYS)).date()


async def change_handle(user: User, raw: str, now: datetime) -> None:
    handle = normalize_handle(raw)
    if handle == user.handle:
        return
    problem = handle_problem(handle)
    if problem:
        raise HandleError(problem)
    allowed_on = _change_allowed_on(user)
    if allowed_on is not None and _utc(now).date() < allowed_on:
        raise HandleError(f"You can change your handle again on {allowed_on.day} {_MONTHS[allowed_on.month - 1]} {allowed_on.year}.")
    if await _handle_taken(handle):
        raise HandleError("This handle is taken.")
    changed_at = _utc(now)
    try:
        # Only these two fields are written, so a stale object never overwrites the rest of the person.
        await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"handle": handle, "handle_changed_at": changed_at}})
    except DuplicateKeyError:  # someone took it between the check and the write
        raise HandleError("This handle is taken.") from None
    user.handle = handle
    user.handle_changed_at = changed_at


def user_view(user: User, now: datetime) -> dict:
    allowed_on = _change_allowed_on(user)
    can_change_on = allowed_on.isoformat() if allowed_on is not None and _utc(now).date() < allowed_on else None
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
