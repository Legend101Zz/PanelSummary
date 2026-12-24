"""Who is asking, and what they may do.

``current_user`` works as a FastAPI dependency and can be called directly. The ``require_*`` rules are
plain functions called inside handlers.

Who may make manga is one rule, ``can_make``, set by ``MAKING``. A run that costs money (start, resume,
approve, redraw) is for the person who made the manga only: ``require_runner``.

The site owner is a person whose stored role is "owner" AND whose email still equals the owner address
setting: a stored owner whose address no longer matches is a member, and with no owner address nobody is the
site owner.

Below the person rules come the book rules (pure functions of a book and a person: who may read, edit, start a
run and see the source) and then the loaders that apply them and answer 401, 403 or 404 (404 for anything the
person may not even read, so a private book is never confirmed to exist).

The secret link of a book (``app/links.py``) is one more reason to say yes to reading, and to nothing else. A loader is given
the link by the routes that a link opens; the others say nothing of it, and stay closed.
"""

from __future__ import annotations

import hmac
import re
from typing import Literal, Optional

from fastapi import HTTPException, Request

from app.accounts import effective_role
from app.documents import Edition, GenerationJob, LibraryBook, User, utcnow
from app.sessions import session_cookie_name, session_user
from app.settings import get_settings

_CACHE = "session_user"
OWN_KEY_NOT_OPEN = "Drawing with your own key is not open yet."


async def current_user(request: Request) -> Optional[User]:
    """The signed-in person, or None for a guest. A bad, expired or unknown cookie is a guest, never an error.
    The answer is kept on the request, so a second call does no database work."""
    if hasattr(request.state, _CACHE):
        return getattr(request.state, _CACHE)
    user = await session_user(request.cookies.get(session_cookie_name()), utcnow())
    setattr(request.state, _CACHE, user)
    return user


def is_site_owner(user: Optional[User]) -> bool:
    return user is not None and effective_role(user) == "owner"


def can_make(user: Optional[User]) -> bool:
    """The site owner always; any signed-in person when making is open."""
    return is_site_owner(user) or (user is not None and get_settings().making == "open")


def can_use_own_key(user: Optional[User]) -> bool:
    """Who may draw with a model key of their own (``OWN_KEY``)."""
    mode = get_settings().own_key
    return (mode != "off" and is_site_owner(user)) or (mode == "open" and user is not None)


def lane_for(user: User) -> Literal["owner", "free"]:
    """The lane a run of this person on the site's key is made in (app/lanes.py)."""
    return "owner" if is_site_owner(user) else "free"


def require_user(user: Optional[User]) -> User:
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in first.")
    return user


def require_maker(user: Optional[User]) -> User:
    user = require_user(user)
    if not can_make(user):
        raise HTTPException(status_code=403, detail="Making manga is only open to the site owner right now.")
    return user


def require_site_owner(user: Optional[User]) -> User:
    user = require_user(user)
    if not is_site_owner(user):
        raise HTTPException(status_code=404, detail="Not found")
    return user


def only_the_site_owner(user: Optional[User]) -> User:
    """For a route that nobody else is told of: everybody else, a guest too, gets the answer to a path that has no route."""
    if user is None or not is_site_owner(user):
        raise HTTPException(status_code=404)
    return user


# --- the book rules: pure ---


def is_closed(book: LibraryBook) -> bool:
    """What its switch says: a book with no owner is closed (to all but the site owner) whatever its visibility says, and so
    is a book that the site owner hid (to all but its owner and the site owner)."""
    return book.owner_id is None or book.visibility == "private" or book.hidden_at is not None


def is_undrawn(book: LibraryBook) -> bool:
    """No edition of it ever had its first page drawn (``app/feed.py``): it is a PDF, and no manga yet. Once there was one,
    a first page that is drawn again, or a later run that fails, changes nothing."""
    return book.feed_at is None


def is_private(book: LibraryBook) -> bool:
    """Whether the book is there for its owner and the site owner only. ``OPEN_TO_ALL`` is the same as a filter."""
    return is_closed(book) or is_undrawn(book)


