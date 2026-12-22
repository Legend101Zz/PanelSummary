"""Delete a book, and delete a person's account.

A deleted account takes everything that names the person. Its processed books (an edition has reading notes) are
kept with no owner and shown to nobody; its other books are deleted. One record of free pages used stays.

Logs name a person by id only: no email, no handle, no name.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Literal, Optional

from bson import ObjectId

from app.accounts import google_id_code
from app.documents import (
    ACTIVE_EDITION_STATUSES,
    BookSource,
    BookUnderstanding,
    Edition,
    EditionArtifact,
    EditionPage,
    FreePagesRecord,
    GenerationJob,
    KeptBook,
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


async def _pdf_is_held(book: LibraryBook) -> bool:
    """A book or a kept book has this hash (or this path)."""
    same = {"$or": [{"pdf_hash": book.pdf_hash}, {"pdf_path": book.pdf_path}]}
    for model in (LibraryBook, KeptBook):
        if await model.get_motor_collection().count_documents(same, limit=1):
            return True
    return False


async def remove_pdf_if_unused(book: LibraryBook) -> None:
    """The file is shared by every book with the same PDF: it goes only when no book and no kept book holds it,
    and only when it is a file of our own PDF folder.

    An upload that finds the file there does not write it, so a new row can come to need it between the count and
    the removal. The file is moved aside first and the rows are counted again: it goes back when one holds it now."""
    path = Path(book.pdf_path)
    if path.parent.resolve() != get_settings().pdf_dir.resolve() or await _pdf_is_held(book):
        return
    aside = path.with_name(f"{path.name}.{uuid.uuid4().hex}.gone")
    try:
        path.rename(aside)
    except FileNotFoundError:
        return
    held = True  # if the second count fails, the file goes back
    try:
        held = await _pdf_is_held(book)
    finally:
        if held and not path.exists():
            os.replace(aside, path)
        else:
            aside.unlink(missing_ok=True)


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
    # again: a page image drawn just before the row went may have been written after the first removal
    shutil.rmtree(get_settings().cache_dir / book_id, ignore_errors=True)
    await _delete_dependents(book_id, edition_ids)
    await remove_pdf_if_unused(book)


async def _edition_ids(book_id: str) -> list[str]:
    return [str(row["_id"]) async for row in Edition.get_motor_collection().find({"book_id": book_id}, {"_id": 1})]


async def _with_reading_notes(edition_ids: list[str]) -> set[str]:
    return set(await EditionArtifact.get_motor_collection().distinct("edition_id", {"edition_id": {"$in": edition_ids}}))


async def is_processed(book: LibraryBook) -> bool:
    """At least one edition of the book has reading notes."""
    return bool(await _with_reading_notes(await _edition_ids(str(book.id))))


async def _cut_loose(book_id: str, removed_before: list[str] | None = None) -> list[str]:
    """Take from a book that is being kept all that names a person or has no use without one: its jobs, the
    editions with no reading notes (and ``removed_before``, whose rows are gone but which a late write may still
    name), the link from each other edition to its job and starter, and the page images. Answers the ids of the
    editions it removed."""
    await GenerationJob.get_motor_collection().delete_many({"book_id": book_id})
    edition_ids = await _edition_ids(book_id)
    read = await _with_reading_notes(edition_ids)
    removed = [one for one in edition_ids if one not in read]
    removed += [one for one in removed_before or [] if one not in edition_ids]
    editions = Edition.get_motor_collection()
    if removed:
        in_removed = {"edition_id": {"$in": removed}}
        for model in (EditionPage, EditionArtifact, BookUnderstanding):
            await model.get_motor_collection().delete_many(in_removed)
        await editions.delete_many({"_id": {"$in": [ObjectId(one) for one in removed]}})  # last: a rerun finds them
    await editions.update_many({"book_id": book_id}, {"$set": {"started_by": None, "job_id": None}})
    await editions.update_many(
        {"book_id": book_id, "status": {"$in": list(ACTIVE_EDITION_STATUSES)}}, {"$set": {"status": "cancelled"}}
    )
    shutil.rmtree(get_settings().cache_dir / book_id, ignore_errors=True)
    return removed


async def keep_book(book: LibraryBook) -> None:
    """Cut a processed book loose from its person: a ``KeptBook`` takes the place of the book row. Its source,
    editions with reading notes and PDF file stay. The kept row is made first and the book row goes last, so a run
    that stops half way can be run again. A job that was still writing is cleaned up after once more."""
    book_id = str(book.id)
    await stop_jobs(book)
    await KeptBook.get_motor_collection().update_one(
        {"_id": book.id},
        {
            "$setOnInsert": {
                "pdf_hash": book.pdf_hash,
                "pdf_path": book.pdf_path,
                "page_count": book.page_count,
                "word_count": book.word_count,
                "parser": book.parser,
                "kept_at": utcnow(),
            }
        },
        upsert=True,
    )
    removed = await _cut_loose(book_id)
    await LibraryBook.get_motor_collection().delete_one({"_id": book.id})
    await _cut_loose(book_id, removed)


async def let_go(book: LibraryBook) -> Literal["kept", "deleted"]:
    """The person of this book is done with it: a processed book is kept with no owner, another is deleted."""
    if await is_processed(book):
        await keep_book(book)
        return "kept"
    await delete_book(book)
    return "deleted"


async def _exists(model, object_id: str | None) -> bool:
    if not object_id or not ObjectId.is_valid(object_id):
        return False
    return bool(await model.get_motor_collection().count_documents({"_id": ObjectId(object_id)}, limit=1))


async def sweep_leftovers(job: GenerationJob) -> bool:
    """When the book (or the edition) of a job is gone, remove what is still stored for it: the source, the pages,
    the artifacts and the understandings. A job that was already writing when the book was deleted can leave such rows
    behind. Does nothing, and answers False, while both are there. A kept book is there."""
    book_gone = not await _exists(LibraryBook, job.book_id) and not await _exists(KeptBook, job.book_id)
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


async def _let_go_books_of(user_id: str, counts: dict[str, int]) -> None:
    for book in await LibraryBook.find(LibraryBook.owner_id == user_id).to_list():
        counts[await let_go(book)] += 1


async def _record_free_pages(google_sub: Optional[str], pages_used: int) -> None:
    """Keep the number of free pages used under the code of the Google id. It only ever goes up."""
    if not google_sub or pages_used <= 0:
        return
    await FreePagesRecord.get_motor_collection().update_one(
        {"_id": google_id_code(google_sub)}, {"$max": {"pages_used": pages_used}}, upsert=True
    )


# A file younger than this may be an upload on its way: its row is not there yet.
_UPLOAD_LASTS_S = 60 * 60
# The names uploads and deletions make in the PDF folder: the PDF, a copy half written, a file set aside.
_STORED = re.compile(r"(?P<pdf>(?P<hash>[0-9a-f]+)\.pdf)(?P<half>(\.[0-9a-f]+)?\.part)?(?P<aside>\.[0-9a-f]+\.gone)?")


async def _let_go_books_of_the_gone(counts: dict[str, int]) -> None:
    """Books whose owner is not there any more. A book with no owner is the site owner's and is not one of them."""
    named = await LibraryBook.get_motor_collection().distinct("owner_id", {"owner_id": {"$ne": None}})
    ids = [ObjectId(one) for one in named if ObjectId.is_valid(one)]
    there = {str(row["_id"]) async for row in User.get_motor_collection().find({"_id": {"$in": ids}}, {"_id": 1})}
    # Not one person at all: more likely the wrong database, or one being restored, than a site everybody left.
    if not await User.get_motor_collection().count_documents({}, limit=1):
        return
    for one in ids:
        if str(one) not in there:
            await _let_go_books_of(str(one), counts)


