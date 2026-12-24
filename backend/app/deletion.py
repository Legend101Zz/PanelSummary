"""Delete a book, and delete a person's account.

A deleted account takes everything that names the person, every save, by them and of their books, and the reports of
their books. Its processed books (an edition has reading notes) are kept with no owner and shown to nobody; its other
books are deleted. One record of free pages used stays.

Logs name a person by id only: no email, no handle, no name.
"""

from __future__ import annotations

import asyncio
import contextlib
import glob
import logging
import os
import re
import shutil
import uuid
from pathlib import Path
from typing import AsyncIterator, Iterable, Literal, Optional

from bson import ObjectId

from app import cards, hiding
from app.accounts import google_id_code
from app.documents import (
    ACTIVE_EDITION_STATUSES,
    BookReport,
    BookSource,
    BookUnderstanding,
    Edition,
    EditionArtifact,
    EditionPage,
    FreePagesRecord,
    GenerationJob,
    KeptBook,
    LibraryBook,
    Save,
    Session,
    User,
    utcnow,
)
from app.free_pages import settle
from app.links import NO_LINK
from app.pdf_pages import is_whole, unnamed_disk_faults
from app.settings import get_settings

log = logging.getLogger(__name__)


async def stop_jobs(book: LibraryBook) -> None:
    """Ask every active job of the book to stop, the way ``POST /editions/{id}/cancel`` does: the flag the runner's
    heartbeat watches is set, and a job that has not started ends at once so that no runner claims it."""
    jobs = GenerationJob.get_motor_collection()
    book_id = str(book.id)
    await jobs.update_many({"book_id": book_id, "status": {"$in": ["queued", "running"]}}, {"$set": {"cancel_requested": True}})
    await jobs.update_many({"book_id": book_id, "status": "queued"}, {"$set": {"status": "cancelled", "finished_at": utcnow()}})


async def _pdf_is_held(book: LibraryBook, leaving: Optional[ObjectId] = None) -> bool:
    """A book or a kept book has this hash (or this path). ``leaving`` is a book that is being deleted: not counted."""
    same = {"$or": [{"pdf_hash": book.pdf_hash}, {"pdf_path": book.pdf_path}]}
    for model, query in ((LibraryBook, same if leaving is None else {**same, "_id": {"$ne": leaving}}), (KeptBook, same)):
        if await model.get_motor_collection().count_documents(query, limit=1):
            return True
    return False


def _set_aside(path: Path) -> list[Path]:
    """This one file as a removal that was stopped left it: set aside, under its own name and a random ending."""
    name = re.compile(re.escape(path.name) + r"\.[0-9a-f]{32}\.gone")
    return [one for one in path.parent.glob(f"{glob.escape(path.name)}.*.gone") if name.fullmatch(one.name)]


def _put_back(aside: Path, path: Path) -> None:
    """A book needs ``path``, and what was set aside may be the only copy, or the only good one."""
    with contextlib.suppress(FileNotFoundError):  # its own removal took it meanwhile
        if not path.exists() or (not is_whole(path) and is_whole(aside, path.stem)):
            os.replace(aside, path)
        else:
            aside.unlink()


async def remove_pdf_if_unused(book: LibraryBook, leaving: Optional[ObjectId] = None) -> None:
    """The file is shared by every book with the same PDF: it goes only when no book (but ``leaving``) and no kept book
    holds it, and only when it is a file of our own PDF folder.

    An upload that finds the file there whole does not write it, so a new row can come to need it between the count
    and the removal. The file is moved aside first and the rows are counted again: it goes back when one holds it now.
    A removal that was stopped in between is finished here: what it set aside goes too, or back when it is held."""
    with unnamed_disk_faults():
        path = Path(book.pdf_path)
        if path.parent.resolve() != get_settings().pdf_dir.resolve():
            return
        left = _set_aside(path)  # looked for before the count: one set aside now is counted against rows as new
        held = await _pdf_is_held(book, leaving)
        for aside in left:
            if held:
                await asyncio.to_thread(_put_back, aside, path)
            else:
                aside.unlink(missing_ok=True)
        if held:
            return
        aside = path.with_name(f"{path.name}.{uuid.uuid4().hex}.gone")
        try:
            path.rename(aside)
        except FileNotFoundError:
            return
        held = True  # if the second count fails, the file goes back
        try:
            held = await _pdf_is_held(book, leaving)
        finally:
            if held and not path.exists():
                with contextlib.suppress(FileNotFoundError):  # somebody else put it back, or removed it
                    os.replace(aside, path)
            else:
                aside.unlink(missing_ok=True)


async def _delete_dependents(book_id: str, found: set[str]) -> None:
    """The rows that hang on a book: its jobs, the pages, artifacts and understandings of its editions, the
    editions and the source. The book row itself stays. ``found`` are the editions that an earlier pass removed (a
    second pass has no rows of them left to look up); those that this one finds are added."""
    found |= await _delete_jobs(book_id)
    found.update(await _edition_ids(book_id))
    if found:
        in_editions = {"$in": list(found)}
        await EditionPage.get_motor_collection().delete_many({"edition_id": in_editions})
        await EditionArtifact.get_motor_collection().delete_many({"edition_id": in_editions})
        await BookUnderstanding.get_motor_collection().delete_many({"edition_id": in_editions})
    await BookUnderstanding.get_motor_collection().delete_many({"book_id": book_id})
    await Edition.get_motor_collection().delete_many({"book_id": book_id})
    await BookSource.get_motor_collection().delete_many({"book_id": book_id})


