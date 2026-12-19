"""Sign in with Google, through the API (v0.4 step 2, task 3).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable. Google is never called: ``app.google.exchange_code`` is replaced by a fake that returns an id
token built here (or runs the real function against an ``httpx.MockTransport``).
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from helpers import api_client, make_user, run_scenario
from test_preflight import needs_mongo

WEB = "http://localhost:3100"
ENV = {
    "GOOGLE_CLIENT_ID": "test-client",
    "GOOGLE_CLIENT_SECRET": "test-secret",
    "OWNER_EMAIL": "owner@example.test",
    "COOKIE_SECURE": "false",
}
OWNER = {"sub": "sub-owner", "email": "owner@example.test", "name": "Sample Owner"}
READER = {"sub": "sub-reader", "email": "reader@example.test", "name": "Sample Reader"}


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_auth", **{**ENV, **env})


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def fake_id_token(nonce: str, **claims) -> str:
    payload = {
        "iss": "https://accounts.google.com",
        "aud": "test-client",
        "exp": int((datetime.now(timezone.utc) + timedelta(minutes=5)).timestamp()),
        "nonce": nonce,
        "sub": "sub-owner",
        "email": "owner@example.test",
        "email_verified": True,
        "name": "Sample Owner",
        "picture": "https://example.test/owner.png",
    }
    payload.update(claims)
    return ".".join([_b64(b'{"alg":"RS256"}'), _b64(json.dumps(payload).encode()), _b64(b"signature")])


class FakeGoogle:
    """Stands in for ``app.google.exchange_code``. ``nonce`` is set by the test from the start address."""

    def __init__(self, monkeypatch, **claims):
        self.claims = claims or dict(OWNER)
        self.calls: list[tuple[str, str]] = []
        self.nonce = ""
        self.delay = 0.0
        self.error: BaseException | None = None
        monkeypatch.setattr("app.google.exchange_code", self)

    async def __call__(self, code, verifier, **_ignored):
        self.calls.append((code, verifier))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return fake_id_token(self.nonce, **self.claims)


class Flow:
    def __init__(self, response: httpx.Response):
        self.response = response
        self.location = response.headers["location"]
        self.query = parse_qs(urlsplit(self.location).query)
        self.state = self.query["state"][0]
        self.nonce = self.query["nonce"][0]
        self.challenge = self.query["code_challenge"][0]
        self.cookie = (cookies_of(response).get("__Host-ps_flow") or cookies_of(response)["ps_flow"]).value


def cookies_of(response: httpx.Response) -> dict:
    found = {}
    for header in response.headers.get_list("set-cookie"):
        jar = SimpleCookie()
        jar.load(header)
        found.update(jar)
    return found


async def begin(api, next_path=None, prefix="/auth") -> Flow:
    params = {} if next_path is None else {"next": next_path}
    response = await api.get(f"{prefix}/google/start", params=params)
    assert response.status_code == 302, response.text
    return Flow(response)


async def finish(api, flow: Flow, *, prefix="/auth", state=None, cookie=None, params=None, name="ps_flow"):
    query = {"state": flow.state if state is None else state, "code": "the-code"}
    query.update(params or {})
    query = {key: value for key, value in query.items() if value is not None}
    headers = {"Cookie": f"{name}={flow.cookie if cookie is None else cookie}".encode("utf-8")}  # bytes: a test value may not be ASCII
    return await api.get(f"{prefix}/google/callback", params=query, headers=headers)


async def sign_in_with(api, fake: FakeGoogle, next_path=None, prefix="/auth") -> tuple[Flow, httpx.Response]:
    flow = await begin(api, next_path, prefix)
    fake.nonce = flow.nonce
    return flow, await finish(api, flow, prefix=prefix)


def assert_answer(response, tail: str, flow_name: str = "ps_flow"):
    """The only kind of answer the callback gives: a 302 to our own site, with the flow cookie cleared."""
    assert response.status_code == 302, response.text
    location = response.headers["location"]
    assert location == WEB + tail, location
    assert cookies_of(response)[flow_name]["max-age"] == "0"
    assert response.content == b""


async def users():
    from app.documents import User

    return await User.find_all().to_list()


# --- start ---


@needs_mongo
def test_start_without_google_settings_is_503(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app) as api:
            for prefix in ("/auth", "/api/auth"):
                response = await api.get(f"{prefix}/google/start")
                assert response.status_code == 503
                assert response.json() == {"detail": "Sign-in with Google is not set up on this server."}
                assert "set-cookie" not in response.headers
        from app.documents import AuthFlow

        assert await AuthFlow.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario, GOOGLE_CLIENT_ID="", GOOGLE_CLIENT_SECRET="")


@needs_mongo
def test_start_with_only_half_of_the_settings_is_503(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app) as api:
            assert (await api.get("/auth/google/start")).status_code == 503

    _run(monkeypatch, tmp_path, scenario, GOOGLE_CLIENT_SECRET="")


@needs_mongo
def test_start_redirects_to_google_and_keeps_the_flow(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        async with api_client(app) as api:
            response = await api.get("/auth/google/start", params={"next": "/books/abc"})
        assert response.status_code == 302
        assert response.headers["cache-control"] == "no-store"
        flow = Flow(response)
        assert response.headers["location"].startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        assert flow.query["client_id"] == ["test-client"]
        assert flow.query["redirect_uri"] == ["http://localhost:8000/api/auth/google/callback"]  # the setting
        assert flow.query["response_type"] == ["code"] and flow.query["code_challenge_method"] == ["S256"]
        assert flow.query["scope"] == ["openid email profile"]
        assert len(flow.state) >= 43 and flow.state != flow.nonce and flow.cookie not in flow.location

        rows = await AuthFlow.find_all().to_list()
        assert len(rows) == 1
        row = rows[0]
        assert row.id == flow.state and row.nonce == flow.nonce and row.next == "/books/abc"
        assert row.flow_hash == hashlib.sha256(flow.cookie.encode()).hexdigest() and row.flow_hash != flow.cookie
        assert len(row.code_verifier) == 64
        assert flow.challenge == _b64(hashlib.sha256(row.code_verifier.encode()).digest())
        for secret in (row.code_verifier, flow.cookie):  # nothing the browser can see carries them
            assert secret not in response.headers["location"]

        morsel = cookies_of(response)["ps_flow"]
        assert morsel["httponly"] and morsel["samesite"].lower() == "lax" and morsel["path"] == "/"
        assert morsel["max-age"] == "600" and not morsel["secure"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_flow_cookie_is_secure_when_the_setting_says_so(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app) as api:
            flow = await begin(api)
        morsel = cookies_of(flow.response)["__Host-ps_flow"]  # host-only name while cookies are Secure
        assert morsel["secure"] and morsel["path"] == "/" and not morsel["domain"] and "ps_flow" not in cookies_of(flow.response)

    _run(monkeypatch, tmp_path, scenario, COOKIE_SECURE="true")


@needs_mongo
def test_host_only_cookie_names_through_a_whole_sign_in(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api)
            fake.nonce = flow.nonce
            plain = await finish(api, flow, name="ps_flow")  # the old name is not the flow cookie any more
            assert_answer(plain, "/?signin=failed", flow_name="__Host-ps_flow")
            assert "__Host-ps_session" not in cookies_of(plain)
            flow = await begin(api)
            fake.nonce = flow.nonce
            done = await finish(api, flow, name="__Host-ps_flow")
            assert_answer(done, "/", flow_name="__Host-ps_flow")
            session = cookies_of(done)["__Host-ps_session"]
            assert session["secure"] and session["path"] == "/" and not session["domain"] and session["httponly"]
            assert "ps_session" not in cookies_of(done) and "ps_flow" not in cookies_of(done)
            assert cookies_of(done)["__Host-ps_flow"]["max-age"] == "0"  # cleared under the same name

    _run(monkeypatch, tmp_path, scenario, COOKIE_SECURE="true")


@needs_mongo
def test_start_never_builds_an_address_from_the_request(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app) as api:
            response = await api.get(
                "/auth/google/start",
                headers={"Host": "evil.example.test", "X-Forwarded-Host": "evil.example.test", "X-Forwarded-Proto": "https", "Forwarded": "host=evil.example.test"},
            )
        flow = Flow(response)
        assert flow.query["redirect_uri"] == ["http://localhost:8000/api/auth/google/callback"]
        assert "evil" not in response.headers["location"]

    _run(monkeypatch, tmp_path, scenario)


def test_the_router_reads_nothing_about_the_address_from_the_request():
    source = Path(__file__).resolve().parents[1].joinpath("app", "api", "auth.py").read_text(encoding="utf-8")
    code = "\n".join(line for line in source.splitlines() if not line.lstrip().startswith("#")).lower()
    for forbidden in ("request.url", "base_url", "request.headers", "forwarded", "client.host", "url_for", "\"host\"", "request.scope"):
        assert forbidden not in code, f"app/api/auth.py must not use {forbidden!r}"


@needs_mongo
def test_start_stores_a_safe_next_only(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        async with api_client(app) as api:
            for raw in ("//evil.example.test", "https://evil.example.test", "/\\evil", "books", "/a\nb", "/" + "a" * 600):
                flow = await begin(api, raw)
                assert (await AuthFlow.get(flow.state)).next == "/"
            assert (await AuthFlow.get((await begin(api)).state)).next == "/"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_both_mount_points_answer(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            for prefix in ("/auth", "/api/auth"):
                response = await api.get(f"{prefix}/google/start")
                assert response.status_code == 302
                assert response.headers["location"].startswith("https://accounts.google.com/")
            flow = await begin(api, prefix="/api/auth")
            fake.nonce = flow.nonce
            done = await finish(api, flow, prefix="/api/auth")
            assert_answer(done, "/")
            assert "ps_session" in cookies_of(done)
            flow = await begin(api, prefix="/auth")
            fake.nonce = flow.nonce
            assert_answer(await finish(api, flow, prefix="/auth"), "/")

    _run(monkeypatch, tmp_path, scenario)


# --- callback: sign-in ---


@needs_mongo
def test_the_owner_signs_in(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app
        from app.sessions import session_user

        fake = FakeGoogle(monkeypatch, **OWNER)
        async with api_client(app) as api:
            flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/")
        session = cookies_of(response)["ps_session"]
        assert session.value and session["httponly"] and session["samesite"].lower() == "lax" and not session["secure"]
        people = await users()
        assert len(people) == 1
        person = people[0]
        assert person.role == "owner" and person.email == "owner@example.test" and person.google_sub == "sub-owner"
        assert person.handle == "sample_owner" and person.welcomed is False
        assert person.name == "Sample Owner" and person.picture_url == "https://example.test/owner.png"
        assert await AuthFlow.find_all().count() == 0  # the flow row is gone
        found = await session_user(session.value, datetime.now(timezone.utc))
        assert found is not None and found.id == person.id
        assert fake.calls and fake.calls[0][0] == "the-code"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_code_is_exchanged_with_the_stored_verifier(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api)
            verifier = (await AuthFlow.get(flow.state)).code_verifier
            fake.nonce = flow.nonce
            await finish(api, flow, params={"code": "code-from-google"})
        assert fake.calls == [("code-from-google", verifier)]
        assert flow.challenge == _b64(hashlib.sha256(verifier.encode()).digest())

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_next_brings_the_person_back(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake, "/books/abc")
            assert response.headers["location"].endswith("/books/abc")
            assert_answer(response, "/books/abc")
            _flow, response = await sign_in_with(api, fake, "/books/a?x=1#top")
            assert_answer(response, "/books/a?x=1#top")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_next_comes_from_the_stored_flow_never_from_the_callback_query(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            response = await finish(api, flow, params={"next": "https://evil.example.test/", "redirect": "https://evil.example.test/", "redirect_uri": "https://evil.example.test/"})
            assert_answer(response, "/books/abc")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_unsafe_next_in_the_stored_row_never_leaves_the_site(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        fake.nonce = "n-1"
        unsafe = ("//evil.example.test", "https://evil.example.test/", "/\\evil.example.test", "/.//evil.example.test", "evil", "", "/a\nb")
        async with api_client(app) as api:
            for number, raw in enumerate(unsafe):
                for params, tail in (({}, "/"), ({"error": "access_denied"}, "/?signin=failed")):
                    state, cookie = f"state-{number}-{len(params)}", f"cookie-{number}"
                    await AuthFlow(
                        id=state, flow_hash=hashlib.sha256(cookie.encode()).hexdigest(), code_verifier="v" * 64, nonce="n-1", next=raw
                    ).insert()
                    flow = Flow.__new__(Flow)  # only state and cookie are needed to call the callback
                    flow.state, flow.cookie = state, cookie
                    response = await finish(api, flow, params=params)
                    assert_answer(response, tail)
                    assert response.headers["location"].startswith(WEB + "/") and "evil" not in response.headers["location"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_stranger_is_turned_away_in_owner_mode(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch, **READER)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/?signin=closed")
        assert "ps_session" not in cookies_of(response)
        assert await users() == []
        from app.documents import Session

        assert await Session.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_closed_adds_to_the_query_of_next(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch, **READER)
        async with api_client(app) as api:
            assert_answer((await sign_in_with(api, fake, "/books/a?x=1"))[1], "/books/a?x=1&signin=closed")
            assert_answer((await sign_in_with(api, fake, "/books/a?x=1#top"))[1], "/books/a?x=1&signin=closed#top")
            assert_answer((await sign_in_with(api, fake, "/books/a?signin=failed&y=2"))[1], "/books/a?y=2&signin=closed")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_stranger_becomes_a_member_in_open_mode(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch, **READER)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/")
        assert "ps_session" in cookies_of(response)
        (person,) = await users()
        assert person.role == "member" and person.email == "reader@example.test" and person.welcomed is False
        assert person.name == "Sample Reader" and person.handle == "sample_reader"

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_the_same_google_person_signs_in_twice_as_one_user(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app
        from app.sessions import session_user

        fake = FakeGoogle(monkeypatch, **READER)
        async with api_client(app) as api:
            _f, first = await sign_in_with(api, fake)
            _f, second = await sign_in_with(api, fake)
        people = await users()
        assert len(people) == 1
        now = datetime.now(timezone.utc)
        one = await session_user(cookies_of(first)["ps_session"].value, now)
        two = await session_user(cookies_of(second)["ps_session"].value, now)
        assert one.id == two.id == people[0].id
        assert cookies_of(first)["ps_session"].value != cookies_of(second)["ps_session"].value

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_the_owner_row_made_before_sign_in_is_claimed(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        before = await make_user("owner")  # as the migration makes it: no google_sub
        assert before.google_sub is None
        fake = FakeGoogle(monkeypatch, **OWNER)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/")
        (person,) = await users()
        assert person.id == before.id and person.google_sub == "sub-owner" and person.role == "owner"
        assert person.handle == "sample_owner" and person.name == "Sample Owner"

    _run(monkeypatch, tmp_path, scenario)


# --- callback: refusals ---


@needs_mongo
def test_state_cannot_be_used_twice(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            assert_answer(await finish(api, flow), "/books/abc")
            again = await finish(api, flow)
            assert_answer(again, "/?signin=failed")  # the row is gone: next is "/"
            assert "ps_session" not in cookies_of(again)
        assert len(fake.calls) == 1 and len(await users()) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_two_simultaneous_callbacks_with_one_state_let_only_one_in(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Session
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        fake.delay = 0.05
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            answers = await asyncio.gather(*[finish(api, flow) for _ in range(5)])
        locations = sorted(answer.headers["location"] for answer in answers)
        assert all(answer.status_code == 302 for answer in answers)
        assert locations == sorted([WEB + "/books/abc"] + [WEB + "/?signin=failed"] * 4)
        assert sum("ps_session" in cookies_of(answer) for answer in answers) == 1
        assert len(fake.calls) == 1  # Google was asked once
        assert len(await users()) == 1 and await Session.find_all().count() == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_callback_without_the_flow_cookie_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            api.cookies.clear()  # the test client keeps cookies like a browser: this one has none
            response = await api.get("/auth/google/callback", params={"state": flow.state, "code": "c"})
            assert_answer(response, "/books/abc?signin=failed")
            assert "ps_session" not in cookies_of(response)
        assert fake.calls == [] and await users() == []
        assert await AuthFlow.find_all().count() == 0  # the state is spent

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_callback_with_another_browsers_flow_cookie_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            mine = await begin(api, "/books/abc")
            theirs = await begin(api)
            fake.nonce = mine.nonce
            response = await finish(api, mine, cookie=theirs.cookie)
            assert_answer(response, "/books/abc?signin=failed")
            assert fake.calls == [] and await users() == []
            fake.nonce = theirs.nonce  # and the other flow still works for its own browser
            assert_answer(await finish(api, theirs), "/")
            for junk in ("", "x", "ünï", "a" * 5000):
                flow = await begin(api)
                fake.nonce = flow.nonce
                assert_answer(await finish(api, flow, cookie=junk), "/?signin=failed")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_google_saying_no_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api, "/books/a?x=1")
            fake.nonce = flow.nonce
            response = await finish(api, flow, params={"error": "access_denied", "code": None})
            assert_answer(response, "/books/a?x=1&signin=failed")
            flow = await begin(api)
            response = await finish(api, flow, params={"error": "access_denied"})  # even with a code beside it
            assert_answer(response, "/?signin=failed")
            flow = await begin(api)
            assert_answer(await finish(api, flow, params={"code": None}), "/?signin=failed")  # no code at all
        assert fake.calls == [] and await users() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_unverified_email_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        for value in (False, "true", None):
            fake = FakeGoogle(monkeypatch, **{**OWNER, "email_verified": value})
            async with api_client(app) as api:
                _flow, response = await sign_in_with(api, fake)
            assert_answer(response, "/?signin=failed")
            assert "ps_session" not in cookies_of(response)
        assert await users() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_token_for_another_nonce_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api)
            fake.nonce = "not-the-nonce"
            assert_answer(await finish(api, flow), "/?signin=failed")
        assert await users() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_old_flow_row_is_refused_even_if_mongodb_has_not_removed_it(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import AuthFlow
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            old = datetime.now(timezone.utc) - timedelta(seconds=601)
            await AuthFlow.get_motor_collection().update_one({"_id": flow.state}, {"$set": {"created_at": old}})
            assert_answer(await finish(api, flow), "/books/abc?signin=failed")
            assert await AuthFlow.find_all().count() == 0 and await users() == []
            # a row just inside the limit still works
            flow = await begin(api, "/books/abc")
            fake.nonce = flow.nonce
            recent = datetime.now(timezone.utc) - timedelta(seconds=550)
            await AuthFlow.get_motor_collection().update_one({"_id": flow.state}, {"$set": {"created_at": recent}})
            assert_answer(await finish(api, flow), "/books/abc")
        assert fake.calls and len(fake.calls) == 1

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_callback_always_answers_a_302_to_our_own_site(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        FakeGoogle(monkeypatch)
        calls = [
            {},
            {"state": ""},
            {"state": "nonsense"},
            {"state": "x" * 5000},
            {"code": "only-a-code"},
            {"error": "access_denied"},
            {"error": "access_denied", "state": "nonsense", "next": "https://evil.example.test/"},
            {"state": "$ne", "code": "x"},
            {"state": "../../x", "code": "x"},
        ]
        async with api_client(app) as api:
            for prefix in ("/auth", "/api/auth"):
                for params in calls:
                    for headers in ({}, {"Cookie": "ps_flow=junk"}, {"Cookie": "ps_flow="}, {"Host": "evil.example.test"}):
                        response = await api.get(f"{prefix}/google/callback", params=params, headers=headers)
                        assert_answer(response, "/?signin=failed")
                        assert "ps_session" not in cookies_of(response)
            # the same name given twice, and the query as the browser might send it
            twice = await api.get("/auth/google/callback?state=a&state=b&code=1&code=2")
            assert_answer(twice, "/?signin=failed")
        assert await users() == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_unexpected_exception_is_a_plain_failure_and_is_logged_by_class_only(monkeypatch, tmp_path, caplog):
    async def scenario():
        from app.main import app

        caplog.set_level(logging.DEBUG)
        fake = FakeGoogle(monkeypatch)
        seen = []
        for error in (RuntimeError("secret-detail owner@example.test"), KeyError("secret-detail"), ValueError("secret-detail"), httpx.ConnectError("secret-detail")):
            fake.error = error
            caplog.clear()
            async with api_client(app) as api:
                flow, response = await sign_in_with(api, fake, "/books/a?x=1")
            assert_answer(response, "/books/a?x=1&signin=failed")
            ours = [record for record in caplog.records if record.name == "app.api.auth"]
            assert len(ours) == 1, [record.getMessage() for record in ours]  # one line: class name and outcome together
            assert ours[0].getMessage() == f"sign-in failed ({type(error).__name__})"
            seen.extend(f"{record.getMessage()} {record.exc_text or ''}" for record in caplog.records if not record.getMessage().startswith("HTTP Request: GET http://api/"))
            assert not any(record.exc_info for record in caplog.records if record.name.startswith("app")), "the traceback may hold request values"
            assert "ps_session" not in cookies_of(response)
        assert await users() == []
        text = "\n".join(seen)
        assert "secret-detail" not in text and "owner@example.test" not in text
        assert "RuntimeError" in text and "KeyError" in text

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_failure_after_the_person_is_found_is_still_a_plain_answer(monkeypatch, tmp_path):
    async def scenario():
        from app import accounts
        from app.main import app

        async def broken(claims, now):
            raise RuntimeError("secret-detail")

        monkeypatch.setattr(accounts, "person_from_google", broken)
        fake = FakeGoogle(monkeypatch)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/?signin=failed")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_google_error_is_a_plain_failure(monkeypatch, tmp_path):
    async def scenario():
        from app.google import GoogleError
        from app.main import app

        fake = FakeGoogle(monkeypatch)
        fake.error = GoogleError("Google did not accept the sign-in code.")
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake, "/books/abc")
        assert_answer(response, "/books/abc?signin=failed")
        assert "ps_session" not in cookies_of(response)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_member_row_in_owner_mode_is_turned_away_and_kept(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import User
        from app.main import app

        member = await make_user("member", google_sub="sub-reader")
        fake = FakeGoogle(monkeypatch, **READER)
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/?signin=closed")
        assert "ps_session" not in cookies_of(response)
        kept = await User.get(member.id)
        assert kept is not None and kept.handle == "sample" and kept.google_sub == "sub-reader"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_email_that_belongs_to_another_google_person_fails(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        await make_user("owner", google_sub="sub-real-owner")
        fake = FakeGoogle(monkeypatch, **{**OWNER, "sub": "sub-someone-else"})
        async with api_client(app) as api:
            _flow, response = await sign_in_with(api, fake)
        assert_answer(response, "/?signin=failed")
        assert "ps_session" not in cookies_of(response)
        (person,) = await users()
        assert person.google_sub == "sub-real-owner"

    _run(monkeypatch, tmp_path, scenario)


# --- logging ---


@needs_mongo
def test_nothing_private_is_logged(monkeypatch, tmp_path, caplog):
    async def scenario():
        import app.google as google
        from app.documents import AuthFlow
        from app.main import app

        caplog.set_level(logging.DEBUG)  # the root logger: every logger, httpx and httpcore included
        issued = {}

        async def through_httpx(code, verifier, **_ignored):
            # The real function, with Google's answer from a mock transport: httpx logs this request itself.
            issued["code"], issued["verifier"] = code, verifier
            body = {"id_token": raw_token(), "access_token": "tok-secret-access"}
            return await real_exchange(code, verifier, transport=httpx.MockTransport(lambda request: httpx.Response(200, json=body)))

        real_exchange = google.exchange_code
        token_text = {}

        def raw_token():
            token_text["id"] = fake_id_token(flow.nonce, **READER)
            return token_text["id"]

        monkeypatch.setattr(google, "exchange_code", through_httpx)
        async with api_client(app) as api:
            flow = await begin(api, "/books/abc")
            verifier = (await AuthFlow.get(flow.state)).code_verifier
            response = await finish(api, flow, params={"code": "4/the-google-code"})
        assert_answer(response, "/books/abc")
        session = cookies_of(response)["ps_session"].value
        assert issued == {"code": "4/the-google-code", "verifier": verifier}

        assert logging.getLogger("pymongo").getEffectiveLevel() >= logging.WARNING  # the driver quotes every query at DEBUG
        # httpx's own record of the TEST client's request to this app carries the query; that is the test
        # harness, not the server, so only it is left out. The server's own request to Google is checked.
        records = [r for r in caplog.records if not r.getMessage().startswith("HTTP Request: GET http://api/")]
        assert any(r.name == "httpx" and "oauth2.googleapis.com/token" in r.getMessage() for r in records)
        text = "\n".join(f"{r.name} {r.getMessage()} {r.exc_text or ''}" for r in records)
        for private in (
            "reader@example.test", "owner@example.test", "Sample Reader", "4/the-google-code", flow.state, flow.nonce,
            flow.cookie, verifier, session, "test-secret", "tok-secret-access", "sub-reader",
            token_text["id"], *token_text["id"].split("."),
        ):  # fmt: skip
            assert private not in text, f"a log record holds {private[:6]}..."

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")
