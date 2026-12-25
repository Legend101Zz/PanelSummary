"""Built-in sample editions (S2).

A sample is a finished edition from a real run, stored in the repository. Installing it
puts a book and its edition into the database, exactly as a normal run would have. It makes
no worker call and spends nothing. See docs/v0.2/S2-sample-and-fixtures.md.

The sample belongs to the site owner and is public. The book is found among the books that hold the
sample PDF: the site owner's own copy, else one with no owner (from before accounts); a member's copy of the same
PDF is a separate book that is never touched. Installing is idempotent: the edition is found by the content hash of
its book-understanding artifact.
"""

from __future__ import annotations

import gzip
import json
from datetime import datetime
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from beanie import PydanticObjectId
from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from app.access import is_private, is_sample_book, is_site_owner
from app.deletion import remove_pdf_if_unused, sweep_leftovers
from app.documents import BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, KeptBook, LibraryBook, User, utcnow
from app.feed import enter_feed
from app.pdf_pages import unnamed_disk_faults
from app.preflight import build_preflight
from app.settings import get_settings
from app.writes import RowGone, write_fields

SAMPLES_DIR = Path(__file__).resolve().parents[1] / "samples"


@dataclass(frozen=True)
class SampleInfo:
    id: str
    title: str
    pdf_hash: str
    pdf: str
    understanding_hash: str
    directory: Path


def _load(sample_id: str) -> dict[str, Any]:
    """The whole sample (about 6 MB as JSON). Read on install only, never kept in memory."""
    with gzip.open(SAMPLES_DIR / sample_id / "sample.json.gz", "rb") as handle:
        return json.loads(handle.read().decode("utf-8"))


def list_sample_ids() -> list[str]:
    return sorted(p.name for p in SAMPLES_DIR.iterdir() if (p / "manifest.json").is_file())


@lru_cache(maxsize=None)
def sample_info(sample_id: str) -> SampleInfo | None:
    if sample_id not in list_sample_ids():
        return None
    manifest = json.loads((SAMPLES_DIR / sample_id / "manifest.json").read_text(encoding="utf-8"))
    return SampleInfo(
        sample_id,
        manifest["title"],
        manifest["pdf_hash"],
        manifest["pdf"],
        manifest["edition_understanding_hash"],
        SAMPLES_DIR / sample_id,
    )


@lru_cache(maxsize=None)
def sample_hashes() -> frozenset[str]:
    """The ``pdf_hash`` of every sample book: a book with one of these is shown as a sample."""
    return frozenset(info.pdf_hash for info in (sample_info(i) for i in list_sample_ids()) if info)


def _store_pdf(info: SampleInfo, path: Path) -> None:
    """Write the sample's PDF where an upload would, when it is not there."""
    with unnamed_disk_faults():
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".pdf.part")
            tmp.write_bytes((info.directory / info.pdf).read_bytes())
            tmp.replace(path)


def _drop(doc: dict[str, Any], *keys: str) -> dict[str, Any]:
    return {k: v for k, v in doc.items() if k not in keys}


async def _find_sample_edition(book_id: str, understanding_hash: str) -> Edition | None:
    editions = await Edition.find(Edition.book_id == book_id).to_list()
    for edition in editions:
        artifact = await EditionArtifact.find_one(
            EditionArtifact.edition_id == str(edition.id), EditionArtifact.kind == "understanding"
        )
        if artifact is not None and artifact.content_hash == understanding_hash:
            return edition
    return None


async def _sample_copy(info: SampleInfo) -> LibraryBook | None:
    """The book that is the sample: the site owner's copy of the PDF, else a copy with no owner. Never a member's."""
    books = await LibraryBook.find(LibraryBook.pdf_hash == info.pdf_hash).to_list()
    ownerless = None
    for book in books:
        owner = await User.get(book.owner_id) if book.owner_id and ObjectId.is_valid(book.owner_id) else None
        if not is_sample_book(book, owner):
            continue
        if book.owner_id is not None:
            return book
        ownerless = ownerless or book
    return ownerless


