"""Database side of the frontend fixture seed (see seed-fixture.ts).

Run with the backend venv, never directly against a real database:

    backend/.venv/bin/python frontend/scripts/seed_fixture_db.py parse <pdf>
        -> prints {"source": ParsedSource, "page_texts": [...]} as JSON

    backend/.venv/bin/python frontend/scripts/seed_fixture_db.py insert < docs.json
        -> wipes and fills the disposable fixture database

The target is the disposable fixture database "ps_frontend_fixture" on one of two exact MongoDB addresses,
mongodb://127.0.0.1:27018 (the first stack) and mongodb://127.0.0.1:27019 (the second stack, in the other worktree), or
a private "launch_t5*" database on another local port. Anything else is refused, before any connection
(`target_allowed`). The two addresses are listed in full, never matched by a pattern: `insert` wipes the
database it is given.

A book may carry `pdf_extra` (a short text added after the end of its PDF, so the file's hash is new). A book belongs to Sample Owner, or to the sample person whose id
its document gives as `owner_id` (or to Sample Maker, a fourth person who has no session and is there only while a book is theirs); it may say
`"visibility": "private"`, else it is public. Three more parts, for a member's free pages: `people` ({"writer":
{"free_pages_used": 6, "welcomed": false}}), `started_today` (["writer"]: their free start of this UTC day is used) and `spent_today` ({edition id: US dollars}, the money of
all free runs of this UTC day). A new UTC day ends what the last two say, as on the real site. A database seeded before accounts has the old unique index on `pdf_hash` alone: `insert` drops it (the server
makes the (owner, hash) index when it starts).

Besides the books, `insert` writes three signed-in people (Sample Owner, Sample Reader and Sample Writer) with a session each, and the three cookie tokens go to `.dev/fixture-sessions.json` at the repository root (mode 600, git-ignored), for
the look scripts (scripts/look/session.mjs). The people and sessions are built from the backend's own code
(`app.sessions`, `app.dev_session`), so the server can load them. A reseed keeps the three people and their sessions (same ids, same tokens: the tokens in
the file are reused when it holds all three, else fresh ones are made and the file is written), so a browser that is signed in
stays signed in across a reseed; every other user and session is removed first (a stranger holding a sample email or handle
would stop the upsert), and the sample ids are never among what is removed, so a kept sample session is never missing.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

# The two stacks a fixture seed may fill, by exact address (the second is the other worktree's stack). Not a pattern.
FIXTURE_URLS = ("mongodb://127.0.0.1:27018", "mongodb://127.0.0.1:27019")
FIXTURE_DB = "ps_frontend_fixture"
SHARED_TEST_URL = "mongodb://127.0.0.1:27028"  # the shared test MongoDB: never wiped by a seed
REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "backend"
SESSIONS_FILE = REPO / ".dev" / "fixture-sessions.json"
# The fixture stack is always local http, so its session cookie has the plain name that the dev tool also
# writes for local http (never the __Host- name that a secure server uses).
FIXTURE_COOKIE = "ps_session"
PEOPLE = ("owner", "member", "writer")  # the sample people of app.dev_session, in the order of their ids
SAMPLE_IDS = {who: f"5a3b00000000000000000{index:03d}" for index, who in enumerate(PEOPLE, start=1)}  # stable, so a reseed keeps the same people
SAMPLE_OWNER_ID = SAMPLE_IDS["owner"]
# A maker who has no session: in the database only when a book of the seed is theirs (the state "feed").
MAKER_ID = "5a3b00000000000000000004"
MAKER = {"email": "maker@example.test", "name": "Sample Maker", "handle": "sample_maker"}
PERSON_MAY_SAY = ("free_pages_used", "welcomed")  # what a seed may set of a sample person
COLLECTIONS = [
    "library_books",
    "book_sources",
    "editions",
    "edition_artifacts",
    "edition_pages",
    "generation_jobs",
    # what a removed book, a deleted account and a member's free manga leave: a journey can be walked again after a seed
    "book_understandings",
    "kept_books",
    "free_pages_records",
    "free_starts",
    "free_spend_days",
    # they hang on a book, and the books of a reseed have the same ids
    "saves",
    "book_reports",
]
# `users` and `sessions` are not wiped: the three sample people and their sessions are upserted, strangers are removed (see `insert`).


def parse(pdf: str) -> None:
    sys.path.insert(0, str(BACKEND))
    import fitz  # noqa: PLC0415 — only needed for this command

    from app.sources.pdf_source import parse_pdf  # noqa: PLC0415

    parsed = parse_pdf(pdf).to_dict()
    with fitz.open(pdf) as doc:
        page_texts = [page.get_text() for page in doc]
    json.dump({"source": parsed, "page_texts": page_texts}, sys.stdout)


def blank_pdf() -> bytes:
    """A one-page PDF with no text layer: what a scan looks like to the parser. The bytes are the same on every run."""
    sys.path.insert(0, str(BACKEND))
    import fitz  # noqa: PLC0415

    doc = fitz.open()
    doc.new_page(width=420, height=595)
    doc.set_metadata({})
    raw = doc.tobytes(no_new_id=True)
    doc.close()
    return raw


def _dates(value, now: datetime):
    """Turn {"$ago": seconds} / {"$ahead": seconds} markers into datetimes."""
    if isinstance(value, dict):
        if set(value) == {"$ago"}:
            return now - timedelta(seconds=float(value["$ago"]))
        if set(value) == {"$ahead"}:
            return now + timedelta(seconds=float(value["$ahead"]))
        return {k: _dates(v, now) for k, v in value.items()}
    if isinstance(value, list):
        return [_dates(v, now) for v in value]
    return value


def reusable_tokens(path: Path) -> dict[str, str] | None:
    """The tokens in the file when it holds all three people (and the cookie name of this stack), else None."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("cookie") != FIXTURE_COOKIE:
        return None
    found = {who: data.get(who) for who in PEOPLE}
    if not all(isinstance(v, str) and len(v) >= 20 for v in found.values()) or len(set(found.values())) != len(PEOPLE):
        return None
    return found


