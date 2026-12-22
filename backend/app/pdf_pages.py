"""The pages of a PDF as pictures. These run in the PDF process (``app/pdf_process.py``), never in the API.

The API names these functions but does not run them, so PyMuPDF is loaded only where one is called.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from app.pdf_process import PdfTooHeavy


def count_pages(path: Path) -> Optional[int]:
    """None: the file is gone (the book was deleted while the request waited)."""
    import fitz

    try:
        with fitz.open(path) as doc:
            return doc.page_count
    except fitz.FileNotFoundError:
        return None


def render_pdf_page(path: Path, page_num: int, scale: float = 2.0) -> Optional[bytes]:
    """The PNG of one page. None: there is no such page or file."""
    import fitz

    try:
        with fitz.open(path) as doc:
            if not 1 <= page_num <= doc.page_count:
                return None
            return doc[page_num - 1].get_pixmap(matrix=fitz.Matrix(scale, scale)).tobytes("png")
    except fitz.FileNotFoundError:
        return None


def heavy_marker(cache: Path) -> Path:
    """The empty file beside a page's picture that says: this page, at this scale, was too heavy to draw."""
    return cache.with_suffix(".heavy")


def draw_page(path: Path, cache: Path, page_num: int, scale: float) -> Optional[bytes]:
    """The PNG of one page of a book, also written to ``cache``. A request that waited for the same page gets what the
    one before it found."""
    try:
        return cache.read_bytes()
    except FileNotFoundError:
        pass
    if heavy_marker(cache).exists():
        raise PdfTooHeavy("it was tried before")
    png = render_pdf_page(path, page_num, scale)
    if png is None:
        return None
    # Written beside its place and moved there: another request must never read half a picture. One process writes, one
    # page at a time, so one name is enough, and what an ended process left there is written over.
    part = cache.with_suffix(".part")
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        part.write_bytes(png)
        os.replace(part, cache)
    except FileNotFoundError:
        pass  # the book's folder was removed meanwhile
    return png
