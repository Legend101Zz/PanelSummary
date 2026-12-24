"""Books: upload, list, read, and the source PDF pages the reader links to."""

from __future__ import annotations

import asyncio
import contextlib
import re
import shutil
from datetime import timedelta
from pathlib import Path
from typing import Any, Callable, Literal, Optional, TypeVar

from beanie import PydanticObjectId
from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict
from pymongo.errors import DuplicateKeyError

from app import access, deletion, free_pages, hiding, links, samples, saves, starts, uploads
from app.access import current_user
from app.api.editions import PART_ON_AN_OWN_KEY, go_on_lanes, go_on_view, standing_of, told_stop_code
from app.pdf_pages import (
    TriedBefore,
    count_pages,
    draw_page,
    heavy_marker,
    is_whole,
    kept_picture,
    picture_name,
    render_pdf_page,
    tried_before,
    unless_tried,
    unnamed_disk_faults,
)
from app.pdf_process import PAGE_LIMIT_S, PdfProcessDied, PdfTooHeavy, in_pdf_process
from app.pairs import PAIRS
from app.preflight import OWN_KEY_MB_PER_PAGE, OWN_KEY_MB_TO_READ, build_preflight, most_pages
from app.documents import BookSource, Edition, GenerationJob, LibraryBook, User, as_utc, utcnow
from app.jobs.own_key_run import from_a_browser
from app.jobs.parse import end_reading
from app.links import link_of
from app.scope import ScopeError, page_words, resolve_scope
from app.settings import get_settings
from app.turns import own_turn
from app.writes import RowGone, write_fields

router = APIRouter()
T = TypeVar("T")

_OBJECT_ID = re.compile(r"^[0-9a-f]{24}$")
# A row can be without its job for a moment: its upload is still writing the file, or is about to make the job.
_BEING_ADDED = timedelta(minutes=1)


def book_view(book: LibraryBook, viewer: Optional[User], owner: Optional[User], *, saved: bool = False) -> dict:
    """The book as the shelf and the book page show it. `viewer` is who asks (None: a guest) and `owner` the
    person who owns the book (None: nobody, or not loaded; see `owners_of`). An `owner` who is not the book's
    owner is ignored. `saved`: whether the viewer saved it (`saves.saved_among`), which nobody can do with their own."""
    if owner is not None and str(owner.id) != book.owner_id:
        owner = None
    is_sample = access.is_sample_book(book, owner)
    return {
        "id": str(book.id),
        **access.told_titles(book, viewer),
        "author": book.author,
        "status": book.status,
        # What went wrong reading the PDF is for the people who may edit the book; the field stays, empty.
        "error": book.error if access.can_edit(book, viewer) else None,
        "page_count": book.page_count,
        "word_count": book.word_count,
        "section_count": book.section_count,
        "parser": book.parser,
        "parse_job_id": book.parse_job_id,
        "created_at": book.created_at.isoformat(),
        "is_sample": is_sample,
        "owner_handle": owner.handle if owner is not None else None,
        # What the switch says. A book can be "public" here and be seen by nobody yet: then it is ``undrawn``.
        "visibility": "private" if access.is_closed(book) else "public",
        # Why a book that its owner made public is private all the same. Only for the people who may edit the book.
        "hidden": book.hidden_at is not None and access.can_edit(book, viewer),
        # Its first page was never drawn, so nobody but the people who may edit the book finds it, whatever the switch says.
        "undrawn": access.is_undrawn(book),
        # The edition that the feed and the preview pictures are of (app/feed.py), for the pages that a shared link opens. None:
        # there is none yet. It is what the row says: whether the book still has that edition is not looked up here.
        "feed_edition_id": book.feed_edition_id,
        "mine": access.owns(book, viewer),
        "saved": saved,
        "can_edit": access.can_edit(book, viewer),
        "can_make": access.can_start_run(book, viewer),
        "can_see_source": access.can_see_source(book, viewer, is_sample=is_sample),
        # The secret link is for who has the book. Nobody else is told that there is such a thing: the field is not there.
        **({"link": book.share_link} if access.owns(book, viewer) else {}),
    }


