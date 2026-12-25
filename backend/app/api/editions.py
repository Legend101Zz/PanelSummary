"""Editions: Generate, progress, pages, cancel, resume, receipts."""

from __future__ import annotations

import re
from typing import Annotated, Awaitable, Callable, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, FailFast, StringConstraints

from app import access, free_pages, starts
from app.access import current_user
from app.continuation import ContinuationError, NewerPartError, check_continue, parts_view
from app.documents import (
    ACTIVE_EDITION_STATUSES,
    MEMBER_LANES,
    BookSource,
    Edition,
    EditionArtifact,
    EditionPage,
    GenerationJob,
    Lane,
    LibraryBook,
    Totals,
    User,
    as_utc,
    utcnow,
)
from app.free_pages import Refusal
from app.jobs.generate import PROVIDER_CODES
from app.jobs.own_key_run import from_a_browser
from app.lanes import queue_ahead
from app.links import link_of
from app.pairs import PAIRS
from app.preflight import check_limits, draw_cost_range, high_cost
from app.scope import ScopeError, resolve_scope
from app.settings import get_settings
from app.stand_ins import stand_ins
from app import worker_client
from app.writes import RowGone, write_fields

router = APIRouter()


ACTIVE = ACTIVE_EDITION_STATUSES
# The plan is ready and the job has ended. The runner is idle, so this is not an ACTIVE status,
# but no second edition may start for the book while one waits (D24).
WAITING = ("awaiting_plan_review",)
_STARTED_MEANWHILE = "It was started at the same moment. Press Stop again if you still want to stop it."
_NOT_WAITING = "This edition is not waiting for a plan review"
_STILL_GENERATING = "The edition is still generating"
_STOPPED_MEANWHILE = "It was stopped at the same moment. Start it again if you still want it."


class StartBody(BaseModel):
    """Who pays for the drawing. The optional body of every route that starts or goes on with a run (``_who_pays``)."""

    model_config = ConfigDict(extra="forbid")

    # None = the site's key, in the lane of the person who asks; a manga that is drawn with the person's own key goes on
    # with that key.
    lane: Optional[Lane] = None
    # With the lane "own_key" only: the model (app/pairs.py). The key itself never comes here.
    pair: Optional[Annotated[str, StringConstraints(max_length=40)]] = None


class GenerateBody(StartBody):
    """Optional body of ``POST /books/{id}/editions``. No body = the whole book, no review (v0.1)."""

    # The list stops at its first wrong entry: all the errors of a long list cost more than any answer keeps.
    section_ids: Optional[Annotated[list[str], FailFast()]] = None
    pdf_page_from: Optional[int] = None
    pdf_page_to: Optional[int] = None
    review_plan: Optional[bool] = None
    # Continue with the next section (D38): the id of the finished edition this one continues. It needs a
    # scope (sections or a page range) that does not repeat a scope the series already drew.
    continue_from: Optional[str] = None


async def _ways_on(edition: Edition, user: User) -> tuple[Lane, bool]:
    """The lane that this person goes on in when nothing is said of it, and whether the site's key may draw this manga.

    It may not when a member's own browser has answered something of it: the notes and the plan are in every later request.
    A try with an own key that came to nothing changes nothing: the manga goes on as before it. One that has only had such
    tries stays with the own key until its person says otherwise."""
    ours = access.lane_for(user)
    theirs = await from_a_browser(of=str(edition.id), after=edition.continues_edition_id)
    may_be_ours = ours == "owner" or not theirs
    with_theirs = edition.lane == "own_key" and (theirs or await starts.only_on_an_own_key(edition))
    return ("own_key" if with_theirs or not may_be_ours else ours), may_be_ours


async def _who_pays(body: Optional[StartBody], user: User, was: Optional[Edition] = None) -> tuple[Lane, Optional[str]]:
    """The lane of a start, and the pair of one on the person's own key. ``was``: the edition that is gone on with.

    A start on an own key that cannot be is refused, and never becomes one on the site's."""
    lane, pair = (body.lane, body.pair) if body is not None else (None, None)
    usual, may_be_ours = await _ways_on(was, user) if was is not None else (None, True)
    if lane is None and usual == "own_key":
        lane, pair = "own_key", pair or was.pair
    if lane == "own_key":
        if not access.can_use_own_key(user):
            raise HTTPException(status_code=403, detail=access.OWN_KEY_NOT_OPEN)
        if pair not in PAIRS:
            raise HTTPException(status_code=422, detail="Choose a model from the list.")
        return lane, pair
    if pair is not None:
        raise HTTPException(status_code=422, detail="A model can be chosen only for a key of your own.")
    ours = access.lane_for(user)
    if lane not in (None, ours):
        raise HTTPException(status_code=422, detail="This lane is not open to you.")
    if not may_be_ours:
        raise HTTPException(status_code=422, detail="This manga is drawn with your own key, so it goes on with your own key.")
    return ours, None


