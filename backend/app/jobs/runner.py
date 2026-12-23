"""Mongo-leased job runner. Run with ``python -m app.runner``.

- Jobs are claimed atomically (queued, or running with an expired lease — the
  previous runner died), so a crash resumes instead of losing work.
- Each lane has its own slots (app/lanes.py).
- A heartbeat extends the lease and watches ``cancel_requested``.
- Each job kind is idempotent at its own granularity (see parse.py and
  generate.py), so a resumed job never repeats accepted work or its charges.
- Each start looks for manga whose place in the feed was lost, beside the jobs.
"""

from __future__ import annotations

import asyncio
import logging
import os
import secrets
import socket
import traceback
from datetime import timedelta, timezone
from typing import TYPE_CHECKING

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError

from app.db import init_db
from app.deletion import sweep_leftovers
from app.documents import MEMBER_LANES, Edition, GenerationJob, JobEvent, LibraryBook, RunnerHeartbeat, utcnow
from app.feed import fill_the_feed, make_sure_of_the_feed
from app.lanes import SLOTS, claimable, lane_filter
from app.settings import get_settings

if TYPE_CHECKING:
    from app.jobs.free_run import FreeRun
    from app.jobs.own_key_run import OwnKeyRun

logger = logging.getLogger("panelsummary.runner")

# New at every start: in a container the next runner can have the same host and process number.
RUNNER_ID = f"{socket.gethostname()}:{os.getpid()}:{secrets.token_hex(3)}"
MAX_EVENTS = 200
HEARTBEAT_MIN_SECONDS = 5.0
HEARTBEAT_RETRY_SECONDS = 2.0  # between tries after a heartbeat that failed, once the first try at once failed too
CLAIM_AGAIN_SECONDS = 5.0  # after an error of the database while jobs were claimed

_at_work: set = set()  # the ids of the jobs this process is working on


class JobCancelled(Exception):
    pass


class BookGone(Exception):
    """The book or the edition of the job was deleted. The job ends quietly: nothing is written for it."""


class ProviderStop(Exception):
    """The model provider refused the work (limit, auth, or unavailable after retries), a free run has used up its pages
    or the day's budget (``free_run.FREE_STOPS``), or a run on a person's own key cannot go on without them
    (``own_key_run.OWN_KEY_STOPS``).

    The job stops at once and sends nothing more. ``str(error)`` is the visible reason.
    """

    sent = False  # set where a call was to be made: whether an earlier try of it may have reached the model

    def __init__(self, code: str, message: str, detail: dict | None = None):
        super().__init__(message)
        self.code = code
        self.detail = detail or {}


class JobContext:
    """Handle a job implementation uses to report progress and observe cancel."""

    def __init__(self, job: GenerationJob):
        self.job = job
        self.cancelled = asyncio.Event()
        self.lost = False  # cancelled because the lease is no longer this runner's
        self.said_waiting = False
        self.full_since: float | None = None  # since when the worker has had no place for any call of this job
        self.free: FreeRun | None = None  # set when a free run begins: its page count and its share of the day
        self.own: OwnKeyRun | None = None  # set when a run on a person's own key begins: the way to their tab

    @property
    def for_a_member(self) -> bool:
        """Whether a member may read what the run writes."""
        return self.job.lane in MEMBER_LANES

    async def event(self, stage: str, message: str, *, done: int | None = None, total: int | None = None) -> None:
        update: dict = {"stage": stage, "message": message}
        if done is not None:
            update["done"] = done
        if total is not None:
            update["total"] = total
        entry = JobEvent(stage=stage, message=message).model_dump()
        await GenerationJob.get_motor_collection().update_one(
            {"_id": self.job.id},
            {"$set": update, "$push": {"events": {"$each": [entry], "$slice": -MAX_EVENTS}}},
        )
        logger.info("[%s %s] %s: %s", self.job.kind, self.job.id, stage, message)

    def check_cancel(self) -> None:
        if self.cancelled.is_set():
            raise JobCancelled()


