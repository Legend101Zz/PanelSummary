"""Parse job: PDF → sections + page-true source units (idempotent per book)."""

from __future__ import annotations

import asyncio

from app.documents import BookSource, LibraryBook, utcnow
from app.jobs.runner import BookGone, JobContext
from app.sources.pdf_source import NoTextError, parse_pdf


async def _update_book(book: LibraryBook, **fields) -> None:
    """Write fields of the book row. Never inserts: ``save()`` is an upsert and would bring back a book that was
    deleted while its PDF was being read. A book that is gone ends the job quietly."""
    fields["updated_at"] = utcnow()
    for key, value in fields.items():
        setattr(book, key, value)
    result = await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": fields})
    if result.matched_count == 0:
        raise BookGone()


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
    if existing is None:
        existing = BookSource(book_id=str(book.id), parser=parsed.parser, content_hash=parsed.content_hash)
    existing.parser = parsed.parser
    existing.content_hash = parsed.content_hash
    existing.title = parsed.title
    existing.author = parsed.author
    existing.page_count = parsed.page_count
    existing.word_count = parsed.word_count
    existing.sections = data["sections"]
    existing.units = data["units"]
    await existing.save()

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