def policy_snapshot(review_plan: bool = False, pair: Optional[str] = None) -> dict:
    """The generation policy recorded on a new edition: per-goal model, thinking and retry thinking (D13).

    ``review_plan`` records whether the edition stops after the plan to wait for approval (D24). ``pair`` is the model of
    a run on a person's own key: it draws all three stages. That it is here says that the edition began with one.
    """
    return {
        **get_settings().policy_fields(),
        **({**PAIRS[pair].policy, "pair": pair} if pair else {}),
        "review_plan": review_plan,
        "harness": "apps/agent-worker (Pi sealed session) -> MiniMax",
        "image_models": "none",
    }


async def _reload(edition: Edition) -> Edition:
    """The same edition as it is now, after a raw database update changed it under the object."""
    fresh = await Edition.find_one(Edition.id == edition.id)
    if fresh is None:  # deleted meanwhile
        raise HTTPException(status_code=404, detail="Edition not found")
    return fresh


# A member's next part, when the notes that it would begin with came from their own browser.
PART_ON_AN_OWN_KEY = "The part before was drawn with your own key, so this one needs your own key too."
# What a member reads of a free run that stopped. The provider's codes and words are about the site's account with it.
FREE_NOT_WORKING = "FREE_NOT_WORKING"
# The fields of a receipt that a member gets. A new one is hidden until it is put here. Not ``stop_reason``: it says
# when the provider refused.
_TOLD_OF_A_CALL = frozenset(
    {"goal_type", "run_id", "state", "thinking", "thinking_sent", "skill", "tokens", "cost_usd", "latency_ms", "turns",
     "submits", "tool_calls", "text_fallback_used", "truncated_turns", "nudges", "at", "artifact", "page_number"}
)
# The runner records a crash as "<ExceptionClass>: <message>". One word and a colon: no sentence of ours begins so.
_CLASS_NAME = re.compile(r"^\w+:")
# The one RuntimeError of a run whose text is a sentence for people (jobs/generate.py, ``_artifact_stage``).
_OURS = re.compile(r"^RuntimeError: ((?:understanding|plan) failed after 2 attempts: .*)", re.DOTALL)


def _on_the_sites_account(lane: Optional[str], *, site_owner: bool) -> bool:
    """Whether what the provider said is kept from this person. All but what was said in a run on their own key, so also
    the runs from before lanes. An edition can go from one lane to another: ``lane`` is the one that the receipt, the stop
    or the error was made in."""
    return not site_owner and lane != "own_key"


def _from_before(lane: Optional[str], *, site_owner: bool) -> bool:
    """A run whose stored texts were written for the site owner: they can hold the provider's words."""
    return _on_the_sites_account(lane, site_owner=site_owner) and lane != "free"


def _told_error(error: Optional[str], *, site_owner: bool, lane: Optional[str], drawn: bool) -> Optional[str]:
    """``drawn``: the manga has a page already."""
    if site_owner or error is None:
        return error
    if _from_before(lane, site_owner=site_owner):
        return free_pages.our_fault(drawn)
    ours = _OURS.match(error)
    if ours:
        return ours.group(1)
    return free_pages.our_fault(drawn) if not error or _CLASS_NAME.match(error) else error


def told_stop_code(edition: Edition, *, site_owner: bool) -> Optional[str]:
    stop = edition.provider_stop or {}
    code = stop.get("code")
    hidden = _on_the_sites_account(stop.get("lane"), site_owner=site_owner)  # one on an own key says so (own_key_run.py)
    return FREE_NOT_WORKING if hidden and code in PROVIDER_CODES else code


def _told_stop(edition: Edition, *, site_owner: bool) -> Optional[dict]:
    stop = edition.provider_stop
    if stop is None or not _on_the_sites_account(stop.get("lane"), site_owner=site_owner):
        return stop
    kept = {key: stop.get(key) for key in ("at", "stage", "page", "resets_at")}
    return {"code": told_stop_code(edition, site_owner=site_owner), **kept}


def _told_page_error(page: EditionPage, edition: Edition, *, full: bool, site_owner: bool) -> Optional[dict]:
    """Why a page failed. The reason can carry provider and plan messages: only those who may edit the book read it. On an
    own key the page may have failed before that, on the site's: it was written in the run of the page's last call. A
    receipt that does not say which is an old one."""
    if page.status != "failed" or not full:
        return None
    lane = edition.lane
    if lane == "own_key":
        lane = page.receipts[-1].get("lane") if page.receipts else None
    return None if _from_before(lane, site_owner=site_owner) else page.error


