"""Reports of a manga, and what the site owner does about them: hide the manga, or close the report.

Whoever can read a manga can report it, a guest too. One row for each book (``BookReport``) counts the reasons and keeps the
newest notes. Nothing says who sent them, neither the row nor the log line, and the note is not in the log.

The other routes are the site owner's. Everybody else gets the answer to a path that has no route, and gets it before
anything else of the request is looked at.
"""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Literal, Optional, TypeVar

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError

from app import access, hiding, saves
from app.access import current_user
from app.api.library import owners_of
from app.documents import BookReport, LibraryBook, User, utcnow
from app.links import link_of
from app.writes import RowGone

log = logging.getLogger(__name__)
router = APIRouter()
B = TypeVar("B", bound=BaseModel)

NOTE_MAX = 300
NOTES_KEPT = 20


def _no_book() -> HTTPException:
    return HTTPException(status_code=404, detail="Book not found")


class ReportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Literal["copyright", "harmful", "other"]
    note: str = Field("", max_length=NOTE_MAX)


async def add_report(book_id: str, reason: str, note: str) -> None:
    """Raises ``RowGone`` when the book is gone by now: then nothing is kept. That no report stays of a book that is gone is
    done as for a save (``app/saves.py``): the row has an end until the mark on the book has shown that it is there."""
    now = utcnow()
    change = {
        "$inc": {f"reasons.{reason}": 1},
        "$push": {"notes": {"$each": [note] if note.strip() else [], "$slice": -NOTES_KEPT}},
        "$set": {"last_at": now, "open": True},
        "$setOnInsert": {"first_at": now},
    }
    await saves.keep(BookReport, {"book_id": book_id}, change, (LibraryBook, book_id))


@router.post("/books/{book_id}/report")
async def report_book(
    book_id: str, body: ReportBody, user: Optional[User] = Depends(current_user), link: Optional[str] = Depends(link_of)
) -> dict:
    book = await access.book_for_read(book_id, user, link)
    try:
        await add_report(str(book.id), body.reason, body.note)
    except RowGone:
        raise _no_book() from None
    log.info("a manga was reported book=%s reason=%s", book.id, body.reason)
    return {"ok": True}


@router.get("/reports")
async def list_reports(user: Optional[User] = Depends(current_user)) -> list[dict]:
    """The open ones first, and of those and of the closed ones each the one with the newest report. ``notes``: the newest
    last, each a text from a stranger. A report of a book that is not there for anyone is left out."""
    user = access.only_the_site_owner(user)
    rows = await BookReport.find_all().sort("-open", "-last_at").to_list()
    found = await LibraryBook.find({"_id": {"$in": [ObjectId(row.book_id) for row in rows]}}).to_list()
    books, owners = {str(book.id): book for book in found}, await owners_of(found)
    out = []
    for row in rows:
        book = books.get(row.book_id)
        owner = owners.get(book.owner_id or "") if book is not None else None
        if book is None or (book.owner_id and owner is None):  # the owner's row is gone (see access.owner_missing)
            continue
        out.append(
            {
                "book_id": row.book_id,
                "title": access.shown_title(book, user),
                "owner_handle": owner.handle if owner is not None else None,
                "hidden": book.hidden_at is not None,
                "reasons": row.reasons,
                "notes": row.notes,
                "first_at": row.first_at.isoformat(),
                "last_at": row.last_at.isoformat(),
                "open": row.open,
            }
        )
    return out


async def _close(book_id: str, **read: datetime) -> bool:
    """Close the report of this book. ``read``: only if it still has these values. Whether there was such a report."""
    closed = await BookReport.get_motor_collection().update_one({"book_id": book_id, **read}, {"$set": {"open": False}})
    return bool(closed.matched_count)


async def _body(request: Request, model: type[B]) -> B:
    """For the routes of the site owner. They have no body parameter: FastAPI would check the body before it is known who asks,
    and its 422 would tell of the route. This one is like that of FastAPI for any other route, but the body is read as JSON
    whatever its content type says."""
    try:
        return model.model_validate_json(await request.body())
    except ValidationError as error:
        raise RequestValidationError([{**one, "loc": ("body", *one["loc"])} for one in error.errors()]) from None


class CloseBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    last_at: AwareDatetime = Field(strict=True)


@router.post("/reports/{book_id}/close")
async def close_report(book_id: str, request: Request, user: Optional[User] = Depends(current_user)) -> dict:
    """Close the report that the site owner has read: ``last_at`` as the list gave it. When a newer one came since, it stays open."""
    user = access.only_the_site_owner(user)
    body = await _body(request, CloseBody)
    book = await access.book_for_read(book_id, user)
    if not await _close(str(book.id), last_at=body.last_at):
        if await BookReport.find_one({"book_id": str(book.id)}) is None:
            raise HTTPException(status_code=404, detail="Report not found")
        raise HTTPException(status_code=409, detail="A new report came in.")
    return {"ok": True}


class HiddenBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    hidden: bool


@router.post("/books/{book_id}/hidden")
async def hide_book(book_id: str, request: Request, user: Optional[User] = Depends(current_user)) -> dict:
    """Hide a manga, which closes its report, or show it again (``app/hiding.py``)."""
    user = access.only_the_site_owner(user)
    body = await _body(request, HiddenBody)
    book = await access.book_for_read(book_id, user)
    try:
        await hiding.set_hidden(book, body.hidden)
    except RowGone:
        raise _no_book() from None
    log.info("the site owner %s a manga book=%s", "hid" if body.hidden else "showed", book.id)
    if body.hidden:
        await _close(str(book.id))
    return {"hidden": body.hidden}
