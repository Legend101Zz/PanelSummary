"""The one door for every paid start: a new edition, resume, approve a plan, draw a page again.

A start claims three things, all of them or none:

1. the book: a new edition is inserted, an old one is taken with a compare-and-set. A book has one open edition
   (an index), so of many presses at once one goes on; the others wait to hear what became of it and answer with its run.
   What the caller wants done to the edition (``before``) comes next.
2. the person: for a new free run, one of the starts of the day; for one that is gone on with, one of the times a day
   that this may be done; for a run on a key of the person's own, new or not, one of its starts of the day.
3. the money: a free run's dearest cost is set aside in the day (``free_pages.hold``). A run on an own key costs the site
   nothing: it asks for no page and no money.

The job comes last, because the runner draws as soon as there is one. It is made under the id that the edition has named
since step 1. When a step fails, the steps before it are undone, last first. Only the start that made the claim undoes
anything: the money is kept by edition, so a press that lost the claim would close the hold of the one that won.

An open edition belongs to the job id that it names. When it has no job and was not written for a minute, its start is
taken for dead: Resume may take it over, and Stop may close it. Whoever does so claims the edition first, then takes the
job id that it named, with a job that has already ended (``no_later_job``), and only then touches its money. A start that
wakes up after that can make no job, wherever it hung.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, Awaitable, Callable, Optional

from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from app.documents import (
    ACTIVE_EDITION_STATUSES,
    LIVE_RUN,
    OPEN_EDITION,
    OPEN_EDITION_STATUSES,
    BookSource,
    Edition,
    EditionArtifact,
    EditionPage,
    GenerationJob,
    LibraryBook,
    User,
    as_utc,
    utcnow,
)
from app.free_pages import (
    Refusal,
    give_again_back,
    give_own_key_start_back,
    give_start_back,
    hold,
    pages_left,
    refusal,
    settle,
    take_again,
    take_own_key_start,
    take_start,
    utc_day,
)
from app.jobs.generate import put_back_drawing_pages
from app.preflight import high_cost, most_pages
from app.scope import ScopeError, resolve_scope, scope_of
from app.writes import RowGone

ABANDONED = timedelta(minutes=1)
# How long a press waits for another one on the same book to get through, and how often it looks (seconds).
PATIENCE = 5.0
_PAUSE = 0.05


class Stopped(Exception):
    """The edition was stopped before the job was made. No job was made, and what was taken is given back."""


class _TakenOver(Exception):
    """The start took so long that a later press has taken its edition over."""


@dataclass
class Started:
    edition: Edition
    job: Optional[GenerationJob]  # None only for an edition at work whose job never came
    already_running: bool


# --- what is at work ---


def _job_id(edition: Edition) -> Optional[ObjectId]:
    return ObjectId(edition.job_id) if edition.job_id and ObjectId.is_valid(edition.job_id) else None


def is_old(edition: Edition) -> bool:
    """Not written for so long that nobody can still be making its job."""
    return utcnow() - as_utc(edition.updated_at) >= ABANDONED


async def _is_abandoned(edition: Edition) -> bool:
    if edition.status not in ACTIVE_EDITION_STATUSES or not is_old(edition):
        return False
    live = {"edition_id": str(edition.id), "status": LIVE_RUN["status"]}
    return not await GenerationJob.get_motor_collection().count_documents(live, limit=1)


async def _look(which: dict) -> Optional[Started]:
    """This edition and its job. While its start is under way (it names a job that is not there yet) it is looked at
    again: the start may still be refused, and then the edition is gone, or as it was before."""
    until = time.monotonic() + PATIENCE
    while True:
        edition = await Edition.find_one(which)
        if edition is None:
            return None
        named = _job_id(edition)
        job = await GenerationJob.find_one(GenerationJob.id == named) if named else None
        under_way = named is not None and job is None and edition.status == "queued" and not is_old(edition)
        if not under_way or time.monotonic() >= until:
            return Started(edition, job, already_running=True)
        await asyncio.sleep(_PAUSE)


async def _as_it_is(edition: Edition) -> Started:
    now = await _look({"_id": edition.id})
    if now is None:
        raise RowGone()
    return now


async def running(book_id: str) -> Optional[Started]:
    """The open edition of the book: at work, or waiting for the review of its plan."""
    return await _look({"book_id": book_id, **OPEN_EDITION})


# --- what a run may cost ---


def cost_of_all(words: int, sections: int, left: int) -> float:
    """The reading, and the most pages that the plan of such a text may have, or as many as are left."""
    return high_cost(words, most_pages(words, sections, left))


async def cost_of_the_rest(edition: Edition, book: LibraryBook, left: int) -> float:
    edition_id = str(edition.id)
    plan = await EditionArtifact.find_one(EditionArtifact.edition_id == edition_id, EditionArtifact.kind == "plan")
    if plan is not None:
        drawn = await EditionPage.find(EditionPage.edition_id == edition_id, EditionPage.status == "accepted").count()
        return high_cost(book.word_count, min(left, max(0, len(plan.content.get("pages", [])) - drawn)), reading=False)
    words, sections = book.word_count, book.section_count
    source = await BookSource.find_one(BookSource.book_id == str(book.id)) if edition.scope else None
    if source is not None:
        with contextlib.suppress(ScopeError):  # then the numbers of the whole book: never too little
            part = resolve_scope(source.sections, source.units, book.page_count, **scope_of(edition.scope))
            words, sections = part.words, len(part.sections)
    return cost_of_all(words, sections, left)


# --- the door ---


async def _is_there(book_id: Any) -> bool:
    return bool(await LibraryBook.get_motor_collection().count_documents({"_id": ObjectId(book_id)}, limit=1))


async def _check_person(book: LibraryBook, user: User, lane: str) -> None:
    """The refusals that can be known before anything is written."""
    if lane == "free" and not pages_left(user):
        raise refusal("FREE_PAGES_OUT", utcnow())
    # A run on this same book is not refused: the claim finds it, and the answer is that run.
    elsewhere = {**LIVE_RUN, "started_by": str(user.id), "lane": lane, "book_id": {"$ne": str(book.id)}}
    if lane != "owner" and await GenerationJob.get_motor_collection().count_documents(elsewhere, limit=1):
        raise refusal("ONE_RUN", utcnow())


class _Start:
    """One press, from its claim on the edition to its job."""

    def __init__(self, edition: Edition, book: LibraryBook, user: User, lane: str, pair: Optional[str]):
        self.edition, self.book, self.user, self.lane, self.pair = edition, book, user, lane, pair
        self.job_id = ObjectId()
        self.now = utcnow()
        self.was: Optional[dict[str, Any]] = None  # the fields of an old edition before the claim; None for a new one
        self.put_back: Optional[Callable[[], Awaitable]] = None
        self.alone = False  # no earlier start of the edition can make a job any more
        self.used_a_start = False
        self.went_on = False
        self.used_an_own_key_start = False

    @property
    def _was_at_work(self) -> bool:
        return self.was is not None and self.was["status"] in ACTIVE_EDITION_STATUSES

    @property
    def _ours(self) -> dict:
        """The edition while it is claimed by this start and nothing has come of it."""
        return {"_id": self.edition.id, "job_id": str(self.job_id), "status": "queued"}

    async def claim_new(self) -> None:
        """Raises ``DuplicateKeyError`` when the book has an open edition."""
        edition = self.edition
        edition.id, edition.job_id = ObjectId(), str(self.job_id)
        edition.lane, edition.pair, edition.started_by, edition.updated_at = self.lane, self.pair, str(self.user.id), self.now
        await edition.insert()

    async def claim_again(self) -> bool:
        """False when the edition is no longer as it was read. Raises ``DuplicateKeyError`` when another edition of the
        book is open."""
        seen = self.edition
        now = {"status": "queued", "job_id": str(self.job_id), "updated_at": self.now}
        taken = {**now, "lane": self.lane, "pair": self.pair, "error": None, "provider_stop": None}
        as_seen = {"_id": seen.id, "status": seen.status, "job_id": seen.job_id}
        if seen.status in ACTIVE_EDITION_STATUSES:
            as_seen["updated_at"] = seen.updated_at  # taken for abandoned: not if its start has moved meanwhile
        self.was = {key: getattr(seen, key) for key in taken}
        return (await Edition.get_motor_collection().update_one(as_seen, {"$set": taken})).matched_count == 1

    async def carry_out(
        self,
        message: str,
        cost: Callable[[], Awaitable[float]],
        before: Optional[Callable[[], Awaitable]] = None,
        put_back: Optional[Callable[[], Awaitable]] = None,
    ) -> Started:
        """The steps after the claim."""
        try:
            if self._was_at_work:
                await self._replace_the_old_start()
            self.alone = True
            if before is not None:
                self.put_back = put_back  # first: when the answer gets lost, the write may be there
                await before()
            if self.lane == "free":
                await self._claim_person()
                await self._claim_money(await cost())
            elif self.lane == "own_key":
                await self._claim_own_key()
            await self._still_ours()
            await self._make_job(message)
            return await self._confirm()
        except Exception as error:
            await self._undo(gone=isinstance(error, RowGone), stopped=isinstance(error, Stopped))
            if not isinstance(error, _TakenOver):
                raise
            now = await _as_it_is(self.edition)
            if now.edition.status == "cancelled" and not (now.job and now.job.attempts):
                raise Stopped() from None  # nor did the one that took over come to a run
            return now

    async def _replace_the_old_start(self) -> None:
        """The edition was taken over from a start that made no job in a minute. From here on it can make none. If it
        woke up at this very moment and a runner has its job, that is the run: the edition goes back to it."""
        if await no_later_job(self.edition):
            return
        # Whatever the runner has made of the status by now, only the job that the edition names is put right.
        mine = {"_id": self.edition.id, "job_id": str(self.job_id)}
        await Edition.get_motor_collection().update_one(mine, {"$set": {"job_id": self.was["job_id"]}})
        raise _TakenOver()

    async def _claim_person(self) -> None:
        # The first free run of a manga that began on an own key is a start of the day like any other.
        if self.was is not None and not await only_on_an_own_key(self.edition):
            # An approval is a part of the run that made the plan: an edition waits for one only until its plan has it.
            if self.was["status"] != "awaiting_plan_review":
                await take_again(self.user, self.now)
                self.went_on = True
            return
        try:
            await take_start(self.user, self.now)
        except Refusal:
            # The day's start may be with another press of this person, this very moment: then that is the reason.
            others = {"_id": {"$ne": self.edition.id}, "started_by": str(self.user.id), "lane": "free"}
            at_work = {**others, "status": {"$in": list(ACTIVE_EDITION_STATUSES)}}
            if await Edition.get_motor_collection().count_documents(at_work, limit=1):
                raise refusal("ONE_RUN", self.now) from None
            raise
        self.used_a_start = True

    async def _claim_own_key(self) -> None:
        # A free start of this edition that died may have left its money set aside. This run needs none of it, and its end
        # closes nothing (``settle_run``).
        await settle(str(self.edition.id))
        if self.was is None or self.was["status"] != "awaiting_plan_review":  # an approval: see ``_claim_person``
            await take_own_key_start(self.user, self.now)
            self.used_an_own_key_start = True

    async def _claim_money(self, usd: float) -> None:
        if not await hold(str(self.edition.id), usd, self.now):
            raise refusal("FREE_DAY_BUDGET", self.now)

    async def _still_ours(self) -> None:
        """This start still has the edition, and has it for another minute."""
        editions = Edition.get_motor_collection()
        if not (await editions.update_one(self._ours, {"$set": {"updated_at": utcnow()}})).matched_count:
            raise await self._why_not()

    async def _why_not(self) -> Exception:
        """What became of the edition that this start had claimed."""
        row = await Edition.get_motor_collection().find_one({"_id": self.edition.id}, {"job_id": 1})
        if row is None or row["job_id"] is None:  # deleted, or cut loose from its person
            return RowGone()
        return Stopped() if row["job_id"] == str(self.job_id) else _TakenOver()

    async def _make_job(self, message: str) -> None:
        job = GenerationJob(
            id=self.job_id,
            kind="generate",
            book_id=str(self.book.id),
            edition_id=str(self.edition.id),
            message=message,
            lane=self.lane,
            started_by=str(self.user.id),
        )
        try:
            await job.insert()
        except DuplicateKeyError as error:
            if "_id" in (error.details or {}).get("keyPattern", {}):  # the id was taken: ``no_later_job``
                raise await self._why_not() from None
            raise refusal("ONE_RUN", self.now) from None

    async def _confirm(self) -> Started:
        """The job is there. If the book is still there too, a deletion that comes now finds the job and the edition."""
        edition = await Edition.find_one(Edition.id == self.edition.id)
        job = await GenerationJob.find_one(GenerationJob.id == self.job_id)
        if edition is None or edition.job_id is None or job is None or not await _is_there(self.book.id):
            raise RowGone()
        if edition.job_id != str(self.job_id):
            raise _TakenOver()
        if job.status == "cancelled" and not job.attempts:  # ended before a runner had it
            raise Stopped()
        return Started(edition, job, already_running=False)

    async def _undo(self, *, gone: bool, stopped: bool) -> None:
        jobs, editions = GenerationJob.get_motor_collection(), Edition.get_motor_collection()
        await jobs.delete_one({"_id": self.job_id} if gone else {"_id": self.job_id, "attempts": 0})
        if not gone and await jobs.count_documents({"_id": self.job_id}, limit=1):
            return  # a runner has it: this is a run now, and its end settles it
        # Just written, the edition is not old, so nobody takes it over while its money is given back.
        await editions.update_one(self._ours, {"$set": {"updated_at": utcnow()}})
        row = await editions.find_one({"_id": self.edition.id}, {"job_id": 1, "status": 1})
        taken_over = row is not None and row["job_id"] not in (None, str(self.job_id))
        if self.put_back is not None and not taken_over:
            await self.put_back()
        # Also when this start did not come to the money, or never heard that it was set aside: what is open now was left by
        # a start before it, and nobody else would close it. When another one has the edition at work, the money is theirs.
        if self.alone and not (taken_over and row["status"] in ACTIVE_EDITION_STATUSES):
            await settle(str(self.edition.id))
        if self.used_a_start and not taken_over:  # else a run came of it
            await give_start_back(self.user, utc_day(self.now))
        if self.went_on:  # whoever took it over was counted too
            await give_again_back(self.user, utc_day(self.now))
        if self.used_an_own_key_start:  # the same
            await give_own_key_start_back(self.user, utc_day(self.now))
        if self._was_at_work and self.alone:
            # The job id that it had is taken, so nothing is at work any more: it ends, as with a Stop.
            numbers = {} if taken_over else await put_back_drawing_pages(str(self.edition.id))
            if numbers is None:  # it has its end. The job that it names must be one that is there: not that of this start
                mine = {"_id": self.edition.id, "job_id": str(self.job_id)}
                await editions.update_one(mine, {"$set": {"job_id": self.was["job_id"]}})
                return
            ended = {**self.was, "status": "cancelled", "updated_at": utcnow(), **numbers}
            await editions.update_one(self._ours, {"$set": ended})
        elif self.was is not None:
            await editions.update_one(self._ours, {"$set": self.was})
        elif stopped:  # it was seen, and somebody asked something of it: it stays, as after any Stop
            await editions.update_one(self._ours, {"$set": {"status": "cancelled", "updated_at": utcnow()}})
        else:
            await editions.delete_one(self._ours)


async def start_new(
    book: LibraryBook, user: User, lane: str, edition: Edition, *, words: int, sections: int, pair: Optional[str] = None
) -> Started:
    """Start a new edition (``edition`` is not stored yet) of a text of this many words and sections. ``pair`` is the
    model of a run on a key of the person's own (app/pairs.py). When the book has an open edition, the answer is that one,
    whatever its lane. Raises ``free_pages.Refusal``, ``Stopped`` or ``RowGone`` (the book was deleted)."""

    async def cost() -> float:
        return cost_of_all(words, sections, pages_left(user))

    book_id = str(book.id)
    while True:
        other = await running(book_id)
        if other is not None:
            return other
        await _check_person(book, user, lane)
        start = _Start(edition, book, user, lane, pair)
        try:
            await start.claim_new()
        except DuplicateKeyError:
            continue  # another press was first
        return await start.carry_out("Waiting for the generator", cost)


async def only_on_an_own_key(edition: Edition) -> bool:
    """Whether it began on a key of the person's own and has had no run on the site's since."""
    ours = {"kind": "generate", "edition_id": str(edition.id), "lane": {"$ne": "own_key"}}
    return bool(edition.policy.get("pair")) and not await GenerationJob.get_motor_collection().count_documents(ours, limit=1)


def _read_again(before: Edition, now: Edition) -> Edition:
    """The edition as it is now, for a press that goes on asking. Its lane was chosen by the one that was read."""
    if now.lane != before.lane:
        raise Stopped()
    return now


async def start_again(
    edition: Edition,
    book: LibraryBook,
    user: User,
    lane: str,
    message: str,
    *,
    pair: Optional[str] = None,
    before: Optional[Callable[[], Awaitable]] = None,
    put_back: Optional[Callable[[], Awaitable]] = None,
) -> Started:
    """Go on with an edition: resume, approve, redraw. Its accepted artifacts and pages are used again. It may go on in
    another lane than it was in: a free one with a key of the person's own (``pair``) keeps what it used before.

    ``before()`` runs once the edition is claimed and before the job exists. ``put_back()`` undoes it when no run comes of
    the start, also when ``before()`` broke off: it may not count on what ``before()`` wrote. When the edition, or another
    one of the book, is at work, the answer is that one. Raises as ``start_new`` does; ``Stopped`` also when the edition is
    no longer as the caller read it."""
    while True:
        if edition.status in ACTIVE_EDITION_STATUSES and not await _is_abandoned(edition):
            now = await _as_it_is(edition)
            if now.edition.job_id == edition.job_id or now.edition.status in OPEN_EDITION_STATUSES:
                return now
            edition = _read_again(edition, now.edition)  # the start that it was read in was refused and undone: this press asks for itself
            continue
        await _check_person(book, user, lane)
        start = _Start(edition, book, user, lane, pair)
        try:
            claimed = await start.claim_again()
        except DuplicateKeyError:  # another edition of the book is open
            other = await running(str(book.id))
            if other is not None:
                return other
            continue  # it ended meanwhile
        if claimed:
            return await start.carry_out(message, lambda: cost_of_the_rest(edition, book, pages_left(user)), before, put_back)
        now = await _as_it_is(edition)
        if (now.edition.status, now.edition.job_id) != (edition.status, edition.job_id):
            if now.edition.status in OPEN_EDITION_STATUSES:
                return now
            raise Stopped() if await _is_there(book.id) else RowGone()
        edition = _read_again(edition, now.edition)  # the press that was first was refused and put it back: this one asks for itself


# --- the way back: Stop ---


async def stop_jobs(edition: Edition) -> bool:
    """Stop every job of the edition, the one that it names or not. One that waited is ended here. True when a runner has
    one: that one is told, and ends the edition with it. In this order: a job may go from waiting to a runner in between.

    A runner may also be at the last line of the run before, which has ended the edition and ends it no second time. So
    for a job that the edition does not name, a moment is waited: it is over then, or the edition has gone back to it
    (``_replace_the_old_start``). What comes meanwhile is stopped too."""
    jobs, of_it = GenerationJob.get_motor_collection(), {"kind": "generate", "edition_id": str(edition.id)}
    end = {"status": "cancelled", "cancel_requested": True, "finished_at": utcnow()}
    until = time.monotonic() + PATIENCE
    while True:
        await jobs.update_many({**of_it, "status": "queued"}, {"$set": end})
        await jobs.update_many({**of_it, "status": "running"}, {"$set": {"cancel_requested": True}})
        at_work = {str(row["_id"]): row.get("lease_expires_at") async for row in jobs.find({**of_it, "status": "running"}, {"lease_expires_at": 1})}
        now = await Edition.get_motor_collection().find_one({"_id": edition.id}, {"job_id": 1})
        if at_work and (now is None or now["job_id"] is None or now["job_id"] in at_work):
            return True
        if not any(lease and as_utc(lease) >= utcnow() for lease in at_work.values()):
            return False  # none, or one that a dead runner left behind: whoever takes it up finds a later job named
        if time.monotonic() >= until:
            return True
        await asyncio.sleep(_PAUSE)


async def has_no_job(edition: Edition) -> bool:
    """An edition at work whose job has ended, or never came: not when its start may still be on the way."""
    ended = {"_id": _job_id(edition), "status": {"$nin": LIVE_RUN["status"]["$in"]}}
    return is_old(edition) or bool(await GenerationJob.get_motor_collection().count_documents(ended, limit=1))


async def no_later_job(edition: Edition) -> bool:
    """Take the job id that this edition named when it was read, so that the start it belongs to can make no job when it
    wakes up. If that job is there already and waits, it is ended. False when a runner has it.

    Only for whoever has just claimed the edition."""
    jobs, named = GenerationJob.get_motor_collection(), _job_id(edition)
    if named is None:
        return True
    ended = GenerationJob(
        id=named,
        kind="generate",
        book_id=edition.book_id,
        edition_id=str(edition.id),
        status="cancelled",
        stage="cancelled",
        message="Cancelled",
        cancel_requested=True,
        lane=edition.lane,
        started_by=edition.started_by,
        finished_at=utcnow(),
    )
    try:
        await ended.insert()
    except DuplicateKeyError:
        end = {"status": "cancelled", "cancel_requested": True, "finished_at": ended.finished_at}
        await jobs.update_one({"_id": named, "status": "queued"}, {"$set": end})
        return not await jobs.count_documents({"_id": named, "status": "running"}, limit=1)
    # As for a new job: if the book is still there now, a deletion that comes later finds this row.
    if not await _is_there(edition.book_id):
        await jobs.delete_one({"_id": named})
    return True


async def close(edition: Edition) -> bool:
    """Cancel an edition at work that has no job. False when it is no longer as it was read: a later press has it, or it
    has ended."""
    editions = Edition.get_motor_collection()
    as_seen = {"_id": edition.id, "status": {"$in": list(ACTIVE_EDITION_STATUSES)}, "job_id": edition.job_id}
    # The claim: just written, the edition is not old, so nobody takes it over while its money is given back.
    if not (await editions.update_one(as_seen, {"$set": {"updated_at": utcnow()}})).matched_count:
        return False
    await no_later_job(edition)
    if await stop_jobs(edition):
        return True  # the start came through at this very moment, and a runner has its job
    await settle(str(edition.id))
    numbers = await put_back_drawing_pages(str(edition.id))
    if numbers is None:
        return False  # every page is drawn: it has ended with that
    cancelled = {"status": "cancelled", "updated_at": utcnow(), **numbers}
    return (await editions.update_one(as_seen, {"$set": cancelled})).matched_count == 1