def _failed_stage(edition: Edition) -> Optional[str]:
    """Where a failed run stopped: "understanding", "plan" or "drawing", as ``provider_stop.stage`` says it."""
    if edition.status != "failed":
        return None
    stage = (edition.provider_stop or {}).get("stage")
    if stage:
        return stage
    if edition.plan_id or edition.page_total:
        return "drawing"
    return "plan" if edition.understanding_id else "understanding"


def _job_dict(job: GenerationJob, *, full: bool, site_owner: bool = False) -> dict:
    """A job as the pages show it. Someone who may not edit the book sees the progress only: no events, no error, no message."""
    before = job.kind == "generate" and _from_before(job.lane, site_owner=site_owner)
    told = full and not before  # the texts of an old run are not for a member
    lane = "free" if job.kind == "parse" else job.lane  # a reading calls no model: its error is only a crash or ours
    drawn = job.kind == "generate" and job.done > 0  # what a reading has done are pages of the PDF
    return {
        "id": str(job.id),
        "kind": job.kind,
        "status": job.status,
        "stage": job.stage,
        "done": job.done,
        "total": job.total,
        # The runner writes the text of every event here too, failures included, so a reader gets progress from
        # stage, done and total and an empty string (the field stays a string).
        "message": job.message if told else "",
        "error": _told_error(job.error, site_owner=site_owner, lane=lane, drawn=drawn) if full else None,
        "cancel_requested": job.cancel_requested,
        "events": [{"at": e.at.isoformat(), "stage": e.stage, "message": e.message} for e in job.events[-30:]] if told else [],
        "created_at": job.created_at.isoformat(),
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "reduced": not full,
    }


async def _job_of(job_id: str | None) -> Optional[GenerationJob]:
    if not job_id or not ObjectId.is_valid(job_id):
        return None
    job = await GenerationJob.find_one(GenerationJob.id == ObjectId(job_id))
    return job


async def _queue(job: Optional[GenerationJob]) -> Optional[dict]:
    """Where the run waits in its lane. A member's run left on "running" by a runner that died waits too: nobody draws it.
    ``closed``: no free run is taken up while making is closed."""
    if job is None:
        return None
    lease = job.lease_expires_at
    left_behind = job.lane in MEMBER_LANES and job.status == "running" and (lease is None or as_utc(lease) < utcnow())
    if job.status != "queued" and not left_behind:
        return None
    ahead = await queue_ahead(job.model_copy(update={"status": "queued"}))
    return {"ahead": ahead, "closed": job.lane == "free" and get_settings().making != "open"}


async def go_on_view(
    edition: Edition, book: LibraryBook, user: User, standing: Callable[[], Awaitable[free_pages.Standing]]
) -> Optional[dict]:
    """What "Resume drawing", or "Draw this page again" on a complete manga, would be answered with nothing said of who
    pays, for a member who may edit a free edition that is not at work, and for whoever drew one with a key of their own.
    The order and the amounts are those of ``starts.start_again``. It decides nothing. ``standing()`` reads the person's
    facts, so that a shelf reads them once."""
    if not access.owns(book, user) or edition.status in ACTIVE or edition.lane not in MEMBER_LANES:
        return None
    lane, _ = await _ways_on(edition, user)
    if lane == "owner":
        return None
    own_key = lane == "own_key"
    if not access.can_make(user):
        return {"can_start": False, "code": None, "message": None, "resets_at": None}
    if own_key and not access.can_use_own_key(user):
        return {"can_start": False, "code": "OWN_KEY_NOT_OPEN", "message": access.OWN_KEY_NOT_OPEN, "resets_at": None}
    now = utcnow()
    person = await standing()
    why_not = free_pages.why_not_go_on_with_own_key if own_key else free_pages.why_not_go_on
    no = why_not(person, str(book.id), approval=edition.status in WAITING, now=now)
    if no is None and not own_key:
        # At least one page: of a manga that has them all, nothing is left to draw until the press puts one back.
        usd = max(await starts.cost_of_the_rest(edition, book, person.pages_left), high_cost(book.word_count, 1, reading=False))
        if not free_pages.would_hold(person, str(edition.id), usd):
            no = free_pages.refusal("FREE_DAY_BUDGET", now)
    return {
        "can_start": no is None,
        "code": no.code if no else None,
        "message": no.message if no else None,
        "resets_at": no.resets_at.isoformat() if no and no.resets_at else None,
    }


async def go_on_lanes(edition: Edition, book: LibraryBook, user: User) -> Optional[list[Lane]]:
    """The lanes in which this person may go on with an edition that is not at work, first the one that is meant when
    nothing is said. None: they may not edit it."""
    if not access.owns(book, user) or edition.status in ACTIVE:
        return None
    if not access.can_make(user):
        return []
    usual, may_be_ours = await _ways_on(edition, user)
    lanes = [access.lane_for(user)] if may_be_ours else []
    if access.can_use_own_key(user):
        lanes.insert(0 if usual == "own_key" else 1, "own_key")
    return lanes


