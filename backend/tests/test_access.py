"""Who is asking: ``current_user`` and the ``require_*`` rules (v0.4 step 2, task 2).

Built and tested here, enforced on routes in later tasks. Needs a MongoDB at $TEST_MONGODB_URL
(throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request

from helpers import api_client, make_user, run_scenario, sign_in
from test_preflight import needs_mongo

DRAWN = datetime(2026, 12, 1, tzinfo=timezone.utc)


def _status(call, *args) -> tuple[int, str]:
    with pytest.raises(HTTPException) as caught:
        call(*args)
    return caught.value.status_code, caught.value.detail


@needs_mongo
def test_the_rules_for_each_role(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_make, is_site_owner, require_maker, require_site_owner, require_user

        owner = await make_user("owner")
        member = await make_user("member")
        assert is_site_owner(owner) and not is_site_owner(member) and not is_site_owner(None)
        assert can_make(owner) and not can_make(member) and not can_make(None)
        assert require_user(member) is member and require_maker(owner) is owner and require_site_owner(owner) is owner
        assert _status(require_user, None) == (401, "Sign in first.")
        assert _status(require_maker, None) == (401, "Sign in first.")
        assert _status(require_maker, member) == (403, "Making manga is only open to the site owner right now.")
        assert _status(require_site_owner, None) == (401, "Sign in first.")
        assert _status(require_site_owner, member)[0] == 404

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_stored_member_with_the_owner_address_is_not_the_site_owner(monkeypatch, tmp_path):
    async def scenario():
        from app.access import is_site_owner

        monkeypatch.setenv("OWNER_EMAIL", "reader@example.test")
        from app.settings import get_settings

        get_settings.cache_clear()
        member = await make_user("member")  # their address is the OWNER_EMAIL, but they are stored as a member
        assert not is_site_owner(member)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access")


def _probe():
    from app.access import current_user

    app = FastAPI()

    @app.get("/me")
    async def me(user=Depends(current_user)):
        return {"handle": user.handle if user else None}

    @app.get("/twice")
    async def twice(request: Request):
        first = await current_user(request)
        second = await current_user(request)
        return {"same": first is second, "handle": first.handle if first else None}

    return app


@needs_mongo
def test_current_user_reads_the_cookie_and_never_raises(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session
        from app.sessions import token_id

        member = await make_user("member")
        token = await sign_in(member)
        app = _probe()
        async with api_client(app, token=token) as api:
            assert (await api.get("/me")).json() == {"handle": "sample"}
        async with api_client(app) as api:
            assert (await api.get("/me")).json() == {"handle": None}
        async with api_client(app, token="garbage") as api:
            assert (await api.get("/me")).json() == {"handle": None}
        # an expired session is a guest, not an error
        await Session.get_motor_collection().update_one({"_id": token_id(token)}, {"$set": {"expires_at": member.created_at - timedelta(days=1)}})
        async with api_client(app, token=token) as api:
            assert (await api.get("/me")).json() == {"handle": None}

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access")


@needs_mongo
@pytest.mark.parametrize("secure, name, other", [("true", "__Host-ps_session", "ps_session"), ("false", "ps_session", "__Host-ps_session")])
def test_only_the_cookie_name_of_the_setting_counts(monkeypatch, tmp_path, secure, name, other):
    async def scenario():
        member = await make_user("member")
        token = await sign_in(member)
        app = _probe()
        async with api_client(app, token=token) as api:  # the helper sends the name this setting expects
            assert (await api.get("/me")).json() == {"handle": "sample"}
        for headers in ({"Cookie": f"{name}={token}"}, {"Cookie": f"{other}={token}"}, {"Cookie": f"{other}={token}; {name}=junk"}):
            async with api_client(app) as api:
                answer = (await api.get("/me", headers=headers)).json()
            assert answer == ({"handle": "sample"} if headers["Cookie"].startswith(name) else {"handle": None}), headers
        # the other site's cookie with a valid token is a guest: only the name of this setting is read

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", COOKIE_SECURE=secure)


@needs_mongo
def test_current_user_does_no_second_lookup_in_one_request(monkeypatch, tmp_path):
    async def scenario():
        import app.access as access

        member = await make_user("member")
        token = await sign_in(member)
        calls = []
        real = access.session_user

        async def counting(token_value, now):
            calls.append(token_value)
            return await real(token_value, now)

        monkeypatch.setattr(access, "session_user", counting)
        async with api_client(_probe(), token=token) as api:
            assert (await api.get("/twice")).json() == {"same": True, "handle": "sample"}
        assert len(calls) == 1
        async with api_client(_probe()) as api:  # a guest is cached too
            assert (await api.get("/twice")).json() == {"same": True, "handle": None}
        assert len(calls) == 2

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access")


# --- the site owner is the stored role AND the owner address (v0.4 step 2, task 9) ---


@needs_mongo
def test_a_stored_owner_whose_address_no_longer_matches_is_not_the_site_owner(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_make, is_site_owner, require_maker
        from app.accounts import user_view
        from app.documents import utcnow

        stored_owner = await make_user("owner")  # stored as an owner, but OWNER_EMAIL is another address
        assert not is_site_owner(stored_owner) and not can_make(stored_owner)
        assert _status(require_maker, stored_owner) == (403, "Making manga is only open to the site owner right now.")
        assert user_view(stored_owner, utcnow())["role"] == "member"

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="someone-else@example.test")


@needs_mongo
def test_with_no_owner_address_nobody_is_the_site_owner(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_make, is_site_owner

        stored_owner = await make_user("owner")
        assert not is_site_owner(stored_owner) and not can_make(stored_owner)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="")


@needs_mongo
def test_the_site_owner_is_the_stored_owner_with_the_matching_address(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_make, is_site_owner
        from app.accounts import user_view
        from app.documents import utcnow

        owner = await make_user("owner")
        assert is_site_owner(owner) and can_make(owner)
        assert user_view(owner, utcnow())["role"] == "owner"
        # the address matches whatever the case or the spaces
        owner.email = "Owner@Example.test"
        assert is_site_owner(owner)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL=" OWNER@example.test ")


# --- who may make manga: one setting (MAKING) and one rule ---


@needs_mongo
@pytest.mark.parametrize("making, member_may", [(None, False), ("owner", False), ("open", True)])
def test_the_setting_decides_who_may_make_manga(monkeypatch, tmp_path, making, member_may):
    async def scenario():
        from app.access import can_make, lane_for, require_maker
        from app.settings import get_settings

        people = await _people()
        assert get_settings().making == (making or "owner")
        assert can_make(people["site_owner"]) and not can_make(None)
        assert can_make(people["writer"]) is member_may
        assert _status(require_maker, None) == (401, "Sign in first.")
        if member_may:
            assert require_maker(people["writer"]) is people["writer"]
        else:
            assert _status(require_maker, people["writer"]) == (403, "Making manga is only open to the site owner right now.")
        assert [lane_for(people[who]) for who in ("site_owner", "writer")] == ["owner", "free"]

    monkeypatch.delenv("MAKING", raising=False)
    env = {} if making is None else {"MAKING": making}
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test", **env)


@needs_mongo
@pytest.mark.parametrize("making", ["owner", "open"])
def test_only_the_person_who_made_a_manga_can_draw_it(monkeypatch, tmp_path, making):
    async def scenario():
        from app.access import can_start_run, require_runner

        people = await _people()
        writers, sites = _book(people["writer"]), _book(people["site_owner"])
        ownerless = _book(None)
        not_yours = (403, "Only the person who made this manga can draw it.")
        closed = (403, "Making manga is only open to the site owner right now.")
        for book in (writers, sites, ownerless):
            assert _status(require_runner, book, None) == (401, "Sign in first.")
        assert require_runner(sites, people["site_owner"]) is people["site_owner"]
        assert require_runner(ownerless, people["site_owner"]) is people["site_owner"]
        assert _status(require_runner, writers, people["site_owner"]) == not_yours
        assert not can_start_run(writers, people["site_owner"])
        if making == "open":
            assert require_runner(writers, people["writer"]) is people["writer"]
            assert can_start_run(writers, people["writer"])
            for book in (sites, ownerless):
                assert _status(require_runner, book, people["writer"]) == not_yours
        else:  # who may make at all comes first, whoever the book is
            for book in (writers, sites, ownerless):
                assert _status(require_runner, book, people["writer"]) == closed

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test", MAKING=making)


# --- a run of a member is never in the owner's lane ---


@needs_mongo
def test_a_members_run_is_never_in_the_owner_lane(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition, EditionPage, GenerationJob
        from app.main import app

        writer = await make_user("member", **_WRITER)
        book = _book(writer)
        await book.insert()
        async with api_client(app, token=await sign_in(writer)) as api:
            made = await api.post(f"/books/{book.id}/editions")
            assert made.status_code == 200, made.text
            edition = await Edition.get(made.json()["edition"]["id"])
            first = await GenerationJob.get(made.json()["job"]["id"])
            assert (edition.lane, edition.started_by) == ("free", str(writer.id))
            assert (first.lane, first.started_by) == ("free", str(writer.id))
            await EditionPage(edition_id=str(edition.id), page_number=1, section_id="s1", status="accepted").insert()
            for step, url, status in (
                ("resume", f"/editions/{edition.id}/resume", "failed"),
                ("approve", f"/editions/{edition.id}/approve-plan", "awaiting_plan_review"),
                ("redraw", f"/editions/{edition.id}/pages/1/redraw", "complete"),
            ):
                await GenerationJob.find_all().update({"$set": {"status": "failed"}})  # the run before has ended
                # an edition that was in the owner's lane (a book that changed hands) does not keep it
                await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": status, "lane": "owner"}})
                answer = await api.post(url)
                assert answer.status_code == 200, (step, answer.text)
                job = await GenerationJob.get(answer.json()["job"]["id"])
                assert (job.lane, job.started_by) == ("free", str(writer.id)), step
                assert (await Edition.get(edition.id)).lane == "free", step
        assert await GenerationJob.find(GenerationJob.lane != "free").count() == 0

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test", MAKING="open")


@needs_mongo
@pytest.mark.parametrize("making", ["owner", "open"])
def test_worker_egress_is_for_the_site_owner(monkeypatch, tmp_path, making):
    from app import worker_client

    calls = []

    async def egress():
        calls.append(1)
        return {"requests": 0}

    monkeypatch.setattr(worker_client, "egress", egress)

    async def scenario():
        from app.documents import Edition
        from app.main import app

        people = await _people()
        book = _book(people["writer"])
        await book.insert()
        edition = Edition(book_id=str(book.id), status="complete")
        await edition.insert()
        url = f"/editions/{edition.id}/receipts"
        async with api_client(app, token=await sign_in(people["writer"])) as api:
            answer = await api.get(url)
        assert answer.status_code == 200 and set(answer.json()) == {"edition_id", "totals", "calls"}
        assert calls == []
        async with api_client(app, token=await sign_in(people["site_owner"])) as api:
            answer = await api.get(url)
        assert answer.status_code == 200 and answer.json()["worker_egress"] == {"requests": 0}
        assert calls == [1]

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test", MAKING=making)


# --- who may read, edit, run and see the source of a book ---

_WRITER = {"name": "Sample Writer", "email": "writer@example.test", "handle": "writer"}


async def _people():
    """guest, another member, the member who owns the books, the site owner."""
    other = await make_user("member")
    writer = await make_user("member", **_WRITER)
    site_owner = await make_user("owner")
    return {"guest": None, "other": other, "writer": writer, "site_owner": site_owner}


def _book(owner, visibility="public", *, pdf_hash=None, title="A book", created_at=None, feed_at=DRAWN, **fields):
    """``feed_at``: since when it has a first page; None: it never had one."""
    import uuid

    from app.documents import LibraryBook, utcnow

    return LibraryBook(
        title=title,
        pdf_hash=pdf_hash or uuid.uuid4().hex,
        pdf_path="/nonexistent.pdf",
        status="parsed",
        owner_id=str(owner.id) if owner is not None else None,
        visibility=visibility,
        created_at=created_at or utcnow(),
        feed_at=feed_at,
        **fields,
    )


@needs_mongo
def test_rules(monkeypatch, tmp_path):
    async def scenario():
        from app.access import can_edit, can_read, can_see_source, can_start_run, is_closed, is_private, is_undrawn, owns
        from app.documents import utcnow

        people = await _people()
        books = {
            "public": _book(people["writer"], "public"),
            "private": _book(people["writer"], "private"),
            "no_owner": _book(None, "public"),  # a book with no owner is private to the site owner whatever its field says
            "hidden": _book(people["writer"], "public", hidden_at=utcnow()),  # and so is one that the site owner hid
            "undrawn": _book(people["writer"], "public", feed_at=None),  # and one whose first page was never drawn
        }
        assert [kind for kind, book in books.items() if not is_private(book)] == ["public"]
        assert [kind for kind, book in books.items() if not is_closed(book)] == ["public", "undrawn"]
        assert [kind for kind, book in books.items() if is_undrawn(book)] == ["undrawn"]

        # (viewer, book) -> (read, edit, start a run)
        expected = {
            "guest": {"public": (True, False, False), "private": (False, False, False), "no_owner": (False, False, False)},
            "other": {"public": (True, False, False), "private": (False, False, False), "no_owner": (False, False, False)},
            "writer": {"public": (True, True, False), "private": (True, True, False), "no_owner": (False, False, False)},
            "site_owner": {"public": (True, True, False), "private": (True, True, False), "no_owner": (True, True, True)},
        }
        for per_book in expected.values():
            per_book["hidden"] = per_book["undrawn"] = per_book["private"]
        for who, per_book in expected.items():
            for kind, (read, edit, run) in per_book.items():
                user, book = people[who], books[kind]
                assert can_read(book, user) is read, (who, kind, "read")
                assert can_edit(book, user) is edit, (who, kind, "edit")
                assert can_start_run(book, user) is run, (who, kind, "run")
                # the source: whoever can edit; and, for a sample, whoever can read
                assert can_see_source(book, user, is_sample=False) is edit, (who, kind, "source")
                assert can_see_source(book, user, is_sample=True) is (edit or read), (who, kind, "sample source")
        assert owns(books["no_owner"], people["site_owner"]) and not owns(books["no_owner"], people["writer"])
        assert owns(books["private"], people["writer"]) and not owns(books["private"], people["site_owner"])
        assert not owns(books["public"], None)

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_book_for_read_hides_a_private_book_as_404(monkeypatch, tmp_path):
    async def scenario():
        from app.access import book_for_read

        people = await _people()
        public, private = _book(people["writer"], "public"), _book(people["writer"], "private")
        await public.insert()
        await private.insert()
        for who in ("guest", "other", "writer", "site_owner"):
            assert (await book_for_read(str(public.id), people[who])).id == public.id, who
        for who in ("writer", "site_owner"):
            assert (await book_for_read(str(private.id), people[who])).id == private.id, who
        for who in ("guest", "other"):
            with pytest.raises(HTTPException) as caught:
                await book_for_read(str(private.id), people[who])
            assert (caught.value.status_code, caught.value.detail) == (404, "Book not found"), who
        for bad in ("not-an-id", "0" * 24, "A" * 24, ""):
            with pytest.raises(HTTPException) as caught:
                await book_for_read(bad, people["site_owner"])
            assert (caught.value.status_code, caught.value.detail) == (404, "Book not found"), bad

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_book_for_write_answers_401_403_404(monkeypatch, tmp_path):
    async def scenario():
        from app.access import book_for_write

        people = await _people()
        public, private = _book(people["writer"], "public"), _book(people["writer"], "private")
        await public.insert()
        await private.insert()

        async def answer(book_id, user):
            with pytest.raises(HTTPException) as caught:
                await book_for_write(book_id, user)
            return caught.value.status_code, caught.value.detail

        assert await answer(str(public.id), None) == (401, "Sign in first.")
        assert await answer(str(public.id), people["other"]) == (403, "This manga belongs to someone else.")
        assert await answer(str(private.id), people["other"]) == (404, "Book not found")
        assert await answer(str(private.id), None) == (404, "Book not found")  # unreadable first: no hint that it exists
        assert await answer("0" * 24, people["site_owner"]) == (404, "Book not found")
        assert await answer("nope", None) == (404, "Book not found")
        for who in ("writer", "site_owner"):
            assert (await book_for_write(str(private.id), people[who])).id == private.id, who

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_edition_and_job_follow_their_book(monkeypatch, tmp_path):
    async def scenario():
        from app.access import edition_for_read, edition_for_write, job_for_read
        from app.documents import Edition, GenerationJob

        people = await _people()
        public, private = _book(people["writer"], "public"), _book(people["writer"], "private")
        await public.insert()
        await private.insert()
        editions, jobs = {}, {}
        for kind, book in (("public", public), ("private", private)):
            edition = Edition(book_id=str(book.id))
            await edition.insert()
            job = GenerationJob(kind="generate", book_id=str(book.id), edition_id=str(edition.id))
            await job.insert()
            editions[kind], jobs[kind] = edition, job
        orphan = Edition(book_id="0" * 24)  # its book is gone
        await orphan.insert()
        orphan_job = GenerationJob(kind="parse", book_id="0" * 24)
        await orphan_job.insert()

        async def status_of(call, *args):
            with pytest.raises(HTTPException) as caught:
                await call(*args)
            return caught.value.status_code, caught.value.detail

        for who in ("guest", "other", "writer", "site_owner"):
            user = people[who]
            edition, book = await edition_for_read(str(editions["public"].id), user)
            assert edition.id == editions["public"].id and book.id == public.id
            assert (await job_for_read(str(jobs["public"].id), user)).id == jobs["public"].id
        for who in ("guest", "other"):
            assert await status_of(edition_for_read, str(editions["private"].id), people[who]) == (404, "Edition not found"), who
            assert await status_of(job_for_read, str(jobs["private"].id), people[who]) == (404, "Job not found"), who
            assert await status_of(edition_for_write, str(editions["private"].id), people[who]) == (404, "Edition not found"), who
        for who in ("writer", "site_owner"):
            edition, book = await edition_for_read(str(editions["private"].id), people[who])
            assert edition.id == editions["private"].id and book.id == private.id
            edition, book = await edition_for_write(str(editions["private"].id), people[who])
            assert edition.id == editions["private"].id and book.id == private.id
            assert (await job_for_read(str(jobs["private"].id), people[who])).id == jobs["private"].id
        assert await status_of(edition_for_write, str(editions["public"].id), None) == (401, "Sign in first.")
        assert await status_of(edition_for_write, str(editions["public"].id), people["other"]) == (403, "This manga belongs to someone else.")
        # an edition or a job whose book is gone, a missing one and a bad id: 404
        for bad in ("0" * 24, "nope"):
            assert (await status_of(edition_for_read, bad, people["site_owner"]))[0] == 404
            assert (await status_of(job_for_read, bad, people["site_owner"]))[0] == 404
        assert (await status_of(edition_for_read, str(orphan.id), people["site_owner"]))[0] == 404
        assert (await status_of(job_for_read, str(orphan_job.id), people["site_owner"]))[0] == 404

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_require_source_follows_can_see_source(monkeypatch, tmp_path):
    async def scenario():
        from app.access import require_source
        from app.samples import sample_hashes

        people = await _people()
        a_sample_hash = sorted(sample_hashes())[0]
        mine = _book(people["writer"], "public")
        sample_of_the_site = _book(None, "public", pdf_hash=a_sample_hash)  # a sample with no owner
        sample_of_a_member = _book(people["writer"], "public", pdf_hash=a_sample_hash)  # the same PDF, but a member's own copy

        async def refused(book, user):
            with pytest.raises(HTTPException) as caught:
                await require_source(book, user)
            return caught.value.status_code

        assert await require_source(mine, people["writer"]) is None
        assert await require_source(mine, people["site_owner"]) is None
        assert await refused(mine, people["other"]) == 404 and await refused(mine, None) == 404
        # a sample of the site: the site owner may see the source (a no-owner book is private to the site owner)
        assert await require_source(sample_of_the_site, people["site_owner"]) is None
        # a member's copy of the sample PDF is not "the sample": only its owner (and the site owner) see the source
        assert await refused(sample_of_a_member, people["other"]) == 404

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_books_for(monkeypatch, tmp_path):
    async def scenario():
        from datetime import timedelta

        from app.access import books_for
        from app.documents import utcnow

        people = await _people()
        now = utcnow()
        books = {
            "old_public": _book(people["writer"], "public", title="old_public", created_at=now - timedelta(minutes=3)),
            "private": _book(people["writer"], "private", title="private", created_at=now - timedelta(minutes=2)),
            "no_owner": _book(None, "public", title="no_owner", created_at=now - timedelta(minutes=1)),
            "hidden": _book(people["writer"], "public", title="hidden", created_at=now, hidden_at=now),
            "undrawn": _book(people["writer"], "public", title="undrawn", created_at=now + timedelta(minutes=1), feed_at=None),
            "new_public_other": _book(people["other"], "public", title="new_public_other", created_at=now),
        }
        for book in books.values():
            await book.insert()

        async def titles(who, scope):
            return [b.title for b in await books_for(people[who], scope)]

        # public: the same list for everyone: not private, not hidden, with an owner and a first page; newest first
        for who in ("guest", "other", "writer", "site_owner"):
            assert await titles(who, "public") == ["new_public_other", "old_public"], who
        # mine: a guest sees the public list; a member sees their own (all that others do not see too); the site owner also
        # the ownerless
        assert await titles("guest", "mine") == ["new_public_other", "old_public"]
        assert await titles("other", "mine") == ["new_public_other"]
        assert await titles("writer", "mine") == ["undrawn", "hidden", "private", "old_public"]
        assert await titles("site_owner", "mine") == ["no_owner"]  # owns none of the others; the ownerless book is theirs

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_two_people_can_hold_the_same_pdf(monkeypatch, tmp_path):
    async def scenario():
        from pymongo.errors import DuplicateKeyError

        people = await _people()
        first = _book(people["writer"], pdf_hash="h" * 64)
        second = _book(people["other"], pdf_hash="h" * 64)
        await first.insert()
        await second.insert()  # the same file, another owner: allowed
        with pytest.raises(DuplicateKeyError):
            await _book(people["writer"], pdf_hash="h" * 64).insert()  # the same owner twice: not allowed

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_book_view_for_each_viewer(monkeypatch, tmp_path):
    async def scenario():
        from app.api.library import book_view, owners_of
        from app.documents import utcnow
        from app.samples import sample_hashes

        people = await _people()
        public, private = _book(people["writer"], "public"), _book(people["writer"], "private")
        no_owner = _book(None, "public")
        for book in (public, private, no_owner):
            await book.insert()
        owners = await owners_of([public, private, no_owner])
        assert set(owners) == {str(people["writer"].id)}  # one entry per owner, none for the ownerless book

        def keys(view):
            return {k: view[k] for k in ("owner_handle", "visibility", "mine", "can_edit", "can_make", "can_see_source", "is_sample")}

        def view(book, who):
            return keys(book_view(book, people[who], owners.get(book.owner_id)))

        # (owner_handle, visibility, mine, can_edit, can_make, can_see_source, is_sample)
        assert view(public, "guest") == dict(owner_handle="writer", visibility="public", mine=False, can_edit=False, can_make=False, can_see_source=False, is_sample=False)
        assert view(public, "other") == dict(owner_handle="writer", visibility="public", mine=False, can_edit=False, can_make=False, can_see_source=False, is_sample=False)
        assert view(public, "writer") == dict(owner_handle="writer", visibility="public", mine=True, can_edit=True, can_make=False, can_see_source=True, is_sample=False)
        assert view(public, "site_owner") == dict(owner_handle="writer", visibility="public", mine=False, can_edit=True, can_make=False, can_see_source=True, is_sample=False)
        assert view(private, "writer")["visibility"] == "private" and view(private, "guest")["visibility"] == "private"
        assert view(no_owner, "guest") == dict(owner_handle=None, visibility="private", mine=False, can_edit=False, can_make=False, can_see_source=False, is_sample=False)
        assert view(no_owner, "site_owner") == dict(owner_handle=None, visibility="private", mine=True, can_edit=True, can_make=True, can_see_source=True, is_sample=False)
        # "hidden" is told to those who may edit the book; nobody else can read a hidden one, and is told nothing of it
        hidden = _book(people["writer"], "public", hidden_at=utcnow())
        for who, told in (("guest", False), ("other", False), ("writer", True), ("site_owner", True)):
            assert book_view(hidden, people[who], people["writer"])["hidden"] is told, who
            assert book_view(public, people[who], people["writer"])["hidden"] is False, who
            assert view(hidden, who)["visibility"] == "private", who
        # how others read the title, for what the people who may edit the book hand to others; nobody else is told that there is a difference
        from_the_file = _book(people["writer"], "public", title="cv of somebody", title_from_file=True)
        for who, title, for_others in (
            ("guest", "Untitled book", None), ("other", "Untitled book", None),
            ("writer", "cv of somebody", "Untitled book"), ("site_owner", "cv of somebody", "Untitled book"),
        ):  # fmt: skip
            said = book_view(from_the_file, people[who], people["writer"])
            assert (said["title"], said.get("title_for_others")) == (title, for_others), who
            assert ("title_for_others" in said) is (for_others is not None), who
        assert book_view(public, people["writer"], people["writer"])["title_for_others"] == public.title
        # "visibility" is what the switch says, also as long as nobody else sees the book: "undrawn" tells that
        for switch in ("public", "private"):
            for feed_at in (None, DRAWN):
                said = book_view(_book(people["writer"], switch, feed_at=feed_at), people["writer"], people["writer"])
                assert (said["visibility"], said["undrawn"]) == (switch, feed_at is None)
        # without a viewer (a route not yet changed) the viewer keys are those of a guest
        assert book_view(public, None, owners[public.owner_id])["can_edit"] is False

        # is_sample: the sample PDF AND (no owner, or an owner whose role is owner)
        a_hash = sorted(sample_hashes())[0]
        sample_no_owner = _book(None, "public", pdf_hash=a_hash)
        sample_of_site_owner = _book(people["site_owner"], "public", pdf_hash=a_hash)
        sample_of_member = _book(people["writer"], "public", pdf_hash=a_hash)
        assert book_view(sample_no_owner, None, None)["is_sample"] is True
        assert book_view(sample_of_site_owner, None, people["site_owner"])["is_sample"] is True
        assert book_view(sample_of_member, None, people["writer"])["is_sample"] is False
        # a sample is readable by everyone who can read it, so its source is open to them
        assert book_view(sample_of_site_owner, people["other"], people["site_owner"])["can_see_source"] is True
        assert book_view(sample_of_member, people["other"], people["writer"])["can_see_source"] is False

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_an_owner_who_is_not_the_books_owner_is_ignored(monkeypatch, tmp_path):
    async def scenario():
        from app.access import is_sample_book
        from app.api.library import book_view
        from app.samples import sample_hashes

        people = await _people()
        a_hash = sorted(sample_hashes())[0]
        held_by_a_member = _book(people["writer"], "public", pdf_hash=a_hash)
        ownerless = _book(None, "public", pdf_hash=a_hash)
        # the site owner is not the owner of a member's book: they do not make it "the sample", and do not give it a handle
        assert is_sample_book(held_by_a_member, people["site_owner"]) is False
        view = book_view(held_by_a_member, people["other"], people["site_owner"])
        assert view["is_sample"] is False and view["owner_handle"] is None and view["can_see_source"] is False
        # a handle that belongs to someone else is never shown
        assert book_view(held_by_a_member, None, people["other"])["owner_handle"] is None
        assert book_view(held_by_a_member, None, people["writer"])["owner_handle"] == "writer"
        # an ownerless sample stays the site's whoever is passed as its "owner"
        assert is_sample_book(ownerless, people["other"]) is True
        assert book_view(ownerless, None, people["other"])["owner_handle"] is None

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_row_written_without_a_visibility_counts_as_public(monkeypatch, tmp_path):
    async def scenario():
        from app.access import books_for, is_private
        from app.documents import LibraryBook, utcnow

        people = await _people()
        row = {
            "title": "old row", "author": "", "original_filename": "", "pdf_hash": "o" * 64, "pdf_path": "/nonexistent.pdf",
            "status": "parsed", "owner_id": str(people["writer"].id), "created_at": utcnow(), "updated_at": utcnow(), "feed_at": DRAWN,
        }  # no "visibility" field
        await LibraryBook.get_motor_collection().insert_one(row)
        stored = await LibraryBook.find_one(LibraryBook.pdf_hash == "o" * 64)
        assert is_private(stored) is False
        for who in ("guest", "other", "writer", "site_owner"):
            assert [b.title for b in await books_for(people[who], "public")] == ["old row"], who

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_access", OWNER_EMAIL="owner@example.test")