# What no page of a secret link shows, so it is not told to who has only the link: the PDF's numbers, the names of all its
# sections and the day it was added. The shape of the answer stays.
_NOT_BY_LINK = {
    "page_count": 0, "word_count": 0, "section_count": 0, "parser": "", "parse_job_id": None, "created_at": "",
    "sections": [], "page_words": [],
}  # fmt: skip


async def owners_of(books: list[LibraryBook]) -> dict[str, User]:
    """The owners of these books in one query, by user id (a string). Books with no owner add nothing."""
    ids = {ObjectId(book.owner_id) for book in books if book.owner_id and _OBJECT_ID.match(book.owner_id)}
    if not ids:
        return {}
    return {str(user.id): user for user in await User.find({"_id": {"$in": list(ids)}}).to_list()}


@router.post("/upload")
async def upload_pdf(request: Request, user: Optional[User] = Depends(current_user)) -> dict:
    # No `File(...)` parameter: FastAPI would read the whole body before knowing who sends it, and with no limit.
    user = access.require_maker(user)
    try:
        with uploads.open_upload(user, utcnow()):  # what costs nothing to know is refused before the body is read
            file = await uploads.read_upload_form(request, get_settings().max_pdf_size_mb * 1024 * 1024)
            try:
                return await _add_book(user, file)
            finally:
                await file.close()
    except uploads.UploadRefused as refused:
        raise HTTPException(status_code=refused.status_code, detail=refused.message) from None


def _cached(book: LibraryBook, user: User) -> dict:
    return {"book": book_view(book, user, user), "job_id": book.parse_job_id, "cached": True}


async def _being_added(book: LibraryBook) -> bool:
    if utcnow() - as_utc(book.updated_at) >= _BEING_ADDED:
        return False
    job_id = book.parse_job_id
    if not job_id or not ObjectId.is_valid(job_id):
        return True
    return not await GenerationJob.get_motor_collection().count_documents({"_id": ObjectId(job_id)}, limit=1)


async def _repair(book: LibraryBook, file: UploadFile, pdf_path: Path) -> None:
    """The person of this book has sent its PDF again, and the stored one is broken or gone: they are who sees that."""
    uploads.require_room()
    await uploads.store(file, pdf_path)
    # what came of the broken file: marks of pages that were too heavy, pictures that an earlier release kept, a count
    await asyncio.to_thread(shutil.rmtree, _cache_folder(book), ignore_errors=True)
    there = await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"counted_pages": None}})
    # After the file, as with a new book. A deletion that is still under way looks at the file again at its end.
    if not there.matched_count:
        await deletion.remove_pdf_if_unused(book)  # not when another book or a kept one has it
        raise HTTPException(status_code=404, detail="Book not found")