async def _people_with_a_reading() -> list[str | None]:
    """Whose PDFs are being read now. Readings that name nobody are one person's (None)."""
    held = [{"status": "running", "lease_expires_at": {"$gte": utcnow()}}, {"_id": {"$in": list(_at_work)}}]
    readings = GenerationJob.get_motor_collection().find({**lane_filter("parse"), "$or": held}, {"started_by": 1})
    return list({row.get("started_by") async for row in readings})


async def claim_job(lane: str) -> GenerationJob | None:
    """The oldest job of a lane that this runner may work on: queued, or left running by a runner that died. People
    read their PDFs in turn: a reading of somebody who has none at work goes first.

    While the lane has to wait (``lanes.claimable``), only a job that a dead runner left behind and that its person
    has stopped: ``execute`` ends it before any call to the worker."""
    waits = not await claimable(lane, RUNNER_ID)
    settings = get_settings()
    now = utcnow()
    left_behind = {"status": "running", "lease_expires_at": {"$not": {"$gte": now}}}  # ran out, or there is none
    which = {**left_behind, "cancel_requested": True} if waits else {"$or": [{"status": "queued"}, left_behind]}

    async def oldest(**more) -> dict | None:
        return await GenerationJob.get_motor_collection().find_one_and_update(
            {
                **lane_filter(lane),
                **which,
                "_id": {"$nin": list(_at_work)},  # never one this process still works on, whatever its lease says
                **more,
            },
            {
                "$set": {
                    "status": "running",
                    "lease_owner": RUNNER_ID,
                    "lease_expires_at": now + timedelta(seconds=settings.job_lease_seconds),
                    "started_at": now,
                },
                "$inc": {"attempts": 1},
            },
            sort=[("created_at", 1)],
            return_document=ReturnDocument.AFTER,
        )

    raw = None
    if lane == "parse" and (busy := await _people_with_a_reading()):
        raw = await oldest(started_by={"$nin": busy})  # None in the list also matches a row without the field
    raw = raw or await oldest()
    return GenerationJob.model_validate(raw) if raw else None


async def _heartbeat(ctx: JobContext, stop: asyncio.Event) -> None:
    """Extend the lease and watch for Stop. A write that fails is tried again, at once and then at short intervals;
    a lease that could not be extended before it ran out is lost, as one that another runner has taken."""
    lease = get_settings().job_lease_seconds
    interval = max(HEARTBEAT_MIN_SECONDS, lease / 3)
    collection = GenerationJob.get_motor_collection()
    loop = asyncio.get_running_loop()
    good_until = loop.time() + lease
    pause, failures = interval, 0
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=pause)
        except asyncio.TimeoutError:
            pass
        asked = loop.time()
        try:
            raw = await asyncio.wait_for(
                collection.find_one_and_update(
                    {"_id": ctx.job.id, "lease_owner": RUNNER_ID},
                    {"$set": {"lease_expires_at": utcnow() + timedelta(seconds=lease)}},
                    return_document=ReturnDocument.AFTER,
                ),
                timeout=max(0.1, good_until - asked),  # a database that does not answer must not outlast the lease
            )
        except Exception as error:  # noqa: BLE001 — a heartbeat that ends quietly lets the job be claimed again
            logger.warning("heartbeat of job %s failed: %s", ctx.job.id, type(error).__name__)
            if loop.time() < good_until:
                pause = 0 if failures == 0 else min(HEARTBEAT_RETRY_SECONDS, interval, good_until - loop.time())
                failures += 1
                continue
            raw = None
        if raw is None:
            logger.warning("lost lease on job %s", ctx.job.id)
            ctx.lost = True
            ctx.cancelled.set()
            return
        good_until, pause, failures = asked + lease, interval, 0
        if raw.get("cancel_requested"):
            ctx.cancelled.set()


async def taken_by_another(job_id) -> bool:
    """Whether the job row is there and another runner holds it. A row that is gone was taken by nobody."""
    others = {"_id": job_id, "lease_owner": {"$ne": RUNNER_ID}}
    return bool(await GenerationJob.get_motor_collection().count_documents(others, limit=1))


async def still_mine(job_id) -> bool:
    """Whether the lease of the job is still this runner's. One that lost it writes no end of the job or the book."""
    return bool(await GenerationJob.get_motor_collection().count_documents({"_id": job_id, "lease_owner": RUNNER_ID}, limit=1))