def standing_of(user: User) -> Callable[[], Awaitable[free_pages.Standing]]:
    """The person's facts, read when they are first asked for and then kept."""
    kept: list[free_pages.Standing] = []

    async def read() -> free_pages.Standing:
        if not kept:
            kept.append(await free_pages.standing(user, utcnow()))
        return kept[0]

    return read


def _iso(value) -> str:
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _draw_estimates(edition: Edition) -> dict:
    """What it costs to draw the pages of a plan: as the site counts it, and on a person's own key. Which one a page shows
    depends on who draws, and the page decides that (``goOn.ts``): also a manga of another lane can go on with an own key."""
    ours = draw_cost_range(edition.page_total)
    pair = PAIRS.get(edition.pair or "") or next(iter(PAIRS.values()))
    return {"draw_estimate_usd": ours, "own_draw_estimate_usd": pair.estimate(ours)}


def edition_view(edition: Edition, *, full: bool, site_owner: bool = False) -> dict:
    """The edition as the pages show it. `full` is whether the viewer may edit the book. Someone who may not sees
    the same shape with the money, the policy and the failure details taken out (`reduced` is true). Without
    `site_owner` the failure is told as a member may read it."""
    return {
        "id": str(edition.id),
        "book_id": edition.book_id,
        "status": edition.status,
        "lane": edition.lane if full else None,
        # Drawn with the person's own key: the model, the requests to it, and what it cost them at least.
        "pair": edition.pair if full else None,
        "own_key_calls": edition.own_key_calls if full else 0,
        "own_key_cost_usd": round(edition.own_key_cost_usd, 6) if full else 0.0,
        "page_total": edition.page_total,
        "pages_accepted": edition.pages_accepted,
        "pages_failed": edition.pages_failed,
        "coverage": edition.coverage,
        "scope": edition.scope,
        # D38: the part this one continues, its first page number in the book as a series, and the
        # understanding versions it used and produced. The reader numbers each edition from 1.
        "continues_edition_id": edition.continues_edition_id,
        "first_page_number": edition.first_page_number,
        "understanding_version": edition.understanding_version,
        "understanding_version_produced": edition.understanding_version_produced,
        "totals": edition.totals.model_dump() if full else Totals().model_dump(),
        "policy": edition.policy if full else {},
        "error": _told_error(edition.error, site_owner=site_owner, lane=edition.lane, drawn=edition.pages_accepted > 0) if full else None,
        "provider_stop": _told_stop(edition, site_owner=site_owner) if full else None,
        "failed_stage": _failed_stage(edition) if full else None,
        "job_id": edition.job_id,
        "created_at": edition.created_at.isoformat(),
        "finished_at": edition.finished_at.isoformat() if edition.finished_at else None,
        # Milestones from the job runner (ISO strings; a key is absent until it happened).
        "timings": {key: _iso(value) for key, value in (edition.timings or {}).items()} if full else None,
        # Sum of the run times of the jobs; null when not recorded (v0.1 editions).
        "active_seconds": round(edition.active_seconds, 1) if edition.active_seconds else None,
        # Cost ranges to draw the planned pages; only while the plan waits for review, and only for those who may edit.
        **(_draw_estimates(edition) if full and edition.status in WAITING else {"draw_estimate_usd": None, "own_draw_estimate_usd": None}),
        "reduced": not full,
    }


# What no page of a secret link shows, so it is not told to who has only the link (``access.only_by_link``): what the manga
# leaves out and why, which part of the book was chosen, and when. The shape of the answer stays, as with ``reduced``.
_NOT_BY_LINK = {"coverage": {}, "scope": None, "created_at": "", "finished_at": None, "active_seconds": None}


async def _stopped_meanwhile() -> str:
    return _STOPPED_MEANWHILE


async def _through_the_door(
    start: Awaitable[starts.Started], gone: str, stopped: Callable[[], Awaitable[str]] = _stopped_meanwhile
) -> starts.Started:
    """The answer of ``app/starts.py``, or its reasons for none as HTTP errors."""
    try:
        return await start
    except Refusal as no:
        detail = {"code": no.code, "message": no.message, "resets_at": no.resets_at.isoformat() if no.resets_at else None}
        raise HTTPException(status_code=409, detail=detail) from None
    except starts.Stopped:
        raise HTTPException(status_code=409, detail=await stopped()) from None
    except RowGone:
        raise HTTPException(status_code=404, detail=gone) from None