def people_and_sessions(now: datetime, tokens: dict[str, str] | None = None):
    """The three sample people and one session each, as raw database rows, plus the cookie tokens.

    The people carry every field a `User` document needs (a raw write skips validation, and a row the server
    cannot load would break that person later): the same set as `make_dev_session` in backend/app/dev_session.py,
    with the same names, emails and handles. A session row is what `create_session` writes: its id is the
    SHA-256 hex of the token (`token_id`), and the token itself is never stored. `tokens` (keyed "owner" / "member" / "writer")
    are used as given; without them fresh ones are made. Returns (users, sessions, tokens)."""
    from bson import ObjectId

    sys.path.insert(0, str(BACKEND))
    from app.dev_session import SAMPLE_PEOPLE  # noqa: PLC0415 — needs the backend on the path
    from app.sessions import SESSION_DAYS, new_token, token_id  # noqa: PLC0415

    given = tokens
    users, sessions, tokens = [], [], {}
    for who in PEOPLE:
        sample = SAMPLE_PEOPLE[who]
        user_id = ObjectId(SAMPLE_IDS[who])
        users.append(
            {
                "_id": user_id,
                "google_sub": None,
                "email": sample["email"],
                "name": sample["name"],
                "picture_url": None,
                "handle": sample["handle"],
                "handle_changed_at": None,
                "role": "owner" if who == "owner" else "member",
                "default_visibility": "public",
                "welcomed": True,
                "free_pages_used": 0,
                "upload_day": None,
                "uploads_that_day": 0,
                "save_mark": None,
                "hidden_pdfs": [],
                "created_at": now,
            }
        )
        token = given[who] if given else new_token()
        tokens[who] = token
        sessions.append(
            {
                "_id": token_id(token),
                "user_id": str(user_id),
                "created_at": now,
                "last_seen_at": now,
                "expires_at": now + timedelta(days=SESSION_DAYS),
            }
        )
    return users, sessions, tokens