async def is_installed_sample(book: LibraryBook) -> bool:
    """Whether this book is an installed copy of a sample: a book with a sample's PDF that holds that sample's
    edition, whoever owns it. A person's own upload of the same PDF has no sample edition and does not count."""
    for sample_id in list_sample_ids():
        info = sample_info(sample_id)
        if info is None or book.pdf_hash != info.pdf_hash:
            continue
        if await _find_sample_edition(str(book.id), info.understanding_hash) is not None:
            return True
    return False


async def owns_installed_sample(user: User) -> bool:
    """Whether this person owns an installed copy of a sample (``is_installed_sample``). Found the way
    `_sample_copy` finds it, but by owner, not by the site owner's role: after the owner address changes, the old
    owner's row is a member and still owns the sample."""
    books = await LibraryBook.find({"owner_id": str(user.id), "pdf_hash": {"$in": list(sample_hashes())}}).to_list()
    for book in books:
        if await is_installed_sample(book):
            return True
    return False


async def installed_state(sample_id: str) -> dict[str, Any]:
    """Whether the sample is installed, the same answer for everyone. The ids are given only when everybody may read the
    copy (``access.is_private``), so a guest is never told the id of a book it cannot read. That is so from the last write of
    an install on, when all of the sample is there."""
    info = sample_info(sample_id)
    assert info is not None
    book = await _sample_copy(info)
    edition = await _find_sample_edition(str(book.id), info.understanding_hash) if book is not None else None
    if book is None or edition is None:
        return {"installed": False}
    if is_private(book):
        return {"installed": True}
    return {"installed": True, "book_id": str(book.id), "edition_id": str(edition.id)}


async def install_sample(sample_id: str, owner: User) -> dict[str, str]:
    """Insert the sample once, as ``owner``'s public book (the site owner), and put it in the feed. Returns
    ``{book_id, edition_id}``. No worker call, no spend. A copy that the site owner hid stays hidden. Raises
    ``RowGone`` when the book was removed meanwhile: its rows do not come back."""
    ids = await _install(sample_id, owner)
    # With this others see it. Also when the sample was there: an install that stopped right before this line has not put it
    # in the feed, and nor has one of a release from before the feed.
    await enter_feed(ids["book_id"], ids["edition_id"], utcnow())
    return ids


