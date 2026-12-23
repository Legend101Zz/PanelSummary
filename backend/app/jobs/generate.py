"""Generate job: book understanding → adaptation plan → manga pages.

Every model call goes through the agent worker (MiniMax via the sealed Pi
harness). Idempotency:
- an accepted understanding / plan artifact is reused, never regenerated;
- page rows are unique per (edition, page_number); accepted pages are skipped;
- worker run ids are stable per (edition, stage, attempt), so a runner that
  dies mid-call and resumes gets the same worker run instead of a new charge.

Failure stays visible: a page that fails every attempt is stored as
``failed`` with its reasons, and the edition ends ``completed_with_failures``.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import random
from typing import Any, AsyncIterator, Callable, Optional

from bson import ObjectId
from pymongo.errors import PyMongoError

from app.continuation import store_understanding
from app.documents import (
    ACTIVE_EDITION_STATUSES,
    MEMBER_LANES,
    BookSource,
    BookUnderstanding,
    Totals,
    Edition,
    EditionArtifact,
    EditionPage,
    GenerationJob,
    LibraryBook,
    utcnow,
)
from app.feed import enter_feed
from app.free_pages import not_now
from app.jobs.free_run import FreeRun, Ticket, Tickets, settle_run, words_of
from app.jobs.own_key_run import NOT_TAKEN, OWN_KEY_STOPS, PAGES_AT_ONCE, REFUSED, UNUSABLE, OwnKeyRun, places
from app.jobs.runner import BookGone, JobCancelled, JobContext, ProviderStop, taken_by_another
from app.scope import resolve_scope, scope_of
from app.settings import get_settings
from app.worker_client import NoRelayRuns, WorkerBusy, WorkerNotSent, WorkerOutcome, WorkerUnavailable, cancel_run, run_goal

logger = logging.getLogger("panelsummary.generate")

WORKER_RETRY_DELAYS = [5, 15, 30, 60]

# A full worker is a wait, not a fault: ask again after about this long (spread, so that waiting calls do not all
# come at once), look for Stop and for the lease in between, and give up only on a worker that stays full. The limit is
# the job's: it counts from when the job last had a place, whichever of its calls that was.
BUSY_RETRY_SECONDS = 5.0
BUSY_LOOK_SECONDS = 1.0
BUSY_WAIT_LIMIT_SECONDS = 30 * 60.0
WAITING_FOR_A_PLACE = "Waiting for a free place to draw."
_STAGES = {"BOOK_UNDERSTANDING": "understanding", "ADAPTATION_PLAN": "plan", "MANGA_PAGE": "drawing"}

# Machine codes the worker returns when the model provider refused a call (D11).
# LIMIT and AUTH stop the job at once; UNAVAILABLE stops it when the normal retries are used up.
PROVIDER_STOP_NOW = {"PROVIDER_LIMIT", "PROVIDER_AUTH"}
PROVIDER_CODES = PROVIDER_STOP_NOW | {"PROVIDER_UNAVAILABLE"}
_NEW_ID_AFTER = PROVIDER_CODES | set(OWN_KEY_STOPS) | {UNUSABLE}


def provider_code(outcome: WorkerOutcome) -> str | None:
    code = (outcome.error or {}).get("code")
    return code if outcome.state == "FAILED" and code in PROVIDER_CODES else None


# The failures whose text is about the model's work on the book. Any other text may be the provider's own, that of a
# time-out too: it can be the last error before the time was up.
_ABOUT_THE_WORK = {"NO_SUBMISSION", "LIMIT", UNUSABLE}
_TOO_LONG = "The model took too long to answer."
_STEPS_FOR_A_MEMBER = {"understanding": "Reading the book", "plan": "Choosing what goes on each page"}


def failure_text(ctx: JobContext, error: Optional[dict[str, Any]]) -> str:
    """Why an attempt failed, for the events and the errors that its person reads. The provider's words can be about our
    account with it, so a member never gets them: they are in the receipts."""
    error = error or {}
    if ctx.own is not None and error.get("code") == REFUSED:
        return NOT_TAKEN
    if ctx.for_a_member and error.get("code") not in _ABOUT_THE_WORK:
        return _TOO_LONG if error.get("code") == "TIMEOUT" else "Something went wrong on our side."
    return error.get("message", "failed")


def provider_stop_message(ctx: JobContext, outcome: WorkerOutcome) -> str:
    """The visible reason, in plain words. It carries the provider's own text and no key; for a free run neither."""
    if ctx.for_a_member:
        return not_now(False)  # whether a page is drawn by the end is known at the end
    error = outcome.error or {}
    code = error.get("code")
    detail = str(error.get("provider_message") or error.get("message") or "no detail").strip().rstrip(".")[:300]
    if code == "PROVIDER_LIMIT":
        return f"MiniMax refused the request: {detail}. Nothing more was sent. Resume when the limit resets or after you add credits."
    if code == "PROVIDER_AUTH":
        return f"MiniMax did not accept the key or the plan: {detail}. Nothing more was sent. Fix the key or the plan, then resume."
    return f"MiniMax was not available: {detail}. Nothing more was sent. Resume when the service is back."


def provider_stop_detail(outcome: WorkerOutcome, **where: Any) -> dict[str, Any]:
    error = outcome.error or {}
    return {
        "code": error.get("code"),
        "type": error.get("provider_type"),
        "http_status": error.get("http_status"),
        "message": error.get("provider_message") or error.get("message"),
        "at": utcnow().isoformat(),
        **where,
    }


def _refused(ctx: JobContext, outcome: WorkerOutcome, *, last: bool, **where: Any) -> Optional[ProviderStop]:
    """The stop that this answer makes of the run. None: it makes none, and the try counts. ``last``: no try is left."""
    if ctx.own is not None:
        code = (outcome.error or {}).get("code")
        return ctx.own.stop(code, **where) if outcome.state == "FAILED" and code in OWN_KEY_STOPS else None
    code = provider_code(outcome)
    if code in PROVIDER_STOP_NOW or (code == "PROVIDER_UNAVAILABLE" and last):
        return ProviderStop(code, provider_stop_message(ctx, outcome), provider_stop_detail(outcome, **where))
    return None


