"""Which manga are in the feed, and since when; a place in it as text; and how the makers are mixed.

A book is in the feed with one edition, the newest one whose page 1 was accepted: ``LibraryBook.feed_edition_id`` and
``feed_at`` say which and since when. Until then others do not see the book at all, neither there nor anywhere else
(``access.is_undrawn``). Whether they see it from then on is not said here: a private or a hidden book is in the feed too,
and shown to nobody (``access.is_closed``).

The two are written when page 1 of an edition is accepted (``enter_feed``) and, because that write can get lost, once
more before the job of the run is over (``make_sure_of_the_feed``). When both are lost, or the runner died for good, the
next start of a job runner finds the book (``fill_the_feed``). ``python -m app.migrate step3 --apply`` does the same for the
books from before.

``GET /feed`` (``app/api/feed.py``) reads them.
"""

from __future__ import annotations

import base64
import struct
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from bson import ObjectId
from pymongo import UpdateOne

from app.documents import OPEN_EDITION_STATUSES, Edition, EditionPage, GenerationJob, LibraryBook, as_utc

PAGE_SIZE = 8  # manga in one answer of the feed

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_PLACE = struct.Struct(">q12s")  # microseconds since then, and the id of a book


def write_cursor(at: datetime, id: ObjectId) -> str:
    """A place in the feed, as text for an address. The time is a whole number, so that nothing of it is rounded."""
    micros = (as_utc(at) - _EPOCH) // timedelta(microseconds=1)
    return base64.urlsafe_b64encode(_PLACE.pack(micros, id.binary)).decode().rstrip("=")


def read_cursor(text: str) -> tuple[datetime, ObjectId]:
    """The place that ``write_cursor`` wrote as this text. ValueError for any other text."""
    try:
        micros, id = _PLACE.unpack(base64.urlsafe_b64decode(text + "="))
        place = _EPOCH + timedelta(microseconds=micros), ObjectId(id)
    except (struct.error, OverflowError) as error:
        raise ValueError("not a place in the feed") from error
    if write_cursor(*place) != text:  # the decoder passes over letters that it does not know
        raise ValueError("not a place in the feed")
    return place


def mix(items: list, maker: Callable[[Any], Any], before: Any = None) -> list:
    """The items in their order, but no two of one maker next to each other when that is possible. ``before`` is the
    maker of the item that stands before them.

    An item goes down when the one before it is by the same maker and there is one by another. It also goes down when
    the others could not be kept apart after it: of B A A the B, for A B A. When no order keeps all of them apart, only
    the first of the two is done."""
    left, out = list(items), []
    while left:
        makers = [maker(item) for item in left]
        others = [n for n, one in enumerate(makers) if one != before] or [0]
        n = next((n for n in others if _can_be_apart(makers[:n] + makers[n + 1 :], makers[n])), others[0])
        out.append(left.pop(n))
        before = makers[n]
    return out


def _can_be_apart(makers: list, before: Any) -> bool:
    """Whether some order of these has no neighbours of one maker, also not the first one and ``before``: then nobody
    has more than every second place."""
    places = len(makers)
    return all(count <= (places + (maker != before)) // 2 for maker, count in Counter(makers).items())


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


# --- the places that were lost ---


async def missing(database) -> list[tuple[str, str, datetime]]:
    """What ``entry`` has to write, one for each book whose newest edition with an accepted page 1 is not in the feed. For a
    book that is not in the feed at all, an edition whose page 1 was accepted once will do.

    Three reads for all the books together, whatever their number, and none of them sends any art. They need no index of the
    new release, and work beside anything else: what changes after they were read is for the filter of ``entry``."""
    books = database[LibraryBook.Settings.name].find({}, {"feed_edition_id": 1})
    in_the_feed = {str(book["_id"]): book.get("feed_edition_id") or "" async for book in books}
    times = {"book_id": 1, "status": 1, "finished_at": 1, "created_at": 1}
    newer = {}
    async for edition in database[Edition.Settings.name].find({}, times):
        if str(edition["_id"]) > in_the_feed.get(edition.get("book_id"), "g"):  # an id is smaller than "g": the book is gone
            newer[str(edition["_id"])] = edition
    first_pages = {"edition_id": {"$in": list(newer)}, "page_number": 1}
    # Only a page that was accepted once has a picture.
    said = {"edition_id": 1, "status": 1, "updated_at": 1, "has_picture": {"$gt": ["$svg", ""]}}
    found: dict[str, tuple[bool, str, datetime]] = {}
    async for page in database[EditionPage.Settings.name].find(first_pages, said):
        edition, accepted = newer[page["edition_id"]], page.get("status") == "accepted"
        if accepted or (page["has_picture"] and not in_the_feed[edition["book_id"]]):
            # Of one that is at work the end is an earlier one. Its run writes the time of page 1, and so does this.
            ended = edition.get("finished_at") if edition.get("status") not in OPEN_EDITION_STATUSES else None
            at = ended or page.get("updated_at") or edition.get("created_at") or edition["_id"].generation_time
            one = accepted, page["edition_id"], at
            found[edition["book_id"]] = max(one, found.get(edition["book_id"], one))  # an accepted one first, then the newest
    return [(book_id, edition_id, at) for book_id, (_, edition_id, at) in found.items()]


async def put_in_the_feed(database, entries: list[tuple[str, str, datetime]]) -> int:
    """How many were written. One that is refused keeps none of the others out; the error comes after them."""
    if not entries:
        return 0
    writes = [UpdateOne(*entry(*one)) for one in entries]
    return (await database[LibraryBook.Settings.name].bulk_write(writes, ordered=False)).modified_count


async def fill_the_feed(database) -> int:
    """Put every book in the feed whose place was lost, and say how many those were. It looks at no job and changes nothing
    but the two fields, and it may run at any time, also twice at once."""
    return await put_in_the_feed(database, await missing(database))