# The books that are not private (``is_private``). The first two are asked for by value, as they are in the index
# ``feed_order``, which then gives the order of the feed; with ``$ne`` it could not. None: a row stored without the field.
OPEN_TO_ALL = {"visibility": {"$in": ["public", None]}, "hidden_at": None, "owner_id": {"$ne": None}, "feed_at": {"$ne": None}}


def owns(book: LibraryBook, user: Optional[User]) -> bool:
    """The site owner also owns the books that have no owner yet."""
    if user is None:
        return False
    return book.owner_id == str(user.id) or (book.owner_id is None and is_site_owner(user))


def opened_by(book: LibraryBook, link: Optional[str]) -> bool:
    """Whether this is the secret link of this very book, and one that opens it now: not while the site owner hides the book,
    nor before its first page is drawn. The switch is not looked at: an old link goes on while the book is public."""
    if link is None or book.share_link is None:
        return False
    if book.owner_id is None or book.hidden_at is not None or is_undrawn(book):
        return False
    return hmac.compare_digest(book.share_link.encode(), link.encode())


def can_read(book: LibraryBook, user: Optional[User], link: Optional[str] = None) -> bool:
    return not is_private(book) or owns(book, user) or is_site_owner(user) or opened_by(book, link)


def only_by_link(book: LibraryBook, user: Optional[User]) -> bool:
    """Of a person who was let in (``can_read``): whether nothing but their link opened the book. They are told what the
    pages of a shared link show, and less than everybody is told of a public manga."""
    return not can_read(book, user)


def can_edit(book: LibraryBook, user: Optional[User]) -> bool:
    return owns(book, user) or is_site_owner(user)


def can_start_run(book: LibraryBook, user: Optional[User]) -> bool:
    """Only the person who made the manga, not everyone who may edit it: the site owner starts no run on a member's."""
    return owns(book, user) and can_make(user)


def require_runner(book: LibraryBook, user: Optional[User]) -> User:
    """For every route that starts or restarts a job that calls the model."""
    user = require_maker(user)
    if not owns(book, user):
        raise HTTPException(status_code=403, detail="Only the person who made this manga can draw it.")
    return user


def can_see_source(book: LibraryBook, user: Optional[User], *, is_sample: bool) -> bool:
    return can_edit(book, user) or (is_sample and can_read(book, user))


def can_save(book: LibraryBook, user: Optional[User]) -> bool:
    """A public manga of somebody else. Not what only the site owner can read: no list of saved manga names it."""
    return user is not None and not is_private(book) and not owns(book, user)


def shown_title(book: LibraryBook, viewer: Optional[User]) -> str:
    """The title as this viewer is told it. One made from the file name is for those who may edit the book."""
    return "Untitled book" if book.title_from_file and not can_edit(book, viewer) else book.title


def told_titles(book: LibraryBook, viewer: Optional[User]) -> dict[str, str]:
    """The title in every answer that something can be shared from. Those who may edit the book are told how others read it
    too, for all that they hand to others. Nobody else learns that there is a difference: the field is not there."""
    others = {"title_for_others": shown_title(book, None)} if can_edit(book, viewer) else {}
    return {"title": shown_title(book, viewer), **others}


def is_sample_book(book: LibraryBook, owner: Optional[User]) -> bool:
    """The sample PDF, held by the site (no owner, or an owner whose role is owner). A member's own copy of the
    same PDF is not "the sample". An `owner` who is not the book's owner is ignored (treated as no owner)."""
    if owner is not None and str(owner.id) != book.owner_id:
        owner = None
    from app.samples import sample_hashes  # local import: samples reads the files of the sample on first use

    return book.pdf_hash in sample_hashes() and (book.owner_id is None or is_site_owner(owner))


# --- the book rules: loaders ---
#
# A book whose owner has no user row any more is not there for anyone, the site owner included.