def _started_view(started: starts.Started, *, site_owner: bool) -> dict:
    return {
        "edition": edition_view(started.edition, full=True, site_owner=site_owner),
        "job": _job_dict(started.job, full=True, site_owner=site_owner) if started.job is not None else None,
        "already_running": started.already_running,
    }


@router.post("/books/{book_id}/editions")
async def generate(book_id: str, body: Optional[GenerateBody] = None, user: Optional[User] = Depends(current_user)) -> dict:
    """The Generate button: start a harness-driven MiniMax adaptation.

    No body: the whole book, drawn without a plan review (the v0.1 behaviour). With a body the
    edition draws a scope (D19, amended) and may stop after the plan (D24).

    ``continue_from`` (D38) continues a finished edition of the same book with the next part. The body must
    also give a scope (``section_ids`` or a page range). The new edition reads only its own scope. It gets the
    understanding of the earlier edition as a prior, so the cast, the places and the looks stay the same. The
    answer is 422, with a plain reason, when the scope is missing, the earlier edition is not finished, or the
    scope overlaps a scope that the earlier edition or the parts before it drew (an overlap is a source unit
    in both scopes), or when a member's own key made the notes of the earlier part and this one would be free: they go
    into its first request. It is 409 when the book has a newer edition than the one to continue: only the newest can be
    continued. The size limits (D19) apply to the new scope. Without ``continue_from`` nothing changes.
    """
    book = await access.book_for_write(book_id, user)
    user = access.require_runner(book, user)
    if book.status != "parsed":
        raise HTTPException(status_code=409, detail="The book is not parsed yet")
    body = body or GenerateBody()
    lane, pair = await _who_pays(body, user)
    running = await starts.running(book_id)
    if running is not None:
        return _started_view(running, site_owner=access.is_site_owner(user))
    settings = get_settings()
    scope: Optional[dict] = None
    if body.continue_from is not None and body.section_ids is None and body.pdf_page_from is None and body.pdf_page_to is None:
        raise HTTPException(status_code=422, detail="Continue needs a scope: choose the sections or the PDF pages of the next part.")
    if body.section_ids is None and body.pdf_page_from is None and body.pdf_page_to is None:
        # v0.1 size limits (D19): refuse before any edition, job or spend exists.
        words, sections = book.word_count, book.section_count
        reasons = check_limits(book.page_count, words, settings.max_pdf_pages, settings.max_source_words)
    else:
        source = await BookSource.find_one(BookSource.book_id == book_id)
        if source is None:
            raise HTTPException(status_code=409, detail="The book has no parsed text")
        try:
            resolved = resolve_scope(
                source.sections,
                source.units,
                book.page_count,
                section_ids=body.section_ids,
                page_from=body.pdf_page_from,
                page_to=body.pdf_page_to,
            )
        except ScopeError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        scope, words, sections = resolved.scope, resolved.words, len(resolved.sections)
        # The limits apply to the scope, not to the book.
        reasons = check_limits(resolved.pdf_pages, words, settings.max_pdf_pages, settings.max_source_words, scoped=True)
    if reasons:
        raise HTTPException(status_code=422, detail=" ".join(reasons))
    review = settings.plan_review_default if body.review_plan is None else body.review_plan
    edition = Edition(book_id=book_id, policy=policy_snapshot(review, pair), scope=scope)
    if body.continue_from is not None:
        try:
            earlier, _ = await access.edition_for_read(body.continue_from, user)
        except HTTPException as error:
            raise HTTPException(status_code=404, detail="The edition to continue was not found") from error
        try:
            prior, first_page = await check_continue(earlier, book_id, resolved, source.sections, source.units, book.page_count)
        except NewerPartError as error:
            raise HTTPException(status_code=409, detail=str(error)) from error
        except ContinuationError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        if lane == "free" and await from_a_browser(after=str(earlier.id)):
            raise HTTPException(status_code=422, detail=PART_ON_AN_OWN_KEY)
        edition.continues_edition_id = str(earlier.id)
        edition.first_page_number = first_page
        edition.understanding_version = prior.version
    start = starts.start_new(book, user, lane, edition, words=words, sections=sections, pair=pair)
    return _started_view(await _through_the_door(start, "Book not found"), site_owner=access.is_site_owner(user))


