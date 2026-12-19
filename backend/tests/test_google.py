"""The Google helpers: PKCE, the sign-in address, the id token, the code exchange and `next` (v0.4 step 2, task 3).

No database and no network: the token endpoint is an ``httpx.MockTransport``.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def google_settings(monkeypatch):
    from app.settings import get_settings

    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-client")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("GOOGLE_REDIRECT_URI", "https://api.example.test/api/auth/google/callback")
    get_settings.cache_clear()
    yield
    monkeypatch.undo()
    get_settings.cache_clear()


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def token(claims: dict | None = None, **overrides) -> str:
    """A three-part id token (the signature part is just a filler: it is never checked)."""
    payload = {
        "iss": "https://accounts.google.com",
        "aud": "test-client",
        "exp": int((NOW + timedelta(minutes=5)).timestamp()),
        "nonce": "nonce-1",
        "sub": "sub-1",
        "email": "reader@example.test",
        "email_verified": True,
        "name": "Sample Reader",
        "picture": "https://example.test/p.png",
    }
    payload.update(claims or {})
    payload.update(overrides)
    payload = {key: value for key, value in payload.items() if value is not ...}  # ... removes a claim
    return ".".join([_b64(b'{"alg":"RS256"}'), _b64(json.dumps(payload).encode()), _b64(b"signature")])


def read(raw: str, **kwargs):
    from app.google import read_id_token

    return read_id_token(raw, **{"nonce": "nonce-1", "now": NOW, **kwargs})


# --- PKCE and the address ---


def test_pkce_challenge_is_the_s256_of_the_verifier():
    from app.google import pkce_pair

    verifier, challenge = pkce_pair()
    assert len(verifier) == 64 and re.fullmatch(r"[A-Za-z0-9_-]{64}", verifier)
    assert challenge == _b64(hashlib.sha256(verifier.encode("ascii")).digest())
    assert "=" not in challenge and len(challenge) == 43
    assert pkce_pair()[0] != verifier


def test_auth_url_has_exactly_these_parts():
    from app.google import AUTH_URL, auth_url

    url = auth_url("state-1", "challenge-1", "nonce-1")
    assert url.startswith(AUTH_URL + "?")
    query = parse_qs(urlsplit(url).query, keep_blank_values=True)
    assert {key: values for key, values in query.items()} == {
        "client_id": ["test-client"],
        "redirect_uri": ["https://api.example.test/api/auth/google/callback"],
        "response_type": ["code"],
        "scope": ["openid email profile"],
        "state": ["state-1"],
        "nonce": ["nonce-1"],
        "code_challenge": ["challenge-1"],
        "code_challenge_method": ["S256"],
    }


def test_the_constants():
    from app import google

    assert google.AUTH_URL == "https://accounts.google.com/o/oauth2/v2/auth"
    assert google.TOKEN_URL == "https://oauth2.googleapis.com/token"
    assert google.ISSUERS == ("https://accounts.google.com", "accounts.google.com")
    assert google.SCOPES == "openid email profile"


# --- the id token ---


def test_read_id_token_accepts_a_good_token():
    claims = read(token())
    assert (claims.sub, claims.email, claims.email_verified, claims.name, claims.picture) == (
        "sub-1", "reader@example.test", True, "Sample Reader", "https://example.test/p.png",
    )  # fmt: skip
    assert read(token(iss="accounts.google.com")).sub == "sub-1"  # the second listed issuer
    bare = read(token(name=..., picture=...))  # name and picture are optional
    assert bare.name == "" and bare.picture is None


def test_read_id_token_accepts_a_padded_or_unpadded_payload():
    payload = json.dumps(
        {"iss": "accounts.google.com", "aud": "test-client", "exp": 4102444800, "nonce": "nonce-1", "sub": "s", "email": "a@example.test", "email_verified": True}
    ).encode()
    unpadded = _b64(payload)
    padded = unpadded + "=" * (-len(unpadded) % 4)
    assert read(".".join(["e30", unpadded, "x"])).sub == "s"
    assert read(".".join(["e30", padded, "x"])).sub == "s"


def _refused(raw: str, **kwargs):
    from app.google import GoogleError

    with pytest.raises(GoogleError) as caught:
        read(raw, **kwargs)
    return caught.value


def test_read_id_token_refuses_another_issuer():
    _refused(token(iss="https://accounts.google.com.example.test"))
    _refused(token(iss=...))


def test_read_id_token_refuses_another_audience():
    _refused(token(aud="someone-else"))
    _refused(token(aud=...))
    _refused(token(aud=None))


def test_the_audience_may_be_a_list_of_exactly_our_id():
    assert read(token(aud=["test-client"])).sub == "sub-1"
    _refused(token(aud=["test-client", "someone-else"]))  # more than one entry
    _refused(token(aud=["someone-else"]))
    _refused(token(aud=[]))
    _refused(token(aud=[["test-client"]]))
    _refused(token(aud=7))


def test_read_id_token_refuses_an_expired_token():
    now = int(NOW.timestamp())
    _refused(token(exp=now - 1))
    _refused(token(exp=now))  # not "after now"
    _refused(token(exp=...))
    _refused(token(exp="9999999999"))  # seconds since the epoch, as a number
    _refused(token(exp=True))
    _refused(token(exp=None))
    assert read(token(exp=now + 1)).sub == "sub-1"
    assert read(token(exp=float(now + 5))).sub == "sub-1"
    _refused(token(), now=NOW + timedelta(minutes=5))  # the default token ends five minutes after NOW


def test_read_id_token_refuses_another_nonce():
    _refused(token(nonce="other"))
    _refused(token(nonce=...))
    _refused(token(), nonce="other")
    _refused(token(nonce=""), nonce="")  # an empty nonce is never a match


@pytest.mark.parametrize("value", [False, ..., None, "true", "True", 1, "false"])
def test_read_id_token_needs_a_verified_email_that_is_the_boolean_true(value):
    _refused(token(email_verified=value))


@pytest.mark.parametrize("email", ["\u212aate@example.test", "k\u00fcnstler@example.test", " \u212aate@example.test ", "kate@exampl\u0435.test", "kate@example.test\u200b", "\u00a0kate@example.test", "kate@example.test\u3000", "\u2028kate@example.test", "kate@example.test\u0085"])
def test_an_email_that_is_not_plain_ascii_is_refused(email):
    # "\u212a" (the Kelvin sign) lower-cases to a plain "k": it must never be folded into an ASCII address
    _refused(token(email=email))
    assert read(token(email=" Kate@example.test ")).email == "Kate@example.test"


def test_read_id_token_needs_sub_and_email():
    for claim in ("sub", "email"):
        _refused(token(**{claim: ...}))
        _refused(token(**{claim: ""}))
        _refused(token(**{claim: None}))
        _refused(token(**{claim: 5}))


@pytest.mark.parametrize(
    "raw",
    ["", "not a token", "a.b", "a.b.c.d", "a..c", "...", "e30.%%%.x", "e30.e30=.x", "e30.A.x", "e30.bm90IGpzb24.x", "e30.WzFd.x", "e30.bnVsbA.x", "e30.//79.x"],
)
def test_read_id_token_refuses_text_that_is_not_three_good_parts(raw):
    _refused(raw)


def test_read_id_token_errors_carry_no_token_text():
    secret_text = "private-looking-text"
    error = _refused(token(aud=secret_text, email="private@example.test"))
    assert secret_text not in str(error) and "private@example.test" not in str(error)


def test_the_comment_says_why_the_signature_is_not_checked():
    import app.google as google

    source = " ".join(open(google.__file__, encoding="utf-8").read().split())  # a comment may wrap lines
    assert "read only from the body of our own TLS request to Google's token endpoint in the same call, never from the browser" in source


# --- the code exchange ---


def _exchange(handler):
    from app.google import exchange_code

    return asyncio.run(exchange_code("the-code", "the-verifier", transport=httpx.MockTransport(handler)))


def test_exchange_code_posts_the_form_and_returns_the_id_token():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["method"], seen["url"] = request.method, str(request.url)
        seen["type"] = request.headers["content-type"]
        seen["form"] = parse_qs(request.content.decode(), keep_blank_values=True)
        return httpx.Response(200, json={"id_token": "the.id.token", "access_token": "unused"})

    assert _exchange(handler) == "the.id.token"
    assert seen["method"] == "POST" and seen["url"] == "https://oauth2.googleapis.com/token"
    assert seen["type"].startswith("application/x-www-form-urlencoded")
    assert seen["form"] == {
        "grant_type": ["authorization_code"],
        "code": ["the-code"],
        "code_verifier": ["the-verifier"],
        "client_id": ["test-client"],
        "client_secret": ["test-secret"],
        "redirect_uri": ["https://api.example.test/api/auth/google/callback"],
    }


def test_exchange_code_uses_a_ten_second_timeout(monkeypatch):
    import app.google as google

    seen = {}
    real = httpx.AsyncClient

    def spy(*args, **kwargs):
        seen["timeout"] = kwargs.get("timeout")
        return real(*args, **kwargs)

    monkeypatch.setattr(google.httpx, "AsyncClient", spy)
    _exchange(lambda request: httpx.Response(200, json={"id_token": "t"}))
    assert seen["timeout"] == 10.0


SECRET_BODY = "client_secret=test-secret and some-private-detail"


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(400, json={"error": "invalid_grant", "error_description": SECRET_BODY}),
        httpx.Response(500, text=SECRET_BODY),
        httpx.Response(201, json={"id_token": "t"}),  # only 200 is an answer
        httpx.Response(302, headers={"location": "https://example.test/"}),
        httpx.Response(200, text="<html>" + SECRET_BODY + "</html>"),  # not JSON
        httpx.Response(200, json=["id_token"]),  # JSON, but not an object
        httpx.Response(200, json={"access_token": SECRET_BODY}),  # no id_token
        httpx.Response(200, json={"id_token": ""}),
        httpx.Response(200, json={"id_token": 5}),
        httpx.Response(200, content=b"\xff\xfe" + SECRET_BODY.encode()),
    ],
)
def test_exchange_code_refuses_any_other_answer_without_quoting_it(answer):
    from app.google import GoogleError

    with pytest.raises(GoogleError) as caught:
        _exchange(lambda request: answer)
    message = str(caught.value)
    assert "private-detail" not in message and "test-secret" not in message and "invalid_grant" not in message
    assert caught.value.__cause__ is None and (caught.value.__context__ is None or caught.value.__suppress_context__)


@pytest.mark.parametrize("error", [httpx.ReadTimeout("took too long: test-secret"), httpx.ConnectTimeout("t"), httpx.ConnectError("no route: test-secret"), httpx.RemoteProtocolError("x")])
def test_exchange_code_turns_a_timeout_or_network_error_into_google_error(error):
    from app.google import GoogleError

    def handler(request):
        raise error

    with pytest.raises(GoogleError) as caught:
        _exchange(handler)
    assert "test-secret" not in str(caught.value) and caught.value.__cause__ is None


# --- next ---


SAFE_NEXT = [
    ("/books/abc?x=1", "/books/abc?x=1"),
    ("/", "/"),
    ("/a/b/c#frag", "/a/b/c#frag"),
    ("/" + "a" * 511, "/" + "a" * 511),  # 512 long is the most
    (None, "/"),
    ("", "/"),
    ("//example.test", "/"),
    ("//", "/"),
    ("https://example.test", "/"),
    ("http://example.test/x", "/"),
    ("/\\example.test", "/"),
    ("/a\\b", "/"),
    ("/a\nb", "/"),
    ("/a\rb", "/"),
    ("/a\tb", "/"),
    ("/a\x00b", "/"),
    ("/a\x7fb", "/"),
    ("/a\n", "/"),  # a trailing newline is not an exception to the rule
    ("books", "/"),
    ("javascript:alert(1)", "/"),
    ("/" + "a" * 512, "/"),
    ("/" + "a" * 600, "/"),
    ("\\\\example.test", "/"),
    (" /books", "/"),
    ("/%2F%2Fexample.test", "/%2F%2Fexample.test"),  # a percent sign is only text to the browser's router
    # a "." or ".." segment can walk a browser out of the site's path ("/.//h" is "//h" once dots are removed)
    ("/.//h", "/"),
    ("/..//h", "/"),
    ("/a/../b", "/"),
    ("/./a", "/"),
    ("/.", "/"),
    ("/..", "/"),
    ("/a/..", "/"),
    ("/a/.?x=1", "/"),
    ("/%2e%2e//h", "/"),  # also after percent-decoding once
    ("/%2E%2E/h", "/"),
    ("/a/%2e/b", "/"),
    ("/a%2f..%2fb", "/"),
    ("/books/a.b", "/books/a.b"),  # only whole segments count
    ("/file.pdf", "/file.pdf"),
    ("/a/.hidden", "/a/.hidden"),
    ("/a/..b/c...", "/a/..b/c..."),
    ("/a?x=/../y", "/a?x=/../y"),  # the query and the fragment are not the path
    ("/a#/../y", "/a#/../y"),
    ("/%252e%252e/x", "/%252e%252e/x"),  # decoded once only: "%2e%2e" is plain text
]


@pytest.mark.parametrize("raw, expected", SAFE_NEXT)
def test_safe_next(raw, expected):
    from app.google import safe_next

    assert safe_next(raw) == expected


def test_safe_next_results_never_leave_the_site():
    from app.google import safe_next

    for raw, _expected in SAFE_NEXT:
        result = safe_next(raw)
        parts = urlsplit(result)
        assert result.startswith("/") and not result.startswith("//") and parts.scheme == "" and parts.netloc == ""
    assert safe_next(12345) == "/"  # not text at all
