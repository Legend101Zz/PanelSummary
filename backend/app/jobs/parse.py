"""Parse job: PDF → sections + page-true source units (idempotent per book)."""

from __future__ import annotations

import asyncio
import logging
from typing import Optional

import bson
from bson import ObjectId

from app.documents import BookSource, GenerationJob, LibraryBook, utcnow
from app.jobs.runner import BookGone, JobCancelled, JobContext, still_mine
from app.pdf_process import READ_LIMIT_S, PdfBusy, PdfProcessDown, PdfTooHeavy, in_pdf_process
from app.sources.pdf_source import LockedPdfError, NoTextError, ParsedSource, TooManyPagesError, parse_pdf
from app.writes import RowGone, write_fields

logger = logging.getLogger(__name__)

TOO_HEAVY = "This PDF is too heavy to read. Try a smaller or simpler one."
DAMAGED = "We could not read this PDF. It may be damaged."
NOT_NOW = "We could not read this PDF right now. Upload it again in a few minutes."
TRY_AGAIN_S = 1
MAX_SOURCE_BYTES = 16 * 1024 * 1024 - 1024  # the database takes 16 MB in one row; the rest is for its id and its date
# How often one job is taken up: a PDF that takes the runner down every time is not read for ever.
MAX_READINGS = 4  # the first take and three restarts


async def end_reading(book_id: str, job_id: Optional[str], ending: Optional[ObjectId] = None) -> None:
    """A book whose reading is over does not stay on "uploaded" or "parsing". ``job_id`` is the reading that is over:
    only a book that names it, or no job, is changed, so a newer reading is left alone. ``ending`` is the job that ends
    right now and still says running. While another reading job of the book waits or runs, nothing happens."""
    if not ObjectId.is_valid(book_id):
        return
    another = {"book_id": book_id, "kind": "parse", "status": {"$in": ["queued", "running"]}, "_id": {"$ne": ending}}
    if await GenerationJob.get_motor_collection().count_documents(another, limit=1):
        return
    await LibraryBook.get_motor_collection().update_one(
        {"_id": ObjectId(book_id), "status": {"$in": ["uploaded", "parsing"]}, "parse_job_id": {"$in": [job_id, None, ""]}},
        {"$set": {"status": "failed", "error": NOT_NOW, "updated_at": utcnow()}},
    )


async def _update_book(book: LibraryBook, **fields) -> None:
    """Write fields of the book row (never inserts). A book that was deleted while its PDF was being read ends the
    job quietly."""
    try:
        await write_fields(book, updated_at=utcnow(), **fields)
    except RowGone:
        raise BookGone() from None


async def _read(ctx: JobContext, pdf_path: str) -> ParsedSource:
    """The PDF, read in the PDF process, so that the heartbeat of the job goes on. A job that is cancelled ends it."""
    while True:
        ctx.check_cancel()
        reading = asyncio.create_task(in_pdf_process(parse_pdf, pdf_path, limit_s=READ_LIMIT_S))
        cancelled = asyncio.create_task(ctx.cancelled.wait())
        try:
            await asyncio.wait({reading, cancelled}, return_when=asyncio.FIRST_COMPLETED)
            if not reading.done():
                raise JobCancelled()
            return reading.result()
        except PdfBusy:
            # Nothing is wrong with the PDF. Most likely the runner is being stopped, and its process went first: then
            # the job stays as it is, and the next runner takes it up.
            await asyncio.sleep(TRY_AGAIN_S)
        finally:
            reading.cancel()
            cancelled.cancel()


def _why_not_read(ctx: JobContext, error: Exception) -> str:
    """What the person is told. An error nobody expected goes to the log, without the file it was about."""
    if isinstance(error, (NoTextError, LockedPdfError, TooManyPagesError)):
        return str(error)
    if isinstance(error, PdfTooHeavy):
        return TOO_HEAVY
    if isinstance(error, PdfProcessDown):  # logged where it happened; the PDF was never opened
        return NOT_NOW
    our_fault = isinstance(error, OSError)  # the stored file is gone or cannot be read: the next upload writes it again
    if our_fault:  # its text and its traceback name the file
        technical = f"{type(error).__name__}: {error.strerror}"
    else:
        technical = "\n".join([f"{type(error).__name__}: {error}", *getattr(error, "__notes__", [])])
    logger.warning("[parse %s] the PDF could not be read: %s", ctx.job.id, technical)
    return NOT_NOW if our_fault else DAMAGED


async def _fail(book: LibraryBook, why: str) -> tuple[str, str]:
    await _update_book(book, status="failed", error=why)
    return "failed", why


async def _lease_is_kept(ctx: JobContext) -> None:
    """Before what was read, or why it was not, is written: another runner may hold the job by now."""
    if not await still_mine(ctx.job.id):
        raise JobCancelled()


async def run_parse_job(ctx: JobContext) -> tuple[str, str]:
    book = await LibraryBook.get(ctx.job.book_id)
    if book is None:
        raise BookGone()
    existing = await BookSource.find_one(BookSource.book_id == str(book.id))
    if existing is not None and book.status == "parsed":
        return "succeeded", "Already parsed"
    if ctx.job.attempts > MAX_READINGS:
        return "failed", NOT_NOW  # the runner ends the book

    await _update_book(book, status="parsing")
    await ctx.event("parsing", "Reading the PDF")
    try:
        parsed = await _read(ctx, book.pdf_path)
    except JobCancelled:
        raise
    except Exception as error:  # noqa: BLE001 - whatever it is, the book does not stay on "parsing"
        await _lease_is_kept(ctx)
        return await _fail(book, _why_not_read(ctx, error))

    await _lease_is_kept(ctx)
    data = parsed.to_dict()
    source = {
        "parser": parsed.parser,
        "content_hash": parsed.content_hash,
        "title": parsed.title,
        "author": parsed.author,
        "page_count": parsed.page_count,
        "word_count": parsed.word_count,
        "sections": data["sections"],
        "units": data["units"],
    }
    if len(bson.encode(source)) > MAX_SOURCE_BYTES:
        return await _fail(book, TOO_HEAVY)
    # The source is made only for a book that is still there.
    if not await LibraryBook.get_motor_collection().count_documents({"_id": book.id}, limit=1):
        raise BookGone()
    await BookSource.get_motor_collection().update_one(
        {"book_id": str(book.id)},
        {"$set": source, "$setOnInsert": {"created_at": utcnow()}},
        upsert=True,
    )

    title = parsed.title.strip()
    try:
        await _update_book(
            book,
            # With no title the row keeps the one it has: the name of the file.
            **({"title": title, "title_from_file": False} if title else {"title_from_file": True}),
            author=parsed.author,
            page_count=parsed.page_count,
            word_count=parsed.word_count,
            section_count=len(parsed.sections),
            parser=parsed.parser,
            status="parsed",
            error=None,
        )
    except BookGone:
        await BookSource.get_motor_collection().delete_many({"book_id": str(book.id)})  # the source made just above
        raise
    message = f"Parsed {parsed.page_count} pages into {len(parsed.sections)} sections and {len(parsed.units)} source units"
    await ctx.event("parsed", message)
    return "succeeded", message
