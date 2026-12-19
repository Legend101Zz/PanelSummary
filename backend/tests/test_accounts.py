"""People, handles and the settings for sign-in (v0.4 step 2, task 1).

The rule tests need no database. The rest need a MongoDB at $TEST_MONGODB_URL, use a throwaway
database and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from pymongo.errors import DuplicateKeyError

from app.accounts import (
    HANDLE_CHANGE_DAYS,
    RESERVED_HANDLES,
    HandleError,
    change_handle,
    clean_name,
    free_handle,
    handle_problem,
    handle_seed,
    normalize_handle,
    role_for,
    user_view,
    valid_name,
)
from app.settings import Settings
from helpers import make_user
from test_preflight import _env, needs_mongo

LENGTH_SENTENCE = "A handle has 3 to 20 characters: letters a to z, numbers and _."
START = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
DAY_29_LATE = datetime(2027, 1, 18, 23, 59, tzinfo=timezone.utc)
DAY_30_START = datetime(2027, 1, 19, 0, 0, tzinfo=timezone.utc)


def _run(monkeypatch, tmp_path, scenario, **env):
    db_name = f"ps_accounts_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, **env)
    from app import db as db_module
    from app.settings import get_settings

    async def wrapper():
        from app.db import init_db

        client_db = await init_db()
        try:
            await scenario()
        finally:
            await client_db.drop_database(db_name)
            db_module.close_db()

    try:
        asyncio.run(wrapper())
    finally:
        get_settings.cache_clear()
        db_module.close_db()


# --- settings ---


SIGN_IN_VARIABLES = (
    "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "WEB_ORIGIN",
    "OWNER_EMAIL", "SIGNUP_MODE", "COOKIE_SECURE", "API_DOCS",
)  # fmt: skip


def test_sign_in_settings_defaults(monkeypatch):
    for name in SIGN_IN_VARIABLES:
        monkeypatch.delenv(name, raising=False)
    s = Settings(_env_file=None)
    assert s.google_client_id == "" and s.google_client_secret == ""
    assert s.google_redirect_uri == "http://localhost:8000/api/auth/google/callback"
    assert s.web_origin == "http://localhost:3100"
    assert s.owner_email == ""
    assert s.signup_mode == "owner"
    assert s.cookie_secure is True
    assert s.api_docs is False
    assert s.google_configured is False
    assert Settings(_env_file=None, google_client_id="id").google_configured is False
    assert Settings(_env_file=None, google_client_id="id", google_client_secret="secret").google_configured is True


def test_sign_in_settings_read_the_environment(monkeypatch):
    for name in SIGN_IN_VARIABLES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("COOKIE_SECURE", "false")
    monkeypatch.setenv("API_DOCS", "true")
    monkeypatch.setenv("SIGNUP_MODE", "open")
    monkeypatch.setenv("OWNER_EMAIL", "owner@example.test")
    s = Settings(_env_file=None)
    assert s.cookie_secure is False
    assert s.api_docs is True
    assert s.signup_mode == "open"
    assert s.owner_email == "owner@example.test"


# --- pure rules ---


def test_handle_rules():
    for bad in ("ab", "a" * 21, "Has Space", "naïve"):
        assert handle_problem(bad) == LENGTH_SENTENCE
    assert handle_problem("admin") == "This handle is not available."
    assert all(handle_problem(word) for word in RESERVED_HANDLES)  # none of them can be taken
    assert handle_problem("owner") == handle_problem("support") == "This handle is not available."
    for word in ("null", "undefined", "signin", "signout", "login", "privacy", "staff", "moderator", "system", "root", "panel_summary", "guest", "anonymous", "public", "private", "share", "saved", "make", "shelf", "read", "new", "mod", "team", "official", "account", "signup", "logout"):
        assert handle_problem(word) == "This handle is not available.", word
    assert "reader" not in RESERVED_HANDLES  # the fallback seed that handle_seed and free_handle hand out
    assert not {"sample", "sample_owner"} & RESERVED_HANDLES  # the test people
    assert handle_problem("reader") is None and handle_problem("sample") is None and handle_problem("sample_owner") is None
    assert handle_problem("sample_1") is None
    assert handle_problem("a" * 20) is None
    assert normalize_handle(" @Sample ") == "sample"
    assert HANDLE_CHANGE_DAYS == 30


def test_handle_seed():
    assert handle_seed("Sample Reader") == "sample_reader"
    assert handle_seed("李") == "reader"
    assert handle_seed("Admin") == "reader"
    assert handle_seed("ab") == "reader"
    assert handle_seed("José Núñez") == "jos_n_ez"  # non-ASCII letters are dropped, not transliterated
    long = handle_seed("a" * 40)
    assert long == "a" * 16
    assert handle_problem(handle_seed("Mary-Jane O'Neil the Third")) is None


def test_handle_seed_never_hands_out_a_reserved_word():
    for name in ("Admin", "Root", "Null", "NULL", "Undefined", "  Guest ", "Panel Summary", "panel_summary", "System!", "Read", "New"):
        seed = handle_seed(name)
        assert seed not in RESERVED_HANDLES and handle_problem(seed) is None, name
    for word in RESERVED_HANDLES:
        assert handle_seed(word) not in RESERVED_HANDLES
        assert handle_seed(word.title()) not in RESERVED_HANDLES


@needs_mongo
def test_free_handle_never_returns_a_reserved_word(tmp_path, monkeypatch):
    async def scenario():
        for name in ("Admin", "Root", "Null", "root", "null", "Staff", "panel_summary"):
            for seed in (name, handle_seed(name)):
                handle = await free_handle(seed)
                assert handle not in RESERVED_HANDLES and handle_problem(handle) is None, seed
        for word in RESERVED_HANDLES:
            assert await free_handle(word) not in RESERVED_HANDLES

    _run(monkeypatch, tmp_path, scenario)


def test_role_for(monkeypatch):
    from app.settings import get_settings

    monkeypatch.setenv("OWNER_EMAIL", "owner@example.test")
    get_settings.cache_clear()
    try:
        assert role_for("Owner@Example.Test") == "owner"
        assert role_for("reader@example.test") == "member"
        monkeypatch.setenv("OWNER_EMAIL", "")
        get_settings.cache_clear()
        assert role_for("owner@example.test") == "member"
        assert role_for("") == "member"
    finally:
        get_settings.cache_clear()


# --- with a database ---


@needs_mongo
def test_the_sample_people_and_the_view(tmp_path, monkeypatch):
    async def scenario():
        owner = await make_user("owner")
        reader = await make_user()
        assert (owner.name, owner.email, owner.handle, owner.role) == ("Sample Owner", "owner@example.test", "sample_owner", "owner")
        assert (reader.name, reader.email, reader.handle, reader.role) == ("Sample Reader", "reader@example.test", "sample", "member")
        assert (reader.default_visibility, reader.welcomed, reader.free_pages_used, reader.google_sub) == ("public", False, 0, None)
        custom = await make_user(email="two@example.test", handle="two", google_sub="g-2", welcomed=True)
        assert (custom.email, custom.handle, custom.google_sub, custom.welcomed) == ("two@example.test", "two", "g-2", True)
        assert user_view(reader, START) == {
            "id": str(reader.id),
            "name": "Sample Reader",
            "handle": "sample",
            "email": "reader@example.test",
            "role": "member",
            "default_visibility": "public",
            "welcomed": False,
            "handle_can_change_on": None,
        }

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_free_handle_skips_a_taken_one(tmp_path, monkeypatch):
    async def scenario():
        assert await free_handle("sample") == "sample"
        await make_user()  # takes "sample"
        for _ in range(20):
            handle = await free_handle("sample")
            assert handle != "sample" and handle.startswith("sample")
            assert 2 <= len(handle) - len("sample") <= 4 and handle[len("sample"):].isdigit()
            assert handle_problem(handle) is None
        await make_user(email="long@example.test", handle="a" * 16)
        for _ in range(20):
            handle = await free_handle("a" * 16)
            assert len(handle) <= 20 and handle_problem(handle) is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_free_handle_always_fits_and_is_free(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import User

        assert await free_handle("a" * 20) == "a" * 20  # a free seed of 20 is returned as it is
        await make_user(email="x20@example.test", handle="a" * 20)
        handle = await free_handle("a" * 20)  # taken: cut so that the digits still fit in 20
        assert len(handle) <= 20 and handle_problem(handle) is None and handle.startswith("a" * 16)
        assert await free_handle(" @Fresh_Name ") == "fresh_name"  # the seed is normalised first
        for bad in ("naïve", "ab", "admin", "Has Space"):  # a seed that cannot be a handle becomes "reader"
            assert await free_handle(bad) == "reader"
        await make_user(email="r@example.test", handle="reader")
        for number in range(200):
            seed = ("a" * 20, "reader", "Sample", "x" * 17, "naïve")[number % 5]
            handle = await free_handle(seed)
            assert len(handle) <= 20 and handle_problem(handle) is None
            assert await User.find_one(User.handle == handle) is None
            if number % 2 == 0:  # keep taking them, so later calls meet many taken handles
                await make_user(email=f"n{number}@example.test", handle=handle)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_two_users_cannot_share_a_handle_or_an_email(tmp_path, monkeypatch):
    async def scenario():
        await make_user()
        with pytest.raises(DuplicateKeyError):
            await make_user(email="other@example.test")  # same handle
        with pytest.raises(DuplicateKeyError):
            await make_user(handle="other")  # same email
        # people without a Google id do not collide on it; two with the same id do
        await make_user(email="a@example.test", handle="aaa")
        await make_user(email="b@example.test", handle="bbb", google_sub="g-1")
        with pytest.raises(DuplicateKeyError):
            await make_user(email="c@example.test", handle="ccc", google_sub="g-1")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_other_collections_exist_with_their_indexes(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import AuthFlow, Session, User

        flows = await AuthFlow.get_motor_collection().index_information()
        assert any(i.get("expireAfterSeconds") == 600 for i in flows.values())
        sessions = await Session.get_motor_collection().index_information()
        assert any(i.get("expireAfterSeconds") == 0 and i["key"] == [("expires_at", 1)] for i in sessions.values())
        assert any(i["key"] == [("user_id", 1)] for i in sessions.values())
        users = await User.get_motor_collection().index_information()
        assert {tuple(i["key"][0]) for i in users.values() if i.get("unique")} == {("email", 1), ("handle", 1), ("google_sub", 1)}

        await Session(id="a" * 64, user_id="u1", expires_at=START).insert()
        await AuthFlow(id="state", flow_hash="h", code_verifier="v", nonce="n", next="/").insert()
        assert (await Session.get("a" * 64)).user_id == "u1"
        assert (await AuthFlow.get("state")).next == "/"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import User

        user = await make_user()
        await make_user("owner")
        assert user.handle_changed_at is None

        await change_handle(user, "sample", START)  # the same handle: nothing happens
        assert user.handle_changed_at is None

        await change_handle(user, " @Sample_Two ", START)  # the first change is free
        assert user.handle == "sample_two" and user.handle_changed_at == START
        stored = await User.get(user.id)  # read back from the database
        assert stored.handle == "sample_two"
        assert user_view(stored, START)["handle_can_change_on"] == "2027-01-19"

        for person in (user, stored):  # a fresh object and one read back behave the same
            with pytest.raises(HandleError) as same_day:
                await change_handle(person, "sample_three", START)
            assert same_day.value.reason == "You can change your handle again on 19 January 2027."
            with pytest.raises(HandleError) as day_29:  # 23:59 on day 29 is still too early
                await change_handle(person, "sample_three", DAY_29_LATE)
            assert day_29.value.reason == "You can change your handle again on 19 January 2027."
        assert (await User.get(user.id)).handle == "sample_two"

        assert user_view(stored, DAY_29_LATE)["handle_can_change_on"] == "2027-01-19"
        day_30 = DAY_30_START  # the whole day counts: 00:00 on day 30 is allowed
        assert user_view(stored, day_30)["handle_can_change_on"] is None
        with pytest.raises(HandleError) as taken:
            await change_handle(stored, "sample_owner", day_30)
        assert taken.value.reason == "This handle is taken."
        with pytest.raises(HandleError) as reserved:
            await change_handle(stored, "admin", day_30)
        assert reserved.value.reason == "This handle is not available."
        with pytest.raises(HandleError) as short:
            await change_handle(stored, "ab", day_30)
        assert short.value.reason == LENGTH_SENTENCE
        assert stored.handle == "sample_two"

        await change_handle(stored, "sample_three", day_30)  # day 30 is allowed
        assert stored.handle == "sample_three" and stored.handle_changed_at == day_30
        again = await User.get(user.id)
        assert again.handle == "sample_three" and again.handle_changed_at == day_30
        assert again.handle_changed_at.tzinfo is not None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle_accepts_naive_dates(tmp_path, monkeypatch):
    # A driver that is not told to return aware datetimes gives naive ones: they are UTC.
    async def scenario():
        from app.documents import User

        user = await make_user()
        user.handle_changed_at = datetime(2026, 12, 20, 12, 0)  # naive
        await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"handle_changed_at": user.handle_changed_at}})
        assert user_view(user, DAY_29_LATE.replace(tzinfo=None))["handle_can_change_on"] == "2027-01-19"
        with pytest.raises(HandleError) as early:
            await change_handle(user, "sample_two", DAY_29_LATE.replace(tzinfo=None))  # naive now too
        assert early.value.reason == "You can change your handle again on 19 January 2027."
        await change_handle(user, "sample_two", DAY_30_START.replace(tzinfo=None))
        assert user.handle == "sample_two"
        assert (await User.get(user.id)).handle == "sample_two"
        assert user_view(user, DAY_30_START.replace(tzinfo=None))["handle_can_change_on"] == "2027-02-18"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle_race_is_a_plain_refusal(tmp_path, monkeypatch):
    async def scenario():
        from app import accounts
        from app.documents import User

        user = await make_user()
        await make_user("owner")  # already holds "sample_owner"

        async def missed(handle):  # the check runs before the other person's save: it finds nothing
            return False

        monkeypatch.setattr(accounts, "_handle_taken", missed)
        with pytest.raises(HandleError) as lost:
            await change_handle(user, "sample_owner", START)
        assert lost.value.reason == "This handle is taken."
        assert (await User.get(user.id)).handle == "sample"
        assert (await User.get(user.id)).handle_changed_at is None
        assert user.handle == "sample" and user.handle_changed_at is None

        await change_handle(user, "sample_two", START)  # a free handle still works through the same path

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle_writes_only_its_two_fields(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import User

        stale = await make_user()
        other = await User.get(stale.id)
        other.welcomed = True
        await other.save()
        await change_handle(stale, "sample_two", START)  # `stale` still says welcomed=False
        stored = await User.get(stale.id)
        assert stored.handle == "sample_two" and stored.welcomed is True

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle_notices_a_deleted_account(tmp_path, monkeypatch):
    async def scenario():
        from app.documents import User

        user = await make_user()
        await User.get_motor_collection().delete_one({"_id": user.id})  # the account is gone
        with pytest.raises(HandleError) as gone:
            await change_handle(user, "sample_two", START)
        assert gone.value.reason == "This account no longer exists."
        assert user.handle == "sample" and user.handle_changed_at is None  # the object is left as it was
        assert await User.find_all().count() == 0  # and nothing was brought back

    _run(monkeypatch, tmp_path, scenario)


def test_free_handle_stops_after_fifty_tries_and_falls_back(monkeypatch):
    from app import accounts

    asked = []

    async def taken(handle):  # everything is taken except "reader" and six digits
        asked.append(handle)
        return not re.fullmatch(r"reader\d{6}", handle)

    monkeypatch.setattr(accounts, "_handle_taken", taken)
    handle = asyncio.run(free_handle("sample"))
    assert re.fullmatch(r"reader\d{6}", handle) and len(handle) <= 20 and handle_problem(handle) is None
    assert len(asked) <= 1 + 50 + 1  # the seed, fifty tries with digits, the fallback


def test_free_handle_checks_the_fallback_too(monkeypatch):
    from app import accounts

    asked = []

    async def taken(handle):  # the first 52 questions get "taken": the seed, 50 tries, one fallback
        asked.append(handle)
        return len(asked) <= 52

    monkeypatch.setattr(accounts, "_handle_taken", taken)
    handle = asyncio.run(free_handle("sample"))
    assert re.fullmatch(r"reader\d{6}", handle) and len(asked) == 53 and asked[-1] == handle
    assert all(re.fullmatch(r"reader\d{6}", name) for name in asked[-2:])  # both fallback tries were asked


# --- the one name rule ---

_BAD_NAMES = ["", "   ", "\t \n", "x" * 41, "bad\x07name", "two\nlines", "a\x7fb", "nul\x00", "ab\ud83dc", "\udc00", "x\ud800"]


@pytest.mark.parametrize("raw", _BAD_NAMES)
def test_valid_name_refuses_what_the_profile_refuses(raw):
    assert valid_name(raw) is None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("Kit", "Kit"), ("  Kit Reader  ", "Kit Reader"), ("x" * 40, "x" * 40), (" \u00e9 " + "y" * 37 + " ", "\u00e9 " + "y" * 37), ("\U0001f600 ok", "\U0001f600 ok")],
)
def test_valid_name_gives_the_trimmed_name(raw, expected):
    assert valid_name(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("  Sample Reader  ", "Sample Reader"),
        ("Ka\x07te\ud83d Reader\x7f", "Kate Reader"),
        ("two\nlines\x00", "twolines"),
        ("\x00\x01  ", "Reader"),
        ("\ud800\udfff", "Reader"),
        ("", "Reader"),
        (None, "Reader"),
        ("A" * 39 + "\x07" + "B" * 5, "A" * 39 + "B"),  # the bad character goes before the cut
        ("Abcdefghij " * 6, ("Abcdefghij " * 6)[:40].strip()),
    ],
)
def test_clean_name_for_a_google_name(raw, expected):
    assert clean_name(raw) == expected
    assert valid_name(clean_name(raw)) == clean_name(raw)  # a stored name always passes the profile rule


@needs_mongo
def test_change_handle_loses_a_race_with_another_change(tmp_path, monkeypatch):
    # Two changes sent at once both read "never changed". The one that writes second must be refused with
    # the cooldown sentence, and only one change is stored.
    async def scenario():
        from app import accounts
        from app.documents import User

        user = await make_user()
        real = accounts._handle_taken

        async def interleaved(handle):
            taken = await real(handle)
            await User.get_motor_collection().update_one(  # the other request's change lands now
                {"_id": user.id}, {"$set": {"handle": "racer", "handle_changed_at": START}}
            )
            return taken

        monkeypatch.setattr(accounts, "_handle_taken", interleaved)
        with pytest.raises(HandleError) as lost:
            await change_handle(user, "sample_two", START + timedelta(minutes=1))
        assert lost.value.reason == "You can change your handle again on 19 January 2027."
        row = await User.get(user.id)
        assert (row.handle, row.handle_changed_at) == ("racer", START)  # only the first change is stored
        assert user.handle == "sample" and user.handle_changed_at is None  # the object is left as it was

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_change_handle_lost_race_with_a_delete_says_the_account_is_gone(tmp_path, monkeypatch):
    async def scenario():
        from app import accounts
        from app.documents import User

        user = await make_user()

        async def interleaved(handle):
            await User.get_motor_collection().delete_one({"_id": user.id})
            return False

        monkeypatch.setattr(accounts, "_handle_taken", interleaved)
        with pytest.raises(HandleError) as gone:
            await change_handle(user, "sample_two", START)
        assert gone.value.reason == "This account no longer exists."

    _run(monkeypatch, tmp_path, scenario)
