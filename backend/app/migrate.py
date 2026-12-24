"""One-off migrations. ``python -m app.migrate step2 [--apply]``, ``python -m app.migrate step3 [--apply]`` and
``python -m app.migrate names [--apply]``, and a look at what is left over: ``python -m app.migrate leftovers``

step2 gives the books that exist before accounts to the owner (the person whose address is OWNER_EMAIL):

- the owner's row is made when it is missing (no Google id yet: the first sign-in claims it, see
  ``accounts.person_from_google``); a row that is there is used as it is, its role included;
- every book with no owner gets that person as owner and is made private, except the sample (found by the hash of
  its PDF), which is made public;
- the old unique index on ``pdf_hash`` is dropped, so that two people may hold one PDF.

Without ``--apply`` nothing is written and no lock is taken: the counts say what an applied run would do. An applied
run holds the row ``{_id: "step2"}`` in the collection ``migration_locks`` while it works and removes it at the end,
also when it fails. A second applied run changes nothing.

step3 has three parts. It counts what stands in the way of two new unique indexes. With a count above 0 the API and the
job runner cannot start, because they build the indexes first; neither can step2, so step3 comes before it:

- ``books_with_two_open_editions``: books with more than one edition that is at work or waits for the review of its plan;
- ``people_with_two_open_runs``: people with more than one run queued or running in the free lane or on their own key.

It names each of them in the log (ids only) and changes none of them: which edition to stop is for a person to decide.

It puts the books from before in the feed (``app/feed.py``), each with its newest edition whose page 1 is accepted and the
time at which that one ended (or its page 1 was drawn, when it has not ended): ``books_put_in_feed``. A book with no such
edition goes in with the newest one whose page 1 was accepted once, and is being drawn again or failed since. Without
``--apply`` that is a count as well. With it the books are written, unless one of the two counts above is not 0: then
nothing is.

And it counts the public books that guests see today and will not see any more, because no first page of them was ever drawn:
``public_books_without_a_first_page``, and how many of them have other pages that are drawn: ``of_these_with_other_pages``.
The log names them (ids only). They stay as they are, for their makers to go on with, and do not hold ``--apply`` up.

Run ``step3 --apply`` BEFORE the new release starts: to the new release a book that is not in the feed is one whose first
page was never drawn, and nobody but its maker and the site owner finds it. Until it has run, guests miss the public books
from before, the sample among them. The old release does not know the feed: for its guests nothing changes. Run it once
more after the new release has started, for what the old one drew in between (each start of the new job runner does that too).

step3 reads and writes the database directly and builds no index, so it can run beside either release. It never replaces a
newer edition in the feed, so a second run changes only what the old release drew in between.

names looks for books whose title or author stands on none of the first pages of the PDF, or is an address
(``sources/pdf_names.py``): earlier releases took both from the PDF's hidden data, where a computer writes its user and the
name of a file, or from any line of page 1. It reads each stored PDF again, one at a time, in the PDF process and with the
limits of an upload, and says of each such name whether it goes or another comes in its place. With ``--apply`` (or
``--write``) the book gets what a new upload of its PDF would get there, or nothing: in its row, in what was read from the
PDF, and in the reading notes, which the model made with the old names. Where there is no author, it writes none. A section
that has the name of a file from the PDF's outline gets a neutral one ("Section 3") in the last two of these; its id and its
borders stay. Pages that are drawn stay as they are, and so does what the model wrote. It can take a good name away, when a
cover is a picture: ``--skip <id>`` leaves a book alone, and ``docs/v0.4/STEP3-GO-LIVE.md`` (step 9) tells how to keep the old
names first. A book that is being read or drawn, or waits for the review of its plan, is left alone: run it again later. A
file that is not the one that was added counts as not read. It deletes nothing, and a second run finds nothing more.

leftovers lists the files of the PDF folder that no book and no kept book names, and the books whose owner's row is
gone. It only reads, and deletes nothing: the file of an upload that is under way is in the list too. A file that a
stopped removal set aside, and that a book needs because its own is missing or broken, is listed apart.

Run it only against the database you mean to change: the settings (``MONGODB_URL``, ``DB_NAME``) decide which.
Logs carry the owner's user id only.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import re
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Optional

from bson import ObjectId
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError, OperationFailure

from app.access import OPEN_TO_ALL
from app.accounts import free_handle
from app.db import close_db, init_db
from app.documents import LIVE_RUN, OPEN_EDITION, Edition, EditionPage, GenerationJob, LibraryBook, User
from app.feed import missing, put_in_the_feed
from app.links import NO_LINK
from app.pdf_pages import is_whole
from app.pdf_process import READ_LIMIT_S, in_pdf_process
from app.samples import sample_hashes
from app.settings import get_settings
from app.sources.pdf_source import ParsedSource, parse_pdf
from app.uploads import title_of_file

log = logging.getLogger(__name__)

LOCK_ID = "step2"
OLD_INDEX = "pdf_hash_1"
_INDEX_NOT_FOUND = 27
_UNTIL_THEN = "until it has run, the new release shows the books from before to nobody but their makers and the site owner"
_SET_ASIDE = re.compile(r"(.+)\.[0-9a-f]{32}\.gone")  # how ``deletion.remove_pdf_if_unused`` names one


class Refused(Exception):
    """The run must not start; the message is the one line that tells why."""


def _owner_email() -> str:
    email = get_settings().owner_email.strip().lower()
    if not email:
        raise Refused("OWNER_EMAIL is not set, so there is nobody to give the books to.")
    return email


def _books():
    return LibraryBook.get_motor_collection()


def _locks():
    return _books().database["migration_locks"]


async def _counts(email: str) -> dict:
    """What an applied run would do, from what is stored now. Reads only."""
    ownerless = {"owner_id": None}  # also matches a book that has no such field
    total = await _books().count_documents(ownerless)
    left_public = await _books().count_documents({**ownerless, "pdf_hash": {"$in": sorted(sample_hashes())}})
    return {
        "owner_user": "exists" if await User.find_one(User.email == email) is not None else "created",
        "books_given_owner": total,
        "books_made_private": total - left_public,
        "books_left_public": left_public,
        "old_index_dropped": OLD_INDEX in await _books().index_information(),
    }


async def _owner_row(email: str) -> tuple[User, bool]:
    """The owner's row and whether this call made it. A row made meanwhile (a first sign-in) is used."""
    for _ in range(3):
        existing = await User.find_one(User.email == email)
        if existing is not None:
            return existing, False
        user = User(email=email, name="", handle=await free_handle("reader"), role="owner", welcomed=False)
        try:
            await user.insert()
        except DuplicateKeyError:  # the email or the handle was taken between the check and the write
            continue
        return user, True
    raise RuntimeError("The owner row could not be made.")


