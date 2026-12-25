"""Built-in samples: list them, install one. No model call, no spend (S2)."""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app import access, samples
from app.access import current_user
from app.documents import User
from app.pdf_pages import draw_page, kept_picture, picture_name
from app.pdf_process import PAGE_LIMIT_S, in_pdf_process
from app.settings import get_settings
from app.sources.pdf_source import MAX_PAGES
from app.turns import own_turn
from app.uploads import keep_free
from app.writes import RowGone

router = APIRouter()


@router.get("/samples")
async def list_samples() -> list[dict]:
    """Open to everyone, and the same answer for everyone: whether the sample is installed, and the ids of the
    book and edition only when that copy is public."""
    out = []
    for sample_id in samples.list_sample_ids():
        info = samples.sample_info(sample_id)
        assert info is not None
        out.append({"id": sample_id, "title": info.title, **await samples.installed_state(sample_id)})
    return out


@router.post("/samples/{sample_id}")
async def install_sample(sample_id: str, user: Optional[User] = Depends(current_user)) -> dict:
    """Only the site owner installs. The sample becomes the owner's public book, which everyone may read."""
    user = access.require_site_owner(user)
    if samples.sample_info(sample_id) is None:
        raise HTTPException(status_code=404, detail="No such sample")
    try:
        return await samples.install_sample(sample_id, user)
    except RowGone:
        detail = "The book was removed while the sample was being installed. Try again."
        raise HTTPException(status_code=409, detail=detail) from None


@router.get("/samples/{sample_id}/preview")
async def sample_preview(sample_id: str) -> dict:
    """Sample data for the first run and the landing, straight from the package. Installs nothing, writes nothing."""
    data = samples.preview(sample_id)
    if data is None:
        raise HTTPException(status_code=404, detail="No such sample")
    return data


@router.get("/samples/{sample_id}/pdf/page/{page_num}")
async def sample_pdf_page(sample_id: str, page_num: int, request: Request) -> Response:
    """One PDF page of the sample as a PNG, for the landing proof before the sample is installed. It is kept once it is
    drawn: the landing page does not wait behind somebody's PDF."""
    info = samples.sample_info(sample_id)
    png = None
    if info is not None and 1 <= page_num <= MAX_PAGES:  # before a path is built from the number
        folder = get_settings().cache_dir / f"sample-{info.id}-{info.pdf_hash[:16]}"  # another PDF, another folder
        cache = folder / picture_name(page_num)
        png = await asyncio.to_thread(kept_picture, cache)
        if png is None:
            pdf = info.directory / info.pdf
            async with own_turn(None, request):  # whoever asks: the route is open, and does not look
                # The floor of the uploads, not that of the other pictures: these are few, and everybody asks for them.
                png = await in_pdf_process(draw_page, pdf, cache, page_num, keep_free(), limit_s=PAGE_LIMIT_S)
    if png is None:
        raise HTTPException(status_code=404, detail="No such sample page")
    return Response(png, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})
