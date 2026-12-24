"""The built-in Andersen sample (S2): files, install, and that it behaves like a normal book.

No model is called. Needs a MongoDB at $TEST_MONGODB_URL for the API tests; the file tests need none.
"""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import itertools
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from test_preflight import _env, needs_mongo
from helpers import api_client, claim_next, make_user, owner_client, sign_in

SAMPLE_DIR = Path(__file__).resolve().parents[1] / "samples" / "andersen"
SECRET_PATTERNS = [
    r"sk-[A-Za-z0-9_-]{16,}",  # API keys
    r"eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}",  # JWT
    r"Bearer\s+[A-Za-z0-9._-]{10,}",
    r"(?i)api[_-]?key[\"']?\s*[:=]\s*[\"'][^\"']{8,}",
    r"mongodb(\+srv)?://[^\s\"']*@",  # a URL with a password
    r"AGENT_WORKER_TOKEN\s*=",
]
MACHINE_TEXT = ["/Users/", "/Volumes/", "localhost", "127.0.0.1", "C:\\\\"]


def _sample() -> dict:
    return json.loads(gzip.open(SAMPLE_DIR / "sample.json.gz").read().decode("utf-8"))


# --- the files ---


def test_sample_files_have_no_machine_path_or_secret():
    raw = gzip.open(SAMPLE_DIR / "sample.json.gz").read().decode("utf-8")
    texts = {"sample.json.gz": raw}
    for name in ("manifest.json", "NOTICE.md"):
        texts[name] = (SAMPLE_DIR / name).read_text(encoding="utf-8")
    for name, text in texts.items():
        for bad in MACHINE_TEXT:
            assert bad not in text, f"{name} holds machine-specific text {bad!r}"
        for pattern in SECRET_PATTERNS:
            assert not re.search(pattern, text), f"{name} matches the secret pattern {pattern!r}"


def test_sample_matches_the_real_v01_run():
    data = _sample()
    manifest = json.loads((SAMPLE_DIR / "manifest.json").read_text(encoding="utf-8"))
    pdf = (SAMPLE_DIR / manifest["pdf"]).read_bytes()
    assert hashlib.sha256(pdf).hexdigest() == manifest["pdf_hash"] == data["book"]["pdf_hash"]
    assert "pdf_path" not in data["book"]
    edition = data["edition"]
    assert (edition["status"], edition["page_total"], edition["pages_accepted"], edition["pages_failed"]) == ("complete", 18, 18, 0)
    assert edition["totals"]["cost_usd"] == 0.460227 and edition["totals"]["calls"] == 20
    assert edition["coverage"]["claims_total"] == 54
    assert {"generate_started_at", "drawing_started_at", "first_page_at"} <= set(edition["timings"])
    assert [p["page_number"] for p in data["pages"]] == list(range(1, 19))
    assert all(p["status"] == "accepted" and p["svg"].startswith("<svg") for p in data["pages"])
    assert all(j["status"] == "succeeded" for j in data["jobs"])  # no job is left for a runner to pick up
    understanding = next(a for a in data["artifacts"] if a["kind"] == "understanding")
    assert understanding["content_hash"] == manifest["edition_understanding_hash"]


# --- the API ---


def _run(monkeypatch, tmp_path, scenario):
    db_name = f"ps_samples_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, OWNER_EMAIL="owner@example.test")
    from app import db as db_module
    from app.settings import get_settings

    async def wrapper():
        from app.db import init_db
        from app.main import app

        client_db = await init_db()
        try:
            async with await owner_client(app) as api:
                await scenario(api)
        finally:
            await client_db.drop_database(db_name)

    try:
        asyncio.run(wrapper())
    finally:
        get_settings.cache_clear()
        db_module._client = None


