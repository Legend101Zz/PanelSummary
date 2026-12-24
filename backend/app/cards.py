"""The preview picture of a manga, which a chat app shows beside a shared link: what is on it, and the folder it is kept in.

``app/card_child.py`` draws it, in the process of the cards. Nothing here asks who may see a picture: ``app/api/cards.py`` asks that
at every request, before it comes here. That a file is there says nothing about it.

A picture is kept under a name made from all that is on it (``key``), in a folder of its book: it is never written over, and a
change of the title, of the page or of anything else is another file. All of them together stay under a limit; the oldest go
first. Nothing is kept of a book that is gone (``forget``, called by ``app/deletion.py``).

One page is drawn at a time, and a few requests may wait for their turn (``_turn``). The art of a page can have some MB, so it is
loaded when the turn has come.

A page that cannot be drawn is remembered for a day, whoever asks and from whatever address, so that it takes its time once.
With three of them in a book no page of it is tried that day (``pdf_pages.tried_before``).
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import AsyncIterator, Awaitable, Callable, NamedTuple, Optional
from weakref import WeakValueDictionary

from bson import ObjectId

from app import access
from app.card_child import SPINES, draw
from app.documents import Edition, EditionPage, LibraryBook, User
from app.pdf_pages import HEAVY_FOR_S, kept_picture, tried_before
from app.pdf_process import CARDS, PdfBusy, PdfProcessKilled, PdfTooHeavy, in_card_process
from app.settings import get_settings
from app.uploads import keep_free_of_pictures

log = logging.getLogger(__name__)

LIMIT_S = 10
MAX_FOLDER_BYTES = 200 * 1024 * 1024  # a picture has about 200 KB
_LOOK = 3  # goes up with every change of what app/card_child.py draws: what was kept before is then not used any more


class CardNotDrawn(Exception):
    """This page cannot be drawn as a picture, or could not in the last day."""


class _Card(NamedTuple):
    edition_id: str
    page_number: int  # the page that is on it
    svg_hash: str
    beside_it: tuple[str, str, str, Optional[int], int, str]  # title, author, handle, page, pages, spine: as ``draw`` takes them


def key(svg_hash: str, title: str, author: str, handle: str, page: Optional[int], pages: int, spine: str) -> str:
    """The name of the file, from all that is on the picture. ``page``: the one that is shared; None: the whole manga."""
    return hashlib.sha256(json.dumps([_LOOK, svg_hash, title, author, handle, page, pages, spine]).encode()).hexdigest()


def spine_colour(book_id: str) -> str:
    """The colour that the cover of the book has in the app (``spineColour`` in frontend/components/shelf/spine.ts): FNV-1a, 32 bits."""
    found = 0x811C9DC5
    for one in book_id.encode():
        found = (found ^ one) * 0x01000193 & 0xFFFFFFFF
    return list(SPINES)[found % len(SPINES)]


async def picture(book: LibraryBook, page: Optional[int], hung_up: Callable[[], Awaitable[bool]], part: Optional[str]) -> Optional[bytes]:
    """The PNG for the whole manga, or for one page of it. None: the page is not drawn, or gone. Raises ``CardNotDrawn``, and
    ``PdfBusy`` when it cannot be drawn now. ``hung_up``: whether nobody waits for it any more. ``part``: an edition that
    ``is_a_part`` of the book; None: the one in the feed, as everywhere where others see the book."""
    card = await _card(book, page, part or book.feed_edition_id)
    if card is None:
        return None
    file = _folder(str(book.id)) / f"{key(card.svg_hash, *card.beside_it)}.png"
    png = await asyncio.to_thread(kept_picture, file)
    if png is None:
        async with _TURNS.setdefault(card.svg_hash, asyncio.Lock()):
            # the request before this one may have drawn it, or found that the page cannot be drawn
            png = await asyncio.to_thread(kept_picture, file)
            if png is None:
                png = await _draw(book, card, file, hung_up)
    return png


# One request at a time for each page, by the hash of its SVG, and one for all of them (``_ALL``). In the memory of the one API
# process, while somebody holds it.
_TURNS: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
_ALL = "all"
_in_line = 0  # requests that have the turn of all or wait for it


@contextlib.asynccontextmanager
async def _turn(hung_up: Callable[[], Awaitable[bool]]) -> AsyncIterator[None]:
    global _in_line
    if _in_line > CARDS.waiting:
        raise PdfBusy("too many pictures are waiting")
    _in_line += 1
    try:
        async with _TURNS.setdefault(_ALL, asyncio.Lock()):
            if await hung_up():  # the web server goes on with the request of a browser that went away
                raise PdfBusy("the browser went away")
            yield
    finally:
        _in_line -= 1


async def is_a_part(book: LibraryBook, edition_id: str) -> bool:
    """Whether a link to this book may name this edition: it is one of this very book, and its first page is drawn."""
    edition = await Edition.get_motor_collection().find_one({"_id": ObjectId(edition_id), "book_id": str(book.id)}, {"_id": 1})
    first = {"edition_id": edition_id, "page_number": 1, "status": "accepted"}
    return edition is not None and await EditionPage.get_motor_collection().count_documents(first, limit=1) > 0


async def _card(book: LibraryBook, page: Optional[int], edition_id: Optional[str]) -> Optional[_Card]:
    """What is on the picture now."""
    number = page or 1
    if not ObjectId.is_valid(edition_id or "") or not ObjectId.is_valid(book.owner_id or ""):
        return None
    edition = await Edition.find_one({"_id": ObjectId(edition_id), "book_id": str(book.id)})
    maker = await User.get(book.owner_id)
    pages = EditionPage.get_motor_collection()
    drawn = {"edition_id": edition_id, "status": "accepted"}
    row = await pages.find_one({**drawn, "page_number": number}, {"svg_hash": 1})  # not the art: most often there is a file
    if edition is None or maker is None or row is None or not row.get("svg_hash"):
        return None
    count = edition.page_total if page else await pages.count_documents(drawn)
    texts = (access.shown_title(book, None), author_line(book.author), maker.handle)
    return _Card(edition_id, number, row["svg_hash"], (*texts, page, max(count, number), spine_colour(str(book.id))))


def author_line(author: str) -> str:
    """As the shelf shows it (``authorLine`` in frontend/components/shelf/spine.ts): without what is in brackets, and without a
    bracket that never closes and all after it."""
    author = re.sub(r"\([^()]*\)|\[[^\[\]]*\]", " ", author)
    return " ".join(re.sub(r"[(\[].*", "", author, flags=re.DOTALL).split())


async def _draw(book: LibraryBook, card: _Card, file: Path, hung_up: Callable[[], Awaitable[bool]]) -> Optional[bytes]:
    mark = file.with_name(f"{hashlib.sha256(card.svg_hash.encode()).hexdigest()}.heavy")
    if await asyncio.to_thread(tried_before, mark):
        raise CardNotDrawn("it was tried before")
    this_one = {"edition_id": card.edition_id, "page_number": card.page_number, "status": "accepted", "svg_hash": card.svg_hash}
    try:
        async with _turn(hung_up):
            row = await EditionPage.get_motor_collection().find_one(this_one, {"svg": 1})
            if row is None or not row.get("svg"):  # it is being drawn anew
                return None
            png = await in_card_process(draw, row["svg"], *card.beside_it, limit_s=LIMIT_S)
    except PdfProcessKilled as error:  # the server is short of memory, and that need not be this page's doing
        raise PdfBusy(str(error)) from error
    except (PdfTooHeavy, ValueError) as error:  # it took too much, or ended the process, or it is no page
        log.warning("page %d of edition %s has no preview picture: %s", card.page_number, card.edition_id, error)
        await asyncio.to_thread(_mark, mark)
        await _nothing_of_a_gone_book(book)
        raise CardNotDrawn(str(error)) from error
    await asyncio.to_thread(_keep, png, file, keep_free_of_pictures())
    await _nothing_of_a_gone_book(book)
    return png


# --- the folder ---


def _folder(book_id: str) -> Path:
    return get_settings().cache_dir / "cards" / book_id


def forget(book_id: str) -> None:
    shutil.rmtree(_folder(book_id), ignore_errors=True)


async def _nothing_of_a_gone_book(book: LibraryBook) -> None:
    """The book may have been removed while its page was drawn, and the folder made anew by what was written after that."""
    if not await LibraryBook.get_motor_collection().count_documents({"_id": book.id}, limit=1):
        await asyncio.to_thread(forget, str(book.id))


def _mark(mark: Path) -> None:
    with contextlib.suppress(OSError):
        mark.parent.mkdir(parents=True, exist_ok=True)
        mark.touch()


_KEEPING = threading.Lock()  # one at a time looks at the size of the folder and adds to it


def _keep(png: bytes, file: Path, keep_free: int) -> None:
    """Not when the disk would have less than ``keep_free`` bytes free, or has a problem: the picture is then drawn again when
    somebody asks again. Written beside its place and moved there, so that nobody ever reads half of one."""
    part = file.with_name(f"{uuid.uuid4().hex}.part")
    with _KEEPING, contextlib.suppress(OSError):
        file.parent.mkdir(parents=True, exist_ok=True)
        if len(png) > MAX_FOLDER_BYTES or shutil.disk_usage(file.parent).free - len(png) < keep_free:
            return
        _make_room(file.parent.parent, len(png))
        try:
            part.write_bytes(png)
            os.replace(part, file)
        finally:
            part.unlink(missing_ok=True)


def _make_room(cards: Path, size: int) -> None:
    """Removes the oldest files of all books until so many bytes more fit in the limit, and the marks that are over."""
    found = []
    for path in cards.glob("*/*"):
        with contextlib.suppress(OSError):  # its book was removed just now
            found.append((path.stat().st_mtime, path.stat().st_size, path))
    used = sum(its_size for _, its_size, _ in found)
    for at, its_size, path in sorted(found):
        over = time.time() - at > HEAVY_FOR_S if path.suffix == ".heavy" else used + size > MAX_FOLDER_BYTES
        if over:
            path.unlink(missing_ok=True)
            used -= its_size
