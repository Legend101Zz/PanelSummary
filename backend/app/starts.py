"""The one door for every paid start: a new edition, resume, approve a plan, draw a page again.

A start claims three things, all of them or none:

1. the book: a new edition is inserted, an old one is taken with a compare-and-set. A book has one open edition
   (an index), so of many presses at once one goes on; the others wait to hear what became of it and answer with its run.
   What the caller wants done to the edition (``before``) comes next.
2. the person: for a new free run, one of the starts of the day; for one that is gone on with, one of the times a day
   that this may be done.
3. the money: a free run's dearest cost is set aside in the day (``free_pages.hold``).

The job comes last, because the runner draws as soon as there is one. It is made under the id that the edition has named
since step 1. When a step fails, the steps before it are undone, last first. Only the start that made the claim undoes
anything: the money is kept by edition, so a press that lost the claim would close the hold of the one that won.

An open edition belongs to the job id that it names. When it has no job and was not written for a minute, its start is
taken for dead: Resume may take it over, and Stop may close it. Whoever does so claims it first, and only then touches
its money. A start that wakes up after that finds the edition no longer its own, and makes no job.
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
    give_start_back,
    hold,
    pages_left,
    refusal,
    settle,
    take_again,
    take_start,
    utc_day,
)
from app.jobs.generate import put_back_drawing_pages
from app.preflight import estimate, high_cost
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


def _cost_of_all(words: int, sections: int, left: int) -> float:
    """The reading, and as many pages as such a text gets, or as are left."""
    return high_cost(words, min(left, estimate(words, sections)["estimated_manga_pages"]["high"]))


async def _cost_of_the_rest(edition: Edition, book: LibraryBook, left: int) -> float:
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
    return _cost_of_all(words, sections, left)


# --- the door ---


async def _is_there(book: LibraryBook) -> bool:
    return bool(await LibraryBook.get_motor_collection().count_documents({"_id": book.id}, limit=1))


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

    def __init__(self, edition: Edition, book: LibraryBook, user: User, lane: str):
        self.edition, self.book, self.user, self.lane = edition, book, user, lane
        self.job_id = ObjectId()
        self.now = utcnow()
        self.was: Optional[dict[str, Any]] = None  # the fields of an old edition before the claim; None for a new one
        self.put_back: Optional[Callable[[], Awaitable]] = None
        self.used_a_start = False
        self.went_on = False
        self.held = False

    @property
    def _ours(self) -> dict:
        """The edition while it is claimed by this start and nothing has come of it."""
        return {"_id": self.edition.id, "job_id": str(self.job_id), "status": "queued"}

    async def claim_new(self) -> None:
        """Raises ``DuplicateKeyError`` when the book has an open edition."""
        edition = self.edition
        edition.id, edition.job_id = ObjectId(), str(self.job_id)
        edition.lane, edition.started_by, edition.updated_at = self.lane, str(self.user.id), self.now
        await edition.insert()

    async def claim_again(self) -> bool:
        """False when the edition is no longer as it was read. Raises ``DuplicateKeyError`` when another edition of the
        book is open."""
        seen = self.edition
        taken = {"status": "queued", "job_id": str(self.job_id), "lane": self.lane, "error": None, "provider_stop": None, "updated_at": self.now}
        as_seen = {"_id": seen.id, "status": seen.status, "job_id": seen.job_id}
        if seen.status in ACTIVE_EDITION_STATUSES:
            as_seen["updated_at"] = seen.updated_at  # taken for abandoned: not if its start has moved meanwhile
        self.was = {key: getattr(seen, key) for key in taken}
        return (await Edition.get_motor_collection().update_one(as_seen, {"$set": taken})).matched_count == 1

    async def carry_out(self, message: str, cost: Callable[[], Awaitable[float]], before: Optional[Callable] = None) -> Started:
        """The steps after the claim."""
        try:
            if before is not None:
                self.put_back = await before()
            if self.lane == "free":
                await self._claim_person()
                await self._claim_money(await cost())
            await self._still_ours()
            await self._make_job(message)
            return await self._confirm()
        except Exception as error:
            await self._undo(gone=isinstance(error, RowGone))
            if isinstance(error, _TakenOver):
                return await _as_it_is(self.edition)
            raise

    async def _claim_person(self) -> None:
        if self.was is not None:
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

    async def _claim_money(self, usd: float) -> None:
        self.held = True  # first: when the answer gets lost, the hold may be there
        if not await hold(str(self.edition.id), usd, self.now):
            raise refusal("FREE_DAY_BUDGET", self.now)

    async def _still_ours(self) -> None:
        """This start still has the edition, and has it for another minute."""
        editions = Edition.get_motor_collection()
        if (await editions.update_one(self._ours, {"$set": {"updated_at": utcnow()}})).matched_count:
            return
        row = await editions.find_one({"_id": self.edition.id}, {"job_id": 1})
        if row is None or row["job_id"] is None:  # deleted, or cut loose from its person
            raise RowGone()
        raise Stopped() if row["job_id"] == str(self.job_id) else _TakenOver()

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
            if "_id" in (error.details or {}).get("keyPattern", {}):  # Stop has taken the id: ``no_later_job``
                raise Stopped() from None
            raise refusal("ONE_RUN", self.now) from None

    async def _confirm(self) -> Started:
        """The job is there. If the book is still there too, a deletion that comes now finds the job and the edition."""
        edition = await Edition.find_one(Edition.id == self.edition.id)
        job = await GenerationJob.find_one(GenerationJob.id == self.job_id)
        if edition is None or edition.job_id is None or job is None or not await _is_there(self.book):
            raise RowGone()
        if edition.job_id != str(self.job_id):
            raise _TakenOver()
        if edition.status == "cancelled" and not job.attempts:  # stopped before a runner had it
            raise Stopped()
        return Started(edition, job, already_running=False)

    async def _undo(self, *, gone: bool) -> None:
        jobs, editions = GenerationJob.get_motor_collection(), Edition.get_motor_collection()
        await jobs.delete_one({"_id": self.job_id} if gone else {"_id": self.job_id, "attempts": 0})
        if not gone and await jobs.count_documents({"_id": self.job_id}, limit=1):
            return  # a runner has it: this is a run now, and its end settles it
        row = await editions.find_one({"_id": self.edition.id}, {"job_id": 1, "status": 1})
        taken_over = row is not None and row["job_id"] not in (None, str(self.job_id))
        if self.put_back is not None and not taken_over:
            await self.put_back()
        if self.held and not (taken_over and row["status"] in ACTIVE_EDITION_STATUSES):  # else the money is the other's
            await settle(str(self.edition.id))
        if self.used_a_start and not taken_over:  # else a run came of it
            await give_start_back(self.user, utc_day(self.now))
        if self.went_on:  # whoever took it over was counted too
            await give_again_back(self.user, utc_day(self.now))
        if self.was is None:
            await editions.delete_one(self._ours)
        else:
            await editions.update_one(self._ours, {"$set": self.was})


async def start_new(book: LibraryBook, user: User, lane: str, edition: Edition, *, words: int, sections: int) -> Started:
    """Start a new edition (``edition`` is not stored yet) of a text of this many words and sections. When the book has
    an open edition, the answer is that one. Raises ``free_pages.Refusal``, ``Stopped`` or ``RowGone`` (the book was deleted)."""

    async def cost() -> float:
        return _cost_of_all(words, sections, pages_left(user))

    book_id = str(book.id)
    while True:
        other = await running(book_id)
        if other is not None:
            return other
        await _check_person(book, user, lane)
        start = _Start(edition, book, user, lane)
        try:
            await start.claim_new()
        except DuplicateKeyError:
            continue  # another press was first
        return await start.carry_out("Waiting for the generator", cost)


async def start_again(
    edition: Edition, book: LibraryBook, user: User, lane: str, message: str, *, before: Optional[Callable] = None
) -> Started:
    """Go on with an edition: resume, approve, redraw. Its accepted artifacts and pages are used again.

    ``before()`` runs once the edition is claimed and before the job exists; it answers how to undo what it did. When
    the edition, or another one of the book, is at work, the answer is that one. Raises as ``start_new`` does; ``Stopped``
    also when the edition is no longer as the caller read it."""
    while True:
        if edition.status in ACTIVE_EDITION_STATUSES and not await _is_abandoned(edition):
            return await _as_it_is(edition)
        await _check_person(book, user, lane)
        start = _Start(edition, book, user, lane)
        try:
            claimed = await start.claim_again()
        except DuplicateKeyError:  # another edition of the book is open
            other = await running(str(book.id))
            if other is not None:
                return other
            continue  # it ended meanwhile
        if claimed:
            return await start.carry_out(message, lambda: _cost_of_the_rest(edition, book, pages_left(user)), before)
        now = await _as_it_is(edition)
        if (now.edition.status, now.edition.job_id) != (edition.status, edition.job_id):
            if now.edition.status in OPEN_EDITION_STATUSES:
                return now
            raise Stopped() if await _is_there(book) else RowGone()
        edition = now.edition  # the press that was first was refused and put it back: this one asks for itself


# --- the way back: Stop ---


async def stop_jobs(edition: Edition) -> bool:
    """Stop every job of the edition, the one that it names or not. One that waited is ended here. True when a runner has
    one: that one is told, and ends the edition with it."""
    jobs, of_it = GenerationJob.get_motor_collection(), {"kind": "generate", "edition_id": str(edition.id)}
    end = {"status": "cancelled", "cancel_requested": True, "finished_at": utcnow()}
    await jobs.update_many({**of_it, "status": "queued"}, {"$set": end})
    told = await jobs.update_many({**of_it, "status": "running"}, {"$set": {"cancel_requested": True}})
    return told.matched_count > 0


async def has_no_job(edition: Edition) -> bool:
    """An edition at work whose job has ended, or never came: not when its start may still be on the way."""
    ended = {"_id": _job_id(edition), "status": {"$nin": LIVE_RUN["status"]["$in"]}}
    return is_old(edition) or bool(await GenerationJob.get_motor_collection().count_documents(ended, limit=1))


async def close(edition: Edition) -> bool:
    """Cancel an edition at work that has no job. False when it is no longer as it was read: a later press has it, or it
    has ended.

    Its job id is taken by a job that has already ended, so that a start that wakes up later can make none."""
    editions, jobs, named = Edition.get_motor_collection(), GenerationJob.get_motor_collection(), _job_id(edition)
    as_seen = {"_id": edition.id, "status": {"$in": list(ACTIVE_EDITION_STATUSES)}, "job_id": edition.job_id}
    # The claim: just written, the edition is not old, so nobody takes it over while its money is given back.
    if not (await editions.update_one(as_seen, {"$set": {"updated_at": utcnow()}})).matched_count:
        return False
    if named is not None:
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
        with contextlib.suppress(DuplicateKeyError):
            await ended.insert()
    if await stop_jobs(edition):
        return True  # the start came through at this very moment, and a runner has its job
    await settle(str(edition.id))
    await put_back_drawing_pages(str(edition.id))
    if (await editions.update_one(as_seen, {"$set": {"status": "cancelled", "updated_at": utcnow()}})).matched_count:
        return True
    if not await editions.count_documents({"_id": edition.id, "job_id": edition.job_id}, limit=1):
        await jobs.delete_one({"_id": named, "attempts": 0})  # its book was deleted, perhaps before the job was put there
    return False