async def _remove_unheld_files() -> int:
    removed = 0
    young = time.time() - _UPLOAD_LASTS_S
    folder = get_settings().pdf_dir
    for path in list(folder.iterdir()) if folder.is_dir() else []:
        name = _STORED.fullmatch(path.name)
        try:
            if name is None or path.is_symlink() or not path.is_file() or path.stat().st_mtime > young:
                continue
            stored = SimpleNamespace(pdf_hash=name["hash"], pdf_path=str(folder / name["pdf"]))
            if name["aside"]:  # it may be the only copy of a file that is held: then it stays
                if await _pdf_is_held(stored) and not (folder / name["pdf"]).is_file():
                    continue
                path.unlink()
            elif name["half"]:
                path.unlink()
            else:
                await remove_pdf_if_unused(stored)  # moves it aside and looks again, as a deletion does
                if path.exists():
                    continue
            removed += 1
        except FileNotFoundError:
            pass  # somebody else removed it meanwhile
    return removed


async def _remove_pictures_of_gone_books() -> int:
    removed = 0
    folder = get_settings().cache_dir
    for path in list(folder.iterdir()) if folder.is_dir() else []:
        # a book's folder is named by its id; the sample's pictures have another kind of name
        if ObjectId.is_valid(path.name) and path.is_dir() and not path.is_symlink() and not await _exists(LibraryBook, path.name):
            shutil.rmtree(path, ignore_errors=True)
            removed += 1
    return removed


async def sweep_storage() -> None:
    """For the runner, now and then: what a deletion that stopped half way left behind. Touches the PDF folder and the
    picture folder only, and logs counts only."""
    books = {"kept": 0, "deleted": 0}
    await _let_go_books_of_the_gone(books)
    files = pictures = 0
    # With not one book, kept or not, every file would count as left over: see above.
    if any([await model.get_motor_collection().count_documents({}, limit=1) for model in (LibraryBook, KeptBook)]):
        files = await _remove_unheld_files()
        pictures = await _remove_pictures_of_gone_books()
    log.info("sweep: books kept=%d deleted=%d, files removed=%d, picture folders removed=%d",
             books["kept"], books["deleted"], files, pictures)


async def delete_account(user: User) -> dict:
    """Let go of every book of the person, record the free pages used, remove the person and then end their sessions.
    A stop before the person goes leaves them signed in, to try again; after it, a session that is left finds no
    person. The books are gone through twice (a request that was already on its way) and once more at the end (an
    upload that landed late; a later one finds no person and cleans up after itself, as a late sign-in does)."""
    user_id = str(user.id)
    counts = {"kept": 0, "deleted": 0}
    await _let_go_books_of(user_id, counts)
    await _let_go_books_of(user_id, counts)
    # Recorded before the person goes, so a stop in between loses nothing; again from the deleted row, which
    # has the final number.
    users = User.get_motor_collection()
    row = await users.find_one({"_id": user.id})
    if row is not None:
        await _record_free_pages(row.get("google_sub"), row.get("free_pages_used", 0))
    row = await users.find_one_and_delete({"_id": user.id})
    if row is not None:
        await _record_free_pages(row.get("google_sub"), row.get("free_pages_used", 0))
    sessions = (await Session.get_motor_collection().delete_many({"user_id": user_id})).deleted_count
    await _let_go_books_of(user_id, counts)
    log.info("account deleted user=%s kept=%d deleted=%d sessions=%d", user_id, counts["kept"], counts["deleted"], sessions)
    return {**counts, "sessions": sessions}