async def _the_end_of(ctx: JobContext, stop: ProviderStop) -> ProviderStop:
    """The stop as the run ends with it: with what a member reads now that all calls are back.

    Raises ``JobCancelled`` when the person of an own key has stopped the run, or is gone: that closes the tab or the
    relay too, and then the calls end as if somebody had only gone away."""
    if ctx.own is not None:
        await _look(ctx)
        return ctx.own.stop(stop.code, stop.detail["stage"], stop.detail["page"], drawn=await any_page_drawn(ctx.job.edition_id))
    if ctx.free is not None and stop.code in PROVIDER_CODES:
        return ProviderStop(stop.code, not_now(await any_page_drawn(ctx.job.edition_id)), stop.detail)
    return stop


def used_up(receipts: list[dict[str, Any]]) -> int:
    """How many earlier calls make a new run id necessary: those that were refused, and those that worked. The worker
    keeps a run that worked for a while and answers with it when its id comes again: a page that is drawn again would get
    the picture it had, and an answer that we turned down would come back. An answer that never reached us has no
    receipt: that one is taken gladly."""
    return sum(1 for r in receipts if r.get("state") == "SUCCEEDED" or (r.get("error") or {}).get("code") in _NEW_ID_AFTER)


def _run_id(ctx: JobContext, edition: Edition, what: str, before: int) -> str:
    """The name of a call at the worker (``used_up``). Those on a person's own key have names of their own: an answer that
    the worker keeps from the site's key is not one from theirs, nor the other way round."""
    pair = f"{ctx.own.pair.id}-" if ctx.own is not None else ""
    return f"{edition.id}-{pair}{what}" + (f"-r{before}" if before else "")