async def _add_book(user: User, file: UploadFile) -> dict:
    me = str(user.id)
    settings = get_settings()
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")
    pdf_hash = await uploads.measure(file, settings.max_pdf_size_mb * 1024 * 1024)
    # One person holds a PDF once; the same PDF from someone else is another book.
    existing = await LibraryBook.find_one(LibraryBook.owner_id == me, LibraryBook.pdf_hash == pdf_hash)
    if existing is None and access.is_site_owner(user):
        # A book with no owner counts as the site owner's: until the migration it still holds the PDF's hash, and
        # a second row with that hash would hit the old unique index.
        existing = await LibraryBook.find_one({"owner_id": None, "pdf_hash": pdf_hash})
    if existing is not None and existing.status in ("parsing", "uploaded") and not await _being_added(existing):
        await end_reading(str(existing.id), existing.parse_job_id)  # a job that is over, or gone, may have left it there
        existing = await LibraryBook.get(existing.id)
    pdf_path = settings.pdf_dir / f"{pdf_hash}.pdf"
    if existing is not None and existing.status in ("parsed", "parsing", "uploaded"):
        if not await asyncio.to_thread(is_whole, pdf_path):
            await _repair(existing, file, pdf_path)
        return _cached(existing, user)

    uploads.require_room()
    taken_at = utcnow()
    await uploads.take_upload(user, taken_at)  # given back when another send of the same file got there first
    await uploads.store(file, pdf_path)

    if existing is None:
        name = uploads.clean_file_name(file.filename)
        stem = Path(name).stem.replace("_", " ").replace("-", " ").strip()
        existing = LibraryBook(
            title=stem or "Untitled",
            title_from_file=True,
            original_filename=name,
            pdf_hash=pdf_hash,
            pdf_path=str(pdf_path),
            owner_id=me,
            visibility=user.default_visibility,
        )
        try:
            existing.hidden_at = await hiding.from_the_start(user, pdf_hash)
            await existing.insert()
        except DuplicateKeyError:  # the same person sent the same file twice at once: answer with the book that won
            won = await LibraryBook.find_one(LibraryBook.owner_id == me, LibraryBook.pdf_hash == pdf_hash)
            if won is None:
                await deletion.remove_pdf_if_unused(existing)
                raise
            await uploads.give_back_upload(user, taken_at)
            return _cached(won, user)
        except Exception:
            await deletion.remove_pdf_if_unused(existing)  # no row, so nothing would ever remove the file
            raise
        # Again: another person's deletion may have removed the shared file before this row held it.
        await uploads.store(file, pdf_path)
    job = GenerationJob(
        id=PydanticObjectId(), kind="parse", book_id=str(existing.id), message="Waiting to read the PDF", started_by=me
    )
    # The book first: a job can be taken and ended the moment it is there, and nothing is written over its result.
    # Only the row as it was seen is written: of two sends at once, one starts a reading.
    fields = {"status": "uploaded", "error": None, "parse_job_id": str(job.id), "updated_at": utcnow()}
    written = await LibraryBook.get_motor_collection().update_one(
        {"_id": existing.id, "status": existing.status, "parse_job_id": existing.parse_job_id}, {"$set": fields}
    )
    if not written.matched_count:
        row = await LibraryBook.get(existing.id)
        if row is None:
            await deletion.remove_pdf_if_unused(existing)  # the file this request may have written back
            raise HTTPException(status_code=404, detail="Book not found")
        await uploads.give_back_upload(user, taken_at)
        return _cached(row, user)
    for key, value in fields.items():
        setattr(existing, key, value)
    try:
        await job.insert()
    except Exception:
        await end_reading(str(existing.id), str(job.id))
        raise
    if not await LibraryBook.get_motor_collection().count_documents({"_id": existing.id}, limit=1):
        await job.delete()  # no job is left for a book that was deleted meanwhile
        await deletion.remove_pdf_if_unused(existing)
        raise HTTPException(status_code=404, detail="Book not found")
    if await User.get(user.id) is None:  # the account was deleted while the book was being added
        await deletion.delete_book(existing)
        raise HTTPException(status_code=401, detail="Sign in first.")
    return {"book": book_view(existing, user, user), "job_id": str(job.id), "cached": False}


async def _is_saved(book: LibraryBook, user: Optional[User]) -> bool:
    return not access.owns(book, user) and bool(await saves.saved_among(user, [str(book.id)]))


async def _in_the_feed(books: list[LibraryBook]) -> dict[tuple[str, Optional[str]], Edition]:
    """The editions that the feed shows of these books, by book and edition: one question for all of them."""
    ids = [ObjectId(book.feed_edition_id) for book in books if ObjectId.is_valid(book.feed_edition_id or "")]
    found = await Edition.find({"_id": {"$in": ids}}).to_list() if ids else []
    return {(edition.book_id, str(edition.id)): edition for edition in found}