def write_private(path: Path, text: str) -> None:
    """Write a file that only this user can read, also when it existed before with another mode. The file is replaced
    in one step, so a script that reads it at that moment sees the old text or the new text, never half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.chmod(temp, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            fd = -1
            handle.write(text)
        os.replace(temp, path)
    finally:
        if fd != -1:
            os.close(fd)


def target_allowed(url: str, name: str) -> bool:
    """Whether a seed may wipe and fill this database. Decided from the two strings alone, before any connection.

    Allowed: the fixture database on one of the two exact fixture addresses (a trailing slash does not matter), or a database
    named launch_t5* on exactly mongodb://127.0.0.1:<port> (digits only) that is not the first stack's and not the shared test
    MongoDB (27028). `localhost`, another host, a second host, a user in the address, a path or any other database name is refused."""
    bare = url.rstrip("/")
    if name == FIXTURE_DB and bare in FIXTURE_URLS:
        return True
    if not name.startswith("launch_t5") or not re.fullmatch(r"mongodb://127\.0\.0\.1:\d+", bare):
        return False
    return bare != FIXTURE_URLS[0] and bare != SHARED_TEST_URL


def payload_problem(payload: dict) -> str | None:
    """What a payload may not say, in one line, or None. Asked before anything is wiped."""
    people = payload.get("people", {})
    if unknown := {*people, *payload.get("started_today", [])} - set(PEOPLE):
        return f"unknown sample people: {', '.join(sorted(unknown))}"
    if fields := {field for says in people.values() for field in says} - set(PERSON_MAY_SAY):
        return f"a seed sets only {' and '.join(PERSON_MAY_SAY)} of a person, not {', '.join(sorted(fields))}"
    return None if owners_of(payload) <= {*SAMPLE_IDS.values(), MAKER_ID} else "a book belongs to one of the sample people"


def owners_of(payload: dict) -> set[str]:
    return {book["doc"].get("owner_id", SAMPLE_OWNER_ID) for book in payload["books"]}


def free_rows(payload: dict, now: datetime) -> dict[str, list[dict]]:
    """What the server counts of this UTC day (backend/app/free_pages.py), by collection: starts used and money spent."""
    from app.free_pages import next_reset, utc_day  # noqa: PLC0415 — needs the backend on the path

    day, ends = utc_day(now), next_reset(now) + timedelta(days=1)
    runs = {edition: {"estimate": float(usd), "spent": float(usd), "open": False} for edition, usd in payload.get("spent_today", {}).items()}
    return {
        "free_starts": [{"_id": f"{SAMPLE_IDS[who]}:{day}", "count": 1, "again": 0, "expires_at": ends} for who in payload.get("started_today", [])],
        "free_spend_days": [{"_id": day, "runs": runs}] if runs else [],
    }


def put_in_the_feed(payload: dict) -> None:
    """What the server writes when page 1 of an edition is accepted (backend/app/feed.py): the newest such edition, since then.
    Without it others do not see a book at all."""
    books = {book["doc"]["_id"]: book["doc"] for book in payload["books"]}
    first_pages = [page for page in payload.get("edition_pages", []) if page["page_number"] == 1 and page["status"] == "accepted"]
    drawn = {page["edition_id"]: page["updated_at"] for page in first_pages}
    for edition in sorted(payload.get("editions", []), key=lambda one: one["_id"]):
        if edition["_id"] in drawn:
            books[edition["book_id"]].update(feed_edition_id=edition["_id"], feed_at=drawn[edition["_id"]])


def save_rows(payload: dict, now: datetime) -> list[dict]:
    """``saved``: the books that each person saved, the newest first ({"member": [book id]}). Or ``with_saves``: each of the
    three saved every manga that the others show in the feed, and the first book of the payload is the newest save."""
    owner_of = {book["doc"]["_id"]: book["doc"]["owner_id"] for book in payload["books"]}
    shown = [doc["_id"] for doc in (book["doc"] for book in payload["books"]) if doc.get("feed_at") and doc["visibility"] == "public" and not doc.get("hidden_at")]
    saved = payload.get("saved") or (dict.fromkeys(PEOPLE, shown) if payload.get("with_saves") else {})
    return [
        {"user_id": SAMPLE_IDS[who], "book_id": book, "created_at": now - timedelta(minutes=n)}
        for who, books in saved.items()
        for n, book in enumerate(books)
        if owner_of[book] != SAMPLE_IDS[who]
    ]


def insert(payload: dict) -> None:
    from bson import ObjectId
    from pymongo import MongoClient
    from pymongo.errors import OperationFailure

    url = os.environ.get("MONGODB_URL", FIXTURE_URLS[0])
    name = os.environ.get("DB_NAME", FIXTURE_DB)
    if not target_allowed(url, name):
        raise SystemExit(
            f"refusing to seed {url}/{name}: only {FIXTURE_DB} on {' or '.join(FIXTURE_URLS)} "
            "or a private launch_t5* database is allowed"
        )

    if problem := payload_problem(payload):
        raise SystemExit(f"refusing to seed: {problem}")

    storage = Path(payload["storage_dir"]).resolve()
    pdf_dir = storage / "pdfs"
    pdf_dir.mkdir(parents=True, exist_ok=True)

    now = datetime.now(timezone.utc)
    # bounded waits: a database that does not answer fails the seed with an error (the default has no limit on a reply)
    client = MongoClient(url, tz_aware=True, serverSelectionTimeoutMS=15000, socketTimeoutMS=45000)
    db = client[name]
    for collection in COLLECTIONS:
        db[collection].delete_many({})
    # A fixture database from before accounts holds the old index (one book per PDF hash); with it two people could not
    # hold the same PDF. The server makes the new one (owner, hash) when it starts. Only here: the target was checked above.
    try:
        db["library_books"].drop_index("pdf_hash_1")
    except OperationFailure:  # no such index: a fresh database, or one that was seeded after this change
        pass

    counts: dict[str, int] = {}
    for book in payload["books"]:
        if book.pop("pdf_blank", False):
            raw = blank_pdf()
        else:
            raw = Path(book.pop("pdf_source")).read_bytes()
            # a copy of a real PDF with a few bytes added after its end: the same pages, another hash (one book per PDF and person)
            raw += book.pop("pdf_extra", "").encode("utf-8")
        pdf_hash = hashlib.sha256(raw).hexdigest()
        target = pdf_dir / f"{pdf_hash}.pdf"
        if not target.exists():
            target.write_bytes(raw)
        book["doc"].update({"pdf_hash": pdf_hash, "pdf_path": str(target)})
        # Sample Owner's and public, unless the document says something else
        book["doc"].setdefault("owner_id", SAMPLE_OWNER_ID)
        book["doc"].setdefault("visibility", "public")
    put_in_the_feed(payload)
    saves = save_rows(payload, now)

    def put(collection: str, doc: dict) -> None:
        doc = _dates(doc, now)
        doc["_id"] = ObjectId(doc.pop("_id"))
        db[collection].insert_one(doc)
        counts[collection] = counts.get(collection, 0) + 1

    for book in payload["books"]:
        put("library_books", book["doc"])
        if book.get("source"):
            put("book_sources", book["source"])
    for collection in ("generation_jobs", "editions", "edition_artifacts", "edition_pages"):
        for doc in payload.get(collection, []):
            put(collection, doc)

    # The three sample people and their sessions. Every other person and session goes FIRST: a stranger that holds a sample email or
    # handle would make the upsert fail (the unique indexes). The delete never matches the sample ids, so a sample session that is
    # kept (the tokens in the file are reused when it holds all three) is never missing, not even for a moment.
    kept = reusable_tokens(SESSIONS_FILE) if name == FIXTURE_DB else None  # a private launch_t5* database has no token file
    users, sessions, tokens = people_and_sessions(now, kept)
    for who, row in zip(PEOPLE, users):
        row.update(payload.get("people", {}).get(who, {}))
    if MAKER_ID in owners_of(payload):
        users.append({**users[1], **MAKER, "_id": ObjectId(MAKER_ID)})
    for collection, rows in {**free_rows(payload, now), "saves": saves}.items():
        for row in rows:
            db[collection].insert_one(row)
    db["users"].delete_many({"_id": {"$nin": [row["_id"] for row in users]}})
    db["sessions"].delete_many({"_id": {"$nin": [row["_id"] for row in sessions]}})
    for row in users:
        db["users"].replace_one({"_id": row["_id"]}, row, upsert=True)
    for row in sessions:
        db["sessions"].replace_one({"_id": row["_id"]}, row, upsert=True)
    counts["users"] = len(users)
    counts["sessions"] = len(sessions)
    if name == FIXTURE_DB:
        text = json.dumps({"cookie": FIXTURE_COOKIE, **tokens}) + "\n"
        try:
            same = SESSIONS_FILE.read_text(encoding="utf-8") == text
        except OSError:
            same = False
        if same:
            os.chmod(SESSIONS_FILE, 0o600)  # nothing to write; only make sure the mode is right
        else:
            write_private(SESSIONS_FILE, text)

    json.dump({"db": f"{url}/{name}", "storage_dir": str(storage), "inserted": counts}, sys.stdout)
    client.close()


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "parse" and len(sys.argv) == 3:
        parse(sys.argv[2])
    elif command == "insert":
        insert(json.load(sys.stdin))
    else:
        raise SystemExit(__doc__)