async def finish(job_id, status: str, message: str, error: str | None = None) -> None:
    """Write the end of a job this runner holds. A job another runner has taken since is left as it is."""
    await GenerationJob.get_motor_collection().update_one(
        {"_id": job_id, "lease_owner": RUNNER_ID},
        {
            "$set": {
                "status": status,
                "message": message,
                "error": error,
                "finished_at": utcnow(),
                "lease_owner": None,
                "lease_expires_at": None,
            },
            "$push": {"events": {"$each": [JobEvent(stage=status, message=message).model_dump()], "$slice": -MAX_EVENTS}},
        },
    )


async def beat_runner() -> None:
    """Write the runner heartbeat: one document, updated on every poll (not the job lease).

    ``GET /status`` reads it. A failed write is logged and never stops the runner.
    """
    try:
        await RunnerHeartbeat.get_motor_collection().update_one(
            {"key": "runner"}, {"$set": {"runner_id": RUNNER_ID, "at": utcnow()}}, upsert=True
        )
    except Exception:  # noqa: BLE001 — the heartbeat is information, not work
        logger.warning("could not write the runner heartbeat", exc_info=True)


async def add_active_time(job: GenerationJob) -> None:
    """Add this job's run time to its edition (``active_seconds``). Idle time between jobs is not counted; time a
    job waited for a free place of the worker is, as it is part of the run."""
    if job.kind != "generate" or not job.edition_id or job.started_at is None:
        return
    started = job.started_at if job.started_at.tzinfo else job.started_at.replace(tzinfo=timezone.utc)
    seconds = max(0.0, (utcnow() - started).total_seconds())
    try:
        await Edition.get_motor_collection().update_one({"_id": ObjectId(job.edition_id)}, {"$inc": {"active_seconds": seconds}})
    except Exception:  # noqa: BLE001
        logger.warning("could not add the run time to edition %s", job.edition_id, exc_info=True)


async def execute(job: GenerationJob) -> None:
    _at_work.add(job.id)
    try:
        await _execute(job)
    finally:
        _at_work.discard(job.id)