@router.get("/books/{book_id}/parts")
async def book_parts(book_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """The parts of the book as one series, and the sections that remain after the last part (D38)."""
    book = await access.book_for_read(book_id, user)
    source = await BookSource.find_one(BookSource.book_id == book_id)
    if source is None:
        return {"book_id": book_id, "parts": [], "remaining": [], "can_continue": False, "continue_from": None, "needs_own_key": False}
    view = await parts_view(book_id, book.page_count, source.sections, source.units)
    # Told to the one who could draw the next part. Whoever may not use an own key is not offered it at all.
    a_member = user is not None and access.can_start_run(book, user) and not access.is_site_owner(user)
    needs = a_member and view["can_continue"] and await from_a_browser(after=view["continue_from"])
    if needs and not access.can_use_own_key(user):
        view |= {"can_continue": False, "continue_from": None}
    return view | {"needs_own_key": needs}


@router.get("/books/{book_id}/editions")
async def list_editions(
    book_id: str, user: Optional[User] = Depends(current_user), link: Optional[str] = Depends(link_of)
) -> list[dict]:
    book = await access.book_for_read(book_id, user, link)
    full, site_owner = access.can_edit(book, user), access.is_site_owner(user)
    less = _NOT_BY_LINK if access.only_by_link(book, user) else {}
    editions = await Edition.find(Edition.book_id == book_id).sort("-created_at").to_list()
    return [edition_view(e, full=full, site_owner=site_owner) | less for e in editions]


@router.get("/editions/{edition_id}")
async def get_edition(
    edition_id: str, user: Optional[User] = Depends(current_user), link: Optional[str] = Depends(link_of)
) -> dict:
    edition, book = await access.edition_for_read(edition_id, user, link)
    full, by_link = access.can_edit(book, user), access.only_by_link(book, user)
    pages = await EditionPage.find(EditionPage.edition_id == edition_id).sort("+page_number").to_list()
    site_owner = access.is_site_owner(user)
    view = edition_view(edition, full=full, site_owner=site_owner)
    job = await _job_of(edition.job_id)
    view["job"] = None if job is None else _job_dict(job, full=full, site_owner=site_owner)
    if by_link:
        view |= _NOT_BY_LINK
        view["job"] = job and view["job"] | {"created_at": "", "finished_at": None}
    view["queue"] = await _queue(job) if full else None
    view["go_on"] = await go_on_view(edition, book, user, standing_of(user)) if user is not None else None
    view["go_on_lanes"] = await go_on_lanes(edition, book, user) if user is not None else None
    view["pages"] = [
        {
            "page_number": p.page_number,
            "section_id": p.section_id,
            "status": p.status,
            "attempts": p.attempts,
            "beat": "" if by_link else p.beat,
            "error": (_told_page_error(p, edition, full=full, site_owner=site_owner) or {}).get("message"),
        }
        for p in pages
    ]
    plan = await EditionArtifact.find_one(EditionArtifact.edition_id == edition_id, EditionArtifact.kind == "plan")
    understanding = await EditionArtifact.find_one(EditionArtifact.edition_id == edition_id, EditionArtifact.kind == "understanding")
    waiting = edition.status in WAITING
    if understanding is not None:
        u = understanding.content
        view["book"] = {
            # The manga's title is the model's, which never got the file name; older notes may hold it all the same.
            "title": access.shown_title(book, user) if book.title_from_file and not full else u.get("title"),
            "author": u.get("author"),
            "logline": u.get("logline"),
            "kind": u.get("kind"),
            "sections": [{"id": s["id"], "title": s["title"]} for s in u.get("sections", [])],
            "cast": [{"id": c["id"], "name": c["name"], "role": c.get("role", "")} for c in u.get("cast", [])],
            # D30: what no item of the vocabulary fit, drawn as a stand-in. Empty for most books.
            "stand_ins": stand_ins(u),
        }
        if by_link:  # the names of the parts that have pages, for the list of all pages, and nothing else of the notes
            with_pages = {p.section_id for p in pages}
            sections = [s for s in view["book"]["sections"] if s["id"] in with_pages]
            view["book"] = {"title": None, "author": None, "logline": None, "kind": None, "sections": sections, "cast": [], "stand_ins": []}
        # The claim text behind the coverage lists and the plan review. A long book has many claims,
        # so they are sent only when there is something to show them for.
        elif edition.coverage or waiting:
            view["book"]["claims"] = [
                {"id": c["id"], "text": c.get("text", ""), "importance": c.get("importance"), "section_id": c.get("section_id")}
                for c in u.get("claims", [])
            ]
    view["has_plan"] = plan is not None
    # What the plan leaves out, for the review screen: only while the plan waits.
    view["plan_omitted"] = (
        [{"claim": o.get("claim"), "reason": o.get("reason", "")} for o in (plan.content.get("omitted") or [])]
        if waiting and plan is not None and not by_link
        else None
    )
    return view


@router.get("/editions/{edition_id}/pages/{page_number}")
async def get_page(
    edition_id: str, page_number: int, user: Optional[User] = Depends(current_user), link: Optional[str] = Depends(link_of)
) -> dict:
    edition, book = await access.edition_for_read(edition_id, user, link)
    full, by_link = access.can_edit(book, user), access.only_by_link(book, user)
    page = await EditionPage.find_one(EditionPage.edition_id == edition_id, EditionPage.page_number == page_number)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    understanding = await EditionArtifact.find_one(EditionArtifact.edition_id == edition_id, EditionArtifact.kind == "understanding")
    claim_ids = (page.spec or {}).get("claims", page.claims)
    claim_index = {c["id"]: c for c in (understanding.content.get("claims", []) if understanding else [])}
    cast_index = {c["id"]: c.get("name", c["id"]) for c in (understanding.content.get("cast", []) if understanding else [])}

    def places(source: list[dict]) -> list[dict]:
        """Where in the PDF it stands. The page of a secret link does not show that."""
        return [] if by_link else source

    return {
        "claim_details": [
            {"id": cid, "text": claim_index[cid].get("text", ""), "kind": claim_index[cid].get("kind"), "importance": claim_index[cid].get("importance"), "source": places(claim_index[cid].get("source", []))}
            for cid in claim_ids
            if cid in claim_index
        ],
        "speakers": {t.get("speaker"): cast_index.get(t.get("speaker"), "") for t in page.texts if t.get("speaker")},
        "page_number": page.page_number,
        "section_id": page.section_id,
        "status": page.status,
        "beat": "" if by_link else page.beat,
        "svg": page.svg if page.status == "accepted" else None,
        "svg_hash": page.svg_hash,
        "renderer_version": page.renderer_version,
        "panels": page.panels,
        "texts": [{**t, "source": None} for t in page.texts] if by_link else page.texts,
        "claims": (page.spec or {}).get("claims", page.claims),
        "sources": [
            {"panel": panel.get("id"), "source": places(panel.get("source", []))} for panel in (page.spec or {}).get("panels", [])
        ],
        "error": _told_page_error(page, edition, full=full, site_owner=access.is_site_owner(user)),
    }


@router.post("/editions/{edition_id}/cancel")
async def cancel(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Stop a run. The book's owner may always stop one, whether or not they can start one."""
    edition, _ = await access.edition_for_write(edition_id, user)
    if edition.status in WAITING:
        # The job has ended; there is nothing to signal. Stop the edition itself (D24).
        result = await Edition.get_motor_collection().update_one(
            {"_id": edition.id, "status": {"$in": list(WAITING)}}, {"$set": {"status": "cancelled", "updated_at": utcnow()}}
        )
        if result.modified_count == 0:
            edition = await _reload(edition)  # 404 when it was deleted meanwhile
            if edition.status in (*ACTIVE, *WAITING):
                # An approve won the race: the drawing job is being made. Do not report a stop that did not happen.
                raise HTTPException(status_code=409, detail=_STARTED_MEANWHILE)
            return edition_view(edition, full=True, site_owner=access.is_site_owner(user))  # stopped or finished meanwhile: nothing is left to stop
        return edition_view(await _reload(edition), full=True, site_owner=access.is_site_owner(user))
    # Also when it had ended: a Resume may have started it since it was read, and its job is stopped here.
    if await starts.stop_jobs(edition):
        edition = await _reload(edition)  # the runner that has the job ends the edition with it
    else:
        edition = await _stop_without_a_job(edition)
    return edition_view(edition, full=True, site_owner=access.is_site_owner(user))


async def _stop_without_a_job(seen: Edition) -> Edition:
    """An edition with no job at work. If it is at work itself, its job was waiting and has just been ended, or its start
    died before it made one. A start that is still on its way wrote the edition a moment ago: it is left alone, and the
    answer is 409."""
    edition = await _reload(seen)
    # Again when a later press had the edition by then: ``close`` has ended the job of that one too.
    while edition.status in ACTIVE and await starts.has_no_job(edition):
        closed = await starts.close(edition)
        edition = await _reload(edition)
        if closed:
            return edition
    if edition.status not in (*ACTIVE, *WAITING):
        return edition  # it ended meanwhile
    raise HTTPException(status_code=409, detail=_STARTED_MEANWHILE)


async def _go_on(
    edition: Edition,
    book: LibraryBook,
    user: User,
    body: Optional[StartBody],
    message: str,
    before: Optional[Callable[[], Awaitable]] = None,
    put_back: Optional[Callable[[], Awaitable]] = None,
    *,
    stopped: Callable[[], Awaitable[str]] = _stopped_meanwhile,
) -> starts.Started:
    lane, pair = await _who_pays(body, user, edition)
    start = starts.start_again(edition, book, user, lane, message, pair=pair, before=before, put_back=put_back)
    return await _through_the_door(start, "Edition not found", stopped)


@router.post("/editions/{edition_id}/resume")
async def resume(edition_id: str, body: Optional[StartBody] = None, user: Optional[User] = Depends(current_user)) -> dict:
    """Continue an edition: every accepted artifact and page is used again. With ``lane: "own_key"`` a free run that
    stopped goes on with the person's own key."""
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)
    if edition.status in WAITING:
        raise HTTPException(status_code=409, detail="The plan waits for review. Approve it to start drawing, or stop the edition.")
    started = await _go_on(edition, book, user, body, "Resuming")
    return _started_view(started, site_owner=access.is_site_owner(user))


@router.post("/editions/{edition_id}/approve-plan")
async def approve_plan(edition_id: str, body: Optional[StartBody] = None, user: Optional[User] = Depends(current_user)) -> dict:
    """Start drawing after a plan review (D24). It reuses the understanding and the plan."""
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)

    async def set_policy(policy: dict) -> None:
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"policy": policy}})

    async def approve() -> None:
        await set_policy({**edition.policy, "plan_approved": True, "plan_approved_at": utcnow().isoformat()})

    async def take_it_back() -> None:
        await set_policy(edition.policy)

    async def why_not() -> str:
        """A Stop that met the approval at its last look has ended the job, and the plan waits again."""
        return _STOPPED_MEANWHILE if (await _reload(edition)).status in WAITING else _NOT_WAITING

    # The claim takes the edition out of WAITING, and so does Stop: two clicks start one drawing, and approve and Stop
    # cannot both win.
    if edition.status in WAITING:
        started = await _go_on(edition, book, user, body, "Drawing the approved plan", approve, take_it_back, stopped=why_not)
        if not started.already_running:
            return _started_view(started, site_owner=access.is_site_owner(user))
    raise HTTPException(status_code=409, detail=_NOT_WAITING)


