"""Mongo-leased job runner. Run with ``python -m app.runner``.

- Jobs are claimed atomically (queued, or running with an expired lease — the
  previous runner died), so a crash resumes instead of losing work.
- Each lane has its own slots (app/lanes.py).
- A heartbeat extends the lease and watches ``cancel_requested``.
- Each job kind is idempotent at its own granularity (see parse.py and
  generate.py), so a resumed job never repeats accepted work or its charges.
"""

from __future__ import annotations

import asyncio
import logging
import os
import socket
import traceback
from datetime import timedelta, timezone

from bson import ObjectId
from pymongo import ReturnDocument

from app.db import init_db
from app.deletion import sweep_leftovers
from app.documents import Edition, GenerationJob, JobEvent, RunnerHeartbeat, utcnow
from app.lanes import SLOTS, claimable, lane_filter
from app.settings import get_settings

logger = logging.getLogger("panelsummary.runner")

RUNNER_ID = f"{socket.gethostname()}:{os.getpid()}"
MAX_EVENTS = 200


class JobCancelled(Exception):
    pass


class BookGone(Exception):
    """The book or the edition of the job was deleted. The job ends quietly: nothing is written for it."""


class ProviderStop(Exception):
    """The model provider refused the work (limit, auth, or unavailable after retries).

    The job stops at once and sends nothing more. ``str(error)`` is the visible reason.
    """

    def __init__(self, code: str, message: str, detail: dict | None = None):
        super().__init__(message)
        self.code = code
        self.detail = detail or {}


class JobContext:
    """Handle a job implementation uses to report progress and observe cancel."""

    def __init__(self, job: GenerationJob):
        self.job = job
        self.cancelled = asyncio.Event()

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


async def claim_job(lane: str) -> GenerationJob | None:
    """The oldest job of a lane that this runner may work on: queued, or left running by a runner that died.
    While the lane has to wait (``lanes.claimable``), only a job that a dead runner left behind and that its person
    has stopped: ``execute`` ends it before any call to the worker."""
    waits = not await claimable(lane)
    settings = get_settings()
    now = utcnow()
    left_behind = {"status": "running", "lease_expires_at": {"$lt": now}}
    which = {**left_behind, "cancel_requested": True} if waits else {"$or": [{"status": "queued"}, left_behind]}
    raw = await GenerationJob.get_motor_collection().find_one_and_update(
        {
            **lane_filter(lane),
            **which,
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
    return GenerationJob.model_validate(raw) if raw else None


async def _heartbeat(ctx: JobContext, stop: asyncio.Event) -> None:
    settings = get_settings()
    interval = max(5.0, settings.job_lease_seconds / 3)
    collection = GenerationJob.get_motor_collection()
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except asyncio.TimeoutError:
            pass
        raw = await collection.find_one_and_update(
            {"_id": ctx.job.id, "lease_owner": RUNNER_ID},
            {"$set": {"lease_expires_at": utcnow() + timedelta(seconds=settings.job_lease_seconds)}},
            return_document=ReturnDocument.AFTER,
        )
        if raw is None:
            logger.warning("lost lease on job %s", ctx.job.id)
            ctx.cancelled.set()
            return
        if raw.get("cancel_requested"):
            ctx.cancelled.set()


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
    """Add this job's run time to its edition (``active_seconds``). Idle time between jobs is not counted."""
    if job.kind != "generate" or not job.edition_id or job.started_at is None:
        return
    started = job.started_at if job.started_at.tzinfo else job.started_at.replace(tzinfo=timezone.utc)
    seconds = max(0.0, (utcnow() - started).total_seconds())
    try:
        await Edition.get_motor_collection().update_one({"_id": ObjectId(job.edition_id)}, {"$inc": {"active_seconds": seconds}})
    except Exception:  # noqa: BLE001
        logger.warning("could not add the run time to edition %s", job.edition_id, exc_info=True)


async def execute(job: GenerationJob) -> None:
    from app.jobs.generate import mark_cancelled, mark_failed, run_generate_job
    from app.jobs.parse import NOT_NOW, end_reading, run_parse_job

    ctx = JobContext(job)
    stop = asyncio.Event()
    beat = asyncio.create_task(_heartbeat(ctx, stop))
    outcome: tuple[str, str, str | None]
    try:
        if job.cancel_requested:
            raise JobCancelled()
        if job.kind == "parse":
            status, message = await run_parse_job(ctx)
        else:
            status, message = await run_generate_job(ctx)
        outcome = (status, message, None)
    except BookGone:
        outcome = ("cancelled", "The book was deleted.", None)
    except JobCancelled:
        outcome = ("cancelled", "Cancelled", None)
        if job.kind == "generate":
            await mark_cancelled(job)
    except ProviderStop as refused:
        # Not a crash: the provider said no. The reason is the message; resume continues later.
        logger.warning("job %s stopped by the provider (%s)", job.id, refused.code)
        outcome = ("failed", "Stopped: the model provider refused the request", str(refused))
        if job.kind == "generate":
            await mark_failed(job, str(refused), refused.detail | {"code": refused.code})
    except Exception as error:  # noqa: BLE001 — a job failure must be recorded, not lost
        detail = f"{error.__class__.__name__}: {error}"[:2000]
        if job.kind == "generate":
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
    await add_active_time(job)
    await sweep_leftovers(job)  # a write that was already on its way may have outlived the book
    # however it ended. Before ``finish``: a runner that dies in between takes the job up again
    if job.kind == "parse" and await still_mine(job.id):
        await end_reading(job.book_id, str(job.id), job.id)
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


async def run_forever() -> None:
    settings = get_settings()
    await init_db()
    logger.info("job runner %s started", RUNNER_ID)
    running: dict[asyncio.Task, str] = {}
    while True:
        await beat_runner()
        if not await fill_slots(running):
            await asyncio.sleep(settings.job_poll_seconds)