async def _apply(email: str) -> dict:
    user, created = await _owner_row(email)
    owner_id = str(user.id)  # a string: an ObjectId would match no query and fail the document's validation
    ownerless = {"owner_id": None}
    public = await _books().update_many(
        {**ownerless, "pdf_hash": {"$in": sorted(sample_hashes())}}, {"$set": {"owner_id": owner_id, "visibility": "public"}}
    )
    closed = {"owner_id": owner_id, "visibility": "private", **NO_LINK}
    private = await _books().update_many(ownerless, {"$set": closed})
    dropped = False
    try:
        await _books().drop_index(OLD_INDEX)
        dropped = True
    except OperationFailure as error:
        if error.code != _INDEX_NOT_FOUND:
            raise
    counts = {
        "owner_user": "created" if created else "exists",
        "books_given_owner": public.modified_count + private.modified_count,
        "books_made_private": private.modified_count,
        "books_left_public": public.modified_count,
        "old_index_dropped": dropped,
    }
    log.info("migration step2 applied owner=%s %s", user.id, counts)
    return counts


async def step2(*, apply: bool) -> dict:
    email = _owner_email()
    if not apply:
        return await _counts(email)
    try:
        await _locks().insert_one({"_id": LOCK_ID})
    except DuplicateKeyError:
        raise Refused("Another run of step2 holds the lock (the row step2 in migration_locks). Remove the row if no run is going.") from None
    try:
        return await _apply(email)
    finally:
        await _locks().delete_one({"_id": LOCK_ID})  # only reached by the run that made the row