def _hash(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def receipt_from(goal_type: str, run_id: str, outcome: WorkerOutcome) -> dict[str, Any]:
    trace = outcome.trace or {}
    return {
        "goal_type": goal_type,
        "run_id": run_id,
        "state": outcome.state,
        "provider": trace.get("provider"),
        "model": trace.get("model"),
        "thinking": trace.get("thinking"),
        "thinking_sent": trace.get("thinking_sent"),
        "cost_basis": trace.get("cost_basis"),
        "skill": trace.get("skill"),
        "tokens": trace.get("tokens"),
        "cost_usd": trace.get("cost_usd"),
        "latency_ms": trace.get("latency_ms"),
        "turns": trace.get("turns"),
        "submits": trace.get("submits"),
        "tool_calls": trace.get("tool_calls"),
        "text_fallback_used": trace.get("text_fallback_used"),
        "stop_reason": trace.get("stop_reason"),
        "provider_error": trace.get("provider_error"),
        "truncated_turns": trace.get("truncated_turns"),
        "nudges": trace.get("nudges"),
        "last_output_excerpt": trace.get("last_output_excerpt") if outcome.state != "SUCCEEDED" else None,
        "error": outcome.error,
        "at": utcnow().isoformat(),
    }


async def _count_call(ctx: JobContext, edition: Edition, goal_type: str, run_id: str, outcome: WorkerOutcome) -> dict[str, Any]:
    """The receipt of a call, with the lane it was made in, after its cost is counted where it belongs."""
    receipt = receipt_from(goal_type, run_id, outcome) | {"lane": ctx.job.lane}
    if ctx.free is not None:
        await ctx.free.after_call(receipt)
    await _add_totals(str(edition.id), receipt)
    return receipt


async def _add_totals(edition_id: str, receipt: dict[str, Any]) -> None:
    tokens = receipt.get("tokens") or {}
    inc = {
        "totals.calls": 1,
        "totals.failed_calls": 0 if receipt.get("state") == "SUCCEEDED" else 1,
        "totals.input_tokens": int(tokens.get("input") or 0),
        "totals.output_tokens": int(tokens.get("output") or 0),
        "totals.cache_read_tokens": int(tokens.get("cache_read") or 0),
        "totals.cache_write_tokens": int(tokens.get("cache_write") or 0),
        "totals.cost_usd": float(receipt.get("cost_usd") or 0.0),
        "totals.model_ms": int(receipt.get("latency_ms") or 0),
    }
    if receipt.get("lane") == "own_key":
        inc |= {"own_key_calls": int(receipt.get("turns") or 0), "own_key_cost_usd": inc["totals.cost_usd"]}
    await Edition.get_motor_collection().update_one({"_id": _oid(edition_id)}, {"$inc": inc, "$set": {"updated_at": utcnow()}})


def _oid(value: str):
    from bson import ObjectId

    return ObjectId(value)


async def _require_edition(edition_id: str) -> None:
    """Stop quietly when the edition was deleted: a write after this point would bring a deleted row back."""
    if not await Edition.get_motor_collection().count_documents({"_id": _oid(edition_id)}, limit=1):
        raise BookGone()


async def _save_page(page: EditionPage) -> None:
    """Write the page row as it is now. Never inserts: ``save()`` is an upsert and would bring back a page that was
    deleted with its book while this job was drawing it. A page that is gone ends the job quietly."""
    result = await EditionPage.get_motor_collection().update_one(
        {"_id": page.id}, {"$set": page.model_dump(exclude={"id", "revision_id"})}
    )
    if result.matched_count == 0:
        raise BookGone()


async def _store_page_once(page: EditionPage) -> bool:
    """``_save_page`` for a member's run. False when the page is accepted already: a runner that lost the job can get its
    answer after the next one drew the page. Then nothing is written: the page was counted, and the one that stores an
    accepted page of a free run counts it, so it counts once."""
    pages = EditionPage.get_motor_collection()
    not_yet = {"_id": page.id, "status": {"$ne": "accepted"}}
    if (await pages.update_one(not_yet, {"$set": page.model_dump(exclude={"id", "revision_id"})})).matched_count:
        return True
    if not await pages.count_documents({"_id": page.id}, limit=1):
        raise BookGone()
    return False


# How long a cancelled call may take to come back with its trace.
CANCEL_TRACE_WAIT_SECONDS = 20


# What a database that is away raises. Any other error is a fault of ours: it ends the run, it is not waited out.
_DATABASE_AWAY = (PyMongoError, OSError)


class _NoMoreCalls(Exception):
    """While a call waited, the run was told to send nothing more."""

    sent = False


async def _look(ctx: JobContext) -> bool:
    """Before each call, and between two asks for a place: the heartbeat can be many seconds away, so read the job row
    for Stop and for the lease; a row that is gone (its account was deleted) is a Stop too. False when the database did
    not answer: then nothing is known, and nothing may be sent before the next look. A database that stays away ends the
    wait all the same: the heartbeat loses the lease."""
    try:
        row = await GenerationJob.get_motor_collection().find_one({"_id": ctx.job.id}, {"cancel_requested": 1})
        if await taken_by_another(ctx.job.id):
            ctx.lost = True
    except _DATABASE_AWAY as error:
        logger.warning("job %s could not look for Stop: %s", ctx.job.id, type(error).__name__)
        ctx.check_cancel()
        return False
    if row is None or ctx.lost or row.get("cancel_requested"):
        ctx.cancelled.set()
    ctx.check_cancel()
    return True


async def _may_send(ctx: JobContext, stage: str, page: Optional[int]) -> None:
    """Return when it is known that a call may go out now; raise when it may not. While the database does not answer,
    nothing is known: ask again, a moment later."""
    while True:
        try:
            if await _look(ctx):
                if ctx.free is not None:
                    await ctx.free.before_call(stage, page)
                if ctx.own is not None:
                    await ctx.own.before_call(stage, page)
                ctx.check_cancel()
                return
        except _DATABASE_AWAY as error:
            logger.warning("job %s could not read its budget: %s", ctx.job.id, type(error).__name__)
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(ctx.cancelled.wait(), timeout=BUSY_LOOK_SECONDS)


def _way_to_the_key(ctx: JobContext) -> dict[str, dict[str, str]]:
    """What ``run_goal`` is told beside the goal: nothing for a call on the site's key, a fresh ticket for one on a
    person's own. A job of that lane that cannot have one ends here."""
    if ctx.job.lane != "own_key":
        return {}
    if ctx.own is None:
        raise RuntimeError("a run on a person's own key was not set up")
    return {"relay": ctx.own.relay()}


async def _wait_for_a_place(ctx: JobContext) -> None:
    loop = asyncio.get_running_loop()
    until = loop.time() + BUSY_RETRY_SECONDS * random.uniform(0.8, 1.2)
    while True:
        seen = await _look(ctx)
        left = until - loop.time()
        if left <= 0 and seen:
            return
        try:
            await asyncio.wait_for(ctx.cancelled.wait(), timeout=min(left, BUSY_LOOK_SECONDS) if left > 0 else BUSY_LOOK_SECONDS)
        except asyncio.TimeoutError:
            pass


async def _say_it_waits(ctx: JobContext, stage: str, run_id: str) -> None:
    if not ctx.said_waiting:  # once for the job, however many of its calls wait and how long
        ctx.said_waiting = True
        logger.info("the worker is full; %s waits", run_id)
        await ctx.event(stage, WAITING_FOR_A_PLACE)


@contextlib.asynccontextmanager
async def _a_place(ctx: JobContext, stage: str, page: Optional[int], run_id: str, halted: Callable[[], bool]) -> AsyncIterator[None]:
    """For a call on a person's own key: its place at the worker, from before it goes out until it is over. The wait has no
    limit, as the calls before it have theirs, and it looks for all that a call looks for before it is sent."""
    if ctx.own is None:
        yield
        return
    line, who = places(), ctx.own.user_id
    turn = line.ask(who)
    try:
        while not turn.done():
            await _may_send(ctx, stage, page)
            if halted():
                raise _NoMoreCalls()
            await _say_it_waits(ctx, stage, run_id)
            await asyncio.wait({turn}, timeout=BUSY_LOOK_SECONDS)
        yield
    finally:
        line.give_back(who, turn)


async def _call(
    ctx: JobContext,
    goal_type: str,
    run_id: str,
    payload: dict[str, Any],
    *,
    model: str,
    thinking: str,
    vision: bool = False,
    halted: Callable[[], bool] = lambda: False,
) -> WorkerOutcome:
    """Call the worker. A full worker is waited for and uses no retry; a worker that is unavailable is retried. This is
    the only place that sends a paid call. Before each try it looks for Stop, and a free run for its pages and the day's
    budget; a free run is also told of each try that got no answer. A run on a person's own key gets its answers checked.

    A ``JobCancelled``, ``WorkerUnavailable``, ``ProviderStop`` or ``_NoMoreCalls`` that leaves here says in ``sent``
    whether a try may have reached the model, and so may have been paid for."""
    loop = asyncio.get_running_loop()
    delays = list(WORKER_RETRY_DELAYS)
    stage, page = _STAGES[goal_type], payload.get("page_number")
    sent = False

    async def lost() -> None:
        """The try went out and no answer came: it may have been paid for."""
        nonlocal sent
        sent = True
        if ctx.free is not None:
            await ctx.event(stage, await ctx.free.no_answer(page))

    def answer(call: asyncio.Task[WorkerOutcome]) -> WorkerOutcome:
        return call.result() if ctx.own is None else ctx.own.checked(goal_type, call.result())

    try:
        async with _a_place(ctx, stage, page, run_id, halted):
            while True:
                await _may_send(ctx, stage, page)
                if halted():
                    raise _NoMoreCalls()
                key = _way_to_the_key(ctx)
                call = asyncio.create_task(run_goal(goal_type, run_id, payload, model=model, thinking=thinking, vision=vision, **key))
                cancel_wait = asyncio.create_task(ctx.cancelled.wait())
                done, _ = await asyncio.wait({call, cancel_wait}, return_when=asyncio.FIRST_COMPLETED)
                if cancel_wait in done and call not in done:
                    await cancel_run(run_id)
                    # The worker answers a cancelled run with its trace (tokens already spent):
                    # return it so the caller records the receipt before stopping.
                    finished, _ = await asyncio.wait({call}, timeout=CANCEL_TRACE_WAIT_SECONDS)
                    if call in finished and call.exception() is None:
                        return answer(call)
                    call.cancel()
                    if not (call in finished and isinstance(call.exception(), WorkerNotSent)):
                        await lost()
                    raise JobCancelled()
                cancel_wait.cancel()
                if not isinstance(call.exception(), WorkerNotSent):
                    ctx.full_since = None  # it had a place
                try:
                    return answer(call)
                except NoRelayRuns as error:
                    logger.error("a run on a person's own key was not sent: %s", error)
                    raise ctx.own.stop("OWN_KEY_CLOSED", stage, page) from None
                except WorkerBusy:
                    ctx.full_since = loop.time() if ctx.full_since is None else ctx.full_since
                    if loop.time() - ctx.full_since >= BUSY_WAIT_LIMIT_SECONDS:
                        raise
                    await _say_it_waits(ctx, stage, run_id)
                    await _wait_for_a_place(ctx)
                except WorkerUnavailable as error:
                    if not isinstance(error, WorkerNotSent):
                        await lost()
                    if not delays:
                        raise
                    delay = delays.pop(0)
                    logger.warning("worker unavailable for %s (%s); retrying in %ss", run_id, error, delay)
                    await asyncio.sleep(delay)
                except Exception:  # an answer that cannot be read is none
                    await lost()
                    raise
    except (JobCancelled, _NoMoreCalls, ProviderStop) as stopped:
        stopped.sent = sent
        raise
    except WorkerUnavailable as error:
        unavailable = WorkerUnavailable(str(error))  # the job records it under one name
        unavailable.sent = sent
        raise unavailable from error


async def _give_back(ctx: JobContext, page: EditionPage, *, sent: bool, limit: int) -> None:
    """A try of a page that ended without an answer about it. One that was never sent counts nothing. One that may
    have been paid for counts, but never as the last: the next run still asks for the page. A page of a job that
    another runner has taken is that runner's now, and one that is no longer being drawn is left as it is."""
    if await taken_by_another(ctx.job.id):
        return
    page.attempts = max(0, min(page.attempts, limit - 1) if sent else page.attempts - 1)
    page.status = "pending"
    page.updated_at = utcnow()
    await EditionPage.get_motor_collection().update_one(
        {"_id": page.id, "status": "drawing"},
        {"$set": {"status": page.status, "attempts": page.attempts, "updated_at": page.updated_at}},
    )


def _book_payload(book: LibraryBook, source: BookSource, scope: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    """The book as the worker receives it. With a scope (D19, amended) only the scoped sections and
    units go in; the units keep their PDF page numbers, so source grounding is the same."""
    resolved = resolve_scope(source.sections, source.units, source.page_count, **scope_of(scope))
    return {
        # Never ``book.title``: it can come from the file name, which may name the person who added the book.
        "title": source.title.strip() or "Untitled",
        "author": source.author or book.author,
        "page_count": source.page_count,
        "sections": resolved.sections,
        "units": [
            {k: unit[k] for k in ("id", "section_id", "page_start", "page_end", "text")}
            for unit in resolved.units
        ],
    }


async def _set_edition(edition: Edition, **fields: Any) -> None:
    """Partial update: never overwrite counters other writers increment ($inc totals)."""
    fields["updated_at"] = utcnow()
    for key, value in fields.items():
        setattr(edition, key, value)
    payload = {key: (value.model_dump() if hasattr(value, "model_dump") else value) for key, value in fields.items()}
    await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": payload})


async def _mark_timing(edition_id: str, key: str) -> None:
    """Record when a milestone first happened (``timings.<key>``). The first value stays.

    A resumed job keeps the first value, so the timings describe the edition's first
    pass. The milestones are read from the database; they do not change any receipt.
    """
    await Edition.get_motor_collection().update_one(
        {"_id": _oid(edition_id), f"timings.{key}": {"$exists": False}}, {"$set": {f"timings.{key}": utcnow()}}
    )


async def _recompute_totals(edition_id: str) -> dict[str, Any]:
    """Exact totals from every stored receipt (artifacts, failed stage attempts, every page attempt)."""
    totals = {"calls": 0, "failed_calls": 0, "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0, "cost_usd": 0.0, "model_ms": 0}
    receipts = [a.receipt for a in await EditionArtifact.find(EditionArtifact.edition_id == edition_id).to_list()]
    edition = await Edition.get(_oid(edition_id))
    if edition is not None:
        receipts.extend(edition.stage_failures)
    for page in await EditionPage.find(EditionPage.edition_id == edition_id).to_list():
        receipts.extend(page.receipts)
    for receipt in receipts:
        tokens = receipt.get("tokens") or {}
        totals["calls"] += 1
        totals["failed_calls"] += 0 if receipt.get("state") == "SUCCEEDED" else 1
        totals["input_tokens"] += int(tokens.get("input") or 0)
        totals["output_tokens"] += int(tokens.get("output") or 0)
        totals["cache_read_tokens"] += int(tokens.get("cache_read") or 0)
        totals["cache_write_tokens"] += int(tokens.get("cache_write") or 0)
        totals["cost_usd"] += float(receipt.get("cost_usd") or 0.0)
        totals["model_ms"] += int(receipt.get("latency_ms") or 0)
    totals["cost_usd"] = round(totals["cost_usd"], 6)
    return totals


def _step_texts(kind: str, for_a_member: bool) -> tuple[str, str, str]:
    """A stage in the events of the job: used again, at work, and one try of it."""
    if for_a_member:
        step = _STEPS_FOR_A_MEMBER[kind]
        return f"{step}: done before", step, f"{step}: attempt"
    return f"Reusing the accepted {kind}", f"MiniMax is working on the {kind}", f"The {kind} attempt"


async def _artifact_stage(
    ctx: JobContext,
    edition: Edition,
    kind: str,
    goal_type: str,
    payload: dict[str, Any],
    *,
    model: str,
    thinking: str,
    retry_thinking: str,
    extract,
) -> EditionArtifact:
    done_before, at_work, one_try = _step_texts(kind, ctx.for_a_member)
    existing = await EditionArtifact.find_one(EditionArtifact.edition_id == str(edition.id), EditionArtifact.kind == kind)
    if existing is not None:
        await ctx.event(kind, done_before)
        return existing
    last_error = "unknown error"
    previous = await Edition.get(_oid(str(edition.id)))
    before = used_up([r for r in (previous.stage_failures if previous else []) if r.get("artifact") == kind])
    # A plan for fewer pages is another question: an earlier answer, for more pages than are left now, is not one to it.
    cut = f"-p{payload['pages']['max']}" if "pages" in payload else ""
    for attempt in range(1, 3):
        # a stage refused by the provider before is called again under a new run id (resume)
        run_id = _run_id(ctx, edition, f"{kind}-a{attempt}{cut}", before)
        await ctx.event(kind, f"{at_work} (attempt {attempt})")
        attempt_thinking = thinking if attempt == 1 else retry_thinking
        outcome = await _call(ctx, goal_type, run_id, payload, model=model, thinking=attempt_thinking)
        receipt = await _count_call(ctx, edition, goal_type, run_id, outcome)
        if not (outcome.state == "SUCCEEDED" and outcome.result):
            await Edition.get_motor_collection().update_one(
                {"_id": _oid(str(edition.id))}, {"$push": {"stage_failures": receipt | {"artifact": kind}}}
            )
        if outcome.state == "SUCCEEDED" and outcome.result:
            content = extract(outcome.result)
            artifact = EditionArtifact(
                edition_id=str(edition.id),
                kind=kind,  # type: ignore[arg-type]
                schema_id=str(content.get("schema", "")),
                content=content,
                content_hash=_hash(content),
                receipt=receipt,
            )
            await _require_edition(str(edition.id))
            await artifact.insert()
            return artifact
        if outcome.state == "CANCELLED":
            raise JobCancelled()
        last_error = failure_text(ctx, outcome.error)
        refused = _refused(ctx, outcome, last=attempt == 2, stage=kind)
        if refused is not None:  # no second attempt against a dead quota or a bad key
            await ctx.event(kind, str(refused))
            raise await _the_end_of(ctx, refused)
        await ctx.event(kind, f"{one_try} {attempt} failed: {last_error[:300]}")
    code = (outcome.error or {}).get("code")
    if ctx.own is not None and code in _ABOUT_THE_WORK:  # the person has paid for both, and it was no fault of ours
        raise await _the_end_of(ctx, ctx.own.stop(UNUSABLE, kind))
    failed = RuntimeError(f"{kind} failed after 2 attempts: {code if ctx.for_a_member else last_error}")
    if ctx.own is not None and code == REFUSED:
        failed.told = f"{NOT_TAKEN} Try again later."  # and not that it was our fault
    raise failed


async def _record_policy(edition: Edition, settings: Any) -> dict[str, Any]:
    """Make sure the edition records model, thinking and retry thinking for every goal (D13).

    An edition made before the per-goal retry settings has only the old keys. Missing keys are
    filled from the legacy ``retry_thinking``: before the per-goal settings one retry level served
    every goal. Keys already recorded are never changed, so a resumed edition keeps the policy it
    started with.
    """
    policy = dict(edition.policy)
    legacy = policy.get("retry_thinking")
    defaults = settings.policy_fields()
    if legacy and legacy != settings.retry_thinking:  # an older edition: keep the level it recorded
        defaults["plan_retry_thinking"] = legacy
        defaults["page_retry_thinking"] = legacy
        defaults["understanding_retry_thinking"] = legacy
    changed = {key: value for key, value in defaults.items() if key not in policy or policy[key] is None}
    if changed:
        policy.update(changed)
        await Edition.get_motor_collection().update_one(
            {"_id": _oid(str(edition.id))}, {"$set": {f"policy.{key}": value for key, value in changed.items()}}
        )
        edition.policy = policy
    return policy


async def run_generate_job(ctx: JobContext) -> tuple[str, str]:
    settings = get_settings()
    job = ctx.job
    edition = await Edition.get(job.edition_id)
    book = await LibraryBook.get(job.book_id)
    if edition is None or book is None:
        raise BookGone()
    source = await BookSource.find_one(BookSource.book_id == job.book_id)
    if source is None:
        raise RuntimeError("the parsed source is missing")
    policy = await _record_policy(edition, settings)
    await _mark_timing(str(edition.id), "generate_started_at")

    # 1. Book understanding (whole text, one MiniMax session).
    await _set_edition(edition, status="understanding", error=None)
    book_payload = _book_payload(book, source, edition.scope)
    ctx.free = await FreeRun.of(job, words_of(source, edition.scope), edition.continues_edition_id)
    ctx.own = await OwnKeyRun.of(job, edition, book_payload["units"], len(book_payload["sections"]))
    if ctx.own is not None:  # one model draws all three stages, whatever the edition began with
        policy = policy | ctx.own.pair.policy
    elif policy.get("pair"):  # it began on an own key, and nothing came of that: the site's key draws with its own models
        policy = policy | {name: value for name, value in settings.policy_fields().items() if name.endswith("_model")}
    understanding_input: dict[str, Any] = {"book": book_payload}
    if edition.continues_edition_id:
        # Continue with the next section (D38): the understanding that the earlier part produced goes in as
        # a prior. The worker keeps its cast, locations and looks. It is data from an earlier model output.
        prior = await BookUnderstanding.find_one(BookUnderstanding.edition_id == edition.continues_edition_id)
        if prior is None:
            raise RuntimeError("the earlier part has no stored understanding to continue from")
        understanding_input["prior"] = {"version": prior.version, "edition_id": prior.edition_id, "understanding": prior.understanding}
    understanding_artifact = await _artifact_stage(
        ctx,
        edition,
        "understanding",
        "BOOK_UNDERSTANDING",
        understanding_input,
        model=policy["understanding_model"],
        thinking=policy["understanding_thinking"],
        retry_thinking=policy["understanding_retry_thinking"],
        extract=lambda result: result["understanding"],
    )
    understanding = understanding_artifact.content
    await _require_edition(str(edition.id))
    # D38: keep each accepted understanding with the book, by version (one row per edition).
    stored = await store_understanding(edition, understanding, prior_version=edition.understanding_version)
    await _set_edition(edition, understanding_id=str(understanding_artifact.id), understanding_version_produced=stored.version)

    # 2. Adaptation plan.
    await _set_edition(edition, status="planning")
    plan_input: dict[str, Any] = {"book": book_payload, "understanding": understanding}
    if ctx.free is not None:
        plan_input["pages"] = await ctx.free.plan_pages(understanding, len(book_payload["sections"]))
    if ctx.own is not None and (pages := ctx.own.plan_pages(understanding)):
        plan_input["pages"] = pages
    plan_artifact = await _artifact_stage(
        ctx,
        edition,
        "plan",
        "ADAPTATION_PLAN",
        plan_input,
        model=policy["plan_model"],
        thinking=policy["plan_thinking"],
        retry_thinking=policy["plan_retry_thinking"],
        extract=lambda result: {**result["plan"], "page_budget": result.get("page_budget")},
    )
    plan = plan_artifact.content
    planned_pages: list[dict[str, Any]] = plan["pages"]
    await _set_edition(edition, plan_id=str(plan_artifact.id), page_total=len(planned_pages), pages_failed=0)

    # 3. Page rows (unique per edition + page number).
    await _require_edition(str(edition.id))  # the upserts below would make rows for a deleted edition
    collection = EditionPage.get_motor_collection()
    for planned in planned_pages:
        await collection.update_one(
            {"edition_id": str(edition.id), "page_number": planned["page_number"]},
            {
                "$setOnInsert": {
                    "edition_id": str(edition.id),
                    "page_number": planned["page_number"],
                    "section_id": planned["section_id"],
                    "beat": planned.get("beat", ""),
                    "claims": planned.get("claims", []),
                    "units": planned.get("units", []),
                    "status": "pending",
                    "attempts": 0,
                    "receipts": [],
                    "panels": [],
                    "texts": [],
                    "warnings": [],
                    "created_at": utcnow(),
                    "updated_at": utcnow(),
                }
            },
            upsert=True,
        )
    # Plan review (D24): the understanding and the plan are stored and the page rows exist. Stop here
    # and wait for approval. No page call is made and nothing more is spent. The job ends
    # "succeeded"; the edition status is what says it waits.
    if policy.get("review_plan") and not policy.get("plan_approved"):
        if not await settle_run(job):
            raise JobCancelled()
        await _set_edition(edition, status="awaiting_plan_review")
        await ctx.event("plan", f"Plan ready to review: {len(planned_pages)} pages")
        return "succeeded", f"Plan ready to review: {len(planned_pages)} pages"
    await _set_edition(edition, status="drawing")
    await _mark_timing(str(edition.id), "drawing_started_at")

    # A pending page with all its tries counted had no word about its last one: an error of ours ended that run. It is
    # asked for once more. Not one that is "drawing": its runner died, perhaps of this very page.
    at_the_limit = {"edition_id": str(edition.id), "status": "pending", "attempts": {"$gte": settings.page_attempts}}
    await collection.update_many(at_the_limit, {"$set": {"attempts": settings.page_attempts - 1}})
    # Pages left "drawing" by a dead runner go back to pending.
    await collection.update_many({"edition_id": str(edition.id), "status": "drawing"}, {"$set": {"status": "pending"}})
    # A resumed edition retries failed pages with a fresh attempt budget.
    await collection.update_many({"edition_id": str(edition.id), "status": "failed"}, {"$set": {"status": "pending", "attempts": 0}})

    units_by_id = {unit["id"]: unit for unit in book_payload["units"]}
    at_once = max(1, settings.page_concurrency)
    semaphore = asyncio.Semaphore(at_once if ctx.own is None else min(at_once, PAGES_AT_ONCE))
    progress = {"done": await EditionPage.find(EditionPage.edition_id == str(edition.id), EditionPage.status == "accepted").count()}
    await ctx.event("drawing", f"{progress['done']} of {len(planned_pages)} pages ready", done=progress["done"], total=len(planned_pages))

    # Circuit breaker (D11): the first provider refusal that must stop the job lands here. After that no
    # page starts a new call. Accepted pages stay accepted; pages never tried stay pending. The same when a call gave
    # up on the worker (it stayed full, or away): the run ends with that error, and no page after it waits as long again.
    breaker: dict[str, Any] = {"stop": None, "gave_up": False}

    def halted() -> bool:
        return breaker["stop"] is not None or breaker["gave_up"]

    # A free run draws no more pages than its person has left. The pages come to the tickets one by one, in page order.
    tickets = Tickets(await ctx.free.left()) if ctx.free is not None else None
    turn = asyncio.Lock()

    async def take_ticket(number: int) -> Optional[Ticket]:
        async with turn:
            this = {"edition_id": str(edition.id), "page_number": number, "status": {"$ne": "accepted"}}
            if not await collection.count_documents(this, limit=1):
                return None
            ticket = await tickets.take()
            if ticket is None and breaker["stop"] is None:
                ctx.check_cancel()
                breaker["stop"] = ctx.free.stop("FREE_PAGES_OUT", "drawing", number)
            return ticket

    async def draw(planned: dict[str, Any]) -> None:
        async with semaphore:
            ctx.check_cancel()
            if halted():
                return
            if tickets is None:
                await draw_page(planned)
                return
            ticket = await take_ticket(planned["page_number"])
            if ticket is None:
                return
            try:
                await draw_page(planned, ticket)
            finally:
                await tickets.give_back(ticket)

    async def draw_page(planned: dict[str, Any], ticket: Optional[Ticket] = None) -> None:
        number = planned["page_number"]
        page = await EditionPage.find_one(EditionPage.edition_id == str(edition.id), EditionPage.page_number == number)
        if page is None or page.status == "accepted":
            return
        previous = await EditionPage.find_one(EditionPage.edition_id == str(edition.id), EditionPage.page_number == number - 1)
        previous_info: Optional[dict[str, Any]] = None
        if previous is not None and previous.status == "accepted" and previous.spec:
            last = (previous.spec.get("panels") or [{}])[-1]
            previous_info = {"template": (previous.spec.get("layout") or {}).get("template"), "last_panel": last.get("beat")}
        payload = {
            "book": {"title": book_payload["title"], "author": book_payload["author"]},
            "understanding": understanding,
            "plan": {"pages": planned_pages, "omitted": plan.get("omitted", [])},
            "page_number": number,
            "units": [units_by_id[u] for u in planned.get("units", []) if u in units_by_id],
            "previous": previous_info,
        }

        async def store() -> bool:
            """False when the page is drawn already, by a runner that has the job now. The owner's is written as it is."""
            if ctx.for_a_member:
                return await _store_page_once(page)
            await _save_page(page)
            return True

        while page.attempts < settings.page_attempts:
            ctx.check_cancel()
            if halted():
                # Another page met a provider refusal. Send nothing more; this page can be drawn on resume.
                if page.status == "drawing":
                    page.status = "pending"
                    page.updated_at = utcnow()
                    await store()
                return
            page.attempts += 1
            page.status = "drawing"
            page.updated_at = utcnow()
            if not await store():
                return
            # A page that was refused or drawn before is called under a new run id (resume, redraw).
            before = used_up(page.receipts)
            run_id = _run_id(ctx, edition, f"page{number}-a{page.attempts}", before)
            try:
                outcome = await _call(
                    ctx,
                    "MANGA_PAGE",
                    run_id,
                    payload,
                    model=policy["page_model"],
                    thinking=policy["page_thinking"] if page.attempts == 1 else policy["page_retry_thinking"],
                    vision=bool(policy.get("page_vision")),
                    halted=halted,
                )
            except (_NoMoreCalls, ProviderStop) as stopped:
                if isinstance(stopped, ProviderStop) and breaker["stop"] is None:
                    breaker["stop"] = stopped  # the day's budget is used up: this page can be drawn on resume
                await _give_back(ctx, page, sent=stopped.sent, limit=settings.page_attempts)
                return
            except (JobCancelled, WorkerUnavailable) as stopped:
                breaker["gave_up"] = breaker["gave_up"] or isinstance(stopped, WorkerUnavailable)
                await _give_back(ctx, page, sent=getattr(stopped, "sent", False), limit=settings.page_attempts)
                raise
            refused = _refused(ctx, outcome, last=page.attempts >= settings.page_attempts, stage="drawing", page=number)
            first_refusal = refused is not None and breaker["stop"] is None
            if first_refusal:  # before anything is awaited: another page may have the place of this call already
                breaker["stop"] = refused
            page.receipts.append(await _count_call(ctx, edition, "MANGA_PAGE", run_id, outcome))
            if outcome.state == "SUCCEEDED" and outcome.result:
                render = outcome.result["render"]
                page.status = "accepted"
                page.spec = outcome.result["spec"]
                page.svg = render["svg"]
                page.svg_hash = render["svg_hash"]
                page.renderer_version = render["renderer_version"]
                page.panels = render["panels"]
                page.texts = render["texts"]
                page.warnings = [issue for issue in render.get("issues", []) if issue.get("severity") == "warning"]
                page.error = None
                page.updated_at = utcnow()
                if ticket is not None:
                    ticket.used = True  # whatever goes wrong from here on: the page may be stored
                if await store() and ctx.free is not None:
                    await ctx.free.page_accepted()
                progress["done"] += 1
                # The moment a page first becomes readable in the reader (the stored page is final).
                await _mark_timing(str(edition.id), "first_page_at")
                if number == 1:
                    await _mark_timing(str(edition.id), "page_1_at")
                    try:
                        await enter_feed(edition.book_id, str(edition.id), page.updated_at)
                    except Exception as error:  # noqa: BLE001 — the page is paid for; the runner sees to it at the end
                        logger.warning("edition %s is not in the feed yet: %s", edition.id, type(error).__name__)
                await Edition.get_motor_collection().update_one(
                    {"_id": edition.id}, {"$set": {"pages_accepted": progress["done"], "updated_at": utcnow()}}
                )
                await ctx.event("drawing", f"Page {number} is ready ({progress['done']} of {len(planned_pages)})", done=progress["done"])
                return
            if outcome.state == "CANCELLED":
                page.status = "pending"
                page.attempts = max(0, min(page.attempts, settings.page_attempts - 1))  # no answer about the page
                await store()
                raise JobCancelled()
            if refused is not None:
                # The provider refused, not the model: this is no model failure. The receipt is kept (D12),
                # the page goes back to pending with its attempt given back, and the job stops.
                page.status = "pending"
                page.attempts = max(0, page.attempts - 1)
                page.error = None
                page.updated_at = utcnow()
                await store()
                if first_refusal:
                    await ctx.event("drawing", f"Page {number}: {refused}")
                return
            page.error = outcome.error or {"message": "failed"}
            if ctx.for_a_member:
                page.error = {"code": page.error.get("code"), "message": failure_text(ctx, page.error)}
            page.updated_at = utcnow()
            if not await store():
                return
            await ctx.event("drawing", f"Page {number} attempt {page.attempts} failed: {str(page.error.get('message'))[:200]}")
        page.status = "failed"
        page.updated_at = utcnow()
        if not await store():
            return
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$inc": {"pages_failed": 1}})

    results = await asyncio.gather(*(draw(p) for p in sorted(planned_pages, key=lambda p: p["page_number"])), return_exceptions=True)
    for result in results:
        if isinstance(result, JobCancelled):
            raise result
        if isinstance(result, BaseException):
            raise result
    if breaker["stop"] is not None:
        raise await _the_end_of(ctx, breaker["stop"])

    # 4. Coverage + final status.
    if not await settle_run(job):
        raise JobCancelled()
    if ctx.for_a_member:
        await _bring_back_pages(str(edition.id))
    return await finalize(edition, understanding, plan, [str(section["id"]) for section in book_payload["sections"]])


async def finalize(
    edition: Edition, understanding: dict[str, Any], plan: dict[str, Any], book_sections: list[str] | None = None
) -> tuple[str, str]:
    pages = await EditionPage.find(EditionPage.edition_id == str(edition.id)).sort("+page_number").to_list()
    accepted = [p for p in pages if p.status == "accepted"]
    failed = [p for p in pages if p.status != "accepted"]
    conveyed = {claim for p in accepted for claim in ((p.spec or {}).get("claims") or [])}
    planned_claims = {claim: p.page_number for p in pages for claim in p.claims}
    omitted = {entry["claim"]: entry.get("reason", "") for entry in plan.get("omitted", [])}
    claims = understanding.get("claims", [])
    report = {
        "claims_total": len(claims),
        "conveyed": sorted(conveyed),
        "lost_to_failed_pages": sorted(c for c, n in planned_claims.items() if c not in conveyed),
        "omitted_by_plan": [{"claim": c, "reason": r} for c, r in omitted.items()],
        "not_planned": sorted(
            c["id"] for c in claims if c["id"] not in planned_claims and c["id"] not in omitted
        ),
        "required_not_planned": sorted(
            c["id"]
            for c in claims
            if c.get("importance") in ("core", "supporting") and c["id"] not in planned_claims and c["id"] not in omitted
        ),
        "core_not_conveyed": sorted(
            c["id"] for c in claims if c.get("importance") == "core" and c["id"] not in conveyed and c["id"] not in omitted
        ),
        # A part of the book with no claims was adapted with nothing to convey
        # (acceptance run 6: the understanding had no claims for its last tale).
        "sections_without_claims": [
            section for section in (book_sections or []) if not any(c.get("section_id") == section for c in claims)
        ],
    }
    status = (
        "complete"
        if not failed
        and not report["core_not_conveyed"]
        and not report["required_not_planned"]
        and not report["sections_without_claims"]
        else "completed_with_failures"
    )
    await _set_edition(
        edition,
        status=status,
        totals=Totals(**await _recompute_totals(str(edition.id))),
        pages_accepted=len(accepted),
        pages_failed=len(failed),
        coverage=report,
        finished_at=utcnow(),
    )
    message = f"{len(accepted)} of {len(pages)} pages accepted"
    if failed:
        message += f"; {len(failed)} failed: pages {', '.join(str(p.page_number) for p in failed)}"
    return ("succeeded" if status == "complete" else "completed_with_failures"), message


async def ended_before(job: GenerationJob) -> Optional[tuple[str, str, Optional[str]]]:
    """The end of a job that was claimed after its edition had ended: the runner that ended the edition died before it
    ended the job. None when there is work to do.

    Nothing is written to the edition: it is over, and beside a new run of its book it could not even be opened. (Only
    a drawn page that a member's run left out is shown again, with the numbers and the end that follow from it.) One that
    names another job is that job's now, with its hold."""
    edition = None
    if job.edition_id and ObjectId.is_valid(job.edition_id):
        edition = await Edition.get_motor_collection().find_one({"_id": ObjectId(job.edition_id)})
    if edition is None:
        return None  # its book was deleted: the run finds that out and ends as it always did
    if edition.get("job_id") not in (None, str(job.id)):
        return "cancelled", "A later run has this manga.", None
    status = edition["status"]
    if status in ACTIVE_EDITION_STATUSES:
        return None
    await settle_run(job)
    if job.lane in MEMBER_LANES and await _bring_back_pages(job.edition_id):
        if not await _finish_if_drawn(job.edition_id):
            await Edition.get_motor_collection().update_one({"_id": edition["_id"]}, {"$set": await _page_counts(job.edition_id)})
        edition = await Edition.get_motor_collection().find_one({"_id": edition["_id"]}) or edition
        status = edition["status"]
    if status in ("failed", "cancelled"):
        return status, status.capitalize(), edition.get("error")
    if status == "awaiting_plan_review":
        return "succeeded", f"Plan ready to review: {edition['page_total']} pages", None
    end = "succeeded" if status == "complete" else "completed_with_failures"
    return end, f"{edition['pages_accepted']} of {edition['page_total']} pages accepted", None


async def _bring_back_pages(edition_id: str) -> int:
    """At the end of a member's run, before the status of its edition: a page that was to be drawn again, and was not, is
    shown again as it was. Only a page that was accepted once has a picture, and in a free run it was counted then, so
    nothing is counted here. The owner's pages stay as they are."""
    left_out = {"edition_id": edition_id, "status": {"$ne": "accepted"}, "svg": {"$nin": [None, ""]}}
    back = {"$set": {"status": "accepted", "error": None, "updated_at": utcnow()}}
    return (await EditionPage.get_motor_collection().update_many(left_out, back)).modified_count


async def any_page_drawn(edition_id: str) -> bool:
    """Also one that is to be drawn again: it comes back when the run ends before that."""
    drawn = {"edition_id": edition_id, "svg": {"$nin": [None, ""]}}
    return await EditionPage.get_motor_collection().count_documents(drawn, limit=1) > 0


async def _page_counts(edition_id: str) -> dict[str, int]:
    pages = EditionPage.get_motor_collection()
    of = {name: await pages.count_documents({"edition_id": edition_id, "status": name}) for name in ("accepted", "failed")}
    return {"pages_accepted": of["accepted"], "pages_failed": of["failed"]}


async def _finish_if_drawn(edition_id: str) -> bool:
    """A manga whose pages are all drawn has ended, however the last run of it did: that one was to draw a page again.
    What stopped it is told by the job. False when a page is missing: then the run writes its own end."""
    edition = await Edition.get(_oid(edition_id))
    if edition is None or not edition.page_total or (await _page_counts(edition_id))["pages_accepted"] < edition.page_total:
        return False
    found = {a.kind: a.content for a in await EditionArtifact.find(EditionArtifact.edition_id == edition_id).to_list()}
    source = await BookSource.find_one(BookSource.book_id == edition.book_id)
    if source is None or "understanding" not in found or "plan" not in found:
        return False
    parts = resolve_scope(source.sections, source.units, source.page_count, **scope_of(edition.scope))
    try:
        await finalize(edition, found["understanding"], found["plan"], [str(section["id"]) for section in parts.sections])
    except Exception as error:  # noqa: BLE001 — perhaps the very error that ended the run: it must still get its end
        logger.warning("edition %s has all its pages and could not be finished: %s", edition_id, type(error).__name__)
        return False
    return True


async def put_back_drawing_pages(edition_id: str) -> Optional[dict[str, int]]:
    """Pages of a run that ended go back to pending, so that a resume draws them. For every end of a run, before the
    status of its edition. The answer is what to write with that status: the page numbers of a member's run.

    In a member's run a drawn page that was to be drawn again comes back as it was. When no page is missing then, the
    edition gets its end here, and the answer is None: no other status may be written."""
    await EditionPage.get_motor_collection().update_many(
        {"edition_id": edition_id, "status": "drawing"}, {"$set": {"status": "pending"}}
    )
    if not await Edition.get_motor_collection().count_documents({"_id": _oid(edition_id), "lane": {"$in": list(MEMBER_LANES)}}, limit=1):
        return {}
    await _bring_back_pages(edition_id)
    return None if await _finish_if_drawn(edition_id) else await _page_counts(edition_id)


async def mark_cancelled(job: GenerationJob) -> None:
    if not await settle_run(job):
        return
    edition = await Edition.get(job.edition_id) if job.edition_id else None
    if edition is not None and (numbers := await put_back_drawing_pages(str(edition.id))) is not None:
        await _set_edition(edition, status="cancelled", **numbers)


async def mark_failed(job: GenerationJob, message: str, provider_stop: dict[str, Any] | None = None) -> None:
    if not await settle_run(job):
        return
    edition = await Edition.get(job.edition_id) if job.edition_id else None
    if edition is not None and (numbers := await put_back_drawing_pages(str(edition.id))) is not None:
        if provider_stop is None:
            await _set_edition(edition, status="failed", error=message, **numbers)
            return
        # The provider refused: show it as itself, with exact counters. Pages never tried stay pending.
        pages = await EditionPage.find(EditionPage.edition_id == str(edition.id)).to_list()
        await _set_edition(
            edition,
            status="failed",
            error=message,
            provider_stop=provider_stop,
            totals=Totals(**await _recompute_totals(str(edition.id))),
            pages_accepted=sum(1 for p in pages if p.status == "accepted"),
            pages_failed=sum(1 for p in pages if p.status == "failed"),
            finished_at=utcnow(),
        )