@needs_mongo
def test_install_is_idempotent_and_the_sample_behaves_like_a_book(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import Edition, EditionArtifact, EditionPage, GenerationJob, LibraryBook

        before = (await api.get("/samples")).json()
        assert before == [{"id": "andersen", "title": "Four Tales by Hans Christian Andersen", "installed": False}]
        assert (await api.get("/books")).json() == []

        first = await api.post("/samples/andersen")
        assert first.status_code == 200
        ids = first.json()
        second = await api.post("/samples/andersen")
        assert second.json() == ids  # same book, same edition
        # two requests at once still make one book
        both = await asyncio.gather(api.post("/samples/andersen"), api.post("/samples/andersen"))
        assert [r.json() for r in both] == [ids, ids]
        assert await LibraryBook.find_all().count() == 1 and await Edition.find_all().count() == 1
        assert await EditionPage.find_all().count() == 18 and await EditionArtifact.find_all().count() == 2

        listed = (await api.get("/samples")).json()
        assert listed[0]["installed"] is True and listed[0]["book_id"] == ids["book_id"] and listed[0]["edition_id"] == ids["edition_id"]
        assert (await api.post("/samples/nope")).status_code == 404

        # the shelf and the book view
        shelf = (await api.get("/books")).json()
        assert len(shelf) == 1 and shelf[0]["is_sample"] is True
        assert shelf[0]["latest_edition"] == {"id": ids["edition_id"], "status": "complete", "page_total": 18, "pages_accepted": 18, "pages_failed": 0, "provider_stop": None, "go_on": None, "go_on_lanes": None}
        book = (await api.get(f"/books/{ids['book_id']}")).json()
        assert book["is_sample"] is True and book["status"] == "parsed"
        assert (book["page_count"], book["word_count"], book["section_count"]) == (22, 4775, 4)
        assert [s["word_count"] for s in book["sections"]] == [1869, 1480, 411, 1015]

        # the edition: 18 accepted pages, real numbers, internal references consistent
        edition = (await api.get(f"/editions/{ids['edition_id']}")).json()
        assert edition["book_id"] == ids["book_id"] and edition["status"] == "complete"
        assert len(edition["pages"]) == 18 and all(p["status"] == "accepted" for p in edition["pages"])
        assert edition["totals"]["cost_usd"] == 0.460227 and edition["coverage"]["claims_total"] == 54
        assert edition["has_plan"] is True and edition["book"]["title"] and len(edition["book"]["cast"]) > 0
        assert edition["job"]["status"] == "succeeded"
        stored = await Edition.get(ids["edition_id"])
        for artifact in await EditionArtifact.find(EditionArtifact.edition_id == ids["edition_id"]).to_list():
            assert str(getattr(stored, f"{artifact.kind}_id")) == str(artifact.id)
        assert await GenerationJob.find(GenerationJob.status == "queued").count() == 0  # nothing for a runner to pick up
        assert await GenerationJob.find(GenerationJob.status == "running").count() == 0

        # every page endpoint returns its SVG, panels and sources
        for number in range(1, 19):
            page = (await api.get(f"/editions/{ids['edition_id']}/pages/{number}")).json()
            assert page["status"] == "accepted" and page["svg"].startswith("<svg"), number
            assert page["panels"] and page["texts"] and page["sources"], number
            assert page["claim_details"], number

        # the preflight, the PDF viewer and the receipts work
        pre = await api.get(f"/books/{ids['book_id']}/preflight")
        assert pre.status_code == 200 and pre.json()["pdf_pages"] == 22 and pre.json()["within_limits"] is True
        assert (await api.get(f"/books/{ids['book_id']}/pdf/info")).json()["total_pages"] == 22
        png = await api.get(f"/books/{ids['book_id']}/pdf/page/3")
        assert png.status_code == 200 and png.content.startswith(b"\x89PNG")
        receipts = (await api.get(f"/editions/{ids['edition_id']}/receipts")).json()
        assert len(receipts["calls"]) == 20 and receipts["totals"]["calls"] == 20

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_preview_writes_nothing_and_equals_the_installed_edition(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from datetime import datetime

        from app.db import init_db
        from app.settings import get_settings

        db = (await init_db())[get_settings().db_name]

        async def snapshot():
            return {name: await db[name].count_documents({}) for name in sorted(await db.list_collection_names())}

        before = await snapshot()
        files_before = sorted(p.name for p in tmp_path.rglob("*"))
        assert (await api.get("/samples/nope/preview")).status_code == 404
        assert (await api.get("/samples/nope/pdf/page/1")).status_code == 404
        preview = (await api.get("/samples/andersen/preview")).json()
        assert (await api.get("/samples/andersen/pdf/page/99")).status_code == 404
        assert (await api.get("/samples")).json()[0]["installed"] is False
        assert sorted(p.name for p in tmp_path.rglob("*")) == files_before  # no file written
        assert (await api.get("/samples/andersen/pdf/page/3")).content.startswith(b"\x89PNG")  # kept once it is drawn
        assert await snapshot() == before  # no document written, nothing installed
        written = [p for p in tmp_path.rglob("*") if p.name not in files_before and p.is_file()]
        assert [p.name for p in written] == ["page-3-2.0.png"] and get_settings().cache_dir in written[0].parents

        ids = (await api.post("/samples/andersen")).json()
        edition = (await api.get(f"/editions/{ids['edition_id']}")).json()
        book = (await api.get(f"/books/{ids['book_id']}")).json()
        pre = (await api.get(f"/books/{ids['book_id']}/preflight")).json()
        page1 = (await api.get(f"/editions/{ids['edition_id']}/pages/1")).json()

        assert preview["title"] == book["title"] and preview["author"] == book["author"]
        assert (preview["pdf_pages"], preview["sections"]) == (book["page_count"], book["section_count"]) == (22, 4)
        assert (preview["page_total"], preview["pages_accepted"]) == (edition["page_total"], edition["pages_accepted"]) == (18, 18)
        # the sample's real spend and the money forecast are the maker's: the open preview carries neither
        assert edition["totals"]["cost_usd"] == 0.460227
        assert "cost_usd" not in preview and set(preview["estimate"]) == {"estimated_manga_pages", "estimated_minutes"}
        for key in ("estimated_manga_pages", "estimated_minutes"):
            assert preview["estimate"][key] == pre[key], key
        assert "0.46" not in json.dumps({k: v for k, v in preview.items() if k not in ("cover_svg", "hero", "thumbs")})
        assert preview["cover_svg"] == page1["svg"]

        def secs(a, b):
            return round((datetime.fromisoformat(b) - datetime.fromisoformat(a)).total_seconds(), 3)

        t = edition["timings"]
        first = t.get("page_1_at") or t["first_page_at"]
        assert preview["timings"]["first_page_seconds"] == secs(t.get("generate_started_at") or edition["created_at"], first)
        assert preview["timings"]["created_to_first_page_seconds"] == secs(edition["created_at"], first)
        assert preview["timings"]["created_to_finished_seconds"] == secs(edition["created_at"], edition["finished_at"])
        assert preview["timings"]["total_seconds"] == (edition["active_seconds"] or secs(edition["created_at"], edition["finished_at"]))
        assert preview["timings"]["first_is_page_1"] is bool(t.get("page_1_at"))

        proof = preview["proof"]
        panel = next(p for p in page1["panels"] if p["id"] == proof["panel"]["id"])
        assert proof["page"] == 1 and proof["panel"]["bbox"] == panel["bbox"]
        assert proof["texts"] == [
            {k: x.get(k) for k in ("panel", "index", "kind", "speaker", "text", "fidelity")} for x in page1["texts"] if x["panel"] == panel["id"]
        ] and proof["texts"]
        assert proof["speakers"] == page1["speakers"]
        wanted = next(s for s in page1["sources"] if s["panel"] == panel["id"])["source"]
        assert proof["source_pdf_pages"] == sorted({x["page"] for x in wanted}) and proof["source_pdf_pages"]
        assert preview["hero"]["page"] == 13
        assert (await api.get(f"/editions/{ids['edition_id']}/pages/13")).json()["svg"] == preview["hero"]["svg"]
        for thumb in preview["thumbs"]:
            assert (await api.get(f"/editions/{ids['edition_id']}/pages/{thumb['page']}")).json()["svg"] == thumb["svg"]

    _run(monkeypatch, tmp_path, scenario)


def _sample_pdf() -> tuple[bytes, str]:
    manifest = json.loads((SAMPLE_DIR / "manifest.json").read_text(encoding="utf-8"))
    return (SAMPLE_DIR / manifest["pdf"]).read_bytes(), manifest["pdf_hash"]


@needs_mongo
def test_only_the_site_owner_installs(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import LibraryBook
        from app.main import app

        guest = api_client(app)
        member = api_client(app, token=await sign_in(await make_user("member")))
        assert (await guest.post("/samples/andersen")).status_code == 401
        assert (await member.post("/samples/andersen")).status_code == 404  # not the site owner: nothing to see
        assert await LibraryBook.find_all().count() == 0
        assert (await api.post("/samples/andersen")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_installed_sample_is_the_owners_and_public(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.access import is_private
        from app.documents import LibraryBook, User

        ids = (await api.post("/samples/andersen")).json()
        book = await LibraryBook.get(ids["book_id"])
        owner = await User.find_one(User.email == "owner@example.test")
        assert book.owner_id == str(owner.id) and book.visibility == "public" and not is_private(book)
        view = (await api.get(f"/books/{ids['book_id']}")).json()
        assert view["is_sample"] is True and view["visibility"] == "public" and view["owner_handle"] == "sample_owner"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_installing_again_leaves_a_private_sample_private(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import LibraryBook

        ids = (await api.post("/samples/andersen")).json()
        shown = (await api.post(f"/books/{ids['book_id']}/visibility", json={"visibility": "private"})).json()
        assert shown["visibility"] == "private"
        before = await LibraryBook.get(ids["book_id"])

        assert (await api.post("/samples/andersen")).json() == ids  # the same ids, whatever the visibility
        after = await LibraryBook.get(ids["book_id"])
        assert after.visibility == "private" and after.updated_at == before.updated_at  # not touched
        assert (await api.get(f"/books/{ids['book_id']}")).json()["visibility"] == "private"
        assert await LibraryBook.find_all().count() == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_install_adopts_the_owners_own_upload_of_the_same_pdf(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import GenerationJob, LibraryBook

        pdf, _ = _sample_pdf()
        up = await api.post("/upload", files={"file": ("my-copy.pdf", pdf, "application/pdf")})
        mine = up.json()["book"]["id"]
        assert up.json()["book"]["is_sample"] is True  # same PDF, same hash, the site owner's
        await LibraryBook.get_motor_collection().update_one({}, {"$set": {"visibility": "private"}})
        ids = (await api.post("/samples/andersen")).json()
        assert ids["book_id"] == mine  # the sample joins the book that is already on the shelf
        assert await LibraryBook.find_all().count() == 1
        assert (await LibraryBook.get(mine)).visibility == "public"  # an installed sample is public
        row = await LibraryBook.get(mine)
        assert row.title != "my copy" and row.title_from_file is False  # the sample's own title, for everyone
        assert (await api.get(f"/books/{mine}")).json()["status"] == "parsed"
        assert (await api.get(f"/editions/{ids['edition_id']}")).json()["status"] == "complete"
        # the parse job of the upload is still queued, but the book is parsed, so the parse job does nothing
        parse = await GenerationJob.find(GenerationJob.kind == "parse").to_list()
        assert len(parse) >= 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_sample_keeps_its_file_when_another_copy_is_deleted_as_it_is_installed(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.deletion import delete_book
        from app.documents import LibraryBook, User
        from app.settings import get_settings

        _, pdf_hash = _sample_pdf()
        file = get_settings().pdf_dir / f"{pdf_hash}.pdf"
        reader = await make_user("member")
        real_insert = LibraryBook.insert
        theirs = LibraryBook(title="Their copy", pdf_hash=pdf_hash, pdf_path=str(file), owner_id=str(reader.id))
        await real_insert(theirs)

        async def delete_theirs_first(book, *args, **kwargs):  # the sample's row is not there yet
            await delete_book(theirs)
            return await real_insert(book, *args, **kwargs)

        monkeypatch.setattr(LibraryBook, "insert", delete_theirs_first)
        assert (await api.post("/samples/andersen")).status_code == 200
        assert file.is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_installing_again_brings_back_a_missing_file(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.settings import get_settings

        pdf, pdf_hash = _sample_pdf()
        file = get_settings().pdf_dir / f"{pdf_hash}.pdf"
        first = (await api.post("/samples/andersen")).json()
        file.unlink()
        assert (await api.post("/samples/andersen")).json() == first
        assert file.read_bytes() == pdf

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_install_adopts_a_copy_with_no_owner_and_the_owners_copy_wins(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import LibraryBook, User

        _, pdf_hash = _sample_pdf()
        owner = await User.find_one(User.email == "owner@example.test")
        old = LibraryBook(title="From before accounts", pdf_hash=pdf_hash, pdf_path="x.pdf", owner_id=None, visibility="public")
        await old.insert()
        ids = (await api.post("/samples/andersen")).json()
        assert ids["book_id"] == str(old.id)  # adopted
        adopted = await LibraryBook.get(old.id)
        assert adopted.owner_id == str(owner.id) and adopted.visibility == "public"
        assert await LibraryBook.find_all().count() == 1

        # a second copy with no owner next to the owner's own: the owner's copy is the sample
        again = LibraryBook(title="Stray", pdf_hash=pdf_hash, pdf_path="y.pdf", owner_id=None)
        await again.insert()
        assert (await api.post("/samples/andersen")).json() == ids
        assert (await api.get("/samples")).json()[0]["book_id"] == ids["book_id"]
        assert (await LibraryBook.get(again.id)).owner_id is None  # left as it was

    _run(monkeypatch, tmp_path, scenario)


# --- what happens to the book while the sample is being installed ---


def _meanwhile(monkeypatch, name: str, turn: int, happens) -> None:
    """``happens()`` once, right after the ``turn``-th call of ``samples.<name>``."""
    from app import samples

    real, calls = getattr(samples, name), itertools.count(1)

    async def and_then(*args):
        answer = await real(*args)
        if next(calls) == turn:
            await happens()
        return answer

    monkeypatch.setattr(samples, name, and_then)


# Both are between a read of the book and a write to it.
TAKEN_OVER = ("_sample_copy", 2)  # a copy that is there becomes the sample
READING_NAMED = ("_find_sample_edition", 1)  # a new book gets the job of its reading


async def _owners_copy(**fields):
    from app.documents import LibraryBook, User

    owner = await User.find_one(User.email == "owner@example.test")
    _, pdf_hash = _sample_pdf()
    book = LibraryBook(title="My copy", pdf_hash=pdf_hash, pdf_path="x.pdf", owner_id=str(owner.id), status="parsed", **fields)
    await book.insert()
    return book


@needs_mongo
@pytest.mark.parametrize("moment", [TAKEN_OVER, READING_NAMED])
def test_an_install_writes_only_its_own_fields(tmp_path, monkeypatch, moment):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import GenerationJob, LibraryBook

        books = LibraryBook.get_motor_collection()
        if moment == TAKEN_OVER:
            await _owners_copy(parse_job_id="a" * 24)
        now = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
        others = {"hidden_at": now, "feed_edition_id": "f" * 24, "feed_at": now}  # another edition, newer than the sample's

        async def hidden_and_in_the_feed():
            assert (await books.update_one({}, {"$set": others})).matched_count == 1

        _meanwhile(monkeypatch, *moment, hidden_and_in_the_feed)
        assert (await api.post("/samples/andersen")).status_code == 200
        row = await books.find_one({})
        assert {key: row[key] for key in others} == others
        reading = await GenerationJob.find_one(GenerationJob.kind == "parse")
        assert (row["title"], row["visibility"]) == ("Four Tales by Hans Christian Andersen", "public")
        assert row["parse_job_id"] == ("a" * 24 if moment == TAKEN_OVER else str(reading.id))  # it replaces none

    _run(monkeypatch, tmp_path, scenario)


async def _rows() -> dict:
    from app.documents import BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, KeptBook, LibraryBook

    models = (LibraryBook, KeptBook, BookSource, Edition, EditionPage, EditionArtifact, GenerationJob)
    return {m.__name__: n for m in models if (n := await m.get_motor_collection().count_documents({}))}


REMOVED = (409, {"detail": "The book was removed while the sample was being installed. Try again."})


@needs_mongo
@pytest.mark.parametrize("case", ["taken over", "reading named", "nothing more to write", "kept"])
def test_a_book_that_is_removed_while_the_sample_is_installed_stays_away(tmp_path, monkeypatch, case):
    async def scenario(api: httpx.AsyncClient):
        from app.deletion import let_go
        from app.documents import BookSource, Edition, EditionArtifact, LibraryBook

        left, moment = {}, {"taken over": TAKEN_OVER, "reading named": READING_NAMED}.get(case, ("_find_sample_edition", 2))
        if case == "taken over":
            await _owners_copy()
        elif case != "reading named":  # it was read when it was uploaded: the install names no other reading
            copy = await _owners_copy(parse_job_id="a" * 24)
            if case == "kept":  # what let_go keeps of it is not the install's to take away
                await BookSource(book_id=str(copy.id), parser="p", content_hash="h").insert()
                own = Edition(book_id=str(copy.id), status="complete")
                await own.insert()
                notes = {"kind": "understanding", "schema_id": "s", "content": {}, "content_hash": "other", "receipt": {}}
                await EditionArtifact(edition_id=str(own.id), **notes).insert()
                left = {"KeptBook": 1, "BookSource": 1, "Edition": 1, "EditionArtifact": 1}

        async def removed():
            await let_go(await LibraryBook.find_one())

        _meanwhile(monkeypatch, *moment, removed)
        answer = await api.post("/samples/andersen")
        assert await _rows() == left
        assert (answer.status_code, answer.json()) == REMOVED

        again = await api.post("/samples/andersen")
        assert again.status_code == 200
        assert (await api.get(f"/editions/{again.json()['edition_id']}/pages/1")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("held_by_another", [False, True])
@pytest.mark.parametrize("after, what_it_does", [("LibraryBook", "deleted"), ("Edition", "kept")])
def test_nothing_stays_of_a_sample_whose_book_was_removed_during_the_install(tmp_path, monkeypatch, after, what_it_does, held_by_another):
    """Removed at the very start of the install, which then writes the PDF again, or at its very end: the notes of the sample
    make it a processed book by then, which is kept. The PDF stays only when somebody else has it."""

    async def scenario(api: httpx.AsyncClient):
        from app import documents
        from app.deletion import let_go
        from app.documents import LibraryBook
        from app.settings import get_settings

        _, pdf_hash = _sample_pdf()
        path = get_settings().pdf_dir / f"{pdf_hash}.pdf"
        if held_by_another:
            await LibraryBook(title="Theirs", pdf_hash=pdf_hash, pdf_path=str(path), owner_id=str((await make_user("member")).id)).insert()
        model = getattr(documents, after)
        real_insert = model.insert

        async def then_removed(row, *args, **kwargs):
            made = await real_insert(row, *args, **kwargs)
            assert await let_go(await LibraryBook.find_one({"title": {"$ne": "Theirs"}})) == what_it_does
            return made

        with monkeypatch.context() as patched:
            patched.setattr(model, "insert", then_removed)
            answer = await api.post("/samples/andersen")
        assert (answer.status_code, answer.json()) == REMOVED
        assert await _rows() == ({"LibraryBook": 1} if held_by_another else {})
        assert [one.name for one in path.parent.iterdir()] == ([path.name] if held_by_another else [])
        assert (await api.post("/samples/andersen")).status_code == 200 and path.is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_copy_with_the_edition_that_is_removed_during_the_install_is_not_installed(tmp_path, monkeypatch):
    """A copy with no owner that has the edition of the sample already: nothing but its own fields is left to write."""

    async def scenario(api: httpx.AsyncClient):
        from app.deletion import let_go
        from app.documents import LibraryBook

        assert (await api.post("/samples/andersen")).status_code == 200
        await LibraryBook.get_motor_collection().update_one({}, {"$set": {"owner_id": None}})

        async def removed():
            assert await let_go(await LibraryBook.find_one()) == "kept"

        _meanwhile(monkeypatch, "_find_sample_edition", 2, removed)
        answer = await api.post("/samples/andersen")
        assert (answer.status_code, answer.json()) == REMOVED
        left = await _rows()
        assert "LibraryBook" not in left and (left["KeptBook"], left["Edition"]) == (1, 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_two_installs_at_once_that_both_bring_the_source(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import BookSource

        real_insert = BookSource.insert

        async def after_the_other_request(source, *args, **kwargs):
            await real_insert(BookSource(**source.model_dump(exclude={"id"})))
            return await real_insert(source, *args, **kwargs)

        monkeypatch.setattr(BookSource, "insert", after_the_other_request)
        answer = await api.post("/samples/andersen")
        assert answer.status_code == 200
        assert await BookSource.find_all().count() == 1
        assert (await api.get(f"/editions/{answer.json()['edition_id']}")).json()["status"] == "complete"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_copy_that_was_read_gets_the_source_of_the_sample(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import BookSource, LibraryBook

        sources = BookSource.get_motor_collection()
        await api.post("/samples/andersen")
        new = await sources.find_one({}, {"_id": 0, "book_id": 0})
        assert len(new["sections"]) == 4 and new["units"] and isinstance(new["created_at"], datetime)
        for model in (LibraryBook, BookSource):
            await model.find_all().delete()

        copy = await _owners_copy()
        await BookSource(book_id=str(copy.id), parser="p", content_hash="h", title="My copy").insert()
        assert (await api.post("/samples/andersen")).status_code == 200
        assert await sources.find({}, {"_id": 0}).to_list(None) == [{**new, "book_id": str(copy.id)}]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_members_copy_is_left_alone_and_is_not_the_sample(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import LibraryBook
        from app.main import app

        _, pdf_hash = _sample_pdf()
        reader = await make_user("member")
        theirs = LibraryBook(title="My copy", pdf_hash=pdf_hash, pdf_path="z.pdf", owner_id=str(reader.id), visibility="private", status="parsed")
        await theirs.insert()
        member = api_client(app, token=await sign_in(reader))
        # their copy is not "the sample installed"
        assert (await api.get("/samples")).json()[0]["installed"] is False

        ids = (await api.post("/samples/andersen")).json()
        assert ids["book_id"] != str(theirs.id)
        assert await LibraryBook.find_all().count() == 2
        kept = await LibraryBook.get(theirs.id)
        assert (kept.owner_id, kept.visibility, kept.title) == (str(reader.id), "private", "My copy")
        view = (await member.get(f"/books/{theirs.id}")).json()
        assert view["is_sample"] is False and view["visibility"] == "private"
        assert (await member.get(f"/books/{ids['book_id']}")).json()["is_sample"] is True
        assert (await api.get("/samples")).json()[0]["book_id"] == ids["book_id"]  # the sample is the site owner's copy

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_guest_can_find_and_read_the_installed_sample(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.main import app

        guest = api_client(app)
        assert (await guest.get("/samples")).json() == [{"id": "andersen", "title": "Four Tales by Hans Christian Andersen", "installed": False}]
        ids = (await api.post("/samples/andersen")).json()
        listed = (await guest.get("/samples")).json()
        assert listed == (await api.get("/samples")).json()  # the same answer for everyone
        assert listed[0]["installed"] is True and listed[0]["book_id"] == ids["book_id"] and listed[0]["edition_id"] == ids["edition_id"]

        book = await guest.get(f"/books/{ids['book_id']}")
        assert book.status_code == 200 and book.json()["is_sample"] is True and book.json()["can_see_source"] is True
        edition = await guest.get(f"/editions/{ids['edition_id']}")
        assert edition.status_code == 200 and len(edition.json()["pages"]) == 18
        assert (await guest.get(f"/editions/{ids['edition_id']}/pages/1")).json()["svg"].startswith("<svg")
        assert (await guest.get(f"/books/{ids['book_id']}/pdf/info")).json()["total_pages"] == 22
        assert (await guest.get(f"/books/{ids['book_id']}/pdf/page/3")).content.startswith(b"\x89PNG")
        assert (await guest.get("/samples/andersen/preview")).status_code == 200
        assert (await guest.get("/samples/andersen/pdf/page/3")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_guest_gets_no_ids_when_the_sample_is_private(tmp_path, monkeypatch):
    async def scenario(api: httpx.AsyncClient):
        from app.documents import LibraryBook
        from app.main import app

        guest = api_client(app)
        member = api_client(app, token=await sign_in(await make_user("member")))
        ids = (await api.post("/samples/andersen")).json()
        collection = LibraryBook.get_motor_collection()
        sample_urls = [f"/books/{ids['book_id']}", f"/editions/{ids['edition_id']}", f"/editions/{ids['edition_id']}/pages/1"]
        for who in (guest, member):
            for url in sample_urls:
                assert (await who.get(url)).status_code == 200, url  # public: open to everyone

        await collection.update_one({}, {"$set": {"visibility": "private"}})
        for who in (guest, api):  # the answer does not depend on who asks
            assert (await who.get("/samples")).json() == [{"id": "andersen", "title": "Four Tales by Hans Christian Andersen", "installed": True}]
        for who in (guest, member):  # the book, its edition and its page are all gone for them
            for url in sample_urls:
                assert (await who.get(url)).status_code == 404, url
        for url in sample_urls:
            assert (await api.get(url)).status_code == 200, url  # the site owner still reads them

        await collection.update_one({}, {"$set": {"visibility": "public", "owner_id": None}})  # no owner: private whatever it says
        assert "book_id" not in (await guest.get("/samples")).json()[0]
        for who in (guest, member):
            for url in sample_urls:
                assert (await who.get(url)).status_code == 404, url

    _run(monkeypatch, tmp_path, scenario)


# --- the state seeder (scripts/fixtures/seed_states.py) ---

SEEDER = Path(__file__).resolve().parents[2] / "scripts" / "fixtures" / "seed_states.py"


def _seed(db_name: str, storage: Path, out: Path):
    import os
    import subprocess
    import sys

    from test_preflight import MONGO_URL

    return subprocess.run(
        [sys.executable, str(SEEDER), "--db", db_name, "--mongo-url", MONGO_URL, "--storage", str(storage), "--exports", "none", "--out", str(out)],
        capture_output=True, text=True, env={**os.environ, "PYTHONPATH": ""},
    )


def test_seeder_refuses_other_databases_and_remote_servers(tmp_path):
    import subprocess
    import sys

    for db in ("panelsummary", "bookreel_v010_final", "ps_frontend_fixture"):
        run = _seed(db, tmp_path / "s", tmp_path / "o")
        assert run.returncode == 2 and "does not start with" in run.stderr, db
    atlas = subprocess.run(
        [sys.executable, str(SEEDER), "--db", "v02_x", "--mongo-url", "mongodb+srv://user:pw@cluster.example.net/", "--storage", str(tmp_path / "s")],
        capture_output=True, text=True,
    )
    assert atlas.returncode == 2 and "local server" in atlas.stderr


@needs_mongo
def test_seeder_makes_every_state_and_leaves_no_job_for_the_runner(tmp_path, monkeypatch):
    from collections import Counter

    db_name = f"fixture_{uuid.uuid4().hex[:8]}"
    run = _seed(db_name, tmp_path / "storage", tmp_path / "out")
    assert run.returncode == 0, run.stderr[-800:]
    again = _seed(db_name, tmp_path / "storage", tmp_path / "out")  # reseeding is safe: one Sample Owner, not two
    assert again.returncode == 0, again.stderr[-800:]
    _env(monkeypatch, tmp_path, db_name, OWNER_EMAIL="owner@example.test")
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path / "storage"))
    from app import db as db_module
    from app.settings import get_settings

    get_settings.cache_clear()
    db_module._client = None

    async def scenario():
        from app.db import init_db
        from app.main import app

        client_db = await init_db()
        try:
            # the runner finds nothing to claim: every active job holds a lease that never ends
            assert await claim_next() is None
            # the seeder wrote Sample Owner (a fixed id, the site owner here) and gave every book to that person
            from app.access import is_site_owner
            from app.documents import User

            people = await User.find_all().to_list()
            assert [(str(p.id), p.email, p.handle, p.role) for p in people] == [("5a3b00000000000000000001", "owner@example.test", "sample_owner", "owner")]
            seeded_owner = people[0]
            assert is_site_owner(seeded_owner)
            async with api_client(app, token=await sign_in(seeded_owner)) as api:
                shelf = (await api.get("/books")).json()
                from typing import get_args

                from app.documents import EditionStatus

                # 24 minus the 60-page run (needs the exports); the plan-review book is there when the backend knows its status
                assert len(shelf) == 22 + (1 if "awaiting_plan_review" in get_args(EditionStatus) else 0)
                states = Counter(
                    (b["status"] if not b["latest_edition"] else b["latest_edition"]["status"], (b["latest_edition"] or {}).get("provider_stop", None) and b["latest_edition"]["provider_stop"]["code"])
                    for b in shelf
                )
                for expected in [("failed", None), ("parsing", None), ("parsed", None), ("queued", None), ("understanding", None), ("planning", None), ("drawing", None), ("complete", None), ("completed_with_failures", None), ("cancelled", None), ("failed", "PROVIDER_LIMIT"), ("failed", "PROVIDER_AUTH"), ("failed", "PROVIDER_UNAVAILABLE")]:
                    assert states[expected] >= 1, expected
                assert sum(1 for b in shelf if b["is_sample"]) == 1
                assert any(b["title"] == "The Happy Prince and Other Tales (first two tales)" for b in shelf)
                assert any(b["author"] == "" and b["status"] == "failed" for b in shelf)
                for book in shelf:  # every page of every edition loads
                    if book["latest_edition"]:
                        edition = (await api.get(f"/editions/{book['latest_edition']['id']}")).json()
                        for p in edition["pages"]:
                            if p["status"] == "accepted":
                                assert (await api.get(f"/editions/{edition['id']}/pages/{p['page_number']}")).json()["svg"]
                over = next(b for b in shelf if b["title"].startswith("Sample: A Long Book"))
                assert (await api.get(f"/books/{over['id']}/preflight")).json()["within_limits"] is False
            # v0.4 step 2: every book is Sample Owner's (the installed sample too), and one is private
            from app.documents import LibraryBook

            rows = await LibraryBook.get_motor_collection().find({}).to_list(None)
            assert {r["owner_id"] for r in rows} == {"5a3b00000000000000000001"}
            assert [r["title"] for r in rows if r.get("visibility") == "private"] == ["Resistance to Civil Government"]
            sample_row = next(r for r in rows if r["title"] == "Four Tales by Hans Christian Andersen")
            assert sample_row["visibility"] == "public"
            async with api_client(app) as guest:  # a guest can find the installed sample and read it
                listed = (await guest.get("/samples")).json()[0]
                assert listed["installed"] is True and listed["book_id"] == str(sample_row["_id"])
                assert (await guest.get(f"/books/{listed['book_id']}")).json()["is_sample"] is True
                # and every book with a first page is in the feed, the others are nowhere: a guest finds the same on the shelf
                drawn = {b["title"] for b in shelf if b["latest_edition"] and b["latest_edition"]["pages_accepted"]}
                assert len(drawn) == 10 and {b["title"] for b in (await guest.get("/books")).json()} == drawn
            from app.feed import missing

            assert await missing(LibraryBook.get_motor_collection().database) == []  # as the server itself would have put them there
            indexes = await LibraryBook.get_motor_collection().index_information()
            unique = [v["key"] for v in indexes.values() if v.get("unique")]
            assert unique == [[("owner_id", 1), ("pdf_hash", 1)], [("share_link", 1)], [("share_card", 1)]]
        finally:
            await client_db.drop_database(db_name)

    try:
        asyncio.run(scenario())
    finally:
        get_settings.cache_clear()
        db_module._client = None


def test_only_the_site_owner_installs_whatever_python_is_run_with(monkeypatch):
    """The check is a real one, not an assert that `python -O` would remove. It runs before any database work."""
    from app import samples
    from app.documents import User

    monkeypatch.setenv("OWNER_EMAIL", "owner@example.test")
    from app.settings import get_settings

    get_settings.cache_clear()
    try:
        member = User(name="Sample Reader", email="reader@example.test", handle="sample", role="member")
        with pytest.raises(PermissionError):
            asyncio.run(samples.install_sample("andersen", member))
    finally:
        get_settings.cache_clear()
