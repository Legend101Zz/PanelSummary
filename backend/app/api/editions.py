"""Editions: Generate, progress, pages, cancel, resume, receipts."""

from __future__ import annotations

from datetime import timedelta
from typing import Annotated, Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, FailFast

from app import access
from app.access import current_user
from app.continuation import ContinuationError, NewerPartError, check_continue, parts_view
from app.documents import ACTIVE_EDITION_STATUSES, BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, LibraryBook, Totals, User, as_utc, utcnow
from app.jobs.generate import put_back_drawing_pages
from app.preflight import check_limits, draw_cost_range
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
_APPROVED_MEANWHILE = "The plan was approved at the same moment. Stop the edition again."
# An edition that says it is at work, has no job and was not written for this long: whoever was making its job died.
_ABANDONED = timedelta(minutes=1)


class GenerateBody(BaseModel):
    """Optional body of ``POST /books/{id}/editions``. No body = the whole book, no review (v0.1)."""

    model_config = ConfigDict(extra="forbid")

    # The list stops at its first wrong entry: all the errors of a long list cost more than any answer keeps.
    section_ids: Optional[Annotated[list[str], FailFast()]] = None
    pdf_page_from: Optional[int] = None
    pdf_page_to: Optional[int] = None
    review_plan: Optional[bool] = None
    # Continue with the next section (D38): the id of the finished edition this one continues. It needs a
    # scope (sections or a page range) that does not repeat a scope the series already drew.
    continue_from: Optional[str] = None


