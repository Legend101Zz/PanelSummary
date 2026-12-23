"""No write brings a deleted row back, and a book without its owner is not shown.

The database tests need a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

from helpers import api_client, claim_next, make_user, owner_client, run_scenario, sign_in
from test_ownership import _file, _insert_book, _pdf
from test_preflight import needs_mongo

APP = Path(__file__).resolve().parents[1] / "app"
OWNER = "owner@example.test"


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_writes", OWNER_EMAIL=OWNER)


@needs_mongo
def test_write_fields_updates_and_never_inserts(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, LibraryBook, Totals
        from app.writes import RowGone, write_fields

        book = await _insert_book(None)
        await write_fields(book, visibility="private", error="x")
        stored = await LibraryBook.get(book.id)
        assert (book.visibility, book.error) == ("private", "x")
        assert (stored.visibility, stored.error, stored.title) == ("private", "x", "A book")

        edition = Edition(book_id=str(book.id))
        await edition.insert()
        await write_fields(edition, totals=Totals(calls=3))  # a model is stored as its fields
        assert (await Edition.get(edition.id)).totals.calls == 3

        await book.delete()
        with pytest.raises(RowGone):
            await write_fields(book, visibility="public")
        assert await LibraryBook.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


# The keywords of Beanie's ``Document.replace``. It takes no positional argument here, while ``str.replace``,
# ``os.replace`` and ``datetime.replace`` take positional ones or keywords of their own (``tzinfo=``).
_REPLACE_KEYWORDS = {"ignore_revision", "session", "bulk_writer", "link_rule", "skip_actions"}


def _whole_document_writes(source: str) -> list[int]:
    """The lines that write a whole document: ``.save()``, ``.save_changes()`` or a document's ``.replace()``."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
            continue
        replaces = node.func.attr == "replace" and not node.args and all(k.arg in _REPLACE_KEYWORDS for k in node.keywords)
        if node.func.attr in ("save", "save_changes") or replaces:
            found.append(node.lineno)
    return sorted(found)


def test_the_check_for_whole_document_writes_sees_them_and_nothing_else():
    writes = "book.save()\nbook.save_changes()\nbook.replace()\nbook.replace(session=s)\n"
    others = "title.replace('_', ' ')\nos.replace(part, path)\nwhen.replace(tzinfo=timezone.utc)\npart.replace(path)\n"
    assert _whole_document_writes(writes + others) == [1, 2, 3, 4]


def test_no_route_or_job_saves_a_whole_document():
    """``save()`` is an upsert, and ``replace()`` and ``save_changes()`` write a row somebody may have deleted.
    (``app/samples.py`` is outside: it writes only the site owner's own sample.)"""
    calls = [
        f"{path.relative_to(APP)}:{line}"
        for path in sorted([*(APP / "api").glob("*.py"), *(APP / "jobs").glob("*.py")])
        for line in _whole_document_writes(path.read_text(encoding="utf-8"))
    ]
    assert calls == []


async def _counts():
    from app.documents import Edition, EditionPage, GenerationJob, LibraryBook

    return [await model.find_all().count() for model in (LibraryBook, Edition, EditionPage, GenerationJob)]


async def _edition(book, *, status, job_status):
    from app.documents import Edition, EditionPage, GenerationJob

    edition = Edition(book_id=str(book.id), status=status)
    await edition.insert()
    job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), status=job_status)
    await job.insert()
    edition.job_id = str(job.id)
    await edition.save()
    await EditionPage(edition_id=str(edition.id), page_number=1, section_id="s1", status="accepted").insert()
    return edition