async def _install(sample_id: str, owner: User) -> dict[str, str]:
    info = sample_info(sample_id)
    if info is None:
        raise KeyError(sample_id)
    if not is_site_owner(owner):  # a real check: an assert would vanish under python -O
        raise PermissionError("only the site owner installs a sample")
    book = await _sample_copy(info)
    if book is not None:
        edition = await _find_sample_edition(str(book.id), info.understanding_hash)
        # The site owner's own copy that already holds the sample edition is returned as it is, whatever its
        # visibility: the owner may have made it private. Only a first install, or a copy with no owner or an
        # upload that is adopted below, ends up public.
        if edition is not None and book.owner_id == str(owner.id):
            _store_pdf(info, get_settings().pdf_dir / f"{info.pdf_hash}.pdf")
            return {"book_id": str(book.id), "edition_id": str(edition.id)}

    data = _load(sample_id)
    settings = get_settings()

    # The PDF goes to the configured storage directory, named by its hash like an upload.
    pdf_path = settings.pdf_dir / f"{info.pdf_hash}.pdf"
    _store_pdf(info, pdf_path)

    # The book: adopt the copy that is the sample (the site owner's own upload, or one with no owner), else insert.
    # Whoever adopts it, it ends up the installer's and public. These fields are this site's to say, not the package's.
    not_the_packages = ("owner_id", "visibility", "hidden_at", "feed_at", "feed_edition_id", "share_link", "share_card")
    book_doc = _drop(data["book"], "_id", "created_at", "updated_at", "parse_job_id", *not_the_packages)
    book = await _sample_copy(info)
    if book is None:
        book = LibraryBook(
            **book_doc, pdf_path=str(pdf_path), owner_id=str(owner.id), visibility="public", created_at=utcnow(), updated_at=utcnow()
        )
        try:
            await book.insert()
        except DuplicateKeyError:  # a second request won the race
            book = await _sample_copy(info)
            assert book is not None
    else:
        book_doc |= {"title_from_file": False}  # the sample's own title now
        book_doc |= {"pdf_path": str(pdf_path), "owner_id": str(owner.id), "visibility": "public", "updated_at": utcnow()}
        await write_fields(book, **book_doc)
    book_id = str(book.id)
    # Again: a deletion of another copy of this PDF may have removed the file before this row held it.
    _store_pdf(info, pdf_path)

    # The source: ids inside units and sections are local ("s1u1"), so it is copied unchanged.
    source = BookSource(book_id=book_id, **_drop(data["book_source"], "_id", "book_id"))
    try:
        await source.insert()
    except DuplicateKeyError:  # the copy had been read, or a second request won the race
        fields = source.model_dump(exclude={"id", "revision_id"})
        await BookSource.get_motor_collection().update_one({"book_id": book_id}, {"$set": fields})

    # A second request may have inserted the edition while this one worked.
    existing = await _find_sample_edition(book_id, info.understanding_hash)
    if existing is not None:
        await write_fields(book, updated_at=utcnow())  # finds out that the book was removed, as at the end
        return {"book_id": book_id, "edition_id": str(existing.id)}

    edition_new_id = PydanticObjectId()
    edition_id = str(edition_new_id)
    artifact_ids = {a["kind"]: PydanticObjectId() for a in data["artifacts"]}
    for artifact in data["artifacts"]:
        await EditionArtifact(
            id=artifact_ids[artifact["kind"]], edition_id=edition_id, **_drop(artifact, "_id", "edition_id")
        ).insert()
    for page in data["pages"]:
        await EditionPage(edition_id=edition_id, **_drop(page, "_id", "edition_id")).insert()

    # Jobs keep their finished state; none is queued, so no runner ever picks one up.
    job_ids: dict[str, str] = {}
    reading: dict[str, str] = {}
    for job in data["jobs"]:
        fresh = PydanticObjectId()
        job_ids[job["_id"]] = str(fresh)
        is_generate = job["kind"] == "generate"
        await GenerationJob(
            id=fresh,
            book_id=book_id,
            edition_id=edition_id if is_generate else None,
            **_drop(job, "_id", "book_id", "edition_id"),
        ).insert()
        if not is_generate and book.parse_job_id is None:
            reading = {"parse_job_id": str(fresh)}

    edition_doc = _drop(data["edition"], "_id", "book_id", "job_id", "understanding_id", "plan_id")
    await Edition(
        id=edition_new_id,
        book_id=book_id,
        job_id=job_ids.get(data["edition"]["job_id"]),
        understanding_id=str(artifact_ids["understanding"]),
        plan_id=str(artifact_ids["plan"]),
        **edition_doc,
    ).insert()
    try:  # last, and also with no reading to name: this write finds out that the book was removed
        await write_fields(book, updated_at=utcnow(), **reading)
    except RowGone:
        await _take_back(book, edition_id, list(job_ids.values()))
        raise
    return {"book_id": book_id, "edition_id": edition_id}


async def _take_back(book: LibraryBook, edition_id: str, job_ids: list[str]) -> None:
    """The book was removed while the sample was being installed: the rows that the install wrote for it go too. When
    the book was kept (``deletion.keep_book``), its other editions and its source stay. When it has no other, it was kept
    for the sample alone, and nothing of it stays. The PDF, which the install wrote again, stays only when a book or a kept
    book holds it."""
    book_id = str(book.id)
    await GenerationJob.get_motor_collection().delete_many({"_id": {"$in": [ObjectId(one) for one in job_ids]}})
    editions = Edition.get_motor_collection()
    await editions.delete_one({"_id": ObjectId(edition_id)})
    if not await editions.count_documents({"book_id": book_id}, limit=1):
        await KeptBook.get_motor_collection().delete_one({"_id": ObjectId(book_id)})  # before the sweep, which spares a kept book
    await sweep_leftovers(GenerationJob(kind="generate", book_id=book_id, edition_id=edition_id))
    await remove_pdf_if_unused(book)


