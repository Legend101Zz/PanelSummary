"""People and handles: the pure rules that sign-in builds on.

A handle is the public name of a person: 3 to 20 characters from a-z, 0-9 and _.
The first change is free; after that a person may change it once in 30 days.
"""

from __future__ import annotations

import hashlib
import re
import secrets
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Literal, Optional

from pymongo.errors import DuplicateKeyError

from app.documents import FreePagesRecord, User, as_utc
from app.google import GoogleClaims
from app.settings import get_settings

HANDLE_CHANGE_DAYS = 30
RESERVED_HANDLES = frozenset(
    {
        "owner", "admin", "panelsummary", "me", "you", "settings", "feed", "upload", "books",
        "api", "auth", "welcome", "dev", "about", "help", "support",
        "null", "undefined", "signin", "signout", "signup", "login", "logout", "account", "privacy", "staff",
        "team", "official", "mod", "moderator", "system", "root", "panel_summary", "guest", "anonymous",
        "public", "private", "share", "saved", "make", "shelf", "read", "new",
    }
)  # fmt: skip

NAME_MAX = 40
NAME_SENTENCE = "A name has 1 to 40 characters."
# Control characters, and lone surrogates (half an emoji, which a browser can send and no database can store).
_BAD_NAME_CHARACTER = re.compile("[\x00-\x1f\x7f\ud800-\udfff]")

_HANDLE = re.compile(r"[a-z0-9_]{3,20}")
_WORD = re.compile(r"[A-Za-z0-9]+")
_LENGTH_SENTENCE = "A handle has 3 to 20 characters: letters a to z, numbers and _."
_UNAVAILABLE_SENTENCE = "This handle is not available."
_FREE_HANDLE_TRIES = 50
_FALLBACK_TRIES = 10
_SEED_MAX = 16  # leaves room for up to 4 random digits inside the 20-character limit
_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)  # fmt: skip


