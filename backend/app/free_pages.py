"""Free pages: a member's runs on the site's own key, and the four limits that keep them inside a budget. The starts
that a person makes with a key of their own are counted here too (``take_own_key_start``): they have no other limit, and
cost the site nothing.

- Each account has ``free_pages_per_account`` accepted pages for life (``pages_left``, ``count_page``).
- Each person starts ``free_runs_per_day`` free runs in a UTC day (``take_start``).
- Each person goes on with free runs ``free_goes_on_per_day`` times in a UTC day (``take_again``): Stop during a call and
  Resume, again and again, would use up everybody's day without a page being counted.
- All free runs together cost at most ``free_daily_usd`` in a UTC day: one row a day holds what each run may spend
  (``hold``) and has spent (``spend``), and a run gets its hold only when it fits beside all the others.

Every limit is checked and written in one database update, so requests sent at once count exactly. A process that dies
between two calls leaves a start used, or a hold that stays until its day ends: never more spending.

The site owner has no limit, and the callers ask nothing here for the owner's lane. The functions that count starts do
nothing for the owner. ``hold`` and ``spend`` know only the edition: a run of the owner given to them would use up the
members' day.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from typing import Any, Literal, Optional

from pymongo import ReturnDocument

from app import access
from app.accounts import google_id_code
from app.documents import LIVE_RUN, MEMBER_LANES, FreePagesRecord, FreeStart, GenerationJob, SpendDay, User, as_utc
from app.settings import get_settings

RefusalCode = Literal["FREE_PAGES_OUT", "FREE_RUN_TODAY", "FREE_AGAIN_TODAY", "FREE_DAY_BUDGET", "ONE_RUN", "OWN_KEY_TODAY"]

_SENTENCES: dict[str, str] = {
    "FREE_PAGES_OUT": "You used your {pages} free pages.",
    "FREE_RUN_TODAY": "You can start one free manga a day, and you started one today.",
    "FREE_AGAIN_TODAY": "You continued a free manga {goes_on} times today. Try again tomorrow.",
    "FREE_DAY_BUDGET": "Free pages are used up for today.",
    "ONE_RUN": "You already have a manga being drawn. Wait until it is done, or stop it.",
    "OWN_KEY_TODAY": "You started drawing with your own key {own_key} times today. Try again tomorrow.",
}
_UNTIL_THE_NEXT_DAY = ("FREE_RUN_TODAY", "FREE_AGAIN_TODAY", "FREE_DAY_BUDGET", "OWN_KEY_TODAY")


class Refusal(Exception):
    """A run may not start. ``resets_at`` is when it may, if waiting is all it takes."""

    def __init__(self, code: str, message: str, resets_at: Optional[datetime] = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.resets_at = resets_at


THEY_STAY = "The pages drawn so far stay. "


def our_fault(drawn: bool) -> str:
    """What a member reads when an error of ours ended their run. What it was is in the server's log. ``drawn``: the
    manga has a page already."""
    return f"Something went wrong on our side. {THEY_STAY if drawn else ''}Try again later."


def not_now(drawn: bool) -> str:
    """And when the model provider refused a call. Its own words are about the site's account with it."""
    return f"PanelSummary could not draw right now. {THEY_STAY if drawn else ''}Try again later."


def refusal(code: RefusalCode, now: datetime) -> Refusal:
    settings = get_settings()
    message = _SENTENCES[code].format(
        pages=settings.free_pages_per_account, goes_on=settings.free_goes_on_per_day, own_key=settings.own_key_starts_per_day
    )
    return Refusal(code, message, next_reset(now) if code in _UNTIL_THE_NEXT_DAY else None)


# --- the day ---


def utc_day(now: datetime) -> str:
    return as_utc(now).date().isoformat()


def _day_began(now: datetime) -> datetime:
    return datetime.combine(as_utc(now).date(), time(), timezone.utc)


def next_reset(now: datetime) -> datetime:
    """The next 00:00 UTC."""
    return _day_began(now) + timedelta(days=1)