@router.get("/books")
async def list_books(
    scope: Literal["mine", "public", "saved"] = "mine", user: Optional[User] = Depends(current_user)
) -> list[dict]:
    if scope == "saved":
        books = await saves.saved_books(access.require_user(user))
        saved = {str(book.id) for book in books}
    else:
        books = await access.books_for(user, scope)
        saved = await saves.saved_among(user, [str(book.id) for book in books if not access.owns(book, user)])
    owners = await owners_of(books)
    standing = standing_of(user) if user is not None else None
    # A manga of somebody else stands there with what is drawn, as in the feed, also while its maker has the next part made.
    drawn = await _in_the_feed([book for book in books if not access.owns(book, user)])
    out = []
    for book in books:
        if book.owner_id and book.owner_id not in owners:  # the owner's row is gone (see access.owner_missing)
            continue
        view = book_view(book, user, owners.get(book.owner_id or ""), saved=str(book.id) in saved)
        view.pop("link", None)  # no list names one, also not to its maker: the book's own page does
        latest = drawn.get((str(book.id), book.feed_edition_id))
        if latest is None:
            latest = await Edition.find(Edition.book_id == str(book.id)).sort("-created_at").first_or_none()
        view["latest_edition"] = (
            {
                "id": str(latest.id),
                "status": latest.status,
                "page_total": latest.page_total,
                "pages_accepted": latest.pages_accepted,
                "pages_failed": latest.pages_failed,
                # Only the code: the shelf band says why the drawing stopped (D11). Only for the people who may edit
                # the book: the reader views carry no provider text, and neither does the shelf.
                "provider_stop": {"code": told_stop_code(latest, site_owner=access.is_site_owner(user))}
                if latest.provider_stop and access.can_edit(book, user)
                else None,
                # A complete manga has no press on its card: what "Draw this page again" would be told is on its edition.
                "go_on": await go_on_view(latest, book, user, standing)
                if user is not None and latest.status != "complete"
                else None,
                "go_on_lanes": await go_on_lanes(latest, book, user) if user is not None and latest.status != "complete" else None,
            }
            if latest
            else None
        )
        out.append(view)
    return out


@router.get("/books/{book_id}")
async def get_book(
    book_id: str, user: Optional[User] = Depends(current_user), link: Optional[str] = Depends(link_of)
) -> dict:
    book = await access.book_for_read(book_id, user, link)
    owner = (await owners_of([book])).get(book.owner_id or "")
    view = book_view(book, user, owner, saved=await _is_saved(book, user))
    if access.only_by_link(book, user):
        return view | _NOT_BY_LINK
    source = await BookSource.find_one(BookSource.book_id == str(book.id))
    view["sections"] = (
        [
            {k: s[k] for k in ("id", "title", "page_start", "page_end", "word_count")}
            for s in source.sections
        ]
        if source
        else []
    )
    # Words per PDF page (index = PDF page - 1), for the page-range meter. See app/scope.py.
    view["page_words"] = page_words(source.units, book.page_count) if source else []
    if access.can_edit(book, user):  # for the book page's "Remove this book" (see remove_book)
        view["can_remove"] = await _can_remove(book, user)
    return view


async def _can_remove(book: LibraryBook, user: Optional[User]) -> bool:
    """The person who has the book, unless it is the installed sample: that one stays, whoever holds it."""
    return access.owns(book, user) and not await samples.is_installed_sample(book)


@router.get("/books/{book_id}/preflight")
async def preflight(
    book_id: str,
    user: Optional[User] = Depends(current_user),
    section_ids: str | None = Query(None, description="Comma-separated section ids, for example s1,s2"),
    page_from: int | None = Query(None),
    page_to: int | None = Query(None),
    continue_from: str | None = Query(None, max_length=40, description="The part that this text would come after"),
) -> dict:
    """Size, limits and a cost/time range, shown before Generate. No model call, no spend.

    With ``section_ids`` or ``page_from`` and ``page_to`` the numbers are those of that scope
    (D19: the limits apply to the scope). Without them the numbers are those of the whole book.

    For the book's editors only: the estimate is the maker's, a reader is told nothing of it (404, like the PDF).
    """
    book = await access.book_for_read(book_id, user)
    if not access.can_edit(book, user):
        raise HTTPException(status_code=404, detail="Not found")
    if book.status != "parsed":
        raise HTTPException(status_code=409, detail="The book is not parsed yet, so it cannot be measured")
    if section_ids is None and page_from is None and page_to is None:
        estimate = build_preflight(str(book.id), book.page_count, book.word_count, book.section_count, get_settings())
        return estimate | {"free": await _free_start(book, user, estimate, continue_from), "own_key": _own_key_start(book, user, estimate)}
    source = await BookSource.find_one(BookSource.book_id == str(book.id))
    if source is None:
        raise HTTPException(status_code=409, detail="The book has no parsed text, so it cannot be measured")
    ids = [part.strip() for part in section_ids.split(",") if part.strip()] if section_ids is not None else None
    try:
        resolved = resolve_scope(source.sections, source.units, book.page_count, section_ids=ids, page_from=page_from, page_to=page_to)
    except ScopeError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    estimate = build_preflight(
        str(book.id), resolved.pdf_pages, resolved.words, len(resolved.sections), get_settings(), scope=resolved.scope
    )
    return estimate | {"free": await _free_start(book, user, estimate, continue_from), "own_key": _own_key_start(book, user, estimate)}


