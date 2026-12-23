"""Delete an account, and a book with everything that hangs on it (v0.4 step 2, task 13).

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging

import pytest

from helpers import api_client, claim_next, make_user, run_scenario, sign_in
from test_ownership import _insert_book, _insert_edition
from test_preflight import needs_mongo

OWNER = "owner@example.test"
SENTENCE = "Type your handle to confirm."


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_delete", OWNER_EMAIL=OWNER)


async def _full_book(owner, *, title="A book", pdf_hash=None, read=True):
    """A book with every kind of row that hangs on one, a cache folder and its PDF file. ``read=False``: no edition
    has reading notes, so the book is not a processed one."""
    from app.documents import BookSource, BookUnderstanding, EditionArtifact, EditionPage
    from app.settings import get_settings

    book = await _insert_book(owner, "public", title=title, pdf_hash=pdf_hash, with_pdf=True)
    edition = await _insert_edition(book)
    parse = await _parse_job(book)
    await BookSource(book_id=str(book.id), parser="test", content_hash="c").insert()
    if read:
        await EditionArtifact(
            edition_id=str(edition.id), kind="plan", schema_id="s", content={}, content_hash="h", receipt={}
        ).insert()
        await BookUnderstanding(book_id=str(book.id), version=1, understanding={}, edition_id=str(edition.id)).insert()
    cache = get_settings().cache_dir / str(book.id)
    cache.mkdir(parents=True)
    (cache / "page-1-2.0.png").write_bytes(b"png")
    assert await EditionPage.find(EditionPage.edition_id == str(edition.id)).count() == 2
    return book, edition, parse


async def _parse_job(book):
    from app.documents import GenerationJob

    job = GenerationJob(kind="parse", book_id=str(book.id), status="succeeded", stage="done")
    await job.insert()
    return job


async def _rows_of(book, edition) -> dict:
    """How many rows of each kind still hang on this book."""
    from app.documents import (
        BookSource,
        BookUnderstanding,
        Edition,
        EditionArtifact,
        EditionPage,
        GenerationJob,
        LibraryBook,
    )
    from app.settings import get_settings

    return {
        "book": await LibraryBook.find(LibraryBook.id == book.id).count(),
        "source": await BookSource.find(BookSource.book_id == str(book.id)).count(),
        "editions": await Edition.find(Edition.book_id == str(book.id)).count(),
        "pages": await EditionPage.find(EditionPage.edition_id == str(edition.id)).count(),
        "artifacts": await EditionArtifact.find(EditionArtifact.edition_id == str(edition.id)).count(),
        "understandings": await BookUnderstanding.find(BookUnderstanding.book_id == str(book.id)).count(),
        "jobs": await GenerationJob.find(GenerationJob.book_id == str(book.id)).count(),
        "cache": int((get_settings().cache_dir / str(book.id)).exists()),
    }


EVERYTHING = {"book": 1, "source": 1, "editions": 1, "pages": 2, "artifacts": 1, "understandings": 1, "jobs": 2, "cache": 1}
NOTHING = dict.fromkeys(EVERYTHING, 0)
UNREAD = {**EVERYTHING, "artifacts": 0, "understandings": 0}
KEPT = {**EVERYTHING, "book": 0, "jobs": 0, "cache": 0}  # what a processed book leaves when its person goes


@needs_mongo
def test_a_member_deletes_their_account(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.documents import Session, User
        from app.main import app
        from app.sessions import session_cookie_name

        site_owner = await make_user("owner")
        me = await make_user("member")
        other = await make_user("member", email="other@example.test", handle="other")
        mine = [await _full_book(me, title="first", read=False), await _full_book(me, title="second")]
        theirs = await _full_book(other, title="theirs")
        public_of_owner = await _insert_book(site_owner, "public", title="shown")
        token = await sign_in(me)
        second_token = await sign_in(me)  # a second browser
        other_token = await sign_in(other)
        caplog.set_level(logging.INFO)

        async with api_client(app, token=token) as api:
            deleted = await api.post("/auth/delete", json={"handle": "@Sample"})
            assert deleted.status_code == 200 and deleted.json() == {"ok": True}
            assert deleted.headers["cache-control"] == "no-store"
            cleared = [h for h in deleted.headers.get_list("set-cookie") if h.startswith(session_cookie_name() + "=")]
            assert len(cleared) == 1 and ("Max-Age=0" in cleared[0] or "expires=" in cleared[0].lower())

            # the old cookie is nobody now: a guest on the page that says who is asking ...
            assert (await api.get("/auth/me")).json()["user"] is None
            # ... and 401 on a write, and on a second deletion
            assert (await api.post(f"/books/{public_of_owner.id}/visibility", json={"visibility": "private"})).status_code == 401
            assert (await api.post("/auth/delete", json={"handle": "sample"})).status_code == 401
        async with api_client(app, token=second_token) as api:  # the other browser of the same person
            assert (await api.get("/auth/me")).json()["user"] is None

        assert await User.get(me.id) is None and await Session.find(Session.user_id == str(me.id)).count() == 0
        assert await _rows_of(*mine[0][:2]) == NOTHING
        assert await _rows_of(*mine[1][:2]) == KEPT
        assert not any((tmp_path / "storage" / "pdfs").glob(f"{mine[0][0].pdf_hash}*"))
        # nobody else lost anything
        assert await _rows_of(theirs[0], theirs[1]) == EVERYTHING
        assert (tmp_path / "storage" / "pdfs" / f"{theirs[0].pdf_hash}.pdf").is_file()
        assert await User.get(other.id) is not None and await User.get(site_owner.id) is not None
        assert await Session.find(Session.user_id == str(other.id)).count() == 1
        async with api_client(app, token=other_token) as api:
            assert (await api.get("/auth/me")).json()["user"]["handle"] == "other"

        # the log names the person by id only
        text = "\n".join(record.getMessage() for record in caplog.records)
        assert str(me.id) in text
        for private in (me.email, me.handle, me.name, "other@example.test", token):
            assert private not in text

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_wrong_handle_deletes_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session, User
        from app.main import app

        me = await make_user("member")
        book, edition, _ = await _full_book(me)
        token = await sign_in(me)
        async with api_client(app, token=token) as api:
            for body in ({"handle": "other"}, {"handle": ""}, {"handle": "sampl"}, {"handle": "SAMPLE "[:-1] + "x"}):
                refused = await api.post("/auth/delete", json=body)
                assert refused.status_code == 422 and refused.json() == {"detail": SENTENCE}, body
            assert (await api.post("/auth/delete", json={})).status_code == 422  # no handle sent
            assert (await api.post("/auth/delete", json={"handle": "sample", "extra": 1})).status_code == 422
            assert (await api.get("/auth/me")).json()["user"]["handle"] == "sample"
        assert await User.get(me.id) is not None and await Session.find(Session.user_id == str(me.id)).count() == 1
        assert await _rows_of(book, edition) == EVERYTHING

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_guest_and_a_missing_origin_delete_nothing(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User
        from app.main import app

        me = await make_user("member")
        book, edition, _ = await _full_book(me)
        token = await sign_in(me)
        async with api_client(app) as guest:
            refused = await guest.post("/auth/delete", json={"handle": "sample"})
            assert refused.status_code == 401 and refused.json() == {"detail": "Sign in first."}
        async with api_client(app, token=token, origin=None) as api:  # no bypass of the Origin check
            assert (await api.post("/auth/delete", json={"handle": "sample"})).status_code == 403
        async with api_client(app, token=token, origin="http://evil.example") as api:
            assert (await api.post("/api/auth/delete", json={"handle": "sample"})).status_code == 403
        assert await User.get(me.id) is not None and await _rows_of(book, edition) == EVERYTHING

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_owner_account_cannot_be_deleted_here(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session, User
        from app.main import app

        site_owner = await make_user("owner")
        book, edition, _ = await _full_book(site_owner)
        token = await sign_in(site_owner)
        async with api_client(app, token=token) as api:
            for body in ({"handle": "sample_owner"}, {"handle": "wrong"}):  # the role is checked before the handle
                refused = await api.post("/auth/delete", json=body)
                assert refused.status_code == 409 and refused.json() == {"detail": "The owner account can't be deleted here."}
            assert (await api.get("/auth/me")).json()["user"]["handle"] == "sample_owner"
        assert await User.get(site_owner.id) is not None and await Session.find(Session.user_id == str(site_owner.id)).count() == 1
        assert await _rows_of(book, edition) == EVERYTHING

        # a stored owner whose address no longer matches is a member for access, but the stored role still protects
        stale = await make_user("owner", email="old-owner@example.test", handle="old_owner")
        async with api_client(app, token=await sign_in(stale)) as api:
            refused = await api.post("/auth/delete", json={"handle": "old_owner"})
            assert refused.status_code == 409
        assert await User.get(stale.id) is not None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_another_persons_copy_of_the_pdf_survives(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        first = await make_user("member")
        second = await make_user("member", email="other@example.test", handle="other")
        shared = "ab" * 32
        one = await _full_book(first, title="one", pdf_hash=shared, read=False)
        two = await _full_book(second, title="two", pdf_hash=shared, read=False)
        assert one[0].pdf_path == two[0].pdf_path
        file = tmp_path / "storage" / "pdfs" / f"{shared}.pdf"
        assert file.is_file()

        async with api_client(app, token=await sign_in(first)) as api:
            assert (await api.post("/auth/delete", json={"handle": "sample"})).status_code == 200
        assert file.is_file()  # the other book still has it
        async with api_client(app, token=await sign_in(second)) as api:
            info = await api.get(f"/books/{two[0].id}/pdf/info")
            assert info.status_code == 200 and info.json()["total_pages"] == 1
            assert (await api.post("/auth/delete", json={"handle": "other"})).status_code == 200
        assert not file.exists()  # the last book that held it is gone
        assert not any((tmp_path / "storage" / "pdfs").iterdir())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_deleting_a_book_leaves_the_file_of_a_book_with_the_same_pdf_even_for_the_same_person(monkeypatch, tmp_path):
    """The rule is about the hash, not about who holds it: another row with this hash keeps the file."""

    async def scenario():
        from app.deletion import delete_book
        from app.documents import LibraryBook

        site_owner = await make_user("owner")
        member = await make_user("member")
        shared = "cd" * 32
        mine = await _insert_book(member, "public", pdf_hash=shared, with_pdf=True)
        ownerless = await _insert_book(None, "public", pdf_hash=shared)
        file = tmp_path / "storage" / "pdfs" / f"{shared}.pdf"
        await delete_book(mine)
        assert file.is_file() and await LibraryBook.get(ownerless.id) is not None
        await delete_book(ownerless)
        assert not file.exists()
        assert site_owner is not None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_pdf_path_outside_the_pdf_folder_is_never_removed(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_book

        member = await make_user("member")
        elsewhere = tmp_path / "somewhere-else.pdf"
        elsewhere.write_bytes(b"%PDF-1.4")
        book = await _insert_book(member, "public")
        book.pdf_path = str(elsewhere)
        await book.save()
        await delete_book(book)
        assert elsewhere.is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_deleting_a_book_asks_its_active_jobs_to_stop_first(monkeypatch, tmp_path):
    async def scenario():
        from datetime import timedelta

        from app import deletion
        from app.documents import GenerationJob, utcnow

        member = await make_user("member")
        book, edition, _ = await _full_book(member)
        queued = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), status="queued")
        running = GenerationJob(
            kind="generate", book_id=str(book.id), edition_id=str(edition.id), status="running", lease_owner="r:1",
            lease_expires_at=utcnow() + timedelta(minutes=5),
        )
        finished = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), status="succeeded")
        for job in (queued, running, finished):
            await job.insert()

        seen = {}
        real_stop = deletion.stop_jobs

        async def spy(target):
            await real_stop(target)
            seen["queued"] = await GenerationJob.get(queued.id)
            seen["running"] = await GenerationJob.get(running.id)
            seen["finished"] = await GenerationJob.get(finished.id)
            seen["pages"] = await _rows_of(book, edition)  # nothing is removed before the jobs were asked to stop

        monkeypatch.setattr(deletion, "stop_jobs", spy)
        await deletion.delete_book(book)

        # the same mechanism as POST /editions/{id}/cancel: the flag the runner's heartbeat watches, and a queued job ends
        assert (seen["queued"].cancel_requested, seen["queued"].status) == (True, "cancelled") and seen["queued"].finished_at is not None
        assert (seen["running"].cancel_requested, seen["running"].status) == (True, "running")
        assert (seen["finished"].cancel_requested, seen["finished"].status) == (False, "succeeded")
        assert seen["pages"]["pages"] == 2 and seen["pages"]["book"] == 1
        assert await _rows_of(book, edition) == NOTHING

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_row_written_after_the_first_sweep_of_a_book_deletion_is_removed_too(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.documents import BookSource, BookUnderstanding, EditionArtifact, EditionPage, GenerationJob

        member = await make_user("member")
        book, edition, _ = await _full_book(member)
        real = deletion._delete_dependents
        calls = []

        async def late_write_after_the_first_sweep(book_id, *rest):
            found = await real(book_id, *rest)
            calls.append(book_id)
            if len(calls) == 1:
                # a job that ends in the middle of the deletion: its guard still sees the book row, so its rows land now
                await BookSource(book_id=book_id, parser="late", content_hash="late").insert()
                await BookUnderstanding(book_id=book_id, version=2, understanding={}, edition_id=str(edition.id)).insert()
                await GenerationJob(kind="parse", book_id=book_id, status="running").insert()
                # a running generate job's late page and artifact: the edition row is already gone, the ids are not
                await EditionPage(edition_id=str(edition.id), page_number=99, section_id="s1", status="accepted", svg="<svg/>").insert()
                await EditionArtifact(
                    edition_id=str(edition.id), kind="plan", schema_id="s", content={}, content_hash="late", receipt={}
                ).insert()
            return found

        monkeypatch.setattr(deletion, "_delete_dependents", late_write_after_the_first_sweep)
        await deletion.delete_book(book)

        assert await _rows_of(book, edition) == NOTHING  # the late source, understanding, job, page and artifact went with the book
        assert len(calls) == 2

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_deleting_an_account_with_no_books_or_a_half_deleted_book_still_works(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_account
        from app.documents import EditionPage, GenerationJob, User

        bare = await make_user("member")
        assert await delete_account(bare) == {"kept": 0, "deleted": 0, "sessions": 0}
        assert await User.get(bare.id) is None

        # a deletion that stopped half way (the jobs and the pages are already gone, the book is not) can be run again
        member = await make_user("member", email="other@example.test", handle="other")
        book, edition, _ = await _full_book(member, read=False)
        await GenerationJob.get_motor_collection().delete_many({"book_id": str(book.id)})
        await EditionPage.get_motor_collection().delete_many({"edition_id": str(edition.id)})
        await sign_in(member)
        assert await delete_account(member) == {"kept": 0, "deleted": 1, "sessions": 1}
        assert await _rows_of(book, edition) == NOTHING and await User.get(member.id) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_job_of_a_deleted_book_ends_quietly(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookUnderstanding, Edition, EditionArtifact, EditionPage, GenerationJob, LibraryBook
        from app.jobs.runner import execute

        member = await make_user("member")

        async def finished(job_id):
            job = await GenerationJob.get(job_id)
            assert (job.status, job.message, job.error) == ("cancelled", "The book was deleted.", None)
            assert job.finished_at is not None and job.lease_owner is None
            assert [(event.stage, event.message) for event in job.events][-1] == ("cancelled", "The book was deleted.")

        # a generate job whose edition was deleted
        book = await _insert_book(member, "public")
        edition = Edition(book_id=str(book.id), status="queued")
        await edition.insert()
        job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id))
        await job.insert()
        await edition.delete()
        await execute(await claim_next())
        await finished(job.id)

        # a generate job whose book was deleted (the edition may still be there)
        book2 = await _insert_book(member, "public")
        edition2 = Edition(book_id=str(book2.id), status="queued")
        await edition2.insert()
        job2 = GenerationJob(kind="generate", book_id=str(book2.id), edition_id=str(edition2.id))
        await job2.insert()
        await book2.delete()
        await execute(await claim_next())
        await finished(job2.id)
        assert (await Edition.get(edition2.id)).status == "queued"  # the runner touched nothing of it

        # a parse job whose book was deleted
        book3 = await _insert_book(member, "public")
        job3 = GenerationJob(kind="parse", book_id=str(book3.id))
        await job3.insert()
        await book3.delete()
        await execute(await claim_next())
        await finished(job3.id)

        assert await EditionPage.find_all().count() == 0
        assert await EditionArtifact.find_all().count() == 0 and await BookUnderstanding.find_all().count() == 0
        assert await LibraryBook.find(LibraryBook.id == book.id).count() == 1  # the book that stayed is untouched

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_job_whose_row_was_deleted_with_its_book_does_not_come_back(monkeypatch, tmp_path):
    """The runner finishing a job that no longer has a row writes nothing and raises nothing."""

    async def scenario():
        from app.documents import Edition, GenerationJob
        from app.jobs.runner import execute

        member = await make_user("member")
        book = await _insert_book(member, "public")
        edition = Edition(book_id=str(book.id), status="queued")
        await edition.insert()
        job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id))
        await job.insert()
        claimed = await claim_next()
        assert claimed is not None
        await GenerationJob.get_motor_collection().delete_one({"_id": job.id})
        await edition.delete()
        await book.delete()
        await execute(claimed)
        assert await GenerationJob.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


# --- a job that is running when the account is deleted must not bring anything back ---


async def _nothing_of_the_book_is_left(book_id: str) -> None:
    from app.documents import (
        BookSource,
        BookUnderstanding,
        Edition,
        EditionArtifact,
        EditionPage,
        LibraryBook,
    )

    assert await LibraryBook.find_all().count() == 0
    for model in (BookSource, Edition, EditionPage, EditionArtifact, BookUnderstanding):
        assert await model.find_all().count() == 0, model.__name__


@needs_mongo
def test_a_parse_job_running_while_the_account_is_deleted_does_not_bring_the_book_back(monkeypatch, tmp_path):
    async def scenario():
        import hashlib
        import shutil

        import test_generate_journey as journey
        from app import deletion
        from app.documents import GenerationJob, LibraryBook
        from app.jobs import parse
        from app.jobs.runner import execute
        from app.main import app
        from app.settings import get_settings

        member = await make_user("member")
        source = tmp_path / "book.pdf"
        journey._make_three_chapter_pdf(source)
        pdf_hash = hashlib.sha256(source.read_bytes()).hexdigest()
        target = get_settings().pdf_dir / f"{pdf_hash}.pdf"
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(source, target)
        book = LibraryBook(title="Book", pdf_hash=pdf_hash, pdf_path=str(target), status="uploaded", owner_id=str(member.id), visibility="public")
        await book.insert()
        await GenerationJob(kind="parse", book_id=str(book.id), message="Waiting").insert()

        real_read = parse.in_pdf_process

        async def read_while_the_person_leaves(*args, **kwargs):
            result = await real_read(*args, **kwargs)  # the PDF is read; then, before the answer is stored, the account is deleted
            await deletion.delete_account(member)
            return result

        monkeypatch.setattr(parse, "in_pdf_process", read_while_the_person_leaves)
        await execute(await claim_next())  # no exception

        await _nothing_of_the_book_is_left(str(book.id))
        assert await GenerationJob.find_all().count() == 0
        async with api_client(app) as guest:
            assert (await guest.get("/books", params={"scope": "public"})).json() == []

    _run(monkeypatch, tmp_path, scenario)


async def _the_book_is_kept_and_cut_loose(book_id: str) -> None:
    from app.api.editions import ACTIVE
    from app.documents import BookSource, Edition, EditionArtifact, KeptBook, LibraryBook

    assert await LibraryBook.find_all().count() == 0
    assert [str(row.id) for row in await KeptBook.find_all().to_list()] == [book_id]
    assert await BookSource.find_all().count() == 1 and await EditionArtifact.find_all().count() == 2
    [edition] = await Edition.find_all().to_list()
    assert (edition.started_by, edition.job_id) == (None, None) and edition.status not in ACTIVE


def _journey_job_that_loses_its_book(monkeypatch, tmp_path, *, goal: str, outcome: str, left=_nothing_of_the_book_is_left):
    """The owner's book is generated; during the first worker call of `goal` the owner's account is deleted. `outcome` is
    what that call then answers: "real" (the worker's own answer) or "cancelled" (what a lost lease gives)."""
    import test_generate_journey as journey

    async def scenario(api, worker, book):
        from app import deletion
        from app.documents import GenerationJob, User
        from app.jobs import generate
        from app.jobs.runner import execute
        from app.worker_client import WorkerOutcome

        real_run_goal = generate.run_goal
        state = {"fired": False}

        async def run_goal(goal_type, *args, **kwargs):
            answer = await real_run_goal(goal_type, *args, **kwargs)
            if goal_type == goal and not state["fired"]:
                state["fired"] = True
                await deletion.delete_account(await User.find_one(User.email == "owner@example.test"))
                if outcome == "cancelled":
                    return WorkerOutcome(state="CANCELLED", result=None, error=None, trace=answer.trace)
            return answer

        monkeypatch.setattr(generate, "run_goal", run_goal)
        started = await api.post(f"/books/{book['id']}/editions")
        assert started.status_code == 200
        await execute(await claim_next())  # no exception
        assert state["fired"]
        await left(book["id"])
        assert await GenerationJob.find_all().count() == 0

    journey._run(tmp_path, monkeypatch, scenario)


@needs_mongo
def test_a_generate_job_that_loses_its_book_in_the_understanding_writes_nothing(monkeypatch, tmp_path):
    _journey_job_that_loses_its_book(monkeypatch, tmp_path, goal="BOOK_UNDERSTANDING", outcome="real")


@needs_mongo
def test_a_generate_job_whose_book_is_kept_while_a_page_is_drawn_leaves_it_cut_loose(monkeypatch, tmp_path):
    _journey_job_that_loses_its_book(monkeypatch, tmp_path, goal="MANGA_PAGE", outcome="real", left=_the_book_is_kept_and_cut_loose)


@needs_mongo
def test_a_page_call_cancelled_by_the_deletion_leaves_the_kept_book_cut_loose(monkeypatch, tmp_path):
    _journey_job_that_loses_its_book(monkeypatch, tmp_path, goal="MANGA_PAGE", outcome="cancelled", left=_the_book_is_kept_and_cut_loose)


@needs_mongo
def test_the_runner_sweeps_what_a_late_write_left_behind(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import (
            BookSource,
            BookUnderstanding,
            Edition,
            EditionArtifact,
            EditionPage,
            GenerationJob,
            LibraryBook,
        )
        from app.jobs.runner import execute

        member = await make_user("member")
        kept, kept_edition, _ = await _full_book(member, title="kept")
        gone = await _insert_book(member, "public", title="gone")
        gone_edition = Edition(book_id=str(gone.id), status="queued")
        await gone_edition.insert()
        # rows a late write left for a book and an edition that are no longer there
        await BookSource(book_id=str(gone.id), parser="test", content_hash="c").insert()
        await EditionPage(edition_id=str(gone_edition.id), page_number=1, section_id="s1").insert()
        await EditionArtifact(edition_id=str(gone_edition.id), kind="plan", schema_id="s", content={}, content_hash="h", receipt={}).insert()
        await BookUnderstanding(book_id=str(gone.id), version=1, understanding={}, edition_id=str(gone_edition.id)).insert()
        job = GenerationJob(kind="generate", book_id=str(gone.id), edition_id=str(gone_edition.id))
        await job.insert()
        await gone_edition.delete()
        await gone.delete()
        # the book that stays is not touched by the sweep
        before = await _rows_of(kept, kept_edition)

        await execute(await claim_next())
        assert (await GenerationJob.get(job.id)).status == "cancelled"
        for model in (BookSource, EditionPage, EditionArtifact):
            assert await model.find({"$or": [{"book_id": str(gone.id)}, {"edition_id": str(gone_edition.id)}]}).count() == 0, model
        assert await BookUnderstanding.find({"book_id": str(gone.id)}).count() == 0
        assert await LibraryBook.find(LibraryBook.id == kept.id).count() == 1
        assert await _rows_of(kept, kept_edition) == before == EVERYTHING

    _run(monkeypatch, tmp_path, scenario)


SAMPLE_SENTENCE = "This account holds the site's sample book, so it can't be deleted here."


async def _install_sample_as_owner(app) -> dict:
    from helpers import owner_client

    async with await owner_client(app) as api:
        installed = await api.post("/samples/andersen")
        assert installed.status_code == 200
        return installed.json()


def _the_address_moves_on(monkeypatch):
    """The owner address changes and the API restarts: the settings are read again."""
    from app.settings import get_settings

    monkeypatch.setenv("OWNER_EMAIL", "new-owner@example.test")
    get_settings.cache_clear()


async def _the_old_owner_signs_in_again(user) -> None:
    """What the next sign-in does to the old row: the stored role follows the address and drops to member."""
    from app.documents import User

    await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"role": "member"}})