def policy_snapshot(review_plan: bool = False) -> dict:
    """The generation policy recorded on a new edition: per-goal model, thinking and retry thinking (D13).

    ``review_plan`` records whether the edition stops after the plan to wait for approval (D24).
    """
    return {
        **get_settings().policy_fields(),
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


async def _book_is_there(book_id: str) -> bool:
    """Asked after a request has written its rows: a book deleted before the rows were made raises no ``RowGone``."""
    return bool(await LibraryBook.get_motor_collection().count_documents({"_id": ObjectId(book_id)}, limit=1))


def _job_dict(job: GenerationJob, *, full: bool) -> dict:
    """A job as the pages show it. Someone who may not edit the book sees the progress only: no events, no error, no message."""
    return {
        "id": str(job.id),
        "kind": job.kind,
        "status": job.status,
        "stage": job.stage,
        "done": job.done,
        "total": job.total,
        # The runner writes the text of every event here too, failures included, so a reader gets progress from
        # stage, done and total and an empty string (the field stays a string).
        "message": job.message if full else "",
        "error": job.error if full else None,
        "cancel_requested": job.cancel_requested,
        "events": [{"at": e.at.isoformat(), "stage": e.stage, "message": e.message} for e in job.events[-30:]] if full else [],
        "created_at": job.created_at.isoformat(),
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "reduced": not full,
    }


async def job_view(job_id: str | None, *, full: bool) -> dict | None:
    if not job_id or not ObjectId.is_valid(job_id):
        return None
    job = await GenerationJob.find_one(GenerationJob.id == ObjectId(job_id))
    return None if job is None else _job_dict(job, full=full)


def _iso(value) -> str:
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def edition_view(edition: Edition, *, full: bool) -> dict:
    """The edition as the pages show it. `full` is whether the viewer may edit the book. Someone who may not sees
    the same shape with the money, the policy and the failure details taken out (`reduced` is true)."""
    return {
        "id": str(edition.id),
        "book_id": edition.book_id,
        "status": edition.status,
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
        "error": edition.error if full else None,
        "provider_stop": edition.provider_stop if full else None,
        "job_id": edition.job_id,
        "created_at": edition.created_at.isoformat(),
        "finished_at": edition.finished_at.isoformat() if edition.finished_at else None,
        # Milestones from the job runner (ISO strings; a key is absent until it happened).
        "timings": {key: _iso(value) for key, value in (edition.timings or {}).items()} if full else None,
        # Sum of the run times of the jobs; null when not recorded (v0.1 editions).
        "active_seconds": round(edition.active_seconds, 1) if edition.active_seconds else None,
        # Cost range to draw the planned pages; only while the plan waits for review, and only for those who may edit.
        "draw_estimate_usd": draw_cost_range(edition.page_total) if full and edition.status in WAITING else None,
        "reduced": not full,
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
    in both scopes). It is 409 when the book has a newer edition than the one to continue: only the newest can be
    continued. The size limits (D19) apply to the new scope. Without ``continue_from`` nothing changes.
    """
    book = await access.book_for_write(book_id, user)
    user = access.require_runner(book, user)
    if book.status != "parsed":
        raise HTTPException(status_code=409, detail="The book is not parsed yet")
    running = await Edition.find(Edition.book_id == book_id, {"status": {"$in": [*ACTIVE, *WAITING]}}).first_or_none()
    if running is not None:
        return {"edition": edition_view(running, full=True), "job": await job_view(running.job_id, full=True), "already_running": True}
    settings = get_settings()
    body = body or GenerateBody()
    scope: Optional[dict] = None
    if body.continue_from is not None and body.section_ids is None and body.pdf_page_from is None and body.pdf_page_to is None:
        raise HTTPException(status_code=422, detail="Continue needs a scope: choose the sections or the PDF pages of the next part.")
    if body.section_ids is None and body.pdf_page_from is None and body.pdf_page_to is None:
        # v0.1 size limits (D19): refuse before any edition, job or spend exists.
        reasons = check_limits(book.page_count, book.word_count, settings.max_pdf_pages, settings.max_source_words)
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
        scope = resolved.scope
        # The limits apply to the scope, not to the book.
        reasons = check_limits(resolved.pdf_pages, resolved.words, settings.max_pdf_pages, settings.max_source_words, scoped=True)
    if reasons:
        raise HTTPException(status_code=422, detail=" ".join(reasons))
    review = settings.plan_review_default if body.review_plan is None else body.review_plan
    lane = access.lane_for(user)
    edition = Edition(book_id=book_id, policy=policy_snapshot(review), scope=scope, lane=lane, started_by=str(user.id))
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
        edition.continues_edition_id = str(earlier.id)
        edition.first_page_number = first_page
        edition.understanding_version = prior.version
    await edition.insert()
    job = GenerationJob(
        kind="generate", book_id=book_id, edition_id=str(edition.id), message="Waiting for the generator", lane=lane, started_by=str(user.id)
    )
    await job.insert()
    try:
        await write_fields(edition, job_id=str(job.id))
    except RowGone:
        await job.delete()
        raise HTTPException(status_code=404, detail="Book not found") from None
    if not await _book_is_there(book_id):
        await job.delete()
        await edition.delete()
        raise HTTPException(status_code=404, detail="Book not found")
    return {"edition": edition_view(edition, full=True), "job": await job_view(edition.job_id, full=True), "already_running": False}


@router.get("/books/{book_id}/parts")
async def book_parts(book_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """The parts of the book as one series, and the sections that remain after the last part (D38)."""
    book = await access.book_for_read(book_id, user)
    source = await BookSource.find_one(BookSource.book_id == book_id)
    if source is None:
        return {"book_id": book_id, "parts": [], "remaining": [], "can_continue": False, "continue_from": None}
    return await parts_view(book_id, book.page_count, source.sections, source.units)


@router.get("/books/{book_id}/editions")
async def list_editions(book_id: str, user: Optional[User] = Depends(current_user)) -> list[dict]:
    book = await access.book_for_read(book_id, user)
    full = access.can_edit(book, user)
    editions = await Edition.find(Edition.book_id == book_id).sort("-created_at").to_list()
    return [edition_view(e, full=full) for e in editions]


@router.get("/editions/{edition_id}")
async def get_edition(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    edition, book = await access.edition_for_read(edition_id, user)
    full = access.can_edit(book, user)
    pages = await EditionPage.find(EditionPage.edition_id == edition_id).sort("+page_number").to_list()
    view = edition_view(edition, full=full)
    view["job"] = await job_view(edition.job_id, full=full)
    view["pages"] = [
        {
            "page_number": p.page_number,
            "section_id": p.section_id,
            "status": p.status,
            "attempts": p.attempts,
            "beat": p.beat,
            # the reason can carry provider and plan messages: only those who may edit the book read it
            "error": (p.error or {}).get("message") if p.status == "failed" and full else None,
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
        # The claim text behind the coverage lists and the plan review. A long book has many claims,
        # so they are sent only when there is something to show them for.
        if edition.coverage or waiting:
            view["book"]["claims"] = [
                {"id": c["id"], "text": c.get("text", ""), "importance": c.get("importance"), "section_id": c.get("section_id")}
                for c in u.get("claims", [])
            ]
    view["has_plan"] = plan is not None
    # What the plan leaves out, for the review screen: only while the plan waits.
    view["plan_omitted"] = (
        [{"claim": o.get("claim"), "reason": o.get("reason", "")} for o in (plan.content.get("omitted") or [])]
        if waiting and plan is not None
        else None
    )
    return view


@router.get("/editions/{edition_id}/pages/{page_number}")
async def get_page(edition_id: str, page_number: int, user: Optional[User] = Depends(current_user)) -> dict:
    _, book = await access.edition_for_read(edition_id, user)
    full = access.can_edit(book, user)
    page = await EditionPage.find_one(EditionPage.edition_id == edition_id, EditionPage.page_number == page_number)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    understanding = await EditionArtifact.find_one(EditionArtifact.edition_id == edition_id, EditionArtifact.kind == "understanding")
    claim_ids = (page.spec or {}).get("claims", page.claims)
    claim_index = {c["id"]: c for c in (understanding.content.get("claims", []) if understanding else [])}
    cast_index = {c["id"]: c.get("name", c["id"]) for c in (understanding.content.get("cast", []) if understanding else [])}
    return {
        "claim_details": [
            {"id": cid, "text": claim_index[cid].get("text", ""), "kind": claim_index[cid].get("kind"), "importance": claim_index[cid].get("importance"), "source": claim_index[cid].get("source", [])}
            for cid in claim_ids
            if cid in claim_index
        ],
        "speakers": {t.get("speaker"): cast_index.get(t.get("speaker"), "") for t in page.texts if t.get("speaker")},
        "page_number": page.page_number,
        "section_id": page.section_id,
        "status": page.status,
        "beat": page.beat,
        "svg": page.svg if page.status == "accepted" else None,
        "svg_hash": page.svg_hash,
        "renderer_version": page.renderer_version,
        "panels": page.panels,
        "texts": page.texts,
        "claims": (page.spec or {}).get("claims", page.claims),
        "sources": [
            {"panel": panel.get("id"), "source": panel.get("source", [])} for panel in (page.spec or {}).get("panels", [])
        ],
        "error": page.error if page.status == "failed" and full else None,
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
                raise HTTPException(status_code=409, detail=_APPROVED_MEANWHILE)
            return edition_view(edition, full=True)  # stopped or finished meanwhile: nothing is left to stop
        return edition_view(await _reload(edition), full=True)
    job = None
    if edition.job_id and ObjectId.is_valid(edition.job_id):
        job = await GenerationJob.find_one(GenerationJob.id == ObjectId(edition.job_id))
    if job is not None and job.status in ("queued", "running"):
        stop: dict = {"cancel_requested": True}
        try:
            if job.status == "queued":
                stop.update(status="cancelled", finished_at=utcnow())
                await write_fields(edition, status="cancelled")
            await write_fields(job, **stop)
        except RowGone:
            raise HTTPException(status_code=404, detail="Edition not found") from None
    elif edition.status in ACTIVE:
        edition = await _stop_without_a_job(edition)
    return edition_view(edition, full=True)


async def _stop_without_a_job(seen: Edition) -> Edition:
    """An edition at work whose linked job is not queued or running: an approval has not linked its job yet, or died
    before it did, or the job has ended just now. A young one answers 409; an old one is stopped here."""
    edition = await _reload(seen)
    if edition.status not in (*ACTIVE, *WAITING):
        return edition  # it ended meanwhile
    if edition.status in ACTIVE and utcnow() - as_utc(edition.updated_at) >= _ABANDONED:
        stopped = await Edition.get_motor_collection().update_one(
            {"_id": seen.id, "status": {"$in": list(ACTIVE)}, "job_id": seen.job_id},
            {"$set": {"status": "cancelled", "updated_at": utcnow()}},
        )
        if stopped.matched_count:
            # a job that was made and never linked is stopped with it, as any other
            jobs = GenerationJob.get_motor_collection()
            of_it = {"kind": "generate", "edition_id": str(seen.id)}
            await jobs.update_many({**of_it, "status": {"$in": ["queued", "running"]}}, {"$set": {"cancel_requested": True}})
            await jobs.update_many({**of_it, "status": "queued"}, {"$set": {"status": "cancelled", "finished_at": utcnow()}})
            await put_back_drawing_pages(str(seen.id))
            return await _reload(seen)
    raise HTTPException(status_code=409, detail=_APPROVED_MEANWHILE)


async def _queue_job(edition: Edition, message: str, user: User) -> dict:
    """Queue a new generate job for an edition. The job reuses every accepted artifact and page."""
    lane = access.lane_for(user)
    job = GenerationJob(
        kind="generate", book_id=edition.book_id, edition_id=str(edition.id), message=message, lane=lane, started_by=str(user.id)
    )
    await job.insert()
    before = {key: getattr(edition, key) for key in ("job_id", "status", "error", "provider_stop", "lane")}
    try:
        await write_fields(edition, job_id=str(job.id), status="queued", error=None, provider_stop=None, lane=lane)
    except RowGone:
        await job.delete()  # no job is left for an edition that was deleted meanwhile
        raise HTTPException(status_code=404, detail="Edition not found") from None
    if not await _book_is_there(edition.book_id):
        await job.delete()
        old = before["job_id"]
        if old and not (ObjectId.is_valid(old) and await GenerationJob.get_motor_collection().count_documents({"_id": ObjectId(old)}, limit=1)):
            before["job_id"] = None  # its row went with the book: a kept edition points at no job
        # Put the edition back as it was; it may be one that is kept without its book. The object too: approve-plan
        # looks for the row by its job_id when it puts the edition back to the review.
        await Edition.get_motor_collection().update_one({"_id": edition.id, "job_id": str(job.id)}, {"$set": before})
        for key, value in before.items():
            setattr(edition, key, value)
        raise HTTPException(status_code=404, detail="Edition not found")
    return {"edition": edition_view(edition, full=True), "job": await job_view(edition.job_id, full=True)}


async def _resume(edition: Edition, user: User) -> dict:
    """Continue an edition: reuses every accepted artifact and page. The caller has checked who is asking."""
    if edition.status in ACTIVE:
        return {"edition": edition_view(edition, full=True), "job": await job_view(edition.job_id, full=True)}
    if edition.status in WAITING:
        raise HTTPException(status_code=409, detail="The plan waits for review. Approve it to start drawing, or stop the edition.")
    return await _queue_job(edition, "Resuming", user)


@router.post("/editions/{edition_id}/resume")
async def resume(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)
    return await _resume(edition, user)


@router.post("/editions/{edition_id}/approve-plan")
async def approve_plan(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Start drawing after a plan review (D24). It reuses the understanding and the plan."""
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)
    if edition.status not in WAITING:
        raise HTTPException(status_code=409, detail="This edition is not waiting for a plan review")
    # Atomic: one write moves the status out of WAITING and records the approval.
    # Only the call that matches gets modified_count 1, so two clicks start one drawing job.
    # Cancel filters on WAITING too, so approve and cancel cannot both win.
    now = utcnow()
    result = await Edition.get_motor_collection().update_one(
        {"_id": edition.id, "status": {"$in": list(WAITING)}},
        {
            "$set": {
                "status": "queued",
                "policy.plan_approved": True,
                "policy.plan_approved_at": now.isoformat(),
                "error": None,
                "provider_stop": None,
                "updated_at": now,
            }
        },
    )
    if result.modified_count == 0:
        await _reload(edition)  # 404 when it was deleted meanwhile
        raise HTTPException(status_code=409, detail="This edition is not waiting for a plan review")
    edition = await _reload(edition)
    try:
        return await _queue_job(edition, "Drawing the approved plan", user)
    except Exception:
        # No job was made. Put the edition back to the review so the owner can try again.
        await Edition.get_motor_collection().update_one(
            {"_id": edition.id, "status": "queued", "job_id": edition.job_id},
            {"$set": {"status": WAITING[0], "policy.plan_approved": False, "updated_at": utcnow()}},
        )
        raise