# --- the pages of a person ---


def pages_left(user: User) -> int:
    return max(0, get_settings().free_pages_per_account - user.free_pages_used)


async def count_page(user: User) -> None:
    """One more page of a free run of this person was accepted. ``user`` may be stale: only its ids are read.

    A count that comes after the account was deleted makes no person again and is not lost: it goes to the new account
    of the same Google id or, while there is none, to the record that a new one starts from. A person with no Google
    id cannot come back, so nothing is kept."""
    who = {"google_sub": user.google_sub} if user.google_sub else {"_id": user.id}
    counted = await User.get_motor_collection().update_one(who, {"$inc": {"free_pages_used": 1}})
    if counted.matched_count == 0 and user.google_sub:
        await FreePagesRecord.get_motor_collection().update_one(
            {"_id": google_id_code(user.google_sub)}, {"$inc": {"pages_used": 1}}, upsert=True
        )


# --- the starts of a person ---


def _start_id(user: User, day: str) -> str:
    return f"{google_id_code(user.google_sub) if user.google_sub else user.id}:{day}"


async def take_start(user: User, now: datetime) -> None:
    """Use one of the person's starts of the day, or raise ``FREE_RUN_TODAY``."""
    await _take(user, now, "count", get_settings().free_runs_per_day, "FREE_RUN_TODAY")


async def give_start_back(user: User, day: str) -> None:
    """Undo one ``take_start`` of this day: no run came of it."""
    await _give_back(user, day, "count")


async def take_again(user: User, now: datetime) -> None:
    """Count that the person goes on with a run of theirs, or raise ``FREE_AGAIN_TODAY``."""
    await _take(user, now, "again", get_settings().free_goes_on_per_day, "FREE_AGAIN_TODAY")


async def give_again_back(user: User, day: str) -> None:
    """Undo one ``take_again`` of this day: nothing came of it."""
    await _give_back(user, day, "again")


async def take_own_key_start(user: User, now: datetime) -> None:
    """Count that the person starts a run on a key of their own, or goes on with one, or raise ``OWN_KEY_TODAY``."""
    await _take(user, now, "own_key", get_settings().own_key_starts_per_day, "OWN_KEY_TODAY")


async def give_own_key_start_back(user: User, day: str) -> None:
    """Undo one ``take_own_key_start`` of this day: no run came of it."""
    await _give_back(user, day, "own_key")


async def _take(user: User, now: datetime, counter: str, limit: int, code: RefusalCode) -> None:
    if access.is_site_owner(user):
        return
    starts, start = FreeStart.get_motor_collection(), _start_id(user, utc_day(now))
    # The row first, on its own: an upsert that also asks for room would, with several sent at once, refuse one that fits.
    fresh = {"count": 0, "again": 0, "expires_at": _day_began(now) + timedelta(days=2)}
    await starts.update_one({"_id": start}, {"$setOnInsert": fresh}, upsert=True)
    # Not "$lt": a row of today from before own keys has no such counter, and that is none.
    taken = await starts.update_one({"_id": start, counter: {"$not": {"$gte": limit}}}, {"$inc": {counter: 1}})
    if taken.matched_count == 0:
        raise refusal(code, now)


async def _give_back(user: User, day: str, counter: str) -> None:
    if not access.is_site_owner(user):  # who is not counted
        await FreeStart.get_motor_collection().update_one({"_id": _start_id(user, day), counter: {"$gt": 0}}, {"$inc": {counter: -1}})


async def _today(user: User, now: datetime) -> dict[str, Any]:
    return await FreeStart.get_motor_collection().find_one({"_id": _start_id(user, utc_day(now))}) or {}


async def left_today(user: User, now: datetime) -> tuple[int, int]:
    """How often the person may still start a free run today, and go on with one. Only read."""
    settings = get_settings()
    row = await _today(user, now)
    return (
        max(0, settings.free_runs_per_day - row.get("count", 0)),
        max(0, settings.free_goes_on_per_day - row.get("again", 0)),
    )