async def step3(*, apply: bool = False) -> dict:
    """Uses the database directly: ``init_db`` would build the indexes, which fails while there is something to count."""
    settings = get_settings()
    client = AsyncIOMotorClient(settings.mongodb_url)
    try:
        database = client[settings.db_name]
        in_the_way = await _in_the_way(database)
        if apply and any(in_the_way.values()):
            counts = ", ".join(f"{key}: {value}" for key, value in in_the_way.items())
            raise Refused(f"Nothing was written. Both of these must be 0 first ({counts}); the log names the rows.")
        entries = await missing(database)
        put = len(entries)
        if apply:
            put = await put_in_the_feed(database, entries)
            log.info("migration step3 applied books_put_in_feed=%d", put)
        return {**in_the_way, "books_put_in_feed": put, **await _not_seen_any_more(database, {book_id for book_id, *_ in entries})}
    finally:
        client.close()


async def _in_the_way(database) -> dict[str, int]:
    async def more_than_one(model, which: dict, by: dict) -> list[dict]:
        oldest_first = {"$sort": {"_id": 1}}
        ids = {"$push": {"$toString": "$_id"}}
        groups = [{"$match": which}, oldest_first, {"$group": {"_id": by, "ids": ids}}, {"$match": {"ids.1": {"$exists": True}}}]
        return await database[model.Settings.name].aggregate(groups).to_list(None)

    # A field that is not there counts as null, as it does in an index.
    books = await more_than_one(Edition, OPEN_EDITION, {"book": {"$ifNull": ["$book_id", None]}})
    people = await more_than_one(GenerationJob, LIVE_RUN, {"user": {"$ifNull": ["$started_by", None]}, "lane": "$lane"})
    for one in books:
        log.warning("open editions of one book: book=%s editions=%s", one["_id"]["book"], " ".join(one["ids"]))
    for one in people:
        log.warning("runs of one person: user=%s lane=%s jobs=%s", one["_id"]["user"], one["_id"]["lane"], " ".join(one["ids"]))
    return {"books_with_two_open_editions": len(books), "people_with_two_open_runs": len(people)}


async def _not_seen_any_more(database, get_a_place: set[str]) -> dict[str, int]:
    """The books that are open to all but for their first page (``access.OPEN_TO_ALL``), without those that get a place now."""
    editions, pages = database[Edition.Settings.name], database[EditionPage.Settings.name]
    undrawn = database[LibraryBook.Settings.name].find({**OPEN_TO_ALL, "feed_at": None}, {"owner_id": 1})
    owner_of = {str(book["_id"]): book["owner_id"] async for book in undrawn if str(book["_id"]) not in get_a_place}
    there = {"_id": {"$in": [ObjectId(one) for one in set(owner_of.values()) if ObjectId.is_valid(one)]}}
    owners = {str(user["_id"]) async for user in database[User.Settings.name].find(there, {"_id": 1})}
    books = sorted(book for book, owner in owner_of.items() if owner in owners)  # of the others nobody sees a thing today
    book_of = {str(one["_id"]): one["book_id"] async for one in editions.find({"book_id": {"$in": books}}, {"book_id": 1})}
    drawn = await pages.distinct("edition_id", {"edition_id": {"$in": list(book_of)}, "status": "accepted"})
    others = {book_of[edition_id] for edition_id in drawn}
    for book in books:
        log.warning("public book without a first page: book=%s other_pages=%s", book, "yes" if book in others else "no")
    return {"public_books_without_a_first_page": len(books), "of_these_with_other_pages": len(others)}


