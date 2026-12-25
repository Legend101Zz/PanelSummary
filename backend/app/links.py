"""The secret link of a private manga: whoever sends it reads that manga, and nothing else is opened by it.

A link is a random text on the row of its book. A request brings it in a header, never in an address, which would stand in
the logs. ``access.opened_by`` says what it opens. Only the routes that ask for ``link_of`` look at the header: the view of
the book, its editions, one edition, one page and the report, and ``GET /links/me``, which says which book a link is of.

It ends (``NO_LINK``) when its maker turns it off, each time the switch of the book goes to private, also by a migration, and
with the first write of a removal (``app/deletion.py``): the row then goes, and what is kept of a processed book has no such
fields. While the site owner hides the book it opens nothing, and goes on when the book is shown again.

No cache keeps an answer of those routes, nor of the two that make, end and tell the link (``NoStoreMiddleware``): it would go
on after the link was turned off, or reach somebody who sends none.

With the link comes a second random text, the card: the address of the preview picture, which chat companies get to see. It
opens that picture for as long as the link opens the book (``access.book_for_card``), and nothing else.
"""

from __future__ import annotations

import re
import secrets
from typing import Optional

from fastapi import Request
from pymongo import ReturnDocument
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.documents import LibraryBook
from app.writes import RowGone

HEADER = "X-Share-Link"
_LINK = re.compile(r"[A-Za-z0-9_-]{43}")  # secrets.token_urlsafe(32)
# What to write to end the link of a book. Together with the change that ends it, in one write.
NO_LINK = {"share_link": None, "share_card": None}
_NOT_KEPT = "no_cache_keeps_the_answer"  # on the request's state


async def kept_by_no_cache(request: Request) -> None:
    """For a route whose answer a link can change, or that tells its maker the link. ``async``, as the next one: a plain
    function would wait for a thread of the pool to do next to nothing."""
    setattr(request.state, _NOT_KEPT, True)


async def link_of(request: Request) -> Optional[str]:
    """The link that came with the request. What can't be one is as none. It is read here and not declared as a parameter,
    so that no refusal of FastAPI quotes it."""
    await kept_by_no_cache(request)
    sent = request.headers.get(HEADER, "")
    return sent if _LINK.fullmatch(sent) else None


class NoStoreMiddleware:
    """Every answer of a route that looks at the header, or that tells the link, is kept by no cache: the refusals too, and also
    when no link was sent, so that the headers of a refusal are the same whatever was sent. A pure ASGI middleware, because an
    ``HTTPException`` takes no headers along from the route's own response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        state = scope.setdefault("state", {})  # what ``request.state`` is made of

        async def answer(message: Message) -> None:
            if message["type"] == "http.response.start" and state.get(_NOT_KEPT):
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, answer)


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