# --- the money of a day ---
#
# Amounts are floats. Each is rounded to a millionth of a dollar when it comes in and each sum when it is read, which
# takes away the error of adding floats (far below a millionth) before anything is compared with the budget.

_PLACES = 6
_SPENT = "$$run.v.spent"
_COMMITTED = {"$cond": ["$$run.v.open", {"$max": ["$$run.v.estimate", _SPENT]}, _SPENT]}


def _amount(usd: float) -> float:
    if not (math.isfinite(usd) and usd >= 0):  # a NaN would make every later comparison with the budget false
        raise ValueError(f"not an amount of money: {usd}")
    return round(usd, _PLACES)


def _sum(of: Any, *, leaving_out: str = "") -> dict:
    """The sum over the runs of a day's row, as a database expression."""
    others = {"$ne": ["$$run.k", {"$literal": leaving_out}]}
    runs = {"$filter": {"input": {"$objectToArray": "$runs"}, "as": "run", "cond": others}}
    return {"$sum": {"$map": {"input": runs, "as": "run", "in": of}}}


def _rounded(sum_: dict) -> dict:
    return {"$round": [sum_, _PLACES]}


async def hold(edition_id: str, usd: float, now: datetime) -> bool:
    """Set ``usd`` aside in today's row for this run, if it fits in the day's budget beside every other run. A run that
    is there already keeps what it spent today and may spend ``usd`` more; its earlier hold is replaced."""
    usd, cap = _amount(usd), get_settings().free_daily_usd
    if cap <= 0:
        return False
    days, day = SpendDay.get_motor_collection(), utc_day(now)
    await days.update_one({"_id": day}, {"$setOnInsert": {"runs": {}}}, upsert=True)
    spent = {"$ifNull": [f"$runs.{edition_id}.spent", 0]}
    estimate = _rounded({"$add": [spent, usd]})
    committed = _rounded({"$add": [_sum(_COMMITTED, leaving_out=edition_id), estimate]})
    held = await days.update_one(
        {"_id": day, "$expr": {"$lte": [committed, round(cap, _PLACES)]}},
        [{"$set": {f"runs.{edition_id}": {"estimate": estimate, "spent": spent, "open": True}}}],
    )
    return held.matched_count == 1


