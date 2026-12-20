"""Delete a book, and delete a person with everything that is theirs.

Logs name a person by id only: no email, no handle, no name.
"""

from __future__ import annotations

import logging
import shutil
from pathlib import Path

from bson import ObjectId

from app.documents import (
    BookSource,
    BookUnderstanding,
    Edition,
    EditionArtifact,
    EditionPage,
    GenerationJob,
    LibraryBook,
    Session,
    User,
    utcnow,
)
from app.settings import get_settings

log = logging.getLogger(__name__)


async def stop_jobs(book: LibraryBook) -> None:
    """Ask every active job of the book to stop, the way ``POST /editions/{id}/cancel`` does: the flag the runner's
    heartbeat watches is set, and a job that has not started ends at once so that no runner claims it."""
    jobs = GenerationJob.get_motor_collection()
    book_id = str(book.id)
    await jobs.update_many({"book_id": book_id, "status": {"$in": ["queued", "running"]}}, {"$set": {"cancel_requested": True}})
    await jobs.update_many({"book_id": book_id, "status": "queued"}, {"$set": {"status": "cancelled", "finished_at": utcnow()}})


async def _remove_pdf_if_unused(book: LibraryBook) -> None:
    """The file is shared by every book with the same PDF: it goes only when no other book row has that hash (or
    that path), and only when it is a file of our own PDF folder."""
    others = await LibraryBook.get_motor_collection().count_documents(
        {"$or": [{"pdf_hash": book.pdf_hash}, {"pdf_path": book.pdf_path}]}, limit=1
    )
    if others:
        return
    path = Path(book.pdf_path)
    if path.parent.resolve() != get_settings().pdf_dir.resolve():
        return
    path.unlink(missing_ok=True)


async def _delete_dependents(book_id: str, known_edition_ids: list[str] | None = None) -> list[str]:
    """The rows that hang on a book: its jobs, the pages, artifacts and understandings of its editions, the
    editions and the source. The book row itself stays. Answers the ids of the editions it removed rows for: the
    ones still stored, and the ones the caller already knew (a second pass has no edition rows left to look up)."""
    await GenerationJob.get_motor_collection().delete_many({"book_id": book_id})
    edition_ids = [str(row["_id"]) async for row in Edition.get_motor_collection().find({"book_id": book_id}, {"_id": 1})]
    edition_ids += [known for known in known_edition_ids or [] if known not in edition_ids]
    if edition_ids:
        in_editions = {"$in": edition_ids}
        await EditionPage.get_motor_collection().delete_many({"edition_id": in_editions})
        await EditionArtifact.get_motor_collection().delete_many({"edition_id": in_editions})
        await BookUnderstanding.get_motor_collection().delete_many({"edition_id": in_editions})
    await BookUnderstanding.get_motor_collection().delete_many({"book_id": book_id})
    await Edition.get_motor_collection().delete_many({"book_id": book_id})
    await BookSource.get_motor_collection().delete_many({"book_id": book_id})
    return edition_ids


async def delete_book(book: LibraryBook) -> None:
    """Remove the book and all that hangs on it. The book row goes last, so a deletion that stops half way can be run
    again: the book is still there to find. The jobs go first: a running job then loses its lease and stops. A job
    that ends while this runs can still write a row after the first pass (its own guard sees the book until the row
    is gone), so the dependent rows are deleted once more after the book row, for the editions the first pass found
    as well (their rows are gone by then, but a running job's late pages and artifacts still name them)."""
    book_id = str(book.id)
    await stop_jobs(book)
    edition_ids = await _delete_dependents(book_id)
    shutil.rmtree(get_settings().cache_dir / book_id, ignore_errors=True)
    await LibraryBook.get_motor_collection().delete_one({"_id": book.id})
    await _delete_dependents(book_id, edition_ids)
    await _remove_pdf_if_unused(book)


async def _exists(model, object_id: str | None) -> bool:
    if not object_id or not ObjectId.is_valid(object_id):
        return False
    return bool(await model.get_motor_collection().count_documents({"_id": ObjectId(object_id)}, limit=1))


async def sweep_leftovers(job: GenerationJob) -> bool:
    """When the book (or the edition) of a job is gone, remove what is still stored for it: the source, the pages,
    the artifacts and the understandings. A job that was already writing when the book was deleted can leave such rows
    behind. Does nothing, and answers False, while both are there."""
    book_gone = not await _exists(LibraryBook, job.book_id)
    edition_gone = bool(job.edition_id) and not await _exists(Edition, job.edition_id)
    if not (book_gone or edition_gone):
        return False
    if book_gone:
        await BookSource.get_motor_collection().delete_many({"book_id": job.book_id})
        await BookUnderstanding.get_motor_collection().delete_many({"book_id": job.book_id})
    if job.edition_id:
        in_edition = {"edition_id": job.edition_id}
        await EditionPage.get_motor_collection().delete_many(in_edition)
        await EditionArtifact.get_motor_collection().delete_many(in_edition)
        await BookUnderstanding.get_motor_collection().delete_many(in_edition)
    return True


async def _delete_books_of(user_id: str) -> int:
    books = await LibraryBook.find(LibraryBook.owner_id == user_id).to_list()
    for book in books:
        await delete_book(book)
    return len(books)


async def delete_account(user: User) -> dict:
    """Every book of the person, then every session, then the person. A book made while this ran (a request that
    was already on its way) is caught by a second sweep before the person goes."""
    user_id = str(user.id)
    books = await _delete_books_of(user_id)
    sessions = (await Session.get_motor_collection().delete_many({"user_id": user_id})).deleted_count
    books += await _delete_books_of(user_id)
    await User.get_motor_collection().delete_one({"_id": user.id})
    log.info("account deleted user=%s books=%d sessions=%d", user_id, books, sessions)
    return {"books": books, "sessions": sessions}