async def _execute(job: GenerationJob) -> None:
    from app.free_pages import our_fault
    from app.jobs.free_run import count_cut_off, settle_run
    from app.jobs.generate import any_page_drawn, ended_before, mark_cancelled, mark_failed, put_back_drawing_pages, run_generate_job
    from app.jobs.parse import NOT_NOW, end_reading, run_parse_job

    # Before anything else, a late Stop too: it would turn a manga that is complete into a cancelled one.
    if job.kind == "generate" and (over := await ended_before(job)) is not None:
        logger.info("job %s had nothing left to do: its edition had ended", job.id)
        try:
            await make_sure_of_the_feed(job)
        except Exception as error:  # noqa: BLE001
            # Caught here and not at the end of a run below: this job was taken up again only for what was left to do.
            # Taken up without end, it would keep its person from another run, and the site owner's would close the free
            # lane. The next start of a runner puts the book in the feed (``heal_the_feed``): until then others do not see it.
            logger.warning("book %s is not in the feed with edition %s: %s", job.book_id, job.edition_id, type(error).__name__)
        await finish(job.id, *over)
        return
    ctx = JobContext(job)
    stop = asyncio.Event()
    beat = asyncio.create_task(_heartbeat(ctx, stop))
    outcome: tuple[str, str, str | None] | None
    try:
        if job.kind == "generate":
            await count_cut_off(ctx)
        if job.cancel_requested:
            raise JobCancelled()
        if job.kind == "parse":
            status, message = await run_parse_job(ctx)
        else:
            status, message = await run_generate_job(ctx)
        outcome = (status, message, None)
    except BookGone:
        outcome = ("cancelled", "The book was deleted.", None)
        if await settle_run(job) and job.lane in MEMBER_LANES:
            await put_back_drawing_pages(job.edition_id)  # its edition may be kept
    except JobCancelled:
        if ctx.lost and await GenerationJob.get_motor_collection().count_documents({"_id": job.id}, limit=1):
            outcome = None  # nobody stopped it: it is lost to this run, which writes no end. It is claimed again
        else:
            outcome = ("cancelled", "Cancelled", None)
            if job.kind == "generate":
                await mark_cancelled(job)
    except ProviderStop as refused:
        # Not a crash: the provider said no, a free run is out of pages or money, or a person's own key cannot be reached.
        # The reason is the message; resume continues later.
        logger.warning("job %s stopped (%s)", job.id, refused.code)
        message = str(refused) if job.lane in MEMBER_LANES else "Stopped: the model provider refused the request"
        outcome = ("failed", message, str(refused))
        if job.kind == "generate":
            await mark_failed(job, str(refused), refused.detail | {"code": refused.code})
    except Exception as error:  # noqa: BLE001 — a job failure must be recorded, not lost
        detail = f"{error.__class__.__name__}: {error}"[:2000]
        if job.kind == "generate" and job.lane in MEMBER_LANES:  # its person reads one sentence, the log has the rest
            # the text of an error that is not ours or the database's can hold a part of the book
            text = f": {error}" if isinstance(error, (RuntimeError, PyMongoError)) else ""
            where = "".join(traceback.format_tb(error.__traceback__))
            logger.error("job %s failed: %s%s\n%s", job.id, type(error).__name__, text[:2000], where)
            told = getattr(error, "told", None) or our_fault(await any_page_drawn(job.edition_id))
            outcome = ("failed", "Failed", told)
            await mark_failed(job, told)
        elif job.kind == "generate":
            logger.exception("job %s failed", job.id)
            outcome = ("failed", "Failed", detail)
            await mark_failed(job, detail)
        else:  # the text of an error of the reading can hold the title or the file: the log gets its kind and place
            where = "".join(traceback.format_tb(error.__traceback__))
            logger.error("job %s failed: %s\n%s", job.id, type(error).__name__, where)
            outcome = ("failed", NOT_NOW, detail)
    finally:
        stop.set()
        await beat
    if outcome is None:
        await sweep_leftovers(job)
        return
    await add_active_time(job)
    await sweep_leftovers(job)  # a write that was already on its way may have outlived the book
    # however it ended. Before ``finish``: when the runner dies in between, or this fails, the job is taken up again
    if job.kind == "parse" and await still_mine(job.id):
        await end_reading(job.book_id, str(job.id), job.id)
    elif job.kind == "generate":
        await make_sure_of_the_feed(job)
    await finish(job.id, *outcome)


async def fill_slots(running: dict[asyncio.Task, str]) -> bool:
    """One turn of the runner: forget the jobs that ended and fill the free slots of every lane. ``running`` holds
    the lane of each job at work. True when it claimed something."""
    for task in [task for task in running if task.done()]:
        del running[task]
    claimed = False
    for lane, slots in SLOTS.items():
        while sum(1 for name in running.values() if name == lane) < slots:
            job = await claim_job(lane)
            if job is None:
                break
            running[asyncio.create_task(execute(job))] = lane
            claimed = True
    return claimed


async def heal_the_feed() -> None:
    """Once at each start: a manga whose place in the feed was lost would be hidden from everybody but its maker. An error is
    one line in the log, and the next start tries again."""
    try:
        put = await fill_the_feed(LibraryBook.get_motor_collection().database)
    except Exception as error:  # noqa: BLE001 — the jobs do not depend on it
        logger.warning("could not put every manga in the feed whose place was lost: %s", type(error).__name__)
        return
    if put:
        logger.info("put %d manga in the feed whose place was lost", put)


async def run_forever() -> None:
    settings = get_settings()
    await init_db()
    logger.info("job runner %s started", RUNNER_ID)
    healing = asyncio.create_task(heal_the_feed())  # beside the jobs: it has no slot, and nothing waits for it
    running: dict[asyncio.Task, str] = {}
    try:
        while True:
            await beat_runner()
            try:
                claimed = await fill_slots(running)
            except Exception as error:  # noqa: BLE001 — the runs at work go on; one that was claimed unseen loses its lease
                logger.warning("could not look for work: %s", type(error).__name__)
                await asyncio.sleep(CLAIM_AGAIN_SECONDS)
                continue
            if not claimed:
                await asyncio.sleep(settings.job_poll_seconds)
    finally:
        healing.cancel()
