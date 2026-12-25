"""MongoDB documents for the harness-driven manga product.

Collections (new names, so an older database's v1 documents never collide):
- library_books      — uploaded PDFs and their parse status
- book_sources       — parsed sections and page-true source units (one per book)
- editions           — one manga adaptation run of a book
- edition_artifacts  — accepted book understanding and adaptation plan
- book_understandings — each accepted understanding of a book, by version (D38)
- edition_pages      — one row per planned page; unique (edition_id, page_number)
- generation_jobs    — leased background jobs (parse, generate)
- runner_heartbeat   — one document, written by the job runner on every poll
- users              — people who signed in with Google (handle, role, settings)
- sessions           — one sign-in on one browser; the id is the SHA-256 of the cookie token
- auth_flows         — one sign-in in progress (state, PKCE verifier, nonce); expires after 10 minutes
- kept_books         — a processed book of a deleted account: no owner, shown to nobody
- free_pages_records — free pages a deleted account had used, under a one-way code of its Google id
- free_spend_days    — one row per UTC day: what each free run may spend and has spent
- free_starts        — free runs a person started, and went on with, on a UTC day, under the same one-way code; expires
- saves              — a manga of somebody else that a person saved, and when; unique (user_id, book_id)
- book_reports       — what was reported about a book: counts and the newest notes, and not by whom; unique book_id
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Literal, Optional

import pymongo
from beanie import Document
from pydantic import BaseModel, ConfigDict, Field


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def as_utc(moment: datetime) -> datetime:
    """A moment as timezone-aware UTC. MongoDB drivers may hand back naive datetimes: those are UTC."""
    return moment.replace(tzinfo=timezone.utc) if moment.tzinfo is None else moment.astimezone(timezone.utc)


BookStatus = Literal["uploaded", "parsing", "parsed", "failed"]
Lane = Literal["owner", "free", "own_key"]  # who a run is for; each has its own slots (app/lanes.py)
EditionStatus = Literal[
    "queued",
    "understanding",
    "planning",
    "awaiting_plan_review",
    "drawing",
    "complete",
    "completed_with_failures",
    "failed",
    "cancelled",
]
# An edition in one of these has a job at work on it, or waiting to be.
ACTIVE_EDITION_STATUSES = ("queued", "understanding", "planning", "drawing")
# A book has one edition at a time that is at work or waits for the review of its plan, and a person has one run at a
# time in each of the lanes below. Each of the two filters is that of a unique index (``$in`` in one needs MongoDB 6):
# the indexes are what holds when several requests come at once (app/starts.py).
ONE_OPEN_EDITION, ONE_RUN = "one_open_edition_per_book", "one_run_per_person_and_lane"  # the names of the two
OPEN_EDITION_STATUSES = (*ACTIVE_EDITION_STATUSES, "awaiting_plan_review")
OPEN_EDITION = {"status": {"$in": list(OPEN_EDITION_STATUSES)}}
LIVE_RUN = {"status": {"$in": ["queued", "running"]}, "lane": {"$in": ["free", "own_key"]}}
# The lanes whose runs a member may have. What such a run writes for its person (events, errors, the pages of a run that
# ended early) is written so that a member can read it, also when the site owner draws with a key of their own.
MEMBER_LANES = ("free", "own_key")
PageStatus = Literal["pending", "drawing", "accepted", "failed"]
JobStatus = Literal["queued", "running", "succeeded", "completed_with_failures", "failed", "cancelled"]


class LibraryBook(Document):
    # The error about a row that can't be read quotes a piece of it, and stands in the log: not one with the secret link.
    model_config = ConfigDict(hide_input_in_errors=True)

    title: str
    # The title is made from the uploaded file's name, which may name a person: see ``access.shown_title``.
    title_from_file: bool = False
    author: str = ""
    original_filename: str = ""
    pdf_hash: str
    pdf_path: str
    status: BookStatus = "uploaded"
    error: Optional[str] = None
    page_count: int = 0
    # The pages of a PDF that was not read, or could not be, counted once for its page pictures. Not ``page_count``:
    # that one is shown.
    counted_pages: Optional[int] = None
    word_count: int = 0
    section_count: int = 0
    parser: str = ""
    parse_job_id: Optional[str] = None
    # Who owns the book (a user id as a string). None = a book from before accounts: only the site owner sees it
    # until a migration gives it an owner. A private book is shown to its owner and the site owner only.
    owner_id: Optional[str] = None
    visibility: Literal["public", "private"] = "public"
    # Since when the site owner has the book hidden. It is private then, whatever ``visibility`` says, and its owner cannot
    # undo it (app/hiding.py).
    hidden_at: Optional[datetime] = None
    # The place in the feed: with which edition, and since when (app/feed.py). Private and hidden books have one too. A book
    # that has none is seen by its owner and the site owner only (access.is_undrawn), and once it has one it keeps it.
    feed_at: Optional[datetime] = None
    feed_edition_id: Optional[str] = None
    # A random text, new with each save and each report of the book: it tells a deletion that one came in between
    # (app/saves.py), and nothing else.
    save_mark: Optional[str] = None
    # The secret link that opens this book to who sends it while it is private, and the address of its preview picture. Both
    # are there or neither (app/links.py). Neither is ever written to a log, so ``repr`` leaves them out.
    share_link: Optional[str] = Field(None, repr=False)
    share_card: Optional[str] = Field(None, repr=False)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "library_books"
        indexes = [
            # One person holds a PDF once; two people may hold the same PDF.
            pymongo.IndexModel([("owner_id", 1), ("pdf_hash", 1)], unique=True),
            pymongo.IndexModel([("visibility", 1), ("hidden_at", 1), ("feed_at", -1), ("_id", -1)], name="feed_order"),
            # Only the books that have a text there are in these two. Not by ``$type``, as ``google_sub`` below: MongoDB would
            # not use the index for a look-up by the text then, and read every book.
            pymongo.IndexModel([("share_link", 1)], unique=True, partialFilterExpression={"share_link": {"$gt": ""}}),
            pymongo.IndexModel([("share_card", 1)], unique=True, partialFilterExpression={"share_card": {"$gt": ""}}),
        ]


class BookSource(Document):
    book_id: str
    parser: str
    content_hash: str
    title: str = ""
    author: str = ""
    page_count: int = 0
    word_count: int = 0
    sections: list[dict[str, Any]] = Field(default_factory=list)
    units: list[dict[str, Any]] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "book_sources"
        indexes = [pymongo.IndexModel([("book_id", 1)], unique=True)]


class Totals(BaseModel):
    calls: int = 0
    failed_calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_usd: float = 0.0
    model_ms: int = 0


class Edition(Document):
    book_id: str
    status: EditionStatus = "queued"
    job_id: Optional[str] = None
    policy: dict[str, Any] = Field(default_factory=dict)
    # What part of the book this edition draws (D19, amended): None = the whole book (v0.1),
    # {"section_ids": [...]} or {"pdf_page_from": n, "pdf_page_to": m}.
    scope: Optional[dict[str, Any]] = None
    understanding_id: Optional[str] = None
    plan_id: Optional[str] = None
    # Continue with the next section (D38). ``continues_edition_id`` is the earlier part this edition
    # continues (None = a first part). ``first_page_number`` is the number of this part's first page in
    # the book as one series (the reader still numbers each edition from 1). ``understanding_version`` is
    # the version of the prior understanding it used (None = none); ``understanding_version_produced`` is
    # the version it stored. Older editions have none of these.
    continues_edition_id: Optional[str] = None
    first_page_number: int = 1
    understanding_version: Optional[int] = None
    understanding_version_produced: Optional[int] = None
    page_total: int = 0
    pages_accepted: int = 0
    pages_failed: int = 0
    coverage: dict[str, Any] = Field(default_factory=dict)
    totals: Totals = Field(default_factory=Totals)
    # Receipts of understanding/plan attempts that did not produce an artifact
    # (failed, timed out or cancelled): their tokens were spent, so they count.
    stage_failures: list[dict[str, Any]] = Field(default_factory=list)
    error: Optional[str] = None
    # Set when the model provider refused the work (limit, auth, unavailable): {code, type, http_status,
    # message, at, stage, page}. The edition is then "failed" and can be resumed (D11). A free run and one on a
    # person's own key stop for reasons of their own too: ``free_run.FREE_STOPS``, ``own_key_run.OWN_KEY_STOPS``.
    provider_stop: Optional[dict[str, Any]] = None
    # Milestones the job runner stamps (generate_started_at, drawing_started_at, first_page_at).
    timings: dict[str, datetime] = Field(default_factory=dict)
    # Sum of the run times of this edition's jobs (the runner adds each job's time at its end), so
    # the pause between a stop and a resume does not count. 0 = not recorded (older editions).
    active_seconds: float = 0.0
    # Which lane the run was made in, and the user id of the person who started it (None = before accounts).
    lane: Optional[Lane] = None
    started_by: Optional[str] = None
    # Drawn with a key of the person's own: which model (app/pairs.py), the requests that went to it, and what they cost
    # that person. ``totals`` counts every call, whoever paid for it.
    pair: Optional[str] = None
    own_key_calls: int = 0
    own_key_cost_usd: float = 0.0
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    finished_at: Optional[datetime] = None

    class Settings:
        name = "editions"
        indexes = [
            pymongo.IndexModel([("book_id", 1), ("created_at", -1)]),
            pymongo.IndexModel(
                [("book_id", 1)], name=ONE_OPEN_EDITION, unique=True, partialFilterExpression=OPEN_EDITION
            ),
        ]


class EditionArtifact(Document):
    edition_id: str
    kind: Literal["understanding", "plan"]
    schema_id: str
    content: dict[str, Any]
    content_hash: str
    receipt: dict[str, Any]
    created_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "edition_artifacts"
        indexes = [pymongo.IndexModel([("edition_id", 1), ("kind", 1)], unique=True)]


class BookUnderstanding(Document):
    """One accepted understanding of a book (D38). ``version`` counts from 1 for each book; it grows by one
    for each edition that produces an understanding. A continuation reads the version of the edition it
    continues. One row per edition, so a resumed job never stores a version twice."""

    book_id: str
    version: int
    understanding: dict[str, Any]
    edition_id: str
    scope: Optional[dict[str, Any]] = None
    # The version this understanding continued (None = made from the text alone).
    prior_version: Optional[int] = None
    created_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "book_understandings"
        indexes = [
            pymongo.IndexModel([("book_id", 1), ("version", 1)], unique=True),
            pymongo.IndexModel([("edition_id", 1)], unique=True),
        ]


class EditionPage(Document):
    edition_id: str
    page_number: int
    section_id: str
    beat: str = ""
    claims: list[str] = Field(default_factory=list)
    units: list[str] = Field(default_factory=list)
    status: PageStatus = "pending"
    attempts: int = 0
    spec: Optional[dict[str, Any]] = None
    svg: Optional[str] = None
    svg_hash: Optional[str] = None
    renderer_version: Optional[str] = None
    panels: list[dict[str, Any]] = Field(default_factory=list)
    texts: list[dict[str, Any]] = Field(default_factory=list)
    warnings: list[dict[str, Any]] = Field(default_factory=list)
    receipts: list[dict[str, Any]] = Field(default_factory=list)
    error: Optional[dict[str, Any]] = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "edition_pages"
        indexes = [
            pymongo.IndexModel([("edition_id", 1), ("page_number", 1)], unique=True),
            # For the feed: which pages are drawn, without reading the rows, which hold the art.
            pymongo.IndexModel([("edition_id", 1), ("status", 1), ("page_number", 1)], name="drawn_pages"),
        ]


class JobEvent(BaseModel):
    at: datetime = Field(default_factory=utcnow)
    stage: str
    message: str


class GenerationJob(Document):
    kind: Literal["parse", "generate"]
    book_id: str
    edition_id: Optional[str] = None
    status: JobStatus = "queued"
    stage: str = "queued"
    done: int = 0
    total: int = 0
    message: str = "Queued"
    error: Optional[str] = None
    cancel_requested: bool = False
    lane: Optional[Lane] = None
    started_by: Optional[str] = None
    lease_owner: Optional[str] = None
    lease_expires_at: Optional[datetime] = None
    attempts: int = 0
    events: list[JobEvent] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=utcnow)
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None

    class Settings:
        name = "generation_jobs"
        indexes = [
            pymongo.IndexModel([("status", 1), ("created_at", 1)]),
            pymongo.IndexModel([("lane", 1), ("status", 1), ("created_at", 1)]),
            pymongo.IndexModel([("edition_id", 1)]),
            pymongo.IndexModel(
                [("started_by", 1), ("lane", 1)], name=ONE_RUN, unique=True, partialFilterExpression=LIVE_RUN
            ),
        ]


class RunnerHeartbeat(Document):
    """One document: the job runner writes ``at`` on every poll. ``GET /status`` reads it."""

    key: str = "runner"
    runner_id: str = ""
    at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "runner_heartbeat"
        indexes = [pymongo.IndexModel([("key", 1)], unique=True)]


class User(Document):
    google_sub: Optional[str] = None
    email: str  # lower case
    name: str
    picture_url: Optional[str] = None
    handle: str
    handle_changed_at: Optional[datetime] = None
    role: Literal["owner", "member"]
    default_visibility: Literal["public", "private"] = "public"
    welcomed: bool = False
    free_pages_used: int = 0
    upload_day: Optional[str] = None  # the UTC day (YYYY-MM-DD) that uploads_that_day counts
    uploads_that_day: int = 0
    save_mark: Optional[str] = None  # as on a book, new with each save by this person
    # The PDFs (their hashes) of the books that this person removed while the site owner had them hidden: a new book of
    # theirs with one of these is hidden too (app/hiding.py). No answer of the API names them.
    hidden_pdfs: list[str] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "users"
        indexes = [
            pymongo.IndexModel([("email", 1)], unique=True),
            pymongo.IndexModel([("handle", 1)], unique=True),
            # "sparse" in effect: only people who have a Google id are indexed. A real sparse index would
            # still index the null that a missing id is stored as, and a second such person would collide.
            pymongo.IndexModel([("google_sub", 1)], unique=True, partialFilterExpression={"google_sub": {"$type": "string"}}),
        ]


class Session(Document):
    id: str  # type: ignore[assignment]  # SHA-256 hex of the cookie token; the token itself is never stored
    user_id: str
    created_at: datetime = Field(default_factory=utcnow)
    last_seen_at: datetime = Field(default_factory=utcnow)
    expires_at: datetime

    class Settings:
        name = "sessions"
        indexes = [
            pymongo.IndexModel([("expires_at", 1)], expireAfterSeconds=0),
            pymongo.IndexModel([("user_id", 1)]),
        ]


class AuthFlow(Document):
    id: str  # type: ignore[assignment]  # the OAuth `state`
    flow_hash: str
    code_verifier: str
    nonce: str
    next: str
    created_at: datetime = Field(default_factory=utcnow)

    class Settings:
        name = "auth_flows"
        indexes = [pymongo.IndexModel([("created_at", 1)], expireAfterSeconds=600)]


class KeptBook(Document):
    """A processed book whose person deleted their account. ``id`` is the id the book had, so its source, editions
    and understandings still hang on it. It holds nothing that names a person: no title, file name or owner."""

    pdf_hash: str
    pdf_path: str
    page_count: int
    word_count: int
    parser: str
    kept_at: datetime

    class Settings:
        name = "kept_books"
        indexes = [pymongo.IndexModel([("pdf_hash", 1)])]


class FreePagesRecord(Document):
    """What outlives a deleted account so that free pages do not come back. Nothing else, and no date."""

    id: str  # type: ignore[assignment]  # accounts.google_id_code of the Google id
    pages_used: int

    class Settings:
        name = "free_pages_records"


class RunSpend(BaseModel):
    """One free run on one day, in US dollars. A run that only went on into the day has no estimate there."""

    estimate: float = 0.0
    spent: float = 0.0
    open: bool = False


class SpendDay(Document):
    """The money of all free runs on one UTC day (``app/free_pages.py``). It names no person and no book."""

    id: str  # type: ignore[assignment]  # the UTC day, YYYY-MM-DD
    runs: dict[str, RunSpend] = Field(default_factory=dict)  # by edition id

    class Settings:
        name = "free_spend_days"


class FreeStart(Document):
    """The runs a person started, and went on with, on one UTC day: free ones, and those on a key of their own. Not on
    the user row, and left alone by a deletion: a new account of the same Google id gets no second start that day."""

    id: str  # type: ignore[assignment]  # accounts.google_id_code (or the user id, with no Google id), ":" and the day
    starts: int = Field(alias="count")  # "count" in the database; as an attribute it would hide Document.count
    again: int = 0  # how often a stopped or finished run was gone on with
    own_key: int = 0  # starts with an own key, new ones and others together
    expires_at: datetime  # two days after the day began

    class Settings:
        name = "free_starts"
        indexes = [pymongo.IndexModel([("expires_at", 1)], expireAfterSeconds=0)]


class Save(Document):
    """A person saved a book (``app/saves.py``). It stays until they take it away, or the book or their account goes."""

    user_id: str
    book_id: str
    created_at: datetime = Field(default_factory=utcnow)
    # Only while it is being made: with this it is no save yet, and it goes by itself.
    expires_at: Optional[datetime] = None

    class Settings:
        name = "saves"
        indexes = [
            pymongo.IndexModel([("user_id", 1), ("book_id", 1)], unique=True),
            pymongo.IndexModel([("book_id", 1)]),
            pymongo.IndexModel([("expires_at", 1)], expireAfterSeconds=0),
        ]


class BookReport(Document):
    """What was reported about a book (``app/api/reports.py``): one row, however many reports, and nothing about who sent
    them. It goes with the book."""

    book_id: str
    reasons: dict[str, int] = Field(default_factory=dict)  # how many reports gave each of them
    notes: list[str] = Field(default_factory=list)  # the newest 20, the newest last
    first_at: datetime
    last_at: datetime
    open: bool = True  # False: the site owner closed it, and none came since
    # Only while the first report is being made, as on a save: with this the row goes by itself.
    expires_at: Optional[datetime] = None

    class Settings:
        name = "book_reports"
        indexes = [
            pymongo.IndexModel([("book_id", 1)], unique=True),
            pymongo.IndexModel([("expires_at", 1)], expireAfterSeconds=0),
        ]


DOCUMENTS = [
    LibraryBook,
    BookSource,
    Edition,
    EditionArtifact,
    BookUnderstanding,
    EditionPage,
    GenerationJob,
    RunnerHeartbeat,
    User,
    Session,
    AuthFlow,
    KeptBook,
    FreePagesRecord,
    SpendDay,
    FreeStart,
    Save,
    BookReport,
]
