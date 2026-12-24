"""The preview pictures of shared links, for the robots of chat apps: they send no cookie and no header of ours.

So the answer is the same whoever asks, the maker of the manga too. Whether the picture may be seen is asked anew at every
request, before anything is looked for and once more before the answer, for the drawing can take a while. What was closed
in between, or never was open, is answered as an id that no book has, however the drawing ended.
"""

from __future__ import annotations

from typing import Annotated, Awaitable, Callable, Optional

from fastapi import APIRouter, HTTPException, Path, Request, Response

from app import access, cards
from app.documents import LibraryBook
from app.pdf_process import PdfBusy

router = APIRouter()

PageNumber = Annotated[int, Path(ge=1, le=10_000)]

_PUBLIC = {"Cache-Control": "public, max-age=600"}
_SECRET = {"Cache-Control": "private, max-age=600", "X-Robots-Tag": "noindex"}


@router.get("/cards/m/{book_id}.png")
async def card_of_a_manga(request: Request, book_id: str) -> Response:
    return await _picture(request, lambda: access.book_for_read(book_id, None), None, _PUBLIC)


@router.get("/cards/m/{book_id}/{page}.png")
async def card_of_a_page(request: Request, book_id: str, page: PageNumber) -> Response:
    return await _picture(request, lambda: access.book_for_read(book_id, None), page, _PUBLIC)


@router.get("/cards/s/{share_card}.png")
async def card_of_a_secret_link(request: Request, share_card: str) -> Response:
    return await _picture(request, lambda: access.book_for_card(share_card), None, _SECRET)


async def _picture(request: Request, the_book: Callable[[], Awaitable[LibraryBook]], page: Optional[int], headers: dict[str, str]) -> Response:
    """``the_book`` answers 404 when the picture may not be seen."""
    book = await the_book()
    refused = HTTPException(status_code=404, detail="This page is not drawn.")
    png = None
    try:
        png = await cards.picture(book, page, request.is_disconnected)
    except cards.CardNotDrawn:
        refused = HTTPException(status_code=422, detail="This page can't be drawn as a picture.")
    except PdfBusy:
        busy = "The picture can't be drawn right now. Try again in a moment."
        refused = HTTPException(status_code=503, detail=busy, headers={"Retry-After": str(cards.LIMIT_S)})
    await the_book()
    if png is None:
        raise refused
    return Response(png, media_type="image/png", headers=headers)
