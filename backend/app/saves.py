"""The manga of others that a person saved: one row for each person and book. Only that person is told of it, and nothing
counts the saves of a book.

No save stays of a person or a book that is gone, wherever a save or a deletion is cut off:

- A new row is no save yet. It has an end (``expires_at``), at which the database removes it.
- Then the save writes a new ``save_mark`` on the row of the person and on that of the book, which finds out whether the
  two are there. Only after that it takes the end from that row.
- A deletion (``app/deletion.py``) removes the saves first, and then the person or the book only if the mark is still the
  one from before. If not, a save came in between, and it does both again.

A report of a book does the same with the mark on the book (``app/api/reports.py``): both are written by ``keep``.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Optional

from bson import ObjectId
from pymongo import ReturnDocument

from app import access
from app.documents import BookReport, LibraryBook, Save, User, utcnow
from app.writes import RowGone

_TO_BE_SURE = timedelta(minutes=5)  # it takes some milliseconds
_TRIES = 3


async def mark(model: type[User] | type[LibraryBook], object_id: str) -> None:
    """Raises ``RowGone`` when there is no such row."""
    new = {"$set": {"save_mark": uuid.uuid4().hex}}
    if not (await model.get_motor_collection().update_one({"_id": ObjectId(object_id)}, new)).matched_count:
        raise RowGone()


async def keep(model: type[Save] | type[BookReport], this: dict, change: dict, *whose: tuple) -> None:
    """Make this change to this row of a save or a report, or to a new one. ``whose``: the rows that it hangs on, each as
    ``mark`` takes it. Raises ``RowGone`` when one of them is gone by now: then nothing is kept.

    The row can go before the last write: it was that of an earlier press, which was cut off, and its end came; or a
    deletion or another press took it. Then all is done again. When it goes each time, somebody is taking the person or the
    book away, and that is the answer."""
    rows = model.get_motor_collection()
    for _ in range(_TRIES):
        # The row that is there already, or a new one: of several presses at once, one makes it.
        new = {**change, "$setOnInsert": {**change["$setOnInsert"], "expires_at": utcnow() + _TO_BE_SURE}}
        row = await rows.find_one_and_update(this, new, {"_id": 1}, upsert=True, return_document=ReturnDocument.AFTER)
        try:
            for one in whose:
                await mark(*one)
        except RowGone:
            await rows.delete_one(row)
            raise
        # By its id: a deletion may have removed that row since, and another press made one that is not to be trusted yet.
        if (await rows.update_one(row, {"$unset": {"expires_at": ""}})).matched_count:
            return
    raise RowGone()


async def set_saved(user_id: str, book_id: str, saved: bool) -> None:
    """Whether the person may save the book is not looked at here (``access.can_save``). Raises ``RowGone`` when the person
    or the book is gone by now: then nothing is saved. To take a save away, neither has to be there."""
    this = {"user_id": user_id, "book_id": book_id}
    if saved:
        await keep(Save, this, {"$setOnInsert": {"created_at": utcnow()}}, (User, user_id), (LibraryBook, book_id))
    else:
        await Save.get_motor_collection().delete_one(this)


async def saved_among(user: Optional[User], book_ids: list[str]) -> set[str]:
    """Those of the books that this person saved. One command for all of them, and none for a guest."""
    if user is None or not book_ids:
        return set()
    these = {"user_id": str(user.id), "book_id": {"$in": book_ids}, "expires_at": None}
    return {row["book_id"] async for row in Save.get_motor_collection().find(these, {"book_id": 1})}


async def saved_books(user: User) -> list[LibraryBook]:
    """Newest save first. Only what the person could save now: a book that is private or hidden at the moment is left out,
    and its save stays. A book whose owner's row is gone is the caller's to leave out, as with ``access.books_for``."""
    rows = await Save.find({"user_id": str(user.id), "expires_at": None}).sort("-created_at", "-_id").to_list()
    found = await LibraryBook.find({"_id": {"$in": [ObjectId(row.book_id) for row in rows]}}).to_list()
    books = {str(book.id): book for book in found if access.can_save(book, user)}
    return [books[row.book_id] for row in rows if row.book_id in books]