async def names(*, apply: bool = False, skip: Sequence[str] = ()) -> dict:
    """The log names a book by its id only, and an error by its kind: its text can name the file."""
    settings = get_settings()
    counts = dict.fromkeys(("books", "books_with_a_hidden_title", "books_with_a_hidden_author", "books_with_a_file_as_a_section_name"), 0)
    counts |= dict.fromkeys(("books_put_right", "books_skipped", "books_at_work_left_alone", "books_not_read"), 0)
    client = AsyncIOMotorClient(settings.mongodb_url)
    try:
        database = client[settings.db_name]
        fields = {"title": 1, "title_from_file": 1, "author": 1, "original_filename": 1, "pdf_path": 1, "pdf_hash": 1}
        books = await database["library_books"].find({}, fields).sort("_id", 1).to_list(None)
        if unknown := set(skip) - {str(book["_id"]) for book in books}:
            raise Refused(f"Nothing was written. There is no book with this id: {', '.join(sorted(unknown))}")
        for book in books:
            source = await database["book_sources"].find_one({"book_id": str(book["_id"])}, {"title": 1, "author": 1, "sections": 1})
            if source is None:  # no PDF was read, so no name was taken from one
                continue
            counts["books"] += 1
            if str(book["_id"]) in skip:
                counts["books_skipped"] += 1
                continue
            taken = {name: source.get(name) or "" for name in ("title", "author")}
            try:
                read = await in_pdf_process(parse_pdf, book["pdf_path"], taken, limit_s=READ_LIMIT_S)
                if read.content_hash != book["pdf_hash"]:  # a file that lost its end can have empty pages
                    raise ValueError("not the file that was added")
            except Exception as error:  # noqa: BLE001 - whatever it is, the other books are looked at
                counts["books_not_read"] += 1
                log.warning("not read: book=%s %s", book["_id"], type(error).__name__)
                continue
            # An empty name hides nothing, so it stays empty, whatever a new upload would find. Nor does a title that comes from
            # the file's name: it is shown to nobody else.
            title = taken["title"] not in ("", read.title) or not (book.get("title_from_file") or book["title"] == read.title)
            author = any(one and one != read.author for one in (taken["author"], book.get("author")))
            # Only a section that is the same one still: another rule for the borders would give its id to another text.
            now = {(one.id, one.page_start, one.page_end): one.title for one in read.sections}
            old = {(one["id"], one["page_start"], one["page_end"]): one["title"] for one in source.get("sections") or []}
            sections = {one[0]: now[one] for one in old if one in now and now[one] != old[one]}
            if not title and not author and not sections:
                continue
            counts["books_with_a_hidden_title"] += title
            counts["books_with_a_hidden_author"] += author
            counts["books_with_a_file_as_a_section_name"] += bool(sections)
            at_work = await _at_work(database, book["_id"])
            counts["books_at_work_left_alone"] += at_work
            told = [("another" if new else "goes") if wrong else "stays" for wrong, new in ((title, read.title), (author, read.author))]
            log.warning("names to put right: book=%s title=%s author=%s sections=%d at_work=%s", book["_id"], *told, len(sections), "yes" if at_work else "no")
            if apply and not at_work:
                await _put_names_right(database, book, read, title=title, author=author, sections=sections)
                counts["books_put_right"] += 1
        return counts
    finally:
        client.close()


async def _at_work(database, book_id: ObjectId) -> bool:
    """Whether the book is being read or drawn, or may go on at any moment."""
    signs = {
        "library_books": {"_id": book_id, "status": {"$in": ["uploaded", "parsing"]}},
        "editions": {"book_id": str(book_id), **OPEN_EDITION},
        "generation_jobs": {"book_id": str(book_id), "status": {"$in": ["queued", "running"]}},
    }
    return any([await database[name].count_documents(which, limit=1) for name, which in signs.items()])


async def _put_names_right(database, book: dict, read: ParsedSource, *, title: bool, author: bool, sections: dict[str, str]) -> None:
    """``sections``: the new names, by the id. What was read goes last: a run that is stopped before that finds the book again."""
    book_id = str(book["_id"])
    editions = [str(one) for one in await database["editions"].distinct("_id", {"book_id": book_id})]
    in_notes = {"title": read.title or "Untitled"}  # as the model is told it
    in_row = {"title": read.title or title_of_file(book.get("original_filename") or ""), "title_from_file": not read.title}
    for collection, which, at, titles in (
        ("edition_artifacts", {"edition_id": {"$in": editions}, "kind": "understanding"}, "content.", in_notes),
        ("book_understandings", {"book_id": book_id}, "understanding.", in_notes),
        ("library_books", {"_id": book["_id"]}, "", in_row),
        ("book_sources", {"book_id": book_id}, "", {"title": read.title}),
    ):
        if title:
            await database[collection].update_many(which, {"$set": {at + key: value for key, value in titles.items()}})
        if author:  # an empty one stays empty
            named = {**which, f"{at}author": {"$nin": ["", None]}}
            await database[collection].update_many(named, {"$set": {f"{at}author": read.author}})
        for section, name in sections.items():
            it = {**which, f"{at}sections.id": section}
            await database[collection].update_many(it, {"$set": {f"{at}sections.$[it].title": name}}, array_filters=[{"it.id": section}])


