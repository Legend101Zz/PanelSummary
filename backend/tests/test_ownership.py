"""Books, uploads and the PDF pages answer by who asks (v0.4 step 2, task 10).

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import fitz

from helpers import api_client, make_user, owner_client, run_scenario, sign_in
from test_preflight import needs_mongo

OWNER = "owner@example.test"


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


async def _insert_book(owner, visibility="public", *, title="A book", pdf_hash=None, with_pdf=False, **fields):
    """A parsed book straight in the database. `with_pdf` also stores a real PDF where the app reads it."""
    import uuid

    from app.documents import LibraryBook
    from app.settings import get_settings

    pdf_hash = pdf_hash or uuid.uuid4().hex
    path = get_settings().pdf_dir / f"{pdf_hash}.pdf"
    if with_pdf:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_pdf(title))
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
        assert refused.status_code == 403 and refused.json() == {"detail": "Making your own manga opens soon."}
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
                assert response.headers["cache-control"] == "private, max-age=604800"
                assert "Cookie" in [part.strip() for part in response.headers["vary"].split(",")]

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
