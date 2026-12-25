"""Books, uploads and the PDF pages answer by who asks (v0.4 step 2, task 10).

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timedelta, timezone

import fitz
import pytest

from helpers import api_client, claim_next, make_user, owner_client, run_scenario, sign_in, untitled_pdf
from test_preflight import needs_mongo

OWNER = "owner@example.test"
DRAWN = datetime(2026, 12, 1, tzinfo=timezone.utc)


def _pdf(text: str = "one") -> bytes:
    """A real one-page PDF; the text makes its hash different from another test file's."""
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), text)
    data = doc.tobytes()
    doc.close()
    return data


def _file(data: bytes, name: str = "book.pdf") -> dict:
    return {"file": (name, data, "application/pdf")}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_ownership", OWNER_EMAIL=OWNER)


def _pdf_dir(tmp_path):
    return tmp_path / "storage" / "pdfs"


async def _member(**fields):
    return await make_user("member", **fields)


async def _insert_book(owner, visibility="public", *, title="A book", pdf_hash=None, with_pdf=False, feed_at=DRAWN, **fields):
    """A parsed book straight in the database. `with_pdf` also stores a real PDF where the app reads it, each one with
    the hash in its name unless `pdf_hash` says another. `feed_at`: since when it has a first page; None: it never had one, so
    others do not see it."""
    from app.documents import LibraryBook
    from app.settings import get_settings

    pdf = _pdf(title) + b"\n%" + uuid.uuid4().hex.encode()  # a comment at its end: no two are the same
    pdf_hash = pdf_hash or hashlib.sha256(pdf).hexdigest()
    path = get_settings().pdf_dir / f"{pdf_hash}.pdf"
    if with_pdf:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pdf)
    book = LibraryBook(
        title=title,
        pdf_hash=pdf_hash,
        pdf_path=str(path),
        status="parsed",
        page_count=1,
        word_count=10,
        section_count=1,
        owner_id=str(owner.id) if owner is not None else None,
        visibility=visibility,
        feed_at=feed_at,
        **fields,
    )
    await book.insert()
    return book


