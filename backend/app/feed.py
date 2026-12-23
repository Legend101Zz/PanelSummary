"""Which manga are in the feed, and since when.

A book is in the feed with one edition, the newest one whose page 1 was accepted: ``LibraryBook.feed_edition_id`` and
``feed_at`` say which and since when. They say nothing about who may see the book there (``access.is_private``).

The two are written when page 1 of an edition is accepted (``enter_feed``) and, because that write can get lost, once
more before the job of the run is over (``make_sure_of_the_feed``). ``python -m app.migrate step3 --apply`` writes them
for the books from before.
"""

from __future__ import annotations

from datetime import datetime

from bson import ObjectId

from app.documents import EditionPage, GenerationJob, LibraryBook


def entry(book_id: str, edition_id: str, at: datetime) -> tuple[dict, dict]:
    """The filter and the update of the one write that puts a book in the feed. Never an upsert: a book that was deleted
    stays deleted.

    Only a newer edition takes the place of another (edition ids are in the order of time). So a page 1 that is drawn
    again moves no book up, and an old part that is gone on with later does not replace a newer one."""
    has_an_older_one = [{"feed_edition_id": None}, {"feed_edition_id": {"$lt": edition_id}}]
    return {"_id": ObjectId(book_id), "$or": has_an_older_one}, {"$set": {"feed_edition_id": edition_id, "feed_at": at}}


async def enter_feed(book_id: str, edition_id: str, at: datetime) -> None:
    """For an edition whose page 1 is accepted: that is not looked at here."""
    await LibraryBook.get_motor_collection().update_one(*entry(book_id, edition_id, at))


async def make_sure_of_the_feed(job: GenerationJob) -> None:
    """The second moment, for every end of a run: when page 1 of its edition is accepted, the book is in the feed since
    then. Nearly always it is there already, and nothing is written."""
    page_1 = {"edition_id": job.edition_id, "page_number": 1, "status": "accepted"}
    drawn = await EditionPage.get_motor_collection().find_one(page_1, {"updated_at": 1})
    if drawn is not None:
        await enter_feed(job.book_id, str(job.edition_id), drawn["updated_at"])