@needs_mongo
def test_a_member_who_owns_the_installed_sample_cannot_delete_the_account(monkeypatch, tmp_path):
    """Final review I-1: after an owner-address change the old row is a member that still owns the sample."""

    async def scenario():
        from app.documents import Edition, LibraryBook, User
        from app.main import app

        ids = await _install_sample_as_owner(app)
        old_owner = await User.find_one(User.email == OWNER)
        private = await _insert_book(old_owner, "private", title="a private book of the old owner")
        _the_address_moves_on(monkeypatch)
        await _the_old_owner_signs_in_again(old_owner)
        old_owner = await User.get(old_owner.id)
        assert old_owner.role == "member"

        async with api_client(app, token=await sign_in(old_owner)) as api:
            me = (await api.get("/auth/me")).json()
            assert me["user"]["role"] == "member" and me["can_make"] is False
            assert me["can_delete"] is False  # the control is not shown either
            refused = await api.post("/auth/delete", json={"handle": "sample_owner"})
            assert refused.status_code == 409 and refused.json() == {"detail": SAMPLE_SENTENCE}
            # the guard comes before the handle check, as the owner-account one does
            assert (await api.post("/auth/delete", json={"handle": "wrong"})).status_code == 409
        assert await User.get(old_owner.id) is not None
        assert await LibraryBook.get(ids["book_id"]) is not None and await LibraryBook.get(private.id) is not None
        assert await Edition.get(ids["edition_id"]) is not None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_sample_guard_is_for_the_sample_copy_only(monkeypatch, tmp_path):
    """An ordinary member is not refused, with books of their own, or with their own upload of the sample's PDF."""

    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app
        from app.samples import sample_info

        ids = await _install_sample_as_owner(app)
        sample_hash = sample_info("andersen").pdf_hash
        reader = await make_user("member")
        own_copy = await _insert_book(reader, "private", title="my own upload of the same PDF", pdf_hash=sample_hash)
        async with api_client(app, token=await sign_in(reader)) as api:
            assert (await api.get("/auth/me")).json()["can_delete"] is True
            deleted = await api.post("/auth/delete", json={"handle": "sample"})
            assert deleted.status_code == 200 and deleted.json() == {"ok": True}
        assert await User.get(reader.id) is None and await LibraryBook.get(own_copy.id) is None
        assert await LibraryBook.get(ids["book_id"]) is not None  # the sample is untouched

    _run(monkeypatch, tmp_path, scenario)


