"""``person_from_google``: who a Google sign-in is (v0.4 step 2, task 3).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import pytest

from helpers import make_user, run_scenario
from test_preflight import needs_mongo

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
ENV = {"OWNER_EMAIL": "owner@example.test", "COOKIE_SECURE": "false"}


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_people", **{**ENV, **env})


def claims(**fields):
    from app.google import GoogleClaims

    values = {"sub": "sub-reader", "email": "reader@example.test", "email_verified": True, "name": "Sample Reader", "picture": "https://example.test/r.png"}
    values.update(fields)
    return GoogleClaims(**values)


async def person(**fields):
    from app.accounts import person_from_google

    return await person_from_google(claims(**fields), NOW)


async def all_users():
    from app.documents import User

    return await User.find_all().to_list()


# a. found by google_sub


@needs_mongo
def test_a_person_with_this_google_id_is_the_person(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        before = await make_user("member", google_sub="sub-reader", name="Chosen Name", handle="chosen", picture_url="https://example.test/old.png")
        result = await person(email="Reader@Example.Test", picture="https://example.test/new.png", name="Google Name")
        assert result.outcome == "ok" and result.user.id == before.id
        stored = await User.get(before.id)
        assert stored.picture_url == "https://example.test/new.png"
        assert stored.email == "reader@example.test"  # refreshed, lower case
        assert stored.name == "Chosen Name" and stored.handle == "chosen"  # never overwritten
        assert stored.role == "member"
        assert len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_the_role_follows_the_owner_setting(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        member = await make_user("member", google_sub="sub-owner", email="old@example.test", handle="old")
        result = await person(sub="sub-owner", email="owner@example.test")
        assert result.outcome == "ok" and result.user.role == "owner"
        assert (await User.get(member.id)).role == "owner"
        again = await person(sub="sub-owner", email="other@example.test")  # no longer the owner's address
        assert again.outcome == "ok" and again.user.role == "member"
        assert (await User.get(member.id)).role == "member"

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_an_email_that_stays_with_another_row_is_refused_and_nothing_is_written(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        owner = await make_user("owner", google_sub="sub-real-owner")  # owner@example.test
        member = await make_user("member", google_sub="sub-x", handle="mine", picture_url="https://example.test/old.png")
        # Google now says that sub-x has the owner's address (verified). That must not make sub-x an owner.
        for mode in ("owner", "open"):
            monkeypatch.setenv("SIGNUP_MODE", mode)
            from app.settings import get_settings

            get_settings.cache_clear()
            result = await person(sub="sub-x", email="owner@example.test", picture="https://example.test/fresh.png")
            assert result.outcome == "refused" and result.user is None
            stored = await User.get(member.id)
            assert stored.role == "member" and stored.email == "reader@example.test"
            assert stored.picture_url == "https://example.test/old.png"  # nothing at all was written
            assert stored.google_sub == "sub-x" and stored.handle == "mine"
            assert [u.email for u in await all_users() if u.role == "owner"] == ["owner@example.test"]
            assert (await User.get(owner.id)).google_sub == "sub-real-owner"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_free_new_email_follows_google_and_the_role_follows_the_stored_email(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("member", google_sub="sub-p", email="old@example.test", handle="pp")
        up = await person(sub="sub-p", email="Owner@Example.Test")
        stored = await User.get(row.id)
        assert up.outcome == "ok" and stored.email == "owner@example.test" and stored.role == "owner" and up.user.role == "owner"
        down = await person(sub="sub-p", email="other@example.test")  # demotion still works
        stored = await User.get(row.id)
        assert down.outcome == "ok" and stored.email == "other@example.test" and stored.role == "member"
        same = await person(sub="sub-p", email="other@example.test")  # an unchanged email
        assert same.outcome == "ok" and same.user.role == "member"

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


# b. the owner row made by the migration


@needs_mongo
def test_a_row_without_a_google_id_is_claimed_by_its_email(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("owner", name="Sample Owner", handle="sample_owner")
        result = await person(sub="sub-owner", email="Owner@Example.Test", name="Google Owner", picture="https://example.test/o.png")
        assert result.outcome == "ok" and result.user.id == row.id
        stored = await User.get(row.id)
        assert stored.google_sub == "sub-owner" and stored.picture_url == "https://example.test/o.png"
        assert stored.role == "owner" and stored.name == "Sample Owner" and stored.handle == "sample_owner"
        assert len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_claimed_row_takes_the_google_name_only_when_its_own_is_empty(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("owner", name="  ", handle="sample_owner")
        result = await person(sub="sub-owner", email="owner@example.test", name="Google Owner")
        assert result.outcome == "ok"
        assert (await User.get(row.id)).name == "Google Owner"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_row_that_gains_a_google_id_during_the_claim_is_not_taken_over(monkeypatch, tmp_path):
    async def scenario():
        from app import accounts
        from app.documents import User

        row = await make_user("owner")  # no google_sub yet
        real = accounts._find_by_email

        async def interleaved(email):  # the row is found without an id; then someone else's sign-in claims it
            found = await real(email)
            await User.get_motor_collection().update_one({"_id": found.id}, {"$set": {"google_sub": "sub-first"}})
            return found

        monkeypatch.setattr(accounts, "_find_by_email", interleaved)
        result = await person(sub="sub-second", email="owner@example.test")
        assert result.outcome == "refused" and result.user is None
        stored = await User.get(row.id)
        assert stored.google_sub == "sub-first"  # not overwritten: no row holds two identities
        assert len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario)


# c. the same email, another Google person


@needs_mongo
def test_an_email_held_by_another_google_person_is_refused_not_merged(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("owner", google_sub="sub-real-owner")
        result = await person(sub="sub-someone-else", email="owner@example.test")
        assert result.outcome == "refused" and result.user is None
        stored = await User.get(row.id)
        assert stored.google_sub == "sub-real-owner" and len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


# d. created


@needs_mongo
def test_a_new_person_is_created_in_open_mode(monkeypatch, tmp_path):
    async def scenario():
        result = await person(name="  Sample Reader  ")
        assert result.outcome == "ok"
        user = result.user
        assert user.id is not None and user.google_sub == "sub-reader" and user.email == "reader@example.test"
        assert user.name == "Sample Reader" and user.handle == "sample_reader" and user.role == "member"
        assert user.welcomed is False and user.picture_url == "https://example.test/r.png"
        assert user.created_at == NOW
        assert len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_the_owner_is_created_even_in_owner_mode(monkeypatch, tmp_path):
    async def scenario():
        result = await person(sub="sub-owner", email="OWNER@example.test", name="Sample Owner")
        assert result.outcome == "ok" and result.user.role == "owner" and result.user.email == "owner@example.test"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_name_is_cut_to_40_and_an_empty_name_is_reader(monkeypatch, tmp_path):
    async def scenario():
        long = await person(sub="s1", email="a@example.test", name="  " + "Abcdefghij " * 6)
        assert len(long.user.name) <= 40 and long.user.name == long.user.name.strip() and long.user.name.startswith("Abcdefghij Abcdefghij")
        blank = await person(sub="s2", email="b@example.test", name="   ")
        assert blank.user.name == "Reader" and blank.user.handle.startswith("reader")
        none = await person(sub="s3", email="c@example.test", name="")
        assert none.user.name == "Reader"
        handles = {long.user.handle, blank.user.handle, none.user.handle}
        assert len(handles) == 3  # every handle is free and different

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_a_taken_handle_gets_digits(monkeypatch, tmp_path):
    async def scenario():
        await make_user("member", handle="sample_reader", email="x@example.test")
        result = await person()
        assert result.outcome == "ok" and result.user.handle != "sample_reader" and result.user.handle.startswith("sample_reader")

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_a_handle_clash_on_insert_is_retried_up_to_three_times(monkeypatch, tmp_path):
    async def scenario():
        from pymongo.errors import DuplicateKeyError

        from app import accounts

        await make_user("member", handle="sample_reader", email="x@example.test")
        offered = []

        async def stale(seed):  # the check says it is free, but the person who holds it is already there
            offered.append(seed)
            return "sample_reader" if len(offered) <= 2 else "sample_reader_ok"

        monkeypatch.setattr(accounts, "free_handle", stale)
        result = await person()
        assert result.outcome == "ok" and result.user.handle == "sample_reader_ok" and len(offered) == 3

        offered.clear()

        async def always(seed):
            offered.append(seed)
            return "sample_reader"

        monkeypatch.setattr(accounts, "free_handle", always)
        with pytest.raises(DuplicateKeyError):
            await person(sub="sub-other", email="other@example.test")
        assert len(offered) == 4  # the first try and three retries, then it gives up
        assert len(await all_users()) == 2

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_two_first_sign_ins_of_one_person_make_one_row(monkeypatch, tmp_path):
    async def scenario():
        from app.accounts import person_from_google

        results = await asyncio.gather(*[person_from_google(claims(), NOW) for _ in range(6)])
        assert all(result.outcome == "ok" for result in results)
        assert len({str(result.user.id) for result in results}) == 1
        assert len(await all_users()) == 1

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_a_clash_on_the_google_id_returns_the_row_that_won(monkeypatch, tmp_path):
    async def scenario():
        from app import accounts
        from app.documents import User

        winner = await make_user("member", google_sub="sub-reader", handle="winner", email="reader@example.test")
        real_sub, real_email = accounts._find_by_sub, accounts._find_by_email
        looks = []

        def blind_first_time(real, name):
            async def look(value):  # the first look finds nobody: the winner is saved just after it
                looks.append(name)
                return None if looks.count(name) == 1 else await real(value)

            return look

        monkeypatch.setattr(accounts, "_find_by_sub", blind_first_time(real_sub, "sub"))
        monkeypatch.setattr(accounts, "_find_by_email", blind_first_time(real_email, "email"))
        result = await person()
        assert result.outcome == "ok" and result.user.id == winner.id
        assert looks.count("sub") >= 2 and len(await all_users()) == 1
        assert (await User.get(winner.id)).handle == "winner"

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


# e. closed


@needs_mongo
def test_a_stranger_is_closed_out_in_owner_mode_and_nothing_is_made(monkeypatch, tmp_path):
    async def scenario():
        result = await person()
        assert result.outcome == "closed" and result.user is None
        assert await all_users() == []

    _run(monkeypatch, tmp_path, scenario)


# f. owner mode lets only the owner in


@needs_mongo
def test_in_owner_mode_an_existing_member_is_turned_away_and_kept(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("member", google_sub="sub-reader", handle="kept", picture_url=None)
        result = await person(picture="https://example.test/p.png")
        assert result.outcome == "closed" and result.user is None
        kept = await User.get(row.id)
        assert kept is not None and kept.handle == "kept" and kept.google_sub == "sub-reader" and kept.role == "member"
        assert await User.find_all().count() == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_in_owner_mode_the_owner_still_gets_in(monkeypatch, tmp_path):
    async def scenario():
        row = await make_user("owner", google_sub="sub-owner")
        result = await person(sub="sub-owner", email="owner@example.test")
        assert result.outcome == "ok" and result.user.id == row.id

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_member_claim_of_a_row_without_google_id_is_closed_in_owner_mode(monkeypatch, tmp_path):
    async def scenario():
        row = await make_user("member")  # reader@example.test, no google_sub
        result = await person()
        assert result.outcome == "closed" and result.user is None
        assert (await all_users())[0].id == row.id

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_google_name_with_control_characters_and_a_lone_surrogate_is_stored_cleaned(monkeypatch, tmp_path):
    async def scenario():
        from app.accounts import valid_name
        from app.documents import User

        first = await person(sub="s1", email="a@example.test", name="  Ka\x07te\ud83d Reader\x7f ")
        assert first.user.name == "Kate Reader" and (await User.get(first.user.id)).name == "Kate Reader"
        only_bad = await person(sub="s2", email="b@example.test", name="\x00\ud800\x1f")
        assert only_bad.user.name == "Reader"
        for result in (first, only_bad):  # whatever is stored passes the profile rule
            assert valid_name((await User.get(result.user.id)).name) == result.user.name

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_a_claimed_row_with_an_empty_name_takes_a_cleaned_google_name(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User

        row = await make_user("owner", name="  ", handle="sample_owner")
        await person(sub="sub-owner", email="owner@example.test", name="Own\x07er\ud83d")
        assert (await User.get(row.id)).name == "Owner"

    _run(monkeypatch, tmp_path, scenario)


# free pages outlive the account, as a one-way code and a number


async def records():
    from app.documents import FreePagesRecord

    return await FreePagesRecord.get_motor_collection().find().to_list(None)


@needs_mongo
def test_free_pages_do_not_come_back(monkeypatch, tmp_path):
    async def scenario():
        import hashlib

        from app.accounts import google_id_code
        from app.deletion import delete_account
        from app.documents import User

        code = hashlib.sha256(b"panelsummary-free-pages:v1:sub-reader").hexdigest()
        assert google_id_code("sub-reader") == code
        assert google_id_code(" Sub-Reader ") != code  # the id as it is

        async def use(user, pages):
            await User.get_motor_collection().update_one({"_id": user.id}, {"$inc": {"free_pages_used": pages}})

        first = (await person()).user
        assert first.free_pages_used == 0
        await use(first, 7)
        await delete_account(first)  # the object is stale (0 pages): the row is what counts
        assert await records() == [{"_id": code, "pages_used": 7}]  # nothing else, no date

        again = (await person()).user
        assert again.id != first.id and again.free_pages_used == 7
        other = (await person(sub="sub-writer", email="writer@example.test")).user
        assert other.free_pages_used == 0
        await delete_account(other)  # used 0: no record
        assert len(await records()) == 1

        await use(again, 3)
        await delete_account(again)
        assert await records() == [{"_id": code, "pages_used": 10}]

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_a_person_with_no_google_id_leaves_no_record(monkeypatch, tmp_path):
    async def scenario():
        from app.deletion import delete_account

        await delete_account(await make_user("member", free_pages_used=4))
        assert await records() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_record_never_goes_down(monkeypatch, tmp_path):
    async def scenario():
        from app.accounts import google_id_code
        from app.deletion import delete_account
        from app.documents import FreePagesRecord

        await FreePagesRecord(id=google_id_code("sub-reader"), pages_used=9).insert()
        await delete_account(await make_user("member", google_sub="sub-reader", free_pages_used=7))
        assert await records() == [{"_id": google_id_code("sub-reader"), "pages_used": 9}]

    _run(monkeypatch, tmp_path, scenario)