@router.post("/editions/{edition_id}/pages/{page_number}/redraw")
async def redraw_page(
    edition_id: str, page_number: int, body: Optional[StartBody] = None, user: Optional[User] = Depends(current_user)
) -> dict:
    """Draw one page again (for example after a renderer or skill fix).

    Only this page is reset; every other accepted page and artifact is reused.
    The old attempt's receipts are kept on the page for audit.
    """
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)
    if edition.status in ACTIVE:
        raise HTTPException(status_code=409, detail=_STILL_GENERATING)
    if edition.status in WAITING:
        raise HTTPException(status_code=409, detail="The plan waits for review, so no page is drawn yet")
    page = await EditionPage.find_one(EditionPage.edition_id == edition_id, EditionPage.page_number == page_number)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    was = {"status": page.status, "attempts": page.attempts, "updated_at": page.updated_at}

    async def reset() -> None:
        await write_fields(page, status="pending", attempts=0, updated_at=utcnow())

    async def take_it_back() -> None:
        untouched = {"_id": page.id, "status": "pending", "attempts": 0}
        await EditionPage.get_motor_collection().update_one(untouched, {"$set": was})

    started = await _go_on(edition, book, user, body, "Resuming", reset, take_it_back)
    if started.already_running:
        raise HTTPException(status_code=409, detail=_STILL_GENERATING)
    return _started_view(started, site_owner=access.is_site_owner(user))


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    job = await access.job_for_read(job_id, user)
    book = await access.book_for_read(job.book_id, user)
    return _job_dict(job, full=access.can_edit(book, user), site_owner=access.is_site_owner(user))