# --- the file name never reaches the model, and a run stops at once when its account is deleted ---


def _upload_named(api, tmp_path, *, title: str):
    """The bytes of the journey's two-chapter PDF with this metadata title, sent under a name that names a person."""
    import fitz
    import test_generate_journey as journey

    plain, titled = tmp_path / "plain.pdf", tmp_path / "titled.pdf"
    journey._make_pdf(plain)
    doc = fitz.open(plain)
    doc.set_metadata({"title": title})
    doc.save(titled)
    doc.close()
    return api.post("/upload", files={"file": ("Jane_Example-diary.pdf", titled.read_bytes(), "application/pdf")})


async def _everything_read() -> str:
    from app.documents import BookSource, BookUnderstanding, Edition, EditionArtifact, EditionPage

    rows = []
    for model in (BookSource, Edition, EditionArtifact, BookUnderstanding, EditionPage):
        rows += await model.get_motor_collection().find().to_list(None)
    return repr(rows)


def _named_book_is_generated_and_let_go(monkeypatch, tmp_path, *, title: str, stored_title: str | None = None):
    """A real parse of the named PDF, a run with the fake worker, then the account is deleted. ``stored_title`` is put
    on the parsed source first, as an earlier parser left it."""
    import test_generate_journey as journey

    async def scenario(api, worker, _):
        from app import deletion
        from app.documents import BookSource, KeptBook, LibraryBook, User
        from app.jobs.runner import execute

        uploaded = await _upload_named(api, tmp_path, title=title)
        book_id = uploaded.json()["book"]["id"]
        await execute(await claim_next())  # the real parser
        source = await BookSource.find_one(BookSource.book_id == book_id)
        if stored_title is not None:  # that parser left the title made from the file name on the book row
            await LibraryBook.get_motor_collection().update_many({}, {"$set": {"title": "Jane Example diary"}})
            await BookSource.get_motor_collection().update_one({"_id": source.id}, {"$set": {"title": stored_title}})
        assert (await api.post(f"/books/{book_id}/editions")).status_code == 200
        await execute(await claim_next())
        await deletion.delete_account(await User.find_one(User.email == "owner@example.test"))
        assert await KeptBook.find(KeptBook.parser == source.parser).count() >= 1
        text = await _everything_read()
        assert "understanding" in text and "Jane" not in text
        if stored_title is not None:
            assert "'title': 'Untitled'" in text  # what the model was given

    journey._run(tmp_path, monkeypatch, scenario)


