"""The preview pictures of shared links, for the robots of chat apps: they send no cookie and no header of ours.

So the answer is the same whoever asks, the maker of the manga too. Whether the picture may be seen is asked anew at every
request, before anything is looked for and once more when it is there, for the drawing can take a while. What was closed
in between, or never was open, is answered as an id that no book has.
"""

from __future__ import annotations

from typing import Annotated, Awaitable, Callable, Optional

from fastapi import APIRouter, HTTPException, Path, Response

from app import access, cards
from app.documents import LibraryBook
from app.pdf_process import PdfBusy

router = APIRouter()

PageNumber = Annotated[int, Path(ge=1, le=10_000)]


@router.get("/cards/m/{book_id}.png")
async def card_of_a_manga(book_id: str) -> Response:
    return await _picture(lambda: access.book_for_read(book_id, None), None, "public")


@router.get("/cards/m/{book_id}/{page}.png")
async def card_of_a_page(book_id: str, page: PageNumber) -> Response:
    return await _picture(lambda: access.book_for_read(book_id, None), page, "public")


@router.get("/cards/s/{share_card}.png")
async def card_of_a_secret_link(share_card: str) -> Response:
    return await _picture(lambda: access.book_for_card(share_card), None, "private")


async def _picture(the_book: Callable[[], Awaitable[LibraryBook]], page: Optional[int], kept_by: str) -> Response:
    """``the_book`` answers 404 when the picture may not be seen."""
    book = await the_book()
    try:
        png = await cards.picture(book, page)
    except cards.CardNotDrawn:
        raise HTTPException(status_code=422, detail="This page can't be drawn as a picture.") from None
    except PdfBusy:
        busy = "Too many pictures are being drawn right now. Try again in a moment."
        raise HTTPException(status_code=503, detail=busy, headers={"Retry-After": str(cards.LIMIT_S)}) from None
    await the_book()
    if png is None:
        raise HTTPException(status_code=404, detail="This page is not drawn.")
    return Response(png, media_type="image/png", headers={"Cache-Control": f"{kept_by}, max-age=600"})
