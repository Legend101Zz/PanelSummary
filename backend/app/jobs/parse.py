"""Parse job: PDF → sections + page-true source units (idempotent per book)."""

from __future__ import annotations

import asyncio

from app.documents import BookSource, LibraryBook, utcnow
from app.jobs.runner import BookGone, JobContext
from app.sources.pdf_source import NoTextError, parse_pdf
from app.writes import RowGone, write_fields


async def _update_book(book: LibraryBook, **fields) -> None:
    """Write fields of the book row (never inserts). A book that was deleted while its PDF was being read ends the
    job quietly."""
    try:
        await write_fields(book, updated_at=utcnow(), **fields)
    except RowGone:
        raise BookGone() from None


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
        parsed = await asyncio.to_thread(parse_pdf, book.pdf_path)
    except NoTextError as error:
        await _update_book(book, status="failed", error=str(error))
        return "failed", str(error)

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