_OBJECT_ID = re.compile(r"[0-9a-f]{24}")


async def _get(model, object_id: str):
    if not _OBJECT_ID.fullmatch(object_id or ""):
        return None
    return await model.get(object_id)


def _check_write(book: LibraryBook, user: Optional[User]) -> None:
    """The book is already known to be readable by this person."""
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in first.")
    if not can_edit(book, user):
        raise HTTPException(status_code=403, detail="This manga belongs to someone else.")


async def owner_missing(book: LibraryBook) -> bool:
    """The book names an owner and no user row has that id. A book with no owner is not "missing" one."""
    return book.owner_id is not None and await _get(User, book.owner_id) is None


async def book_for_read(book_id: str, user: Optional[User], link: Optional[str] = None) -> LibraryBook:
    book = await _get(LibraryBook, book_id)
    if book is None or not can_read(book, user, link) or await owner_missing(book):
        raise HTTPException(status_code=404, detail="Book not found")
    return book


async def book_for_link(link: Optional[str]) -> LibraryBook:
    """The book that this link opens now, the same for whoever asks."""
    book = await LibraryBook.find_one({"share_link": link}) if link is not None else None
    if book is None or not opened_by(book, link) or await owner_missing(book):
        raise HTTPException(status_code=404, detail="Nothing is here.")
    return book


async def book_for_card(card: str) -> LibraryBook:
    """The book whose preview picture is at this secret address (``share_card``): for as long as its secret link opens it."""
    book = await LibraryBook.find_one({"share_card": card})
    if book is None or not opened_by(book, book.share_link) or await owner_missing(book):
        raise HTTPException(status_code=404, detail="Nothing is here.")
    return book


async def book_for_write(book_id: str, user: Optional[User]) -> LibraryBook:
    book = await book_for_read(book_id, user)
    _check_write(book, user)
    return book


async def _edition_and_book(edition_id: str, user: Optional[User], link: Optional[str] = None) -> tuple[Edition, LibraryBook]:
    edition = await _get(Edition, edition_id)
    book = await _get(LibraryBook, edition.book_id) if edition is not None else None
    if edition is None or book is None or not can_read(book, user, link) or await owner_missing(book):
        raise HTTPException(status_code=404, detail="Edition not found")
    return edition, book


async def edition_for_read(edition_id: str, user: Optional[User], link: Optional[str] = None) -> tuple[Edition, LibraryBook]:
    return await _edition_and_book(edition_id, user, link)


async def edition_for_write(edition_id: str, user: Optional[User]) -> tuple[Edition, LibraryBook]:
    edition, book = await _edition_and_book(edition_id, user)
    _check_write(book, user)
    return edition, book


async def job_for_read(job_id: str, user: Optional[User]) -> GenerationJob:
    job = await _get(GenerationJob, job_id)
    book = await _get(LibraryBook, job.book_id) if job is not None else None
    if job is None or book is None or not can_read(book, user) or await owner_missing(book):
        raise HTTPException(status_code=404, detail="Job not found")
    return job


async def require_source(book: LibraryBook, user: Optional[User]) -> None:
    """The source text and the source PDF pages: the book's editors, and for a sample everyone who can read it."""
    owner = await _get(User, book.owner_id) if book.owner_id else None
    if not can_see_source(book, user, is_sample=is_sample_book(book, owner)):
        raise HTTPException(status_code=404, detail="Not found")


async def books_for(user: Optional[User], scope: Literal["mine", "public"]) -> list[LibraryBook]:
    """Newest first. "public": every book that is not private, the same ones for everybody. "mine": the person's own
    books, the site owner's also those with no owner; a guest has none, so a guest gets the public list."""
    if scope == "public" or user is None:
        query: dict = OPEN_TO_ALL
    elif is_site_owner(user):
        query = {"$or": [{"owner_id": str(user.id)}, {"owner_id": None}]}
    else:
        query = {"owner_id": str(user.id)}
    return await LibraryBook.find(query).sort("-created_at").to_list()