# --- the read-only preview (U1) ---


def _seconds(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    value = (datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds()
    return round(value, 3) if value >= 0 else None


def preview(sample_id: str) -> dict[str, Any] | None:
    """The package part (cached) plus the estimate, which follows the current settings."""
    base = _preview_base(sample_id)
    if base is None:
        return None
    out = dict(base)
    pre = build_preflight(sample_id, out["pdf_pages"], out.pop("_words"), out["sections"], get_settings())
    # The estimate in pages and minutes, which the landing quotes. No money: the preview is open to everyone, and what
    # the sample's run cost, or what a run would, is the maker's to see.
    out["estimate"] = {key: pre[key] for key in ("estimated_manga_pages", "estimated_minutes")}
    return out


@lru_cache(maxsize=None)
def _preview_base(sample_id: str) -> dict[str, Any] | None:
    """What the first run and the landing show, read from the package. No database, no write, no model call.

    Every number is computed the way the installed edition's API would give it, so the screens
    show the same value before and after install. The result is small (page 1 and three more pages);
    the 6 MB package itself is not kept in memory.
    """
    info = sample_info(sample_id)
    if info is None:
        return None
    data = _load(sample_id)
    book, edition = data["book"], data["edition"]
    timings = edition.get("timings") or {}
    started = timings.get("generate_started_at") or edition["created_at"]
    first = timings.get("page_1_at") or timings.get("first_page_at")
    total = edition.get("active_seconds") or _seconds(edition["created_at"], edition.get("finished_at"))
    pages = {p["page_number"]: p for p in data["pages"]}
    page1 = pages[1]
    panels = sorted(page1["panels"], key=lambda p: p["order"])
    shown = panels[1] if len(panels) > 1 else panels[0]
    sources = next((p.get("source", []) for p in (page1.get("spec") or {}).get("panels", []) if p.get("id") == shown["id"]), [])
    understanding = next((a for a in data["artifacts"] if a["kind"] == "understanding"), None)
    cast = {c["id"]: c.get("name", c["id"]) for c in ((understanding or {}).get("content", {}).get("cast", []))}
    return {
        "id": sample_id,
        "title": info.title,
        "author": book.get("author", ""),
        "pdf_pages": book["page_count"],
        "sections": book["section_count"],
        "page_total": edition["page_total"],
        "pages_accepted": edition["pages_accepted"],
        "timings": {
            "created_to_first_page_seconds": _seconds(edition["created_at"], first),
            "created_to_finished_seconds": _seconds(edition["created_at"], edition.get("finished_at")),
            "first_page_seconds": _seconds(started, first),
            "first_is_page_1": bool(timings.get("page_1_at")),
            "total_seconds": total,
        },
        "_words": book["word_count"],
        "cover_svg": page1["svg"],
        "hero": {"page": 13, "svg": pages[13]["svg"]} if 13 in pages and pages[13]["status"] == "accepted" else None,
        "thumbs": [{"page": n, "svg": pages[n]["svg"]} for n in (13, 17, 18) if n in pages and pages[n]["status"] == "accepted"],
        "proof": {
            "page": 1,
            "panel": {"id": shown["id"], "order": shown["order"], "bbox": shown["bbox"]},
            "texts": [
                {"panel": t["panel"], "index": t["index"], "kind": t["kind"], "speaker": t.get("speaker"), "text": t["text"], "fidelity": t["fidelity"]}
                for t in page1["texts"]
                if t["panel"] == shown["id"]
            ],
            "speakers": {t["speaker"]: cast.get(t["speaker"], "") for t in page1["texts"] if t.get("speaker")},
            "source_pdf_pages": sorted({s["page"] for s in sources}),
        },
    }