@router.get("/editions/{edition_id}/receipts")
async def receipts(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Every model call behind this edition, for audit. Only for those who may edit the book: nobody else gets
    even a call to the worker. What left the worker is about the whole server, so it is for the site owner only, and so
    is what the receipts of a run on the site's account say about the provider."""
    edition, book = await access.edition_for_read(edition_id, user)
    if not access.can_edit(book, user):
        raise HTTPException(status_code=404, detail="Not found")
    artifacts = await EditionArtifact.find(EditionArtifact.edition_id == edition_id).to_list()
    pages = await EditionPage.find(EditionPage.edition_id == edition_id).sort("+page_number").to_list()
    calls = [a.receipt | {"artifact": a.kind} for a in artifacts] + list(edition.stage_failures)
    for page in pages:
        calls.extend(r | {"page_number": page.page_number} for r in page.receipts)
    calls = [
        {key: value for key, value in call.items() if key in _TOLD_OF_A_CALL}
        if _on_the_sites_account(call.get("lane"), site_owner=access.is_site_owner(user))
        else call
        for call in calls
    ]
    answer = {"edition_id": edition_id, "totals": edition.totals.model_dump(), "calls": calls}
    if access.is_site_owner(user):
        try:
            answer["worker_egress"] = await worker_client.egress()
        except Exception:  # noqa: BLE001 — the worker may be down; say so
            answer["worker_egress"] = None
    return answer