async def _free_start(book: LibraryBook, user: Optional[User], estimate: dict, part_before: Optional[str] = None) -> Optional[dict]:
    """Whether a free run of this text could start now, and how many pages it would draw at most. None for the site
    owner and for a person who cannot make this manga. It decides nothing: ``app/starts.py`` asks again at the press."""
    if user is None or access.is_site_owner(user) or not access.can_start_run(book, user):
        return None
    this_book = {"_id": ObjectId(part_before), "book_id": str(book.id)} if ObjectId.is_valid(part_before or "") else None
    needs_own_key = this_book and await Edition.find_one(this_book) is not None and await from_a_browser(after=part_before)
    text = (estimate["source_words"], estimate["sections"], free_pages.pages_left(user))
    usd = starts.cost_of_all(*text)  # the door's own
    if needs_own_key:
        no = free_pages.Refusal("OWN_KEY_NEEDED", PART_ON_AN_OWN_KEY)
    else:
        no = await free_pages.why_not(user, str(book.id), usd, utcnow())
    return {
        "pages": most_pages(*text),
        "can_start": no is None,
        "code": no.code if no else None,
        "message": no.message if no else None,
        "resets_at": no.resets_at.isoformat() if no and no.resets_at else None,
    }


def _own_key_start(book: LibraryBook, user: Optional[User], estimate: dict) -> Optional[dict]:
    """What drawing this text with a key of their own would cost a person, and how much of their connection it takes. None
    for who cannot do that with this book."""
    if not access.can_use_own_key(user) or not access.can_start_run(book, user):
        return None
    pair = next(iter(PAIRS.values()))  # the one there is. The measured runs were drawn with its model
    cost, pages = pair.estimate(estimate["estimated_cost_usd"]), estimate["estimated_manga_pages"]
    return {
        "pair": pair.id,
        "label": pair.label,
        "low_usd": cost["low"],
        "high_usd": cost["high"],
        "data_mb": OWN_KEY_MB_TO_READ + OWN_KEY_MB_PER_PAGE * pages["high"],
    }


# The page image depends on who asks (the source is for the maker, or everyone for a sample): never a shared cache, and
# the browser asks every time, so that a removed book or a sign-out takes its pages away here too (see pdf_page).
_PAGE_HEADERS = {"Cache-Control": "private, no-cache", "Vary": "Cookie"}


def _pdf_path(book: LibraryBook) -> Path:
    path = Path(book.pdf_path)
    settings = get_settings()
    with unnamed_disk_faults():
        # Only ever serve PDFs stored by upload, never an arbitrary path.
        if path.parent.resolve() != settings.pdf_dir.resolve() or not path.is_file():
            raise HTTPException(status_code=404, detail="PDF not found")
    return path


async def _refuse_what_was_too_heavy(marker: Path) -> None:
    if await asyncio.to_thread(tried_before, marker):
        raise TriedBefore("it was tried before")