async def spend(edition_id: str, usd: float, now: datetime) -> float:
    """Record what a call of this run cost, held or not, and answer what all free runs have spent today."""
    row = await SpendDay.get_motor_collection().find_one_and_update(
        {"_id": utc_day(now)},
        {"$inc": {f"runs.{edition_id}.spent": _amount(usd)}},
        projection={"total": _rounded(_sum(_SPENT))},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return row["total"]


async def settle(edition_id: str) -> None:
    """The run is over: only what it spent stays committed, on every day it was open. Safe to call again."""
    is_open = f"runs.{edition_id}.open"
    await SpendDay.get_motor_collection().update_many({is_open: True}, {"$set": {is_open: False}})


async def _total(day: str, of: Any) -> float:
    row = await SpendDay.get_motor_collection().find_one({"_id": day}, {"total": _rounded(_sum(of))})
    return float(row["total"]) if row is not None else 0.0


async def spent_on(day: str) -> float:
    """What all free runs spent on this UTC day."""
    return await _total(day, _SPENT)


async def committed_on(day: str) -> float:
    """What is spent or set aside: for an open run the larger of its hold and its spending, for a closed one its
    spending."""
    return await _total(day, _COMMITTED)


async def day_totals(day: str) -> dict:
    """The day of all free runs as the site owner reads it. ``held_usd`` is set aside and not spent; ``runs`` counts
    those that have spent or hold something."""
    row = await SpendDay.get_motor_collection().find_one({"_id": day}) or {}
    spent, committed = await spent_on(day), await committed_on(day)
    return {
        "day": day,
        "spent_usd": spent,
        "held_usd": round(committed - spent, _PLACES),
        "cap_usd": get_settings().free_daily_usd,
        "runs": sum(1 for run in row.get("runs", {}).values() if run.get("open") or run.get("spent")),
    }


# --- what a press would say ---
#
# All of this only reads: the press asks everything again (app/starts.py).


@dataclass
class Standing:
    """What a press of this person is checked against: read once, however many manga are asked about."""

    pages_left: int
    books_at_work: set[str]  # where a free run of theirs waits or runs
    goes_on_left: int
    day: dict[str, Any]  # the runs of today's row
    own_key_books_at_work: set[str]  # where a run on their own key waits or runs
    own_key_starts_left: int


async def standing(user: User, now: datetime) -> Standing:
    jobs = await GenerationJob.get_motor_collection().find({**LIVE_RUN, "started_by": str(user.id)}, {"book_id": 1, "lane": 1}).to_list(None)
    at_work = {lane: {job["book_id"] for job in jobs if job["lane"] == lane} for lane in MEMBER_LANES}
    row = await SpendDay.get_motor_collection().find_one({"_id": utc_day(now)}) or {}
    _, goes_on_left = await left_today(user, now)
    own_key_left = max(0, get_settings().own_key_starts_per_day - (await _today(user, now)).get("own_key", 0))
    return Standing(pages_left(user), at_work["free"], goes_on_left, row.get("runs", {}), at_work["own_key"], own_key_left)


def why_not_go_on(person: Standing, book_id: str, *, approval: bool, now: datetime) -> Optional[Refusal]:
    """Why going on with a manga of this book would be refused before its money is asked for. An approval is a part of
    the run that made the plan, and is not one of the times a day."""
    if not person.pages_left:
        return refusal("FREE_PAGES_OUT", now)
    if person.books_at_work - {book_id}:
        return refusal("ONE_RUN", now)
    if not approval and not person.goes_on_left:
        return refusal("FREE_AGAIN_TODAY", now)
    return None


def why_not_go_on_with_own_key(person: Standing, book_id: str, *, approval: bool, now: datetime) -> Optional[Refusal]:
    """The same for a manga that is drawn with a key of the person's own. The site owner is not counted, so has starts left."""
    if person.own_key_books_at_work - {book_id}:
        return refusal("ONE_RUN", now)
    if not approval and not person.own_key_starts_left:
        return refusal("OWN_KEY_TODAY", now)
    return None


def would_hold(person: Standing, edition_id: str, usd: float) -> bool:
    """What ``hold`` would answer, from the day as it was read."""
    cap = get_settings().free_daily_usd
    others = sum(
        max(run.get("estimate", 0.0), run.get("spent", 0.0)) if run.get("open") else run.get("spent", 0.0)
        for key, run in person.day.items()
        if key != edition_id
    )
    mine = round(person.day.get(edition_id, {}).get("spent", 0.0) + _amount(usd), _PLACES)
    return cap > 0 and round(round(others, _PLACES) + mine, _PLACES) <= round(cap, _PLACES)


async def why_not(user: User, book_id: str, usd: float, now: datetime) -> Optional[Refusal]:
    """Why a new free run of this book, at this cost, would be refused now, in the order in which ``app/starts.py``
    asks; None when it would not be."""
    if not pages_left(user):
        return refusal("FREE_PAGES_OUT", now)
    elsewhere = {**LIVE_RUN, "started_by": str(user.id), "lane": "free", "book_id": {"$ne": book_id}}
    if await GenerationJob.get_motor_collection().count_documents(elsewhere, limit=1):
        return refusal("ONE_RUN", now)
    if not (await left_today(user, now))[0]:
        return refusal("FREE_RUN_TODAY", now)
    cap = get_settings().free_daily_usd
    if cap <= 0 or round(await committed_on(utc_day(now)) + _amount(usd), _PLACES) > round(cap, _PLACES):
        return refusal("FREE_DAY_BUDGET", now)
    return None