@needs_mongo
def test_a_pdf_title_of_spaces_does_not_let_the_file_name_into_the_reading_notes(monkeypatch, tmp_path):
    _named_book_is_generated_and_let_go(monkeypatch, tmp_path, title="   ")


@needs_mongo
def test_a_source_parsed_earlier_with_no_title_goes_to_the_model_as_untitled(monkeypatch, tmp_path):
    _named_book_is_generated_and_let_go(monkeypatch, tmp_path, title="", stored_title="")


def _account_deleted_during_a_run(monkeypatch, tmp_path, *, when: str, never_called: str):
    """The account is deleted during a run: ``when`` is a step of the runner that the deletion happens after. The
    heartbeat has not come yet, and no further call may be made."""
    import test_generate_journey as journey

    async def scenario(api, worker, book):
        from app import deletion
        from app.documents import Edition, EditionPage, GenerationJob, User
        from app.jobs import generate
        from app.jobs.runner import execute

        async def leave():
            await deletion.delete_account(await User.find_one(User.email == "owner@example.test"))

        real_store, real_run_goal = generate.store_understanding, generate.run_goal

        async def store_then_leave(*args, **kwargs):
            stored = await real_store(*args, **kwargs)
            await leave()
            return stored

        async def run_goal_then_leave(goal_type, *args, **kwargs):
            answer = await real_run_goal(goal_type, *args, **kwargs)
            if goal_type == "ADAPTATION_PLAN":
                await leave()
            return answer

        if when == "understanding stored":
            monkeypatch.setattr(generate, "store_understanding", store_then_leave)
        else:
            monkeypatch.setattr(generate, "run_goal", run_goal_then_leave)
        assert (await api.post(f"/books/{book['id']}/editions")).status_code == 200
        await execute(await claim_next())
        assert never_called not in [call["goal_type"] for call in worker.calls]
        [edition] = await Edition.find_all().to_list()
        assert edition.status == "cancelled"  # not left at work by the runner's own last write
        assert await EditionPage.find(EditionPage.status == "drawing").count() == 0
        assert await GenerationJob.find_all().count() == 0

    journey._run(tmp_path, monkeypatch, scenario)