async def leftovers() -> dict:
    """Reads only; ``init_db`` would build indexes. The log names a file by its hash and a book by its id, no title."""
    settings = get_settings()
    if not settings.pdf_dir.is_dir():
        raise Refused(f"There is no folder {settings.pdf_dir}. STORAGE_DIR must be the one the service uses.")
    # Before the rows: an upload stores its file first and makes its row after that.
    files = {file.name: file.stat() for file in sorted(settings.pdf_dir.iterdir()) if file.is_file()}
    client = AsyncIOMotorClient(settings.mongodb_url)
    try:
        database = client[settings.db_name]
        books = await database["library_books"].find({}, {"pdf_hash": 1, "pdf_path": 1, "owner_id": 1, "visibility": 1}).to_list(None)
        kept = await database["kept_books"].find({}, {"pdf_hash": 1, "pdf_path": 1}).to_list(None)
        people = {str(row["_id"]) async for row in database["users"].find({}, {"_id": 1})}
    finally:
        client.close()
    named = {name for row in [*books, *kept] for name in (f"{row['pdf_hash']}.pdf", Path(row["pdf_path"]).name)}
    needed = [name for name in files if (aside := _SET_ASIDE.fullmatch(name)) and aside[1] in named and not is_whole(settings.pdf_dir / aside[1])]
    unnamed = [name for name in files if name not in named and name not in needed]
    ownerless = [book for book in books if book.get("owner_id") is not None and book["owner_id"] not in people]
    for what, names in (("set aside, but a book still needs it", needed), ("no row names this file", unnamed)):
        for name in names:
            size, written = files[name].st_size / 1e6, date.fromtimestamp(files[name].st_mtime)
            log.warning("%s: %s %.1f MB, written %s", what, name, size, written)
    for book in ownerless:
        log.warning("the owner of this book is gone: %s %s", book["_id"], book.get("visibility", "public"))
    return {
        "pdf_files": len(files),
        "pdf_files_that_no_row_names": len(unnamed),
        "pdf_files_set_aside_that_a_book_needs": len(needed),
        "books": len(books),
        "books_whose_owner_is_gone": len(ownerless),
    }


async def _run(apply: bool) -> dict:
    await init_db()
    try:
        return await step2(apply=apply)
    finally:
        close_db()


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.migrate", description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    step = commands.add_parser("step2", help="give the books that exist before accounts to the owner")
    step.add_argument("--apply", action="store_true", help="write the changes (without it nothing is written)")
    text = "count what the new unique indexes cannot take, and fill the feed; run it before step2, and with --apply BEFORE the new release starts"
    step = commands.add_parser("step3", help=text, description=f"{text}: {_UNTIL_THEN}")
    step.add_argument("--apply", action="store_true", help="put the books in the feed (without it nothing is written)")
    step = commands.add_parser("names", help="count the books whose title or author stands on no page of the PDF, and put them right")
    step.add_argument("--apply", "--write", action="store_true", help="put them right (without it nothing is written)")
    step.add_argument("--skip", action="append", default=[], metavar="ID", help="leave this book alone: its names are right (can be given more than once)")
    commands.add_parser("leftovers", help="list the PDF files that no row names and the books whose owner is gone; it only reads")
    args = parser.parse_args(argv)
    try:
        if args.command == "leftovers":
            counts = asyncio.run(leftovers())
        elif args.command == "step3":
            counts = asyncio.run(step3(apply=args.apply))
        elif args.command == "names":
            counts = asyncio.run(names(apply=args.apply, skip=args.skip))
        else:
            _owner_email()  # refuse before any connection is made
            counts = asyncio.run(_run(args.apply))
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 2
    for key, value in counts.items():
        print(f"{key}: {value}")
    if args.command != "leftovers" and not args.apply:
        print("dry run: nothing was written (add --apply to write)", file=sys.stderr)
        if counts.get("books_put_in_feed"):
            print(f"Run step3 --apply before the new release starts: {_UNTIL_THEN}.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    sys.exit(main())