class HandleError(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def valid_name(raw: str) -> str | None:
    """THE name rule, for the profile: the trimmed name when it has 1 to 40 characters and none of them is a
    control character or a lone surrogate; otherwise None (the caller says NAME_SENTENCE)."""
    name = raw.strip()
    if not name or len(name) > NAME_MAX or _BAD_NAME_CHARACTER.search(name):
        return None
    return name


def clean_name(raw: Optional[str]) -> str:
    """A name from Google, made to pass `valid_name`: bad characters are dropped first, then the name is
    trimmed and cut to 40 characters. Nothing left means "Reader"."""
    name = _BAD_NAME_CHARACTER.sub("", raw or "").strip()[:NAME_MAX].strip()
    return name or "Reader"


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
    for _ in range(_FREE_HANDLE_TRIES):
        digits = "".join(secrets.choice("0123456789") for _ in range(secrets.choice((2, 3, 4))))
        candidate = base + digits
        if not await _handle_taken(candidate):
            return candidate
    # Every try was taken (a crowded seed): "reader" and six random digits, which is 12 characters and still checked.
    for _ in range(_FALLBACK_TRIES):
        candidate = "reader" + "".join(secrets.choice("0123456789") for _ in range(6))
        if not await _handle_taken(candidate):
            return candidate
    raise RuntimeError("No free handle was found.")


def role_for(email: str) -> Literal["owner", "member"]:
    owner = get_settings().owner_email.strip().lower()
    return "owner" if owner and email.strip().lower() == owner else "member"


def effective_role(user: User) -> Literal["owner", "member"]:
    """The role the person has now: an owner only while the stored role is "owner" AND the email is still the
    owner address (an old row whose address changed is a member). The one rule behind `is_site_owner`."""
    return "owner" if user.role == "owner" and role_for(user.email) == "owner" else "member"


def _change_allowed_on(user: User) -> date | None:
    """The UTC date from which the handle may change again (None: never changed). The whole day counts."""
    if user.handle_changed_at is None:
        return None
    return (as_utc(user.handle_changed_at) + timedelta(days=HANDLE_CHANGE_DAYS)).date()


def _cooldown_sentence(allowed_on: date) -> str:
    return f"You can change your handle again on {allowed_on.day} {_MONTHS[allowed_on.month - 1]} {allowed_on.year}."


async def change_handle(user: User, raw: str, now: datetime) -> None:
    handle = normalize_handle(raw)
    if handle == user.handle:
        return
    problem = handle_problem(handle)
    if problem:
        raise HandleError(problem)
    allowed_on = _change_allowed_on(user)
    if allowed_on is not None and as_utc(now).date() < allowed_on:
        raise HandleError(_cooldown_sentence(allowed_on))
    if await _handle_taken(handle):
        raise HandleError("This handle is taken.")
    changed_at = as_utc(now)
    try:
        # Only these two fields are written, so a stale object never overwrites the rest of the person.
        # The filter holds the change date this check was made on: if another change landed since, nothing
        # matches, and two changes sent at once cannot both pass the 30-day rule.
        result = await User.get_motor_collection().update_one(
            {"_id": user.id, "handle_changed_at": user.handle_changed_at},
            {"$set": {"handle": handle, "handle_changed_at": changed_at}},
        )
    except DuplicateKeyError:  # someone took it between the check and the write
        raise HandleError("This handle is taken.") from None
    if result.matched_count == 0:
        row = await User.get(user.id)
        if row is None:  # the account was deleted meanwhile; the object is left as it was
            raise HandleError("This account no longer exists.")
        allowed_on = _change_allowed_on(row)  # another change won: this person is now inside the 30 days
        if allowed_on is not None and as_utc(now).date() < allowed_on:
            raise HandleError(_cooldown_sentence(allowed_on))
        raise HandleError("Your account just changed. Try again.")
    user.handle = handle
    user.handle_changed_at = changed_at


@dataclass(frozen=True)
class SignInResult:
    """What a Google sign-in comes to.

    outcome "ok": `user` is the person and may get a session.
    outcome "closed": signup is closed for this person (nobody is created; an existing row is kept as it is).
    outcome "refused": this Google person may not use this account (the email belongs to another Google id)."""

    outcome: Literal["ok", "closed", "refused"]
    user: Optional[User] = None


_CLOSED = SignInResult("closed")
_REFUSED = SignInResult("refused")
_HANDLE_TRIES = 4  # the first try and three retries


async def _find_by_sub(sub: str) -> Optional[User]:
    return await User.find_one(User.google_sub == sub)


async def _find_by_email(email: str) -> Optional[User]:
    return await User.find_one(User.email == email)


def _gate(user: Optional[User]) -> SignInResult:
    """In signup mode "owner" only the owner gets a session; anyone else found is turned away, kept as is."""
    if user is None:
        return _REFUSED
    if get_settings().signup_mode == "owner" and user.role != "owner":
        return _CLOSED
    return SignInResult("ok", user)


async def _refresh(user: User, email: str, picture: Optional[str]) -> Optional[User]:
    """A returning person: email, role and picture follow Google. Name and handle are theirs.

    If another row already holds the new email, nothing is written and None comes back (a refusal, like
    rule c): the role must never follow an address that this row does not have. The role is `role_for` of
    the email that is stored once the update has gone through."""
    changes: dict = {"role": role_for(email), "email": email}
    if picture is not None:
        changes["picture_url"] = picture
    try:
        result = await User.get_motor_collection().update_one({"_id": user.id}, {"$set": changes})
    except DuplicateKeyError:  # the unique email index: another person holds this address
        return None
    return await User.get(user.id) if result.matched_count else None


async def _claim(user: User, claims: GoogleClaims, role: str, picture: Optional[str]) -> Optional[User]:
    """The owner row made before any sign-in takes the Google id."""
    changes: dict = {"google_sub": claims.sub, "role": role}
    if picture is not None:
        changes["picture_url"] = picture
    if not user.name.strip():
        changes["name"] = clean_name(claims.name)
    try:
        # the filter makes it one-way: a row that got a Google id in the meantime is not taken over
        result = await User.get_motor_collection().update_one({"_id": user.id, "google_sub": None}, {"$set": changes})
    except DuplicateKeyError:
        return None
    return await User.get(user.id) if result.matched_count else None


def google_id_code(sub: str) -> str:
    """The one-way code of a Google id that a deleted account's free pages are kept under. The id as it is."""
    return hashlib.sha256(f"panelsummary-free-pages:v1:{sub}".encode()).hexdigest()


async def person_from_google(claims: GoogleClaims, now: datetime) -> SignInResult:
    """Who a verified Google sign-in is: found, claimed, created, or turned away. See SignInResult.

    In this order: (a) a person with this Google id; (b) the owner row with this email and no Google id;
    (c) an email that belongs to another Google id is refused, never merged; (d) a new person, when signup
    is open or this is the owner; (e) otherwise closed. (f) In signup mode "owner" only the owner gets in."""
    email = claims.email.strip().lower()
    role = role_for(email)
    picture = claims.picture
    user = await _find_by_sub(claims.sub)
    if user is None:
        user = await _find_by_email(email)
        if user is not None and user.google_sub is None:
            return _gate(await _claim(user, claims, role, picture))
        if user is not None and user.google_sub != claims.sub:
            return _REFUSED
    if user is not None:
        return _gate(await _refresh(user, email, picture))
    if get_settings().signup_mode != "open" and role != "owner":
        return _CLOSED
    name = clean_name(claims.name)
    record = await FreePagesRecord.get(google_id_code(claims.sub))  # an earlier account of this Google id
    used = record.pages_used if record is not None else 0
    for attempt in range(_HANDLE_TRIES):
        created = User(
            google_sub=claims.sub, email=email, name=name, picture_url=picture,
            handle=await free_handle(handle_seed(name)), role=role, welcomed=False, free_pages_used=used, created_at=as_utc(now),
        )  # fmt: skip
        try:
            await created.insert()
        except DuplicateKeyError:
            won = await _find_by_sub(claims.sub)  # two first sign-ins at once: the other one made the row
            if won is not None:
                return _gate(won)
            if await _find_by_email(email) is not None:
                return _REFUSED
            if attempt == _HANDLE_TRIES - 1:
                raise  # the handle clashed every time
            continue  # the handle was taken in the meantime: ask for another
        return _gate(created)
    raise AssertionError("unreachable")  # pragma: no cover


def user_view(user: User, now: datetime) -> dict:
    allowed_on = _change_allowed_on(user)
    can_change_on = allowed_on.isoformat() if allowed_on is not None and as_utc(now).date() < allowed_on else None
    return {
        "id": str(user.id),
        "name": user.name,
        "handle": user.handle,
        "email": user.email,
        "role": effective_role(user),
        "default_visibility": user.default_visibility,
        "welcomed": user.welcomed,
        "handle_can_change_on": can_change_on,
    }