@router.post("/editions/{edition_id}/pages/{page_number}/redraw")
async def redraw_page(edition_id: str, page_number: int, user: Optional[User] = Depends(current_user)) -> dict:
    """Draw one page again (for example after a renderer or skill fix).

    Only this page is reset; every other accepted page and artifact is reused.
    The old attempt's receipts are kept on the page for audit.
    """
    edition, book = await access.edition_for_write(edition_id, user)
    user = access.require_runner(book, user)
    if edition.status in ACTIVE:
        raise HTTPException(status_code=409, detail="The edition is still generating")
    if edition.status in WAITING:
        raise HTTPException(status_code=409, detail="The plan waits for review, so no page is drawn yet")
    page = await EditionPage.find_one(EditionPage.edition_id == edition_id, EditionPage.page_number == page_number)
    if page is None:
        raise HTTPException(status_code=404, detail="Page not found")
    try:
        await write_fields(page, status="pending", attempts=0, updated_at=utcnow())
    except RowGone:
        raise HTTPException(status_code=404, detail="Edition not found") from None
    return await _resume(edition, user)


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    job = await access.job_for_read(job_id, user)
    book = await access.book_for_read(job.book_id, user)
    return _job_dict(job, full=access.can_edit(book, user))


@router.get("/editions/{edition_id}/receipts")
async def receipts(edition_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Every model call behind this edition, for audit. Only for those who may edit the book: nobody else gets
    even a call to the worker. What left the worker is about the whole server, so it is for the site owner only."""
    edition, book = await access.edition_for_read(edition_id, user)
    if not access.can_edit(book, user):
        raise HTTPException(status_code=404, detail="Not found")
    artifacts = await EditionArtifact.find(EditionArtifact.edition_id == edition_id).to_list()
    pages = await EditionPage.find(EditionPage.edition_id == edition_id).sort("+page_number").to_list()
    calls = [a.receipt | {"artifact": a.kind} for a in artifacts] + list(edition.stage_failures)
    for page in pages:
        calls.extend(r | {"page_number": page.page_number} for r in page.receipts)
    answer = {"edition_id": edition_id, "totals": edition.totals.model_dump(), "calls": calls}
    if access.is_site_owner(user):
        try:
            answer["worker_egress"] = await worker_client.egress()
        except Exception:  # noqa: BLE001 — the worker may be down; say so
            answer["worker_egress"] = None
    return answer