@needs_mongo
def test_a_guest_cannot_upload(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, LibraryBook
        from app.main import app

        async with api_client(app) as api:
            refused = await api.post("/upload", files=_file(_pdf()))
        assert refused.status_code == 401 and refused.json() == {"detail": "Sign in first."}
        assert await LibraryBook.find_all().count() == 0 and await GenerationJob.find_all().count() == 0
        assert not _pdf_dir(tmp_path).exists() or not any(_pdf_dir(tmp_path).iterdir())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_member_cannot_upload_yet(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        member = await _member()
        async with api_client(app, token=await sign_in(member)) as api:
            refused = await api.post("/upload", files=_file(_pdf()))
        assert refused.status_code == 403 and refused.json() == {"detail": "Making manga is only open to the site owner right now."}
        assert await LibraryBook.find_all().count() == 0
        assert not _pdf_dir(tmp_path).exists() or not any(_pdf_dir(tmp_path).iterdir())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_owner_uploads_and_owns_the_book(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, LibraryBook, User
        from app.main import app

        async with await owner_client(app) as api:
            response = await api.post("/upload", files=_file(_pdf()))
        assert response.status_code == 200
        body = response.json()
        assert body["cached"] is False
        me = await User.find_one(User.email == OWNER)
        row = await LibraryBook.get(body["book"]["id"])
        assert row.owner_id == str(me.id) and row.visibility == "public"
        assert (body["book"]["owner_handle"], body["book"]["mine"], body["book"]["can_edit"], body["book"]["visibility"]) == (
            "sample_owner", True, True, "public",
        )
        job = await GenerationJob.get(body["job_id"])
        assert job.kind == "parse" and job.started_by == str(me.id) and job.book_id == str(row.id)
        assert (_pdf_dir(tmp_path) / f"{row.pdf_hash}.pdf").is_file()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_new_book_takes_the_persons_default_visibility(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        person = await make_user("owner", default_visibility="private")
        async with api_client(app, token=await sign_in(person)) as api:
            body = (await api.post("/upload", files=_file(_pdf()))).json()
        assert body["book"]["visibility"] == "private"
        assert (await LibraryBook.get(body["book"]["id"])).visibility == "private"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_same_pdf_twice_by_one_person_is_one_book(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, LibraryBook
        from app.main import app

        data = _pdf()
        async with await owner_client(app) as api:
            first = (await api.post("/upload", files=_file(data))).json()
            again = (await api.post("/upload", files=_file(data, "renamed.pdf"))).json()
        assert first["cached"] is False and again["cached"] is True
        assert again["book"]["id"] == first["book"]["id"] and again["job_id"] == first["job_id"]
        assert await LibraryBook.find_all().count() == 1 and await GenerationJob.find_all().count() == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_same_pdf_by_two_people_is_two_books(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app
        from app.settings import get_settings

        data = _pdf()
        first = await make_user("owner")
        first_token = await sign_in(first)
        async with api_client(app, token=first_token) as api:
            mine = (await api.post("/upload", files=_file(data))).json()

        # the owner address moves to a second person: the first becomes a member, the second can make manga
        monkeypatch.setenv("OWNER_EMAIL", "second@example.test")
        get_settings.cache_clear()
        second = await make_user("owner", email="second@example.test", handle="second")
        async with api_client(app, token=await sign_in(second)) as api:
            theirs = (await api.post("/upload", files=_file(data))).json()
            second_shelf = (await api.get("/books")).json()
        assert theirs["cached"] is False and theirs["book"]["id"] != mine["book"]["id"]
        assert await LibraryBook.find_all().count() == 2
        assert (await LibraryBook.get(theirs["book"]["id"])).owner_id == str(second.id)
        assert [b["id"] for b in second_shelf] == [theirs["book"]["id"]]

        async with api_client(app, token=first_token) as api:  # now a member
            first_shelf = (await api.get("/books")).json()
            first_mine = (await api.get("/books", params={"scope": "mine"})).json()
        assert [b["id"] for b in first_shelf] == [mine["book"]["id"]] == [b["id"] for b in first_mine]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_shared_pdf_is_written_once_through_a_temporary_file(monkeypatch, tmp_path):
    async def scenario():
        import os

        from app import uploads
        from app.main import app
        from app.settings import get_settings

        moves = []
        real_replace = os.replace
        monkeypatch.setattr(uploads.os, "replace", lambda src, dst: (moves.append((str(src), str(dst))), real_replace(src, dst))[1])
        data = _pdf()
        first = await make_user("owner")
        async with api_client(app, token=await sign_in(first)) as api:
            mine = (await api.post("/upload", files=_file(data))).json()
        files = [p for p in _pdf_dir(tmp_path).iterdir()]
        assert len(files) == 1 and files[0].suffix == ".pdf" and files[0].read_bytes() == data  # no .part is left behind
        assert [(os.path.dirname(src), dst) for src, dst in moves] == [(str(_pdf_dir(tmp_path)), str(files[0]))]
        assert moves[0][0] != moves[0][1]

        os.utime(files[0], ns=(1_000_000_000, 1_000_000_000))  # a mark: a rewrite would change the time
        monkeypatch.setenv("OWNER_EMAIL", "second@example.test")
        get_settings.cache_clear()
        second = await make_user("owner", email="second@example.test", handle="second")
        async with api_client(app, token=await sign_in(second)) as api:
            theirs = (await api.post("/upload", files=_file(data))).json()
        assert theirs["cached"] is False and theirs["book"]["id"] != mine["book"]["id"]
        assert len(moves) == 1  # the second person's upload found the file and wrote nothing
        assert files[0].stat().st_mtime_ns == 1_000_000_000 and [p for p in _pdf_dir(tmp_path).iterdir()] == files

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_guest_sees_only_public_books(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        await _insert_book(owner, "public", title="shown")
        await _insert_book(owner, "private", title="hidden private")
        await _insert_book(None, "public", title="hidden no owner")
        async with api_client(app) as api:
            shelf = (await api.get("/books")).json()
        assert [b["title"] for b in shelf] == ["shown"]
        assert shelf[0]["owner_handle"] == "sample_owner" and shelf[0]["mine"] is False and shelf[0]["can_edit"] is False

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_member_sees_their_own_shelf_not_the_owners(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        member = await _member()
        await _insert_book(owner, "public", title="owner public")
        await _insert_book(None, "public", title="owner no owner")
        await _insert_book(member, "public", title="my public")
        await _insert_book(member, "private", title="my private")
        async with api_client(app, token=await sign_in(member)) as api:
            shelf = (await api.get("/books")).json()
        assert sorted(b["title"] for b in shelf) == ["my private", "my public"]
        assert all(b["mine"] and b["can_edit"] and b["owner_handle"] == "sample" for b in shelf)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_scope_public(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        member = await _member()
        await _insert_book(owner, "public", title="owner public")
        await _insert_book(owner, "private", title="owner private")
        await _insert_book(None, "public", title="no owner")
        await _insert_book(member, "public", title="my public")
        await _insert_book(member, "private", title="my private")
        for token in (None, await sign_in(member), await sign_in(owner)):
            async with api_client(app, token=token) as api:
                shelf = (await api.get("/books", params={"scope": "public"})).json()
            assert sorted(b["title"] for b in shelf) == ["my public", "owner public"], token
        async with api_client(app, token=await sign_in(owner)) as api:
            mine = (await api.get("/books", params={"scope": "mine"})).json()
            assert sorted(b["title"] for b in mine) == ["no owner", "owner private", "owner public"]
            assert (await api.get("/books", params={"scope": "everything"})).status_code == 422

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_private_book_is_404_for_others(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(owner, "private", title="secret", with_pdf=True)
        urls = [f"/books/{book.id}", f"/books/{book.id}/preflight", f"/books/{book.id}/pdf/info", f"/books/{book.id}/pdf/page/1"]
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                for url in urls:
                    response = await api.get(url)
                    assert response.status_code == 404, (token is None, url)
        async with api_client(app, token=await sign_in(owner)) as api:
            for url in urls:
                assert (await api.get(url)).status_code == 200, url

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_pdf_pages_are_for_the_maker_only(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        member = await _member()
        other_member = await _member(email="third@example.test", handle="third")
        theirs = await _insert_book(owner, "public", title="public of the owner", with_pdf=True)
        mine = await _insert_book(member, "public", title="public of the member", with_pdf=True)
        for token in (None, await sign_in(other_member)):  # the book itself is readable, its pages are not
            async with api_client(app, token=token) as api:
                assert (await api.get(f"/books/{theirs.id}")).status_code == 200
                assert (await api.get(f"/books/{theirs.id}/pdf/info")).status_code == 404
                assert (await api.get(f"/books/{theirs.id}/pdf/page/1")).status_code == 404
        async with api_client(app, token=await sign_in(member)) as api:  # a member sees the pages of their own book
            assert (await api.get(f"/books/{mine.id}/pdf/info")).json()["total_pages"] == 1
            assert (await api.get(f"/books/{mine.id}/pdf/page/1")).status_code == 200
            assert (await api.get(f"/books/{theirs.id}/pdf/page/1")).status_code == 404
        async with api_client(app, token=await sign_in(owner)) as api:  # the site owner sees every book's pages
            assert (await api.get(f"/books/{theirs.id}/pdf/page/1")).status_code == 200
            assert (await api.get(f"/books/{mine.id}/pdf/page/1")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_pdf_image_is_never_publicly_cached(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        owner = await make_user("owner")
        book = await _insert_book(owner, "public", with_pdf=True)
        async with api_client(app, token=await sign_in(owner)) as api:
            for _ in range(2):  # the first answer draws the page, the second reads it back from the cache
                response = await api.get(f"/books/{book.id}/pdf/page/1")
                assert response.status_code == 200 and response.headers["content-type"] == "image/png"
                assert response.headers["cache-control"] == "private, no-cache"
                assert "Cookie" in [part.strip() for part in response.headers["vary"].split(",")]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_the_person_who_has_a_book_makes_it_public(monkeypatch, tmp_path):
    """The site owner may make a member's book private, and cannot make one public."""

    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        owner, member = await make_user("owner"), await _member()
        theirs = await _insert_book(member, "public", title="theirs")
        own = await _insert_book(owner, "private", title="own")
        ownerless = await _insert_book(None, "private", title="from before accounts")
        refused = (403, {"detail": "Only the person who made this book can make it public."})

        async def switch(api, book, to):
            answer = await api.post(f"/books/{book.id}/visibility", json={"visibility": to})
            stored = (await LibraryBook.get(book.id)).visibility
            return (answer.status_code, answer.json() if answer.status_code != 200 else answer.json()["visibility"]), stored

        async with api_client(app, token=await sign_in(owner)) as site, api_client(app, token=await sign_in(member)) as api:
            assert await switch(site, theirs, "public") == (refused, "public")  # nor when it is public already
            assert await switch(site, theirs, "private") == ((200, "private"), "private")
            assert await switch(site, theirs, "public") == (refused, "private")
            assert await switch(api, theirs, "public") == ((200, "public"), "public")
            assert await switch(site, own, "public") == ((200, "public"), "public")
            # a book with no owner is private to the site owner whatever is stored
            assert await switch(site, ownerless, "public") == ((200, "private"), "public")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_keep_private_switch(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(owner, "public", title="switch me")
        url = f"/books/{book.id}/visibility"
        async with api_client(app) as guest, api_client(app, token=await sign_in(member)) as other, api_client(
            app, token=await sign_in(owner)
        ) as mine:
            assert (await guest.post(url, json={"visibility": "private"})).status_code == 401
            refused = await other.post(url, json={"visibility": "private"})
            assert refused.status_code == 403 and refused.json() == {"detail": "This manga belongs to someone else."}
            assert (await LibraryBook.get(book.id)).visibility == "public"
            assert (await mine.post(url, json={"visibility": "sideways"})).status_code == 422
            assert (await LibraryBook.get(book.id)).visibility == "public"

            switched = await mine.post(url, json={"visibility": "private"})
            assert switched.status_code == 200
            view = switched.json()
            assert (view["id"], view["visibility"], view["mine"], view["owner_handle"]) == (str(book.id), "private", True, "sample_owner")
            assert (await LibraryBook.get(book.id)).visibility == "private"
            assert (await guest.get(f"/books/{book.id}")).status_code == 404
            assert (await other.get(f"/books/{book.id}")).status_code == 404
            assert (await other.post(url, json={"visibility": "public"})).status_code == 404  # unreadable first: no hint it exists
            assert (await guest.post(url, json={"visibility": "public"})).status_code == 404

            assert (await mine.post(url, json={"visibility": "public"})).json()["visibility"] == "public"
            assert (await guest.get(f"/books/{book.id}")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_public_sample_of_the_site_shows_its_source_to_everyone_while_its_owner_exists(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.samples import sample_hashes

        owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(owner, "public", title="sample", pdf_hash=sorted(sample_hashes())[0], with_pdf=True)
        urls = [f"/books/{book.id}/pdf/info", f"/books/{book.id}/pdf/page/1"]
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                for url in urls:
                    assert (await api.get(url)).status_code == 200, (token is None, url)
        await owner.delete()  # nobody holds the book now: it is not "the sample of the site" any more
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                for url in urls:
                    assert (await api.get(url)).status_code == 404, (token is None, url)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_pdf_failure_text_is_for_the_book_editors_only(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public", title="scan")
        await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"status": "failed", "error": "No text found in /some/path.pdf"}})
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                one = (await api.get(f"/books/{book.id}")).json()
                shelf = (await api.get("/books", params={"scope": "public"})).json()
                assert one["error"] is None and one["status"] == "failed" and one["can_edit"] is False
                assert [b["error"] for b in shelf] == [None]
        async with api_client(app, token=await sign_in(site_owner)) as api:
            assert (await api.get(f"/books/{book.id}")).json()["error"] == "No text found in /some/path.pdf"

    _run(monkeypatch, tmp_path, scenario)


# --- editions, pages, jobs and every paid start (task 11) ---


async def _insert_edition(book, status="complete", **fields):
    """An edition of two accepted pages with one generate job, straight in the database."""
    from app.documents import Edition, EditionPage, GenerationJob

    edition = Edition(book_id=str(book.id), status=status, page_total=2, pages_accepted=2, **fields)
    await edition.insert()
    job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id), status="succeeded", stage="done")
    await job.insert()
    edition.job_id = str(job.id)
    await edition.save()
    for number in (1, 2):
        await EditionPage(edition_id=str(edition.id), page_number=number, section_id="s1", status="accepted", svg="<svg/>").insert()
    return edition


async def _set_status(edition, status):
    from app.documents import Edition

    await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": status}})


async def _newest_job():
    from app.documents import GenerationJob

    return await GenerationJob.find_all().sort("-_id").first_or_none()  # the id grows with time; created_at can tie


@needs_mongo
def test_a_member_cannot_start_any_run(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, EditionPage, GenerationJob
        from app.main import app

        member = await _member()
        book = await _insert_book(member, "public")  # their own book: the check is on making, not on owning
        edition = await _insert_edition(book)
        starters = [
            f"/books/{book.id}/editions",
            f"/editions/{edition.id}/resume",
            f"/editions/{edition.id}/approve-plan",
            f"/editions/{edition.id}/pages/1/redraw",
        ]
        jobs, editions = await GenerationJob.find_all().count(), await Edition.find_all().count()
        async with api_client(app, token=await sign_in(member)) as api:
            for url in starters:
                refused = await api.post(url)
                assert refused.status_code == 403 and refused.json() == {"detail": "Making manga is only open to the site owner right now."}, url
            # the member may still stop their own run
            assert (await api.post(f"/editions/{edition.id}/cancel")).status_code == 200
        assert await GenerationJob.find_all().count() == jobs and await Edition.find_all().count() == editions
        page = await EditionPage.find_one(EditionPage.edition_id == str(edition.id), EditionPage.page_number == 1)
        assert page.status == "accepted"  # the refused redraw did not reset the page

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("making", ["owner", "open"])
@needs_mongo
def test_runs_record_lane_and_starter(monkeypatch, tmp_path, making):
    async def scenario():
        from app.documents import Edition, EditionPage
        from app.main import app

        site_owner = await make_user("owner")
        me = str(site_owner.id)
        book = await _insert_book(site_owner, "public")
        async with api_client(app, token=await sign_in(site_owner)) as api:
            made = (await api.post(f"/books/{book.id}/editions")).json()
            edition = await Edition.get(made["edition"]["id"])
            assert (edition.lane, edition.started_by) == ("owner", me)
            first = await _newest_job()
            assert str(first.id) == made["job"]["id"] and (first.lane, first.started_by) == ("owner", me)

            await EditionPage(edition_id=str(edition.id), page_number=1, section_id="s1", status="accepted").insert()  # to redraw
            seen = {str(first.id)}
            for step, url, status in (
                ("resume", f"/editions/{edition.id}/resume", "failed"),
                ("approve", f"/editions/{edition.id}/approve-plan", "awaiting_plan_review"),
                ("redraw", f"/editions/{edition.id}/pages/1/redraw", "complete"),
            ):
                await _set_status(edition, status)
                response = await api.post(url)
                assert response.status_code == 200, (step, response.text)
                job = await _newest_job()
                assert str(job.id) not in seen and job.status == "queued", step  # a new job, waiting for the runner
                assert (job.lane, job.started_by) == ("owner", me), step
                assert response.json()["job"]["id"] == str(job.id)
                seen.add(str(job.id))
            assert (await Edition.get(edition.id)).started_by == me  # the edition keeps the person who made it

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_ownership", OWNER_EMAIL=OWNER, MAKING=making)


@needs_mongo
def test_the_owner_uploading_a_pdf_a_book_with_no_owner_holds_gets_that_book(monkeypatch, tmp_path):
    async def scenario():
        import hashlib

        from app.documents import GenerationJob, LibraryBook
        from app.main import app

        data = _pdf("held before accounts")
        # the old unique index on the PDF hash, as it is until the migration drops it
        await LibraryBook.get_motor_collection().create_index([("pdf_hash", 1)], unique=True, name="pdf_hash_1")
        old = await _insert_book(None, "public", pdf_hash=hashlib.sha256(data).hexdigest())
        async with await owner_client(app) as api:
            response = await api.post("/upload", files=_file(data))
        assert response.status_code == 200
        body = response.json()
        assert body["cached"] is True and body["book"]["id"] == str(old.id)
        assert await LibraryBook.find_all().count() == 1 and await GenerationJob.find_all().count() == 0
        # its file was not there, and the upload brings it back
        assert [(file.name, file.read_bytes()) for file in _pdf_dir(tmp_path).iterdir()] == [(f"{old.pdf_hash}.pdf", data)]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_redraw_goes_through_the_same_check_as_resume(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import EditionPage, GenerationJob
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public")
        private = await _insert_book(site_owner, "private", title="hidden")
        edition = await _insert_edition(book)
        hidden = await _insert_edition(private)
        jobs = await GenerationJob.find_all().count()
        answers = {}
        for who, token in (("guest", None), ("member", await sign_in(member))):
            async with api_client(app, token=token) as api:
                for name, edition_id in (("public", edition.id), ("private", hidden.id)):
                    resume = await api.post(f"/editions/{edition_id}/resume")
                    redraw = await api.post(f"/editions/{edition_id}/pages/1/redraw")
                    answers[who, name] = (resume.status_code, resume.json(), redraw.status_code, redraw.json())
                    assert resume.status_code == redraw.status_code and resume.json() == redraw.json(), (who, name)
        assert [answers[k][0] for k in answers] == [401, 404, 403, 404]
        assert await GenerationJob.find_all().count() == jobs
        for edition_id in (edition.id, hidden.id):  # a refused redraw leaves the page as it was
            page = await EditionPage.find_one(EditionPage.edition_id == str(edition_id), EditionPage.page_number == 1)
            assert (page.status, page.attempts) == ("accepted", 0)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_draw_estimate_is_money_and_a_reader_does_not_see_it(monkeypatch, tmp_path):
    async def scenario():
        from app.preflight import draw_cost_range
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public")
        edition = await _insert_edition(book, status="awaiting_plan_review")
        url = f"/editions/{edition.id}"
        async with api_client(app, token=await sign_in(site_owner)) as api:
            body = (await api.get(url)).json()
            assert body["draw_estimate_usd"] == draw_cost_range(2) == {"low": 0.04, "high": 0.07}
            assert body["own_draw_estimate_usd"] == {"low": 0.02, "high": 0.04}  # with a key of their own: half of it
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                body = (await api.get(url)).json()
                assert body["status"] == "awaiting_plan_review" and body["reduced"] is True
                listed = (await api.get(f"/books/{book.id}/editions")).json()[0]
                assert [view[f"{kind}draw_estimate_usd"] for view in (body, listed) for kind in ("", "own_")] == [None] * 4

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_reader_gets_the_reduced_views(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, JobEvent, Totals
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public")
        edition = await _insert_edition(
            book,
            totals=Totals(calls=3, cost_usd=0.42, input_tokens=900),
            policy={"harness": "a-harness", "review_plan": False},
            error="the drawing broke",
            provider_stop={"code": "limit", "message": "no more"},
            timings={"first_page_at": "2026-01-01T00:00:00+00:00"},
        )
        job = await GenerationJob.get(edition.job_id)
        job.events = [JobEvent(stage="drawing", message="page one")]
        job.error = "a job error"
        job.message = "Page 2 attempt 1 failed: the plan's token limit is used up"  # the runner writes each event's text here too
        await job.save()

        urls = [f"/editions/{edition.id}", f"/books/{book.id}/editions", f"/jobs/{job.id}"]

        def views(url, body):
            if url.startswith("/jobs/"):
                return body, body
            edition_view = body if isinstance(body, dict) else body[0]
            return edition_view, edition_view.get("job")

        for who, token in (("guest", None), ("member", await sign_in(member))):
            async with api_client(app, token=token) as api:
                for url in urls:
                    shown, job_shown = views(url, (await api.get(url)).json())
                    for view in (shown, job_shown):
                        if view is not None:
                            assert view["reduced"] is True, (who, url)
                    if not url.startswith("/jobs/"):
                        assert shown["policy"] == {} and shown["totals"]["cost_usd"] == 0 and shown["totals"]["calls"] == 0, (who, url)
                        assert shown["provider_stop"] is None and shown["error"] is None and shown["timings"] is None, (who, url)
                        assert shown["status"] == "complete" and shown["page_total"] == 2 and shown["pages_accepted"] == 2  # the shape stays
                    if job_shown is not None:
                        assert job_shown["events"] == [] and job_shown["error"] is None, (who, url)
                        assert job_shown["message"] == "", (who, url)  # a string, as the shape says, with the failure text taken out
                        assert job_shown["status"] == "succeeded" and job_shown["stage"] == "done", (who, url)  # the progress stays

        async with api_client(app, token=await sign_in(site_owner)) as api:
            for url in urls:
                shown, job_shown = views(url, (await api.get(url)).json())
                for view in (shown, job_shown):
                    if view is not None:
                        assert view["reduced"] is False, url
                if not url.startswith("/jobs/"):
                    assert shown["policy"]["harness"] == "a-harness" and shown["totals"]["cost_usd"] == 0.42, url
                    assert shown["error"] == "the drawing broke" and shown["provider_stop"]["code"] == "limit", url
                    assert set(shown["timings"]) == {"first_page_at"}, url
                if job_shown is not None:
                    assert [e["message"] for e in job_shown["events"]] == ["page one"] and job_shown["error"] == "a job error", url
                    assert job_shown["message"].startswith("Page 2 attempt 1 failed"), url

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_shelf_list_hides_what_the_reduced_views_hide(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Totals
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public", error="the pdf broke")
        edition = await _insert_edition(
            book,
            status="failed",
            totals=Totals(calls=3, cost_usd=0.42, input_tokens=900),
            policy={"harness": "a-harness"},
            error="the drawing broke",
            provider_stop={"code": "PROVIDER_AUTH", "message": "the key was refused"},
            timings={"first_page_at": "2026-01-01T00:00:00+00:00"},
        )

        async def shelf(token, scope):
            async with api_client(app, token=token) as api:
                answer = await api.get("/books", params={"scope": scope})
            assert answer.status_code == 200
            (shown,) = [b for b in answer.json() if b["id"] == str(book.id)]
            return shown

        # A guest has no shelf of their own, so a guest asking for "mine" gets the public list (access.books_for). A
        # member's "mine" holds only the member's own books: the site owner's public book is not in it.
        for who, token, scopes in (("guest", None, ("public", "mine")), ("member", await sign_in(member), ("public",))):
            for scope in scopes:
                shown = await shelf(token, scope)
                latest = shown["latest_edition"]
                assert latest["provider_stop"] is None, (who, scope)
                assert shown["error"] is None, (who, scope)
                assert latest["status"] == "failed" and latest["page_total"] == 2 and latest["pages_accepted"] == 2, (who, scope)  # the shape stays
                # nothing of the reduced edition view's money, policy, error text or timings is on the shelf
                assert set(latest) == {"id", "status", "page_total", "pages_accepted", "pages_failed", "provider_stop", "go_on", "go_on_lanes"}, (who, scope)
                assert latest["go_on"] is None and latest["go_on_lanes"] is None, (who, scope)
                assert not {"totals", "policy", "timings", "events", "draw_estimate_usd"} & set(shown), (who, scope)
                assert "0.42" not in str(shown) and "the key was refused" not in str(shown) and "the drawing broke" not in str(shown), (who, scope)

        async with api_client(app, token=await sign_in(member)) as api:
            assert (await api.get("/books", params={"scope": "mine"})).json() == []
        async with api_client(app) as api:  # the guest's "mine" is the same list as "public"
            assert (await api.get("/books", params={"scope": "mine"})).json() == (await api.get("/books", params={"scope": "public"})).json()

        token = await sign_in(site_owner)
        for scope in ("public", "mine"):
            shown = await shelf(token, scope)
            assert shown["latest_edition"]["provider_stop"] == {"code": "PROVIDER_AUTH"}, scope  # the maker still sees why
            assert shown["error"] == "the pdf broke", scope

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_receipts_do_not_call_the_worker_for_a_stranger(monkeypatch, tmp_path):
    from app import worker_client

    calls = []

    async def fake_egress():
        calls.append(1)
        return {"requests": 0}

    monkeypatch.setattr(worker_client, "egress", fake_egress)

    async def scenario():
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public")
        private = await _insert_book(site_owner, "private", title="hidden")
        edition, hidden = await _insert_edition(book), await _insert_edition(private)
        for token in (None, await sign_in(member)):
            async with api_client(app, token=token) as api:
                for edition_id in (edition.id, hidden.id):
                    assert (await api.get(f"/editions/{edition_id}/receipts")).status_code == 404
        assert calls == []
        async with api_client(app, token=await sign_in(site_owner)) as api:
            answer = await api.get(f"/editions/{edition.id}/receipts")
        assert answer.status_code == 200 and answer.json()["worker_egress"] == {"requests": 0}
        assert calls == [1]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_book_with_no_owner_belongs_to_the_site_owner_alone(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(None, "public", with_pdf=True)  # from before accounts: private whatever it says
        edition = await _insert_edition(book)
        reads = [
            f"/books/{book.id}",
            f"/books/{book.id}/preflight",
            f"/books/{book.id}/pdf/info",
            f"/books/{book.id}/pdf/page/1",
            f"/books/{book.id}/parts",
            f"/books/{book.id}/editions",
            f"/editions/{edition.id}",
            f"/editions/{edition.id}/pages/1",
            f"/jobs/{edition.job_id}",
            f"/editions/{edition.id}/receipts",
        ]
        writes = [
            (f"/books/{book.id}/visibility", {"visibility": "private"}),
            (f"/books/{book.id}/editions", None),
            (f"/editions/{edition.id}/resume", None),
            (f"/editions/{edition.id}/cancel", None),
        ]
        for who, token in (("guest", None), ("member", await sign_in(member))):
            async with api_client(app, token=token) as api:
                for url in reads:
                    assert (await api.get(url)).status_code == 404, (who, url)
                for url, body in writes:
                    assert (await api.post(url, json=body)).status_code == 404, (who, url)
        async with api_client(app, token=await sign_in(site_owner)) as api:
            for url in reads:
                assert (await api.get(url)).status_code == 200, url

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_visibility_body_refuses_unknown_keys(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        site_owner = await make_user("owner")
        book = await _insert_book(site_owner, "public")
        async with api_client(app, token=await sign_in(site_owner)) as api:
            answer = await api.post(f"/books/{book.id}/visibility", json={"visibility": "private", "owner_id": "x"})
        assert answer.status_code == 422
        assert (await type(book).get(book.id)).visibility == "public"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_reader_does_not_see_why_a_page_failed(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import EditionPage
        from app.main import app

        site_owner = await make_user("owner")
        member = await _member()
        book = await _insert_book(site_owner, "public")
        edition = await _insert_edition(book, status="completed_with_failures")
        await EditionPage(
            edition_id=str(edition.id),
            page_number=3,
            section_id="s1",
            status="failed",
            error={"message": "the plan's token limit is used up", "code": "PROVIDER_LIMIT"},
        ).insert()
        list_url, page_url = f"/editions/{edition.id}", f"/editions/{edition.id}/pages/3"

        def failed_in_list(body):
            return next(p for p in body["pages"] if p["page_number"] == 3)

        for who, token in (("guest", None), ("member", await sign_in(member))):
            async with api_client(app, token=token) as api:
                listed, single = failed_in_list((await api.get(list_url)).json()), (await api.get(page_url)).json()
            assert (listed["status"], listed["error"]) == ("failed", None), who  # still "could not be drawn", with no reason
            assert (single["status"], single["error"]) == ("failed", None), who
            assert set(single) >= {"page_number", "status", "error", "svg", "panels", "texts"}  # the shape stays

        async with api_client(app, token=await sign_in(site_owner)) as api:
            listed, single = failed_in_list((await api.get(list_url)).json()), (await api.get(page_url)).json()
        assert listed["error"] == "the plan's token limit is used up"
        assert single["error"] == {"message": "the plan's token limit is used up", "code": "PROVIDER_LIMIT"}

    _run(monkeypatch, tmp_path, scenario)


FILE_NAME, FROM_FILE_NAME = "Jane_Example-diary.pdf", "Jane Example diary"


@pytest.mark.parametrize("uploader", ["member", "owner"])
@needs_mongo
def test_others_never_see_a_title_made_from_a_file_name(monkeypatch, tmp_path, uploader):
    """A member's books, and the site owner's copy of the sample PDF: the one case where others reach ``pdf/info``."""

    async def scenario():
        from app import samples
        from app.documents import Edition, EditionArtifact, LibraryBook
        from app.feed import enter_feed
        from app.jobs.runner import execute
        from app.main import app

        site_owner = await make_user("owner")
        me = site_owner if uploader == "owner" else await make_user("member")
        other = await make_user("member", email="writer@example.test", handle="writer")
        pdfs = {"failed": _pdf("too little to read"), "no title found": untitled_pdf("second"), "not read yet": untitled_pdf("third")}
        if uploader == "owner":
            hashes = frozenset(hashlib.sha256(data).hexdigest() for data in pdfs.values())
            monkeypatch.setattr(samples, "sample_hashes", lambda: hashes)
        books = {}
        async with api_client(app, token=await sign_in(me)) as api:
            for state, data in pdfs.items():
                answer = (await api.post("/upload", files=_file(data, FILE_NAME))).json()
                assert answer["book"]["title"] == FROM_FILE_NAME  # the uploader's own answer
                books[state] = answer["book"]["id"]
                if state != "not read yet":
                    await execute(await claim_next())
        statuses = [(await LibraryBook.get(book_id)).status for book_id in books.values()]
        assert statuses == ["failed", "parsed", "uploaded"]

        editions = {}
        for state, book_id in books.items():
            edition = Edition(book_id=book_id, status="complete")
            await edition.insert()
            await EditionArtifact(
                edition_id=str(edition.id), kind="understanding", schema_id="s", content_hash="h", receipt={},
                content={"title": FROM_FILE_NAME, "sections": [], "cast": []},  # as notes made before this held it
            ).insert()
            editions[state] = str(edition.id)
            await enter_feed(book_id, editions[state], DRAWN)  # others see none of them before that

        source_is_open = uploader == "owner"
        viewers = [(None, False), (other, False), (me, True), (site_owner, True)]
        for viewer, may_see in viewers:
            wanted = FROM_FILE_NAME if may_see else "Untitled book"
            async with api_client(app, token=await sign_in(viewer) if viewer else None) as api:
                shelf = (await api.get("/books", params={"scope": "public"})).json()
                assert [row["title"] for row in shelf] == [wanted] * 3
                for state, book_id in books.items():
                    said = [
                        await api.get(f"/books/{book_id}"),
                        await api.get(f"/books/{book_id}/editions"),
                        await api.get(f"/books/{book_id}/parts"),
                        await api.get(f"/editions/{editions[state]}"),
                    ]
                    assert said[0].json()["title"] == wanted, state
                    assert said[3].json()["book"]["title"] == wanted, state
                    info = await api.get(f"/books/{book_id}/pdf/info")
                    if may_see or source_is_open:
                        assert info.json()["title"] == wanted, state
                        said.append(info)
                    else:
                        assert info.status_code == 404, state
                    if not may_see:
                        assert all("Jane" not in answer.text for answer in said), state

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_ownership", OWNER_EMAIL=OWNER, MAKING="open")


@needs_mongo
def test_a_stop_between_the_approval_and_its_job_is_not_reported_as_done(monkeypatch, tmp_path):
    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        site_owner = await make_user("owner")
        book = await _insert_book(site_owner, "public")
        edition = await _insert_edition(book, "awaiting_plan_review")
        real, stops = starts._Start._make_job, []

        async with api_client(app, token=await sign_in(site_owner)) as api:

            async def stop_first(*args):
                stops.append(await api.post(f"/editions/{edition.id}/cancel"))
                return await real(*args)

            monkeypatch.setattr(starts._Start, "_make_job", stop_first)
            assert (await api.post(f"/editions/{edition.id}/approve-plan")).status_code == 200
            assert stops[0].status_code == 409
            assert stops[0].json() == {"detail": "It was started at the same moment. Press Stop again if you still want to stop it."}
            assert (await api.post(f"/editions/{edition.id}/cancel")).status_code == 200  # again, as it says
        assert (await Edition.get(edition.id)).status == "cancelled"
        assert await GenerationJob.find(GenerationJob.status == "queued").count() == 0

    _run(monkeypatch, tmp_path, scenario)


class _Died(BaseException):
    """The process is gone: no handler of the request runs."""


async def _approval_cut_off(monkeypatch, api, edition, *, job_made: bool):
    """``approve-plan`` dies after it claimed the edition: before its job is made, or right after."""
    from app import starts

    async def die(*args):
        raise _Died()

    with monkeypatch.context() as patched:
        patched.setattr(starts._Start, "_confirm" if job_made else "_make_job", die)
        with pytest.raises(BaseException):
            await api.post(f"/editions/{edition.id}/approve-plan")


@pytest.mark.parametrize("job_made", [False, True])
@needs_mongo
def test_stop_works_again_when_an_approval_died_half_way(monkeypatch, tmp_path, job_made):
    async def scenario():
        from app.documents import Edition, EditionPage, GenerationJob, utcnow
        from app.main import app

        site_owner = await make_user("owner")
        edition = await _insert_edition(await _insert_book(site_owner, "public"), "awaiting_plan_review")
        await EditionPage.get_motor_collection().update_one({"page_number": 2}, {"$set": {"status": "drawing"}})

        async with api_client(app, token=await sign_in(site_owner)) as api:
            await _approval_cut_off(monkeypatch, api, edition, job_made=job_made)
            assert (await Edition.get(edition.id)).status == "queued"

            if not job_made:  # the approval may still be on its way
                young = await api.post(f"/editions/{edition.id}/cancel")
                assert young.status_code == 409 and (await Edition.get(edition.id)).status == "queued"
                await Edition.get_motor_collection().update_one(
                    {"_id": edition.id}, {"$set": {"updated_at": utcnow() - timedelta(minutes=2)}}
                )
            stopped = await api.post(f"/editions/{edition.id}/cancel")
            assert stopped.status_code == 200 and stopped.json()["status"] == "cancelled", stopped.text
            assert (await EditionPage.find_one(EditionPage.page_number == 2)).status == "pending"
            assert await GenerationJob.find({"status": {"$in": ["queued", "running"]}}).count() == 0

            resumed = await api.post(f"/editions/{edition.id}/resume")
            assert resumed.status_code == 200 and resumed.json()["job"]["status"] == "queued"

    _run(monkeypatch, tmp_path, scenario)