async def _from_the_pdf(book: LibraryBook, marker: Path, function: Callable[..., T], *args: Any) -> T:
    """``function(*args)`` in the PDF process. What is too heavy is marked, so that it is tried once: a try can take the
    whole time limit, and everybody waits."""
    await _refuse_what_was_too_heavy(marker)
    try:
        answer = await in_pdf_process(unless_tried, marker, function, *args, limit_s=PAGE_LIMIT_S)
    except (TriedBefore, PdfProcessDied):
        raise
    except PdfTooHeavy:
        with contextlib.suppress(OSError):
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.touch()
        await _still_there(book)
        raise
    await _still_there(book)
    return answer


async def _still_there(book: LibraryBook) -> None:
    """The book may have been deleted, or cut loose, while its PDF was open: then nothing of it stays in the cache."""
    if not await LibraryBook.get_motor_collection().count_documents({"_id": book.id}, limit=1):
        shutil.rmtree(_cache_folder(book), ignore_errors=True)
        raise HTTPException(status_code=404, detail="Book not found")


def _cache_folder(book: LibraryBook) -> Path:
    return get_settings().cache_dir / str(book.id)


async def _page_total(book: LibraryBook, user: Optional[User], request: Request) -> Optional[int]:
    """How many pages the PDF has. The PDF of a book that was never read, or could not be, is asked once. None: it is
    gone."""
    if book.page_count:
        return book.page_count
    if book.counted_pages is not None:
        return book.counted_pages
    marker = _cache_folder(book) / "count.heavy"
    await _refuse_what_was_too_heavy(marker)
    books = LibraryBook.get_motor_collection()
    async with own_turn(user, request):
        row = await books.find_one({"_id": book.id}, {"page_count": 1, "counted_pages": 1}) or {}
        total = row.get("page_count") or row.get("counted_pages")  # a request before this one may have counted them
        if total is None:
            total = await _from_the_pdf(book, marker, count_pages, _pdf_path(book))
            if total is not None:
                needs_it = {"_id": book.id, "page_count": 0, "counted_pages": None}
                await books.update_one(needs_it, {"$set": {"counted_pages": total}})
    return total


@router.get("/books/{book_id}/pdf/info")
async def pdf_info(book_id: str, request: Request, user: Optional[User] = Depends(current_user)) -> dict:
    book = await access.book_for_read(book_id, user)
    await access.require_source(book, user)
    _pdf_path(book)  # 404 when the file is not there, whatever the book says
    total = await _page_total(book, user, request)
    if total is None:
        raise HTTPException(status_code=404, detail="PDF not found")
    return {"book_id": book_id, "title": access.shown_title(book, user), "total_pages": total}


@router.get("/books/{book_id}/pdf/page/{page_num}")
async def pdf_page(book_id: str, page_num: int, request: Request, user: Optional[User] = Depends(current_user)):
    if page_num < 1:
        raise HTTPException(status_code=400, detail="Bad page number")
    book = await access.book_for_read(book_id, user)
    await access.require_source(book, user)
    total = await _page_total(book, user, request)  # before any path is built from the number
    if total is None or page_num > total:
        raise HTTPException(status_code=404, detail="Page out of range")
    cache = _cache_folder(book) / picture_name(page_num)
    etag = f'"{book.pdf_hash}-{page_num}-{cache.name}"'  # what the picture is made from, never where it is
    headers = _PAGE_HEADERS | {"ETag": etag}
    # who may see it was checked above; a browser that holds this picture is told so, and nothing is read or drawn
    if etag in (t.strip().removeprefix("W/") for t in request.headers.get("if-none-match", "").split(",")):
        return Response(status_code=304, headers=headers)
    png = await asyncio.to_thread(kept_picture, cache)
    if png is None:
        marker = heavy_marker(cache)
        await _refuse_what_was_too_heavy(marker)
        async with own_turn(user, request):
            png = await asyncio.to_thread(kept_picture, cache)  # a request before this one may have drawn it
            if png is None:
                pdf, keep_free = _pdf_path(book), uploads.keep_free_of_pictures()
                if await asyncio.to_thread(is_whole, pdf):
                    png = await _from_the_pdf(book, marker, draw_page, pdf, cache, page_num, keep_free)
                else:  # a page can be blank then: kept nowhere, so that it is right once the PDF is repaired
                    png = await _from_the_pdf(book, marker, render_pdf_page, pdf, page_num)
                    headers = {"Cache-Control": "no-store"}
    if png is None:
        raise HTTPException(status_code=404, detail="Page out of range")
    # Plain bytes, not FileResponse: it takes a long time over a long Range header, from anyone who may see the page.
    return Response(png, media_type="image/png", headers=headers)


class VisibilityBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    visibility: Literal["public", "private"]


@router.post("/books/{book_id}/visibility", dependencies=[Depends(links.kept_by_no_cache)])
async def set_visibility(book_id: str, body: VisibilityBody, user: Optional[User] = Depends(current_user)) -> dict:
    book = await access.book_for_write(book_id, user)
    if body.visibility == "public" and not access.owns(book, user):  # the site owner may only make a member's book private
        raise HTTPException(status_code=403, detail="Only the person who made this book can make it public.")
    ended = links.NO_LINK if body.visibility == "private" else {}
    try:
        await write_fields(book, visibility=body.visibility, **ended, updated_at=utcnow())
    except RowGone:
        raise HTTPException(status_code=404, detail="Book not found") from None
    owner = (await owners_of([book])).get(book.owner_id or "")
    return book_view(book, user, owner, saved=await _is_saved(book, user))


class LinkBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    on: bool


@router.post("/books/{book_id}/link", dependencies=[Depends(links.kept_by_no_cache)])
async def set_link(book_id: str, body: LinkBody, user: Optional[User] = Depends(current_user)) -> dict:
    """Make the secret link of a private manga, or turn it off. On again gives the same link. Only the person who has the
    book: not the site owner on a member's."""
    book = await access.book_for_read(book_id, user)
    user = access.require_user(user)
    if not access.owns(book, user):
        raise HTTPException(status_code=403, detail="Only the person who made this manga can make a secret link to it.")
    if not access.is_closed(book):
        raise HTTPException(status_code=409, detail="This manga is public. Share its normal link.")
    try:
        link, card = await links.set_link(book, body.on)
    except RowGone:
        raise HTTPException(status_code=404, detail="Book not found") from None
    return {"link": link, "card": card}


@router.get("/links/me")
async def read_link(link: Optional[str] = Depends(link_of)) -> dict:
    """Which book the link of this request opens, and the address of its preview picture."""
    book = await access.book_for_link(link)
    return {"book_id": str(book.id), "card": book.share_card}


class SaveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    saved: bool


@router.post("/books/{book_id}/save")
async def save_book(book_id: str, body: SaveBody, user: Optional[User] = Depends(current_user)) -> dict:
    """Put somebody else's public manga on one's own shelf, or take it off. Taking it off looks at no book and is always
    answered the same: a person can do it when the book was hidden meanwhile, and is not told that it was."""
    user = access.require_user(user)
    if body.saved:
        book = await access.book_for_read(book_id, user)
        if access.owns(book, user):
            raise HTTPException(status_code=409, detail="This manga is already on your shelf.")
        if not access.can_save(book, user):
            raise HTTPException(status_code=404, detail="Book not found")
    try:
        await saves.set_saved(str(user.id), book_id, body.saved)
    except RowGone:
        raise HTTPException(status_code=404, detail="Book not found") from None
    return {"saved": body.saved}


@router.post("/books/{book_id}/remove")
async def remove_book(book_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Take one book off its person's shelf, with what deleting the account does for it (``deletion.let_go``): a
    processed book is kept with no owner, another is deleted. Only the person who has the book: not the site owner on
    a member's. The installed sample is removed by nobody."""
    book = await access.book_for_read(book_id, user)
    user = access.require_user(user)
    if not access.owns(book, user):
        raise HTTPException(status_code=403, detail="Only the person who made this manga can remove it.")
    if not await _can_remove(book, user):
        raise HTTPException(status_code=409, detail="The sample book can't be removed.")
    await deletion.let_go(book)
    return {"ok": True}
