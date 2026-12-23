"""The pages of a PDF as pictures, and the folder they are kept in. What opens the PDF runs in the PDF process
(``app/pdf_process.py``), never in the API.

The API names these functions but does not run them, so PyMuPDF is loaded only where one is called. Nothing here may
load the settings: the process that calls hands over what is needed.
"""

from __future__ import annotations

import contextlib
import functools
import hashlib
import math
import os
import shutil
import time
from pathlib import Path
from typing import Any, Callable, Iterator, Optional, TypeVar

from app.pdf_process import PdfTooHeavy

T = TypeVar("T")

SCALE = 2.0  # of every picture, so that a page is drawn and kept once
MAX_PIXELS = 8_000_000  # in one picture: an A4 page has 2 million
MAX_SIDE = 20_000
MAX_CACHE_MB = 300  # for the pictures of one book
MAX_HEAVY_PAGES = 3  # with so many, the book has no page that is worth a try
HEAVY_FOR_S = 24 * 3600


class PageNotShown(Exception):
    """The PDF is damaged or locked, or cannot be opened, or the page has no size that can be drawn. The text is for
    the log: it never names the file."""


class PdfNotRead(Exception):
    """The server could not read a stored PDF from its disk, or write or remove it: a fault of ours, not of the PDF. The
    text says what failed, and never names the file."""


@contextlib.contextmanager
def unnamed_disk_faults() -> Iterator[None]:
    """Around work with a stored PDF: a fault of the disk is ``PdfNotRead``. Its own text, and the log of it, would name
    the file."""
    try:
        yield
    except OSError as error:
        raise PdfNotRead(error.strerror) from None


def is_whole(path: Path, pdf_hash: Optional[str] = None) -> bool:
    """Whether the file holds the PDF with this SHA-256; without one, the PDF that it is named after (``<SHA-256>.pdf``).
    False when it is not there, cannot be read to its end, or was cut short or damaged."""
    try:
        with path.open("rb") as pdf:
            return hashlib.file_digest(pdf, "sha256").hexdigest() == (pdf_hash or path.stem)
    except OSError:
        return False


class TriedBefore(PdfTooHeavy):
    """Too heavy, as somebody else has found out."""


def _reads_a_pdf(function: Callable[..., T]) -> Callable[..., T]:
    """Whatever goes wrong with the PDF inside is ``PageNotShown``, once the file is read."""

    @functools.wraps(function)
    def guarded(*args: Any) -> T:
        try:
            return function(*args)
        except (PageNotShown, PdfNotRead):
            raise
        except Exception as error:
            raise PageNotShown(type(error).__name__) from error

    return guarded


def _open(path: Path) -> Any:
    """None: the file is gone (the book was deleted while the request waited)."""
    import fitz

    with unnamed_disk_faults():
        try:
            pdf = path.read_bytes()  # not left to PyMuPDF: it does not say whether the file or the disk is at fault
        except FileNotFoundError:
            return None
    doc = fitz.open(stream=pdf, filetype="pdf")
    if doc.needs_pass:
        doc.close()
        raise PageNotShown("it is locked with a password")
    return doc


@_reads_a_pdf
def count_pages(path: Path) -> Optional[int]:
    """None: the file is gone."""
    doc = _open(path)
    if doc is None:
        return None
    with doc:
        return doc.page_count


def fitting_scale(width: float, height: float) -> float:
    """``SCALE``, or the largest one at which the picture of the page stays within ``MAX_SIDE`` and ``MAX_PIXELS``."""
    if not (0 < width < math.inf and 0 < height < math.inf):  # nor for a size that is not a number
        raise PageNotShown("the page has no size")
    scale = min(SCALE, MAX_SIDE / max(width, height))
    if math.ceil(width * scale) * math.ceil(height * scale) > MAX_PIXELS:
        fitting = math.sqrt(MAX_PIXELS / (width * height))
        # PyMuPDF rounds a side up to whole pixels: the sides are rounded down first, so that they still fit.
        scale = min(scale, math.floor(width * fitting) / width, math.floor(height * fitting) / height)
    if min(width, height) * scale < 1:
        raise PageNotShown("a side of the page is under one pixel")
    return scale


@_reads_a_pdf
def render_pdf_page(path: Path, page_num: int) -> Optional[bytes]:
    """The PNG of one page, smaller when the page is very large. None: there is no such page or file."""
    import fitz

    doc = _open(path)
    if doc is None:
        return None
    with doc:
        if not 1 <= page_num <= doc.page_count:
            return None
        page = doc[page_num - 1]
        scale = fitting_scale(page.rect.width, page.rect.height)
        return page.get_pixmap(matrix=fitz.Matrix(scale, scale)).tobytes("png")


# --- the folder of a book's pictures, and what was too heavy ---


def picture_name(page_num: int) -> str:
    return f"page-{page_num}-{SCALE:.1f}.png"


def kept_picture(cache: Path) -> Optional[bytes]:
    try:
        return cache.read_bytes()
    except OSError:  # most often it is not there
        return None


def heavy_marker(cache: Path) -> Path:
    """The empty file beside a page's picture that says: this page was too heavy to draw."""
    return cache.with_suffix(".heavy")


def tried_before(marker: Path) -> bool:
    """Whether this was too heavy in the last day, or so much else of the book that nothing more of it is tried."""
    fresh = set()
    with contextlib.suppress(OSError), os.scandir(marker.parent) as files:
        for file in files:
            if file.name.endswith(".heavy") and time.time() - file.stat().st_mtime < HEAVY_FOR_S:
                fresh.add(file.name)
    return marker.name in fresh or len(fresh) >= MAX_HEAVY_PAGES


def unless_tried(marker: Path, function: Callable[..., T], *args: Any) -> T:
    """``function(*args)``. A call that waited behind the one that found it too heavy is not another try."""
    if tried_before(marker):
        raise TriedBefore("it was tried before")
    return function(*args)


def draw_page(path: Path, cache: Path, page_num: int, keep_free: int) -> Optional[bytes]:
    """The PNG of one page, also kept as ``cache`` when there is room: the disk keeps ``keep_free`` bytes free. A request
    that waited for the same page gets what the one before it drew."""
    png = kept_picture(cache)
    if png is None:
        png = render_pdf_page(path, page_num)
        if png is not None:
            with contextlib.suppress(OSError):  # the book's folder was removed meanwhile, or the disk has a problem
                _keep(png, cache, keep_free)
    return png


def _keep(png: bytes, cache: Path, keep_free: int) -> None:
    folder = cache.parent
    folder.mkdir(parents=True, exist_ok=True)
    with os.scandir(folder) as files:
        kept = sum(file.stat().st_size for file in files)
    if kept + len(png) > MAX_CACHE_MB * 1024 * 1024 or shutil.disk_usage(folder).free - len(png) < keep_free:
        return
    # Written beside its place and moved there: another request must never read half a picture. One process writes, one
    # page at a time, so one name is enough, and what an ended process left there is written over.
    part = cache.with_suffix(".part")
    try:
        part.write_bytes(png)
        os.replace(part, cache)
    except OSError:
        part.unlink(missing_ok=True)
        raise