async def _delete_jobs(book_id: str) -> set[str]:
    """Delete the jobs of the book. Answers the editions they were for: one may have come, and gone, since the editions
    were last listed. Each job is read as it is deleted, so that none goes unseen."""
    jobs, edition_ids = GenerationJob.get_motor_collection(), set()
    while (row := await jobs.find_one_and_delete({"book_id": book_id}, projection={"edition_id": 1})) is not None:
        edition_ids.add(row.get("edition_id"))
    return edition_ids - {None}


async def _give_money_back(edition_ids: Iterable[str]) -> None:
    for one in edition_ids:
        await settle(one)


@contextlib.asynccontextmanager
async def _gives_money_back(book_id: str) -> AsyncIterator[set[str]]:
    """A run whose job was deleted before a runner had it would leave its hold in the day. So the money of the editions
    that are put in the set goes back at the end: once the book row is gone and the jobs were deleted after it. Until
    then a start can still get through, and its run needs its money.

    A deletion that breaks off before that gives back for the editions whose rows it has deleted: no run comes of those,
    and one that is repeated would not find them. The others are left to the repeat. Without the book row there is none
    (a kept book has nobody who could ask for it), and no start gets through: then they get theirs back too."""
    found: set[str] = set()
    try:
        yield found
    except BaseException:  # also a request that is cut off
        stored = set(await _edition_ids(book_id))
        await _give_money_back(found - stored)
        if not await _exists(LibraryBook, book_id):
            await _give_money_back(stored)
        raise
    await _give_money_back(found)


def _remove_pictures(book_id: str) -> None:
    """Those of its PDF's pages, and the previews of its shared links."""
    shutil.rmtree(get_settings().cache_dir / book_id, ignore_errors=True)
    cards.forget(book_id)


_PRIVATE = {"$set": {"visibility": "private", **NO_LINK}}


async def _close_to_others(book: LibraryBook) -> None:
    """The first write of every removal makes the book private and ends its secret link: from here on only its person and the
    site owner find it, so that no flood of saves and reports holds the removal open. A removal that breaks off leaves a
    private book with no link."""
    await LibraryBook.get_motor_collection().update_one({"_id": book.id}, _PRIVATE)


async def _delete_saves_and_row(book_id: ObjectId) -> None:
    """Everybody's saves of the book and its report, and then its row, which goes only when no save and no report came in
    between: a stop leaves the book, to delete again, or nothing of the two (``app/saves.py``). Each pass makes the book
    private again, for its person may have made it public meanwhile.

    That a hidden book was hidden is remembered before its row goes (``app/hiding.py``), and the row goes only when it was
    not hidden or shown in between. Once remembered, it is not forgotten here: only the site owner's press does that."""
    books = LibraryBook.get_motor_collection()
    needed = {"save_mark": 1, "hidden_at": 1, "owner_id": 1, "pdf_hash": 1}
    while (row := await books.find_one_and_update({"_id": book_id}, _PRIVATE, needed)) is not None:
        await Save.get_motor_collection().delete_many({"book_id": str(book_id)})
        await BookReport.get_motor_collection().delete_one({"book_id": str(book_id)})
        hidden_at = row.get("hidden_at")
        if hidden_at is not None and row.get("owner_id") is not None:
            await hiding.remember(row["owner_id"], row["pdf_hash"])
        as_it_was = {"_id": book_id, "save_mark": row.get("save_mark"), "hidden_at": hidden_at}
        if (await books.delete_one(as_it_was)).deleted_count:
            break


async def delete_book(book: LibraryBook) -> None:
    """Remove the book and all that hangs on it. The PDF file goes before the book row, and the row last, so a deletion
    that stops half way usually leaves the book (with its file or without) to delete again. A file can still be left
    with no book: two people's deletions of one PDF each see the other's row and keep it, one finishes, and the process
    of the other dies after its row went and before the file is looked at once more (which also takes a file that an
    upload wrote back meanwhile).

    The book is made private, and then the jobs go: a running job loses its lease and stops. A job that ends while this
    runs can still write a row after the first pass (its own guard sees the book until the row is gone), so the dependent
    rows are deleted once more after the book row, for the editions the first pass found as well (their rows are gone by
    then, but a running job's late pages and artifacts still name them)."""
    book_id = str(book.id)
    await _close_to_others(book)
    await stop_jobs(book)
    async with _gives_money_back(book_id) as found:
        await _delete_dependents(book_id, found)
        _remove_pictures(book_id)
        await remove_pdf_if_unused(book, leaving=book.id)
        await _delete_saves_and_row(book.id)
        # again: a page image drawn just before the row went may have been written after the first removal
        _remove_pictures(book_id)
        await _delete_dependents(book_id, found)
    # Another deletion of this book may have kept it meanwhile, for reading notes that came late. They are gone now.
    await KeptBook.get_motor_collection().delete_one({"_id": book.id})
    await remove_pdf_if_unused(book)