@needs_mongo
@pytest.mark.parametrize(
    "route, loader, body, detail",
    [
        ("visibility", "book_for_write", {"visibility": "private"}, "Book not found"),
        ("cancel", "edition_for_write", None, "Edition not found"),
        ("resume", "edition_for_write", None, "Edition not found"),
        ("redraw", "edition_for_write", None, "Edition not found"),
    ],
)
def test_a_route_whose_row_was_deleted_answers_404(monkeypatch, tmp_path, route, loader, body, detail):
    async def scenario():
        from app import access
        from app.main import app

        book = await _insert_book(None)
        status, job_status = ("drawing", "queued") if route == "cancel" else ("failed", "failed")
        edition = await _edition(book, status=status, job_status=job_status)
        url = {
            "visibility": f"/books/{book.id}/visibility",
            "cancel": f"/editions/{edition.id}/cancel",
            "resume": f"/editions/{edition.id}/resume",
            "redraw": f"/editions/{edition.id}/pages/1/redraw",
        }[route]
        real = getattr(access, loader)
        left: list = []

        async def load_then_delete(*args):
            found = await real(*args)
            await (found if route == "visibility" else found[0]).delete()
            left.extend(await _counts())
            return found

        monkeypatch.setattr(access, loader, load_then_delete)
        async with await owner_client(app) as api:
            answer = await api.post(url, json=body)
        assert (answer.status_code, answer.json()) == (404, {"detail": detail})
        assert await _counts() == left  # nothing came back and nothing was added

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("route, detail", [("upload", "Book not found"), ("generate", "Book not found")])
def test_a_row_deleted_right_after_it_was_made_stays_deleted(monkeypatch, tmp_path, route, detail):
    async def scenario():
        from app.documents import Edition, GenerationJob, LibraryBook
        from app.main import app

        book = await _insert_book(None) if route == "generate" else None
        doomed = Edition if route == "generate" else LibraryBook
        real_insert = GenerationJob.insert

        async def insert_then_delete(job, *args, **kwargs):
            made = await real_insert(job, *args, **kwargs)
            await doomed.find_all().delete()
            return made

        monkeypatch.setattr(GenerationJob, "insert", insert_then_delete)
        async with await owner_client(app) as api:
            if route == "upload":
                answer = await api.post("/upload", files=_file(_pdf()))
            else:
                answer = await api.post(f"/books/{book.id}/editions")
        assert (answer.status_code, answer.json()) == (404, {"detail": detail})
        assert await doomed.find_all().count() == 0 and await GenerationJob.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_deleted_while_its_pdf_is_read_gets_no_source(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, GenerationJob, LibraryBook
        from app.jobs import parse
        from app.jobs.runner import BookGone, JobContext

        book = await _insert_book(None, with_pdf=True)
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"status": "uploaded"}})
        await GenerationJob(kind="parse", book_id=str(book.id)).insert()
        ctx = JobContext(await claim_next())
        real_event = ctx.event

        async def event_then_delete(*args, **kwargs):  # the row goes just before the PDF is read
            await real_event(*args, **kwargs)
            await book.delete()

        monkeypatch.setattr(ctx, "event", event_then_delete)
        with pytest.raises(BookGone):
            await parse.run_parse_job(ctx)
        assert await LibraryBook.find_all().count() == 0 and await BookSource.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_whose_owner_row_is_gone_is_not_there(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, GenerationJob
        from app.main import app

        writer = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        reader = await make_user("member")
        owner = await make_user("owner")
        book = await _insert_book(writer)
        ownerless = await _insert_book(None, title="From before accounts")
        edition = Edition(book_id=str(book.id), status="complete")
        await edition.insert()
        job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), status="succeeded")
        await job.insert()
        urls = {
            f"/books/{book.id}": "Book not found",
            f"/editions/{edition.id}": "Edition not found",
            f"/jobs/{job.id}": "Job not found",
        }
        tokens = [None, await sign_in(reader), await sign_in(owner)]
        for token in tokens:
            async with api_client(app, token=token) as api:
                assert [(await api.get(url)).status_code for url in urls] == [200, 200, 200]
                assert [b["id"] for b in (await api.get("/books?scope=public")).json()] == [str(book.id)]

        await writer.delete()
        for token in tokens:
            async with api_client(app, token=token) as api:
                for url, detail in urls.items():
                    answer = await api.get(url)
                    assert (answer.status_code, answer.json()) == (404, {"detail": detail}), url
                assert (await api.get("/books?scope=public")).json() == []
        # A book with no owner at all is not "missing its owner": it stays the site owner's.
        async with api_client(app, token=tokens[2]) as api:
            assert (await api.get(f"/books/{ownerless.id}")).status_code == 200
            assert [b["id"] for b in (await api.get("/books")).json()] == [str(ownerless.id)]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_start_that_races_a_book_deletion_leaves_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app import access
        from app.deletion import delete_book
        from app.documents import Edition, GenerationJob
        from app.main import app

        book = await _insert_book(None)
        real = access.book_for_write

        async def load_then_delete(*args):
            found = await real(*args)
            await delete_book(found)
            return found

        monkeypatch.setattr(access, "book_for_write", load_then_delete)
        async with await owner_client(app) as api:
            answer = await api.post(f"/books/{book.id}/editions")
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found"})
        assert await Edition.find_all().count() == 0 and await GenerationJob.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize(
    "route, meanwhile, status, detail",
    [
        ("cancel", "deleted", 404, "Edition not found"),
        ("approve-plan", "deleted", 404, "Edition not found"),
        ("cancel", "queued", 409, "It was started at the same moment. Press Stop again if you still want to stop it."),
        ("approve-plan", "queued", 409, "This edition is not waiting for a plan review"),
        ("cancel", "cancelled", 200, None),  # another press stopped it: that is what was asked
        ("approve-plan", "cancelled", 409, "This edition is not waiting for a plan review"),
    ],
)
def test_a_plan_that_stopped_waiting_meanwhile_gets_a_true_answer(monkeypatch, tmp_path, route, meanwhile, status, detail):
    async def scenario():
        from app import access
        from app.documents import Edition, GenerationJob
        from app.main import app

        book = await _insert_book(None)
        edition = await _edition(book, status="awaiting_plan_review", job_status="succeeded")
        real = access.edition_for_write

        async def load_then_change(*args):
            found = await real(*args)
            if meanwhile == "deleted":
                await found[0].delete()
            else:
                await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": meanwhile}})
            return found

        monkeypatch.setattr(access, "edition_for_write", load_then_change)
        async with await owner_client(app) as api:
            answer = await api.post(f"/editions/{edition.id}/{route}")
        assert answer.status_code == status, answer.text
        if detail is None:
            assert answer.json()["status"] == meanwhile
        else:
            assert answer.json() == {"detail": detail}
        assert await GenerationJob.find_all().count() == 1  # no drawing job was made

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_resume_that_races_a_book_deletion_queues_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app import access
        from app.documents import Edition, GenerationJob
        from app.main import app

        book = await _insert_book(None)
        edition = await _edition(book, status="failed", job_status="failed")
        await Edition.get_motor_collection().update_one(
            {"_id": edition.id}, {"$set": {"error": "it stopped", "provider_stop": {"code": "PROVIDER_LIMIT"}}}
        )
        real = access.edition_for_write

        async def load_then_delete(*args):
            found = await real(*args)
            await found[1].delete()  # only the book row: the edition stays, as a kept one will
            return found

        monkeypatch.setattr(access, "edition_for_write", load_then_delete)
        async with await owner_client(app) as api:
            answer = await api.post(f"/editions/{edition.id}/resume")
        assert (answer.status_code, answer.json()) == (404, {"detail": "Edition not found"})
        assert [str(job.id) for job in await GenerationJob.find_all().to_list()] == [edition.job_id]
        kept = await Edition.get(edition.id)
        assert (kept.status, kept.error, kept.provider_stop, kept.job_id) == (
            "failed",
            "it stopped",
            {"code": "PROVIDER_LIMIT"},
            edition.job_id,
        )

    _run(monkeypatch, tmp_path, scenario)
