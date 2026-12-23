"""The feed: every public manga that has its first page, newest first, and the same ones for everyone. The maker of a
private or a hidden book does not find it here either, nor does the site owner.

An answer names no person but the maker, by the handle, and holds no page art: the reader's own route gives that.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Response

from app import access, saves
from app.access import current_user
from app.api.library import owners_of
from app.documents import ACTIVE_EDITION_STATUSES, Edition, EditionPage, LibraryBook, User
from app.feed import PAGE_SIZE, mix, read_cursor, write_cursor

router = APIRouter()

# As a page picture (api/library.py): what it says depends on who asks, so no shared cache keeps it.
_HEADERS = {"Cache-Control": "private, no-cache", "Vary": "Cookie"}
_ID = re.compile(r"[0-9a-f]{24}")

# Books read at a time: those of one answer, and one more that tells whether another manga follows.
_AT_ONCE = PAGE_SIZE + 1
# How often it reads on when books are passed over: 54 books, with four small queries for every nine. A book is passed
# over while its page 1 is drawn again or after that failed, and when the data is damaged: one here and there, not 54 in
# a row.
_MOST_READS = 6

_Place = tuple[datetime, ObjectId]
_LOWEST_ID = ObjectId("0" * 24)


@dataclass(frozen=True)
class _Manga:
    book: LibraryBook
    owner: User
    pages: list[int]
    drawing: bool

    @property
    def place(self) -> _Place:
        return _place_of(self.book)


def _place_of(book: LibraryBook) -> _Place:
    return book.feed_at, book.id


def _after(place: Optional[_Place]) -> dict:
    """The filter for what comes after this place (None: from the top)."""
    if place is None:
        return {"feed_at": {"$ne": None}}
    at, book_id = place
    return {"feed_at": {"$lte": at}, "$or": [{"feed_at": {"$lt": at}}, {"_id": {"$lt": book_id}}]}


async def _books(where: dict) -> list[LibraryBook]:
    """In the order of the feed: what everybody may read (``access.is_private``). The first two are asked for as they
    are in the index ``feed_order``, which then gives the order; with ``$ne`` it could not."""
    everybodys = {"visibility": "public", "hidden_at": None, "owner_id": {"$ne": None}}
    return await LibraryBook.find({**everybodys, **where}).sort("-feed_at", "-_id").limit(_AT_ONCE).to_list()


async def _drawn(books: list[LibraryBook], owners: dict[str, User]) -> list[_Manga]:
    """Those of the books that can be shown: everybody may read the book, the owner is there, the edition is there and is
    this book's, and its page 1 is accepted now."""
    ids = [book.feed_edition_id for book in books if _ID.fullmatch(book.feed_edition_id or "")]
    found = Edition.get_motor_collection().find({"_id": {"$in": [ObjectId(one) for one in ids]}}, {"book_id": 1, "status": 1})
    status = {(row["book_id"], str(row["_id"])): row["status"] async for row in found}
    # From the index ``drawn_pages`` alone, and in groups: one answer of the database however many pages there are.
    numbers = [
        {"$match": {"edition_id": {"$in": ids}, "status": "accepted"}},
        {"$group": {"_id": "$edition_id", "pages": {"$push": "$page_number"}}},
    ]
    pages = {row["_id"]: sorted(row["pages"]) async for row in EditionPage.get_motor_collection().aggregate(numbers)}
    out = []
    for book in books:
        owner, its_status = owners.get(book.owner_id or ""), status.get((str(book.id), book.feed_edition_id))
        accepted = pages.get(book.feed_edition_id, [])
        # The query left out what is private today; the rule itself is asked too, so that a change to it holds here.
        if not access.is_private(book) and owner is not None and its_status is not None and 1 in accepted:
            out.append(_Manga(book, owner, accepted, its_status in ACTIVE_EDITION_STATUSES))
    return out


async def _read(after: Optional[_Place], want: int) -> tuple[list[_Manga], Optional[_Place]]:
    """The next manga after this place, at most ``want``, and the place to go on from: None when no other follows.

    It reads until it has one more than it gives, or the feed ends, or ``_MOST_READS`` is reached. Then the answer can be
    short, or even empty, and the place is that of the last book read: the next request always starts further down."""
    found: list[_Manga] = []
    for _ in range(_MOST_READS):
        books = await _books(_after(after))
        owners = await owners_of(books)
        found += await _drawn(books, owners)
        if len(found) > want:
            return found[:want], found[want - 1].place
        if len(books) < _AT_ONCE:
            return found, None
        after = _place_of(books[-1])
    if books[-1].owner_id not in owners:
        # Nobody is told the id of a book whose owner is gone. The time alone will do: it passes over the rest of that
        # very millisecond.
        after = after[0], _LOWEST_ID
    return found, after


async def _one(book_id: str) -> Optional[_Manga]:
    """The manga of this book, when it is in the feed."""
    if not _ID.fullmatch(book_id):
        return None
    books = await _books({"_id": ObjectId(book_id), "feed_at": {"$ne": None}})
    return next(iter(await _drawn(books, await owners_of(books))), None) if books else None


def _item(manga: _Manga, viewer: Optional[User], saved: set[str]) -> dict:
    book = manga.book
    return {
        "book_id": str(book.id),
        "edition_id": book.feed_edition_id,
        "title": access.shown_title(book, viewer),
        "author": book.author,
        "owner_handle": manga.owner.handle,
        "pages": manga.pages,  # the numbers of those that are drawn
        "drawing": manga.drawing,
        "mine": access.owns(book, viewer),
        "saved": str(book.id) in saved,
    }


def _maker(manga: _Manga) -> str:
    return str(manga.owner.id)


@router.get("/feed")
async def read_feed(
    response: Response, cursor: Optional[str] = None, start: Optional[str] = None, user: Optional[User] = Depends(current_user)
) -> dict:
    """``cursor``: from the place where another answer ended (its ``next_cursor``). ``start``: from this book, which then
    stands first; ``has_newer`` says whether the feed has a newer one, and looks no further than ``_MOST_READS``: it is
    false when all the newest books that this reads are passed over. A book that is not in the feed, for whatever reason,
    is answered as no ``start``, and so is a ``start`` beside a ``cursor``."""
    response.headers.update(_HEADERS)
    after, first, has_newer = None, None, False
    if cursor is not None:
        try:
            after = read_cursor(cursor)
        except ValueError:
            raise HTTPException(status_code=422, detail="This place in the feed is not valid.") from None
    elif start:
        first = await _one(start)
    # ``go_on`` is a place in the feed's own order; only what is shown is mixed.
    if first is None:
        found, go_on = await _read(after, PAGE_SIZE)
        shown = mix(found, _maker)
    else:
        newest, _ = await _read(None, 1)
        has_newer = bool(newest) and newest[0].place > first.place
        found, go_on = await _read(first.place, PAGE_SIZE - 1)
        shown = [first, *mix(found, _maker, before=_maker(first))]
    saved = await saves.saved_among(user, [str(manga.book.id) for manga in shown])
    return {
        "items": [_item(manga, user, saved) for manga in shown],
        "next_cursor": write_cursor(*go_on) if go_on else None,
        "has_newer": has_newer,
    }
