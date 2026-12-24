"""The preview pictures of shared links, for the robots of chat apps: they send no cookie and no header of ours.

So the answer is the same whoever asks, the maker of the manga too. Whether the picture may be seen is asked anew at every
request, before anything is looked for and once more before the answer, for the drawing can take a while. What was closed
in between, or never was open, is answered as an id that no book has, however the drawing ended.

A link can name the part of the book that it was made from (``?part=``, the id of an edition). That is asked behind the same
gate, both times, and opens nothing: a part that is none of this very book's, or is not begun, gives the answer without it.
"""

from __future__ import annotations

import re
from typing import Annotated, Awaitable, Callable, Optional

from fastapi import APIRouter, HTTPException, Path, Request, Response

from app import access, cards
from app.documents import LibraryBook
from app.pdf_process import PdfBusy

router = APIRouter()

PageNumber = Annotated[int, Path(ge=1, le=10_000)]

_PUBLIC = {"Cache-Control": "public, max-age=600"}
_SECRET = {"Cache-Control": "private, max-age=600", "X-Robots-Tag": "noindex"}
_PART = re.compile(r"[0-9a-f]{24}")


@router.get("/cards/m/{book_id}.png")
async def card_of_a_manga(request: Request, book_id: str) -> Response:
    return await _picture(request, lambda: access.book_for_read(book_id, None), None, _PUBLIC, _part_of(request))


@router.get("/cards/m/{book_id}/{page}.png")
async def card_of_a_page(request: Request, book_id: str, page: PageNumber) -> Response:
    return await _picture(request, lambda: access.book_for_read(book_id, None), page, _PUBLIC, _part_of(request))


@router.get("/cards/s/{share_card}.png")
async def card_of_a_secret_link(request: Request, share_card: str) -> Response:
    return await _picture(request, lambda: access.book_for_card(share_card), None, _SECRET, _part_of(request))


def _part_of(request: Request) -> Optional[str]:
    """The part that the address names. What can't be one is as none, and so are two. It is read here and not declared as a
    parameter: FastAPI would have an answer of its own for some of them."""
    sent = request.query_params.getlist("part")
    return sent[0] if len(sent) == 1 and _PART.fullmatch(sent[0]) else None


async def _picture(
    request: Request, the_book: Callable[[], Awaitable[LibraryBook]], page: Optional[int], headers: dict[str, str], part: Optional[str]
) -> Response:
    """``the_book`` answers 404 when the picture may not be seen."""
    book = await the_book()
    if part is not None and not await cards.is_a_part(book, part):
        part = None
    refused = HTTPException(status_code=404, detail="This page is not drawn.")
    png = None
    try:
        png = await cards.picture(book, page, request.is_disconnected, part)
    except cards.CardNotDrawn:
        refused = HTTPException(status_code=422, detail="This page can't be drawn as a picture.")
    except PdfBusy:
        busy = "The picture can't be drawn right now. Try again in a moment."
        refused = HTTPException(status_code=503, detail=busy, headers={"Retry-After": str(cards.LIMIT_S)})
    book = await the_book()
    if part is not None and not await cards.is_a_part(book, part):
        return await _picture(request, the_book, page, headers, None)
    if png is None:
        raise refused
    return Response(png, media_type="image/png", headers=headers)