async def _edition_ids(book_id: str) -> list[str]:
    return [str(row["_id"]) async for row in Edition.get_motor_collection().find({"book_id": book_id}, {"_id": 1})]


async def _with_reading_notes(edition_ids: list[str]) -> set[str]:
    return set(await EditionArtifact.get_motor_collection().distinct("edition_id", {"edition_id": {"$in": edition_ids}}))


async def is_processed(book: LibraryBook) -> bool:
    """At least one edition of the book has reading notes."""
    return bool(await _with_reading_notes(await _edition_ids(str(book.id))))


async def _cut_loose(book_id: str, found: set[str]) -> None:
    """Take from a book that is being kept all that names a person or has no use without one: its jobs, the
    editions with no reading notes (and those of ``found`` whose rows are gone but which a late write may still
    name), the link from each other edition to its job and starter, and the page images. The editions that it removes
    are added to ``found``."""
    from app.jobs.generate import put_back_drawing_pages  # it needs the runner, which needs this module

    await GenerationJob.get_motor_collection().delete_many({"book_id": book_id})
    edition_ids = await _edition_ids(book_id)
    read = await _with_reading_notes(edition_ids)
    removed = [one for one in {*edition_ids, *found} if one not in read]
    found.update(removed)
    editions = Edition.get_motor_collection()
    if removed:
        in_removed = {"edition_id": {"$in": removed}}
        for model in (EditionPage, EditionArtifact, BookUnderstanding):
            await model.get_motor_collection().delete_many(in_removed)
        await editions.delete_many({"_id": {"$in": [ObjectId(one) for one in removed]}})  # last: a rerun finds them
    await editions.update_many({"book_id": book_id}, {"$set": {"started_by": None, "job_id": None}})
    at_work = {"book_id": book_id, "status": {"$in": list(ACTIVE_EDITION_STATUSES)}}
    for row in await editions.find(at_work, {"_id": 1}).to_list(None):
        numbers = await put_back_drawing_pages(str(row["_id"]))
        if numbers is not None:  # else every page is drawn, and it has ended with that
            await editions.update_one({**at_work, "_id": row["_id"]}, {"$set": {"status": "cancelled", **numbers}})
    _remove_pictures(book_id)


async def keep_book(book: LibraryBook) -> None:
    """Cut a processed book loose from its person: a ``KeptBook`` takes the place of the book row. Its source,
    editions with reading notes and PDF file stay. The kept row is made early and the book row goes last, so a run
    that stops half way can be run again. A job that was still writing is cleaned up after once more."""
    book_id = str(book.id)
    await _close_to_others(book)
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
    async with _gives_money_back(book_id) as found:
        await _cut_loose(book_id, found)
        await _delete_saves_and_row(book.id)
        found.update(await _edition_ids(book_id))  # one that comes later finds no book, and gives its own money back
        await _cut_loose(book_id, found)


async def let_go(book: LibraryBook) -> Literal["kept", "deleted"]:
    """The person of this book is done with it: a processed book is kept with no owner, another is deleted."""
    if await is_processed(book):
        await keep_book(book)
        if await is_processed(book):
            return "kept"
        # another deletion of this book took the reading notes meanwhile: there is nothing to keep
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


async def delete_account(user: User) -> dict:
    """Let go of every book of the person, record the free pages used, remove the person and then end their sessions.
    A stop before the person goes leaves them signed in, to try again; after it, a session that is left finds no
    person. The books are gone through twice (a request that was already on its way) and once more at the end (an
    upload that landed late; a later one finds no person and cleans up after itself, as a late sign-in does)."""
    user_id = str(user.id)
    counts = {"kept": 0, "deleted": 0}
    await _let_go_books_of(user_id, counts)
    await _let_go_books_of(user_id, counts)
    # The person goes only with the number that was just recorded: a page counted in between is recorded first. One that
    # is counted later finds no person and is added to the record (``free_pages.count_page``), which nothing here
    # writes any more. Their saves go just before, and the person only when no save came in between (``app/saves.py``).
    users = User.get_motor_collection()
    while (row := await users.find_one({"_id": user.id})) is not None:
        used = row.get("free_pages_used")
        await _record_free_pages(row.get("google_sub"), used or 0)
        await Save.get_motor_collection().delete_many({"user_id": user_id})
        as_it_was = {"_id": user.id, "free_pages_used": used, "save_mark": row.get("save_mark")}
        if await users.find_one_and_delete(as_it_was) is not None:
            break
    sessions = (await Session.get_motor_collection().delete_many({"user_id": user_id})).deleted_count
    await _let_go_books_of(user_id, counts)
    log.info("account deleted user=%s kept=%d deleted=%d sessions=%d", user_id, counts["kept"], counts["deleted"], sessions)
    return {**counts, "sessions": sessions}
