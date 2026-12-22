"""Parse job: PDF → sections + page-true source units (idempotent per book)."""

from __future__ import annotations

import asyncio
import logging

from app.documents import BookSource, LibraryBook, utcnow
from app.jobs.runner import BookGone, JobCancelled, JobContext
from app.pdf_process import READ_LIMIT_S, PdfBusy, PdfProcessDown, PdfTooHeavy, in_pdf_process
from app.sources.pdf_source import LockedPdfError, NoTextError, ParsedSource, parse_pdf
from app.writes import RowGone, write_fields

logger = logging.getLogger(__name__)

TOO_HEAVY = "This PDF is too heavy to read. Try a smaller or simpler one."
DAMAGED = "We could not read this PDF. It may be damaged."
NOT_NOW = "We could not read this PDF right now. Upload it again in a few minutes."
TRY_AGAIN_S = 1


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
    if isinstance(error, (NoTextError, LockedPdfError)):
        return str(error)
    if isinstance(error, PdfTooHeavy):
        return TOO_HEAVY
    if isinstance(error, PdfProcessDown):  # logged where it happened; the PDF was never opened
        return NOT_NOW
    if isinstance(error, OSError):  # its text and its traceback name the file
        technical = f"{type(error).__name__}: {error.strerror}"
    else:
        technical = "\n".join([f"{type(error).__name__}: {error}", *getattr(error, "__notes__", [])])
    logger.warning("[parse %s] the PDF could not be read: %s", ctx.job.id, technical)
    return DAMAGED


async def run_parse_job(ctx: JobContext) -> tuple[str, str]:
    book = await LibraryBook.get(ctx.job.book_id)
    if book is None:
        raise BookGone()
    existing = await BookSource.find_one(BookSource.book_id == str(book.id))
    if existing is not None and book.status == "parsed":
        return "succeeded", "Already parsed"

    await _update_book(book, status="parsing")
    await ctx.event("parsing", "Reading the PDF")
    try:
        parsed = await _read(ctx, book.pdf_path)
    except JobCancelled:
        raise
    except Exception as error:  # noqa: BLE001 - whatever it is, the book does not stay on "parsing"
        why = _why_not_read(ctx, error)
        await _update_book(book, status="failed", error=why)
        return "failed", why

    data = parsed.to_dict()
    # The source is made only for a book that is still there.
    if not await LibraryBook.get_motor_collection().count_documents({"_id": book.id}, limit=1):
        raise BookGone()
    await BookSource.get_motor_collection().update_one(
        {"book_id": str(book.id)},
        {
            "$set": {
                "parser": parsed.parser,
                "content_hash": parsed.content_hash,
                "title": parsed.title,
                "author": parsed.author,
                "page_count": parsed.page_count,
                "word_count": parsed.word_count,
                "sections": data["sections"],
                "units": data["units"],
            },
            "$setOnInsert": {"created_at": utcnow()},
        },
        upsert=True,
    )

    try:
        await _update_book(
            book,
            title=parsed.title or book.title,
            author=parsed.author or book.author,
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