@needs_mongo
def test_no_plan_is_asked_for_once_the_account_is_deleted(monkeypatch, tmp_path):
    _account_deleted_during_a_run(monkeypatch, tmp_path, when="understanding stored", never_called="ADAPTATION_PLAN")


@needs_mongo
def test_no_page_is_asked_for_once_the_account_is_deleted(monkeypatch, tmp_path):
    _account_deleted_during_a_run(monkeypatch, tmp_path, when="plan made", never_called="MANGA_PAGE")


@needs_mongo
def test_a_session_made_while_the_account_is_deleted_goes_too(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.documents import Session

        me = await make_user("member")
        real = deletion._record_free_pages
        made = []

        async def sign_in_late(*args):
            await real(*args)
            if not made:  # the person is about to go
                made.append(await sign_in(me))

        monkeypatch.setattr(deletion, "_record_free_pages", sign_in_late)
        assert await deletion.delete_account(me) == {"kept": 0, "deleted": 0, "sessions": 1}
        assert made and await Session.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_deletion_that_stops_before_the_person_goes_can_be_tried_again(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        me = await make_user("member")
        await _full_book(me, read=False)

        async def refuse(*args, **kwargs):
            raise RuntimeError("the database said no")

        async with api_client(app, token=await sign_in(me)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(User.get_motor_collection(), "find_one_and_delete", refuse)
                with pytest.raises(RuntimeError):
                    await api.post("/auth/delete", json={"handle": "sample"})
            assert (await api.get("/auth/me")).json()["user"]["handle"] == "sample"
            assert (await api.post("/auth/delete", json={"handle": "sample"})).status_code == 200
            assert (await api.get("/auth/me")).json()["user"] is None
        assert await User.get(me.id) is None and await LibraryBook.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_after_the_person_is_gone_no_session_signs_in(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session, User
        from app.main import app

        me = await make_user("member")
        await _full_book(me, read=False)

        async def refuse(*args, **kwargs):
            raise RuntimeError("the database said no")

        async with api_client(app, token=await sign_in(me)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(Session.get_motor_collection(), "delete_many", refuse)
                with pytest.raises(RuntimeError):
                    await api.post("/auth/delete", json={"handle": "sample"})
            assert await User.get(me.id) is None and await Session.find_all().count() == 1  # the session stayed
            answer = await api.get("/auth/me")
            assert answer.status_code == 200 and answer.json()["user"] is None
            assert (await api.post("/auth/delete", json={"handle": "sample"})).status_code == 401

    _run(monkeypatch, tmp_path, scenario)


class _Stopped(Exception):
    pass


def _stop_before_write(patched, number: int) -> list:
    """The ``number``-th write of a deletion, to the database or to the PDF folder, raises instead."""
    from app import documents
    from app.settings import get_settings

    writes: list = []

    def stopping(real, what):
        def call(*args, **kwargs):
            writes.append(what)
            if len(writes) == number:
                raise _Stopped(what)
            return real(*args, **kwargs)

        return call

    for name in ("LibraryBook", "KeptBook", "Edition", "EditionPage", "EditionArtifact", "BookUnderstanding", "BookSource",
                 "GenerationJob", "Session", "User", "FreePagesRecord"):
        rows = getattr(documents, name).get_motor_collection()
        for method in ("delete_one", "delete_many", "update_one", "update_many", "find_one_and_delete", "find_one_and_update"):
            patched.setattr(rows, method, stopping(getattr(rows, method), f"{name}.{method}"))
    pdfs, path_type = get_settings().pdf_dir, type(get_settings().pdf_dir)
    for method in ("rename", "unlink"):
        real = getattr(path_type, method)

        def of_the_folder(path, *args, _real=real, _method=method, **kwargs):
            if path.parent == pdfs:
                return stopping(_real, f"file.{_method}")(path, *args, **kwargs)
            return _real(path, *args, **kwargs)

        patched.setattr(path_type, method, of_the_folder)
    return writes


@needs_mongo
def test_a_deletion_stopped_before_any_write_leaves_the_book_or_no_file(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_account
        from app.documents import LibraryBook, User
        from app.settings import get_settings

        pdfs, stopped_at = get_settings().pdf_dir, []
        for number in range(1, 100):
            me = await make_user("member", handle=f"reader{number}", email=f"reader{number}@example.test",
                                 google_sub=f"sub-{number}", free_pages_used=1)
            book, *_ = await _full_book(me, read=False)
            with monkeypatch.context() as patched:
                writes = _stop_before_write(patched, number)
                try:
                    await delete_account(me)
                except _Stopped:
                    stopped_at.append(writes[-1])
                else:
                    break
            files = [path.name for path in pdfs.iterdir()]
            assert await LibraryBook.get(book.id) is not None or not files, (stopped_at[-1], files)
            if await User.get(me.id) is not None:  # they press Delete again
                await delete_account(me)
                assert list(pdfs.iterdir()) == [], stopped_at[-1]
                assert await LibraryBook.get(book.id) is None
        assert {"file.rename", "file.unlink", "LibraryBook.delete_one", "User.find_one_and_delete"} <= set(stopped_at)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("read", [False, True])  # deleted, or kept with no owner
def test_a_removal_stopped_before_any_write_leaves_a_private_book(monkeypatch, tmp_path, read):
    """Private from its first write on. And that the site owner had hidden the book is never lost."""

    async def scenario():
        from app.deletion import let_go
        from app.documents import LibraryBook, User, utcnow

        stopped_at, me = [], await make_user("member")
        for number in range(1, 100):
            book, *_ = await _full_book(me, pdf_hash=f"{number:064x}", read=read)
            await LibraryBook.get_motor_collection().update_one(
                {"_id": book.id}, {"$set": {"visibility": "public", "hidden_at": utcnow()}}
            )
            with monkeypatch.context() as patched:
                writes = _stop_before_write(patched, number)
                try:
                    await let_go(book)
                except _Stopped:
                    stopped_at.append(writes[-1])
                else:
                    break
            row = await LibraryBook.get(book.id)
            if row is None:
                assert book.pdf_hash in (await User.get(me.id)).hidden_pdfs, writes
            else:
                assert row.visibility == ("public" if number == 1 else "private") and row.hidden_at is not None, writes
        assert stopped_at[0] == "LibraryBook.update_one" and "LibraryBook.delete_one" in stopped_at

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("order", ["the first, then the second", "the second, then the first", "both at once"])
def test_two_people_with_one_pdf_delete_their_books(monkeypatch, tmp_path, order):
    async def scenario():
        from app.deletion import delete_book
        from app.settings import get_settings

        pdfs = get_settings().pdf_dir
        first = await make_user("member")
        second = await make_user("member", email="other@example.test", handle="other")
        for round_ in range(10 if order == "both at once" else 1):
            shared = f"{round_:064x}"
            one, *_ = await _full_book(first, pdf_hash=shared, read=False)
            two, *_ = await _full_book(second, pdf_hash=shared, read=False)
            other, *_ = await _full_book(first, pdf_hash=f"{round_ + 100:064x}", read=False)  # nobody deletes it
            if order == "both at once":
                await asyncio.gather(delete_book(one), delete_book(two))
            else:
                books = [one, two] if order.startswith("the first") else [two, one]
                await delete_book(books[0])
                assert (pdfs / f"{shared}.pdf").is_file()  # the other one's
                await delete_book(books[1])
            assert not list(pdfs.glob(f"{shared}*")), round_
            assert (pdfs / f"{other.pdf_hash}.pdf").is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_file_set_aside_by_a_stopped_deletion_goes_back_when_somebody_else_holds_it(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_book
        from app.settings import get_settings

        pdfs, shared = get_settings().pdf_dir, "e" * 64
        leaving = await make_user("member")
        staying = await make_user("member", email="other@example.test", handle="other")
        mine, *_ = await _full_book(leaving, pdf_hash=shared, read=False)
        theirs, *_ = await _full_book(staying, pdf_hash=shared, read=False)
        (pdfs / f"{shared}.pdf").rename(pdfs / f"{shared}.pdf.{'0' * 32}.gone")
        await delete_book(mine)
        assert [path.name for path in pdfs.iterdir()] == [f"{shared}.pdf"]
        (pdfs / f"{shared}.pdf.{'1' * 32}.gone").write_bytes(b"left over")  # a second copy, beside the file
        await delete_book(theirs)
        assert list(pdfs.iterdir()) == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("in_place, aside, left", [("cut", "whole", "whole"), ("whole", "cut", "whole"), ("cut", "cut too", "cut"), (None, "cut", "cut")])
def test_a_whole_file_set_aside_takes_the_place_of_a_cut_one(monkeypatch, tmp_path, in_place, aside, left):
    """It can be the only good copy. A removal that looks at the file for another person must not take it."""

    async def scenario():
        from app.deletion import delete_book
        from app.settings import get_settings

        whole = b"%PDF the only good copy"
        files = {"whole": whole, "cut": whole[:9], "cut too": whole[:7]}
        shared = hashlib.sha256(whole).hexdigest()
        mine, *_ = await _full_book(await make_user("member"), pdf_hash=shared, read=False)
        await _full_book(await make_user("member", email="other@example.test", handle="other"), pdf_hash=shared, read=False)
        path = get_settings().pdf_dir / f"{shared}.pdf"
        path.unlink()
        if in_place is not None:
            path.write_bytes(files[in_place])
        path.with_name(f"{path.name}.{'0' * 32}.gone").write_bytes(files[aside])
        await delete_book(mine)
        assert [(file.name, file.read_bytes()) for file in path.parent.iterdir()] == [(path.name, files[left])]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_runner_takes_nothing_away_when_it_starts(monkeypatch, tmp_path):
    """Nothing is deleted without a person asking: not the books of somebody a half-restored database does not have,
    and not a file that no row here names (one storage folder, two databases)."""

    async def scenario():
        from app.deletion import delete_book
        from app.documents import LibraryBook
        from app.jobs import runner
        from app.settings import get_settings

        async def database_is_open():
            return None

        folder = get_settings().pdf_dir
        folder.mkdir(parents=True, exist_ok=True)
        theirs = [folder / f"{'a' * 64}.pdf", folder / f"{'a' * 64}.pdf.{'0' * 32}.gone"]
        for file in theirs:
            file.write_bytes(b"%PDF-1.7 x")
        stays = await make_user("member")
        missing = await make_user("member", handle="missing", email="writer@example.test")
        of_missing = await _insert_book(missing, with_pdf=True)
        unrelated = await _insert_book(stays, with_pdf=True)
        await missing.delete()

        monkeypatch.setattr(runner, "init_db", database_is_open)
        monkeypatch.setattr(runner.get_settings(), "job_poll_seconds", 0.01)
        running = asyncio.create_task(runner.run_forever())
        await asyncio.sleep(0.2)
        running.cancel()
        assert await LibraryBook.get(of_missing.id) is not None
        await delete_book(unrelated)
        assert sorted(folder.iterdir()) == sorted([*theirs, folder / f"{of_missing.pdf_hash}.pdf"])

    _run(monkeypatch, tmp_path, scenario)
