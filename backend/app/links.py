"""The secret link of a private manga: whoever sends it reads that manga, and nothing else is opened by it.

A link is a random text on the row of its book. A request brings it in a header, never in an address, which would stand in
the logs. ``access.opened_by`` says what it opens. Only the routes that ask for ``link_of`` look at the header: the view of
the book, its editions, one edition, one page and the report, and ``GET /links/me``, which says which book a link is of.

It ends (``NO_LINK``) when its maker turns it off, each time the switch of the book goes to private, and with the first write
of a removal (``app/deletion.py``): the row then goes, and what is kept of a processed book has no such fields. While the
site owner hides the book it opens nothing, and goes on when the book is shown again.

With the link comes a second random text, the card: the address of the preview picture, which chat companies get to see. It
opens nothing here.
"""

from __future__ import annotations

import re
import secrets
from typing import Optional

from fastapi import Request
from pymongo import ReturnDocument

from app.documents import LibraryBook
from app.writes import RowGone

HEADER = "X-Share-Link"
_LINK = re.compile(r"[A-Za-z0-9_-]{43}")  # secrets.token_urlsafe(32)
# What to write to end the link of a book. Together with the change that ends it, in one write.
NO_LINK = {"share_link": None, "share_card": None}


def link_of(request: Request) -> Optional[str]:
    """The link that came with the request. What can't be one is as none. It is read here and not declared as a parameter,
    so that no refusal of FastAPI quotes it."""
    sent = request.headers.get(HEADER, "")
    return sent if _LINK.fullmatch(sent) else None


async def set_link(book: LibraryBook, on: bool) -> tuple[Optional[str], Optional[str]]:
    """The link and the card of the book from now on. On again changes nothing. One command, so of several at once one makes
    the link and all of them are told that one. Who asks is not looked at here. Raises ``RowGone``."""
    if on:
        change = [{"$set": {name: {"$ifNull": [f"${name}", secrets.token_urlsafe(32)]} for name in NO_LINK}}]
    else:
        change = {"$set": NO_LINK}
    books = LibraryBook.get_motor_collection()
    row = await books.find_one_and_update({"_id": book.id}, change, list(NO_LINK), return_document=ReturnDocument.AFTER)
    if row is None:
        raise RowGone()
    return row["share_link"], row["share_card"]
