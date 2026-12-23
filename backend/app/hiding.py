"""The site owner hides a manga: from then on only its maker and the site owner find or read it (``access.is_private``).

Nothing else changes. A run at work goes on, and the saves of others and the place in the feed are kept, so that all is as
before when the site owner shows the book again. The maker is told by ``hidden`` in the view of the book, and cannot undo it:

- ``visibility`` stays the maker's to choose, and counts only while the book is not hidden.
- A hidden book that is removed leaves the hash of its PDF on the row of the person who had it (``User.hidden_pdfs``), and a
  new book of that person with that PDF is hidden from its first write. A removal writes the hash first and then deletes the
  row of the book, but only if that was not hidden or shown since it was read (``app/deletion.py``). So there is no moment
  at which a hidden book is gone and not remembered.
- Only the site owner's press takes the hash away again. When a book is shown in the very moment in which it is removed, the
  hash can stay: then the next copy is hidden until another press.

The hash is on the person's own row, and nothing here makes such a row: it goes with the account, whatever goes on at that
moment.
"""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from bson import ObjectId

from app.documents import LibraryBook, User, utcnow
from app.writes import write_fields


async def set_hidden(book: LibraryBook, hidden: bool) -> None:
    """Whether the site owner asks is not looked at here. Raises ``RowGone`` when the book was removed meanwhile."""
    now = utcnow()
    if hidden:
        # Always a new time: a removal that read the row before this press finds that it is not the same any more.
        await write_fields(book, hidden_at=now, updated_at=now)
        return
    # The hash goes first: when it stops here, the book is still hidden, and to be shown with another press.
    if book.owner_id is not None:
        await _people().update_one({"_id": ObjectId(book.owner_id)}, {"$pull": {"hidden_pdfs": book.pdf_hash}})
    await write_fields(book, hidden_at=None, updated_at=now)


async def remember(owner_id: str, pdf_hash: str) -> None:
    """For a hidden book that is about to be removed. When the person is gone there is nothing to remember."""
    await _people().update_one({"_id": ObjectId(owner_id)}, {"$addToSet": {"hidden_pdfs": pdf_hash}})


async def from_the_start(user: User, pdf_hash: str) -> Optional[datetime]:
    """``hidden_at`` of a new book of this person. To be asked once it is known that they have no book with this PDF. Their
    row is read again: they may have removed the hidden one since the request began."""
    removed = await _people().count_documents({"_id": user.id, "hidden_pdfs": pdf_hash}, limit=1)
    return utcnow() if removed else None


def _people():
    return User.get_motor_collection()
