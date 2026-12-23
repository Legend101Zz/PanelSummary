"""One-off migrations. ``python -m app.migrate step2 [--apply]`` and ``python -m app.migrate step3 [--apply]``

step2 gives the books that exist before accounts to the owner (the person whose address is OWNER_EMAIL):

- the owner's row is made when it is missing (no Google id yet: the first sign-in claims it, see
  ``accounts.person_from_google``); a row that is there is used as it is, its role included;
- every book with no owner gets that person as owner and is made private, except the sample (found by the hash of
  its PDF), which is made public;
- the old unique index on ``pdf_hash`` is dropped, so that two people may hold one PDF.

Without ``--apply`` nothing is written and no lock is taken: the counts say what an applied run would do. An applied
run holds the row ``{_id: "step2"}`` in the collection ``migration_locks`` while it works and removes it at the end,
also when it fails. A second applied run changes nothing.

step3 counts what stands in the way of two new unique indexes. With a count above 0 the API and the job runner cannot
start, because they build the indexes first; neither can step2, so step3 comes before it:

- ``books_with_two_open_editions``: books with more than one edition that is at work or waits for the review of its plan;
- ``people_with_two_open_runs``: people with more than one run queued or running in the free lane or on their own key.

It names each of them in the log (ids only) and writes nothing, with ``--apply`` too: which edition to stop is for a
person to decide.

Run it only against the database you mean to change: the settings (``MONGODB_URL``, ``DB_NAME``) decide which.
Logs carry the owner's user id only.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys
from typing import Optional

from motor.motor_asyncio import AsyncIOMotorClient
from pymongo.errors import DuplicateKeyError, OperationFailure

from app.accounts import free_handle
from app.db import close_db, init_db
from app.documents import LIVE_RUN, OPEN_EDITION, Edition, GenerationJob, LibraryBook, User
from app.samples import sample_hashes
from app.settings import get_settings

log = logging.getLogger(__name__)

LOCK_ID = "step2"
OLD_INDEX = "pdf_hash_1"
_INDEX_NOT_FOUND = 27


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
    private = await _books().update_many(ownerless, {"$set": {"owner_id": owner_id, "visibility": "private"}})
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


async def step3() -> dict:
    """Reads the database directly: ``init_db`` would build the indexes, which fails while there is something to count."""
    settings = get_settings()
    client = AsyncIOMotorClient(settings.mongodb_url)

    async def more_than_one(model, which: dict, by: dict) -> list[dict]:
        groups = [{"$match": which}, {"$group": {"_id": by, "ids": {"$push": {"$toString": "$_id"}}}}, {"$match": {"ids.1": {"$exists": True}}}]
        return await client[settings.db_name][model.Settings.name].aggregate(groups).to_list(None)

    try:
        # A field that is not there counts as null, as it does in an index.
        books = await more_than_one(Edition, OPEN_EDITION, {"book": {"$ifNull": ["$book_id", None]}})
        people = await more_than_one(GenerationJob, LIVE_RUN, {"user": {"$ifNull": ["$started_by", None]}, "lane": "$lane"})
    finally:
        client.close()
    for one in books:
        log.warning("open editions of one book: book=%s editions=%s", one["_id"]["book"], " ".join(one["ids"]))
    for one in people:
        log.warning("runs of one person: user=%s lane=%s jobs=%s", one["_id"]["user"], one["_id"]["lane"], " ".join(one["ids"]))
    return {"books_with_two_open_editions": len(books), "people_with_two_open_runs": len(people)}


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
    step = commands.add_parser("step3", help="count what stands in the way of the new unique indexes; run it before step2")
    step.add_argument("--apply", action="store_true", help="there is nothing to write yet: it only counts")
    args = parser.parse_args(argv)
    try:
        if args.command == "step3":
            counts = asyncio.run(step3())
        else:
            _owner_email()  # refuse before any connection is made
            counts = asyncio.run(_run(args.apply))
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 2
    for key, value in counts.items():
        print(f"{key}: {value}")
    if args.command == "step2" and not args.apply:
        print("dry run: nothing was written (add --apply to write)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    sys.exit(main())
