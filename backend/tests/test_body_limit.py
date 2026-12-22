"""Only an upload may have a large body.

FastAPI reads and parses a body before any route or dependency runs, so the limit has to sit before it. The
calls are raw ASGI where the body matters: they choose the headers and the chunks, and count how often the
body was asked for. The database tests need a MongoDB at $TEST_MONGODB_URL and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import json
from itertools import repeat

import pytest

from helpers import ORIGIN, api_client, owner_client, run_scenario
from test_ownership import _insert_book, _pdf
from test_preflight import needs_mongo

OWNER = "owner@example.test"
TOO_LARGE = {"detail": "That request is too large."}
SMALL = 64 * 1024  # written out, so that a change of the constant is seen here
CHUNK = 16 * 1024
MANY = 32  # chunks: far past the limit, and a run with no limit still ends
VISIBILITY = f"/books/{'a' * 24}/visibility"
JSON_TYPE = {"content-type": "application/json"}
CHUNKED = {"transfer-encoding": "chunked"}


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_body", OWNER_EMAIL=OWNER)


class _Answer:
    def __init__(self, sent: list[dict], asked: int):
        start = sent[0]
        self.status = start["status"]
        self.headers = {key.decode(): value.decode() for key, value in start["headers"]}
        self.body = b"".join(message.get("body", b"") for message in sent[1:])
        self.asked = asked

    def json(self):
        return json.loads(self.body)


async def _call(app, path: str, headers: dict, chunks=(), *, method: str = "POST", origin: str = ORIGIN) -> _Answer:
    """One request. Every ask for the body takes the next of `chunks`."""
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
        "path": path, "raw_path": path.encode(), "root_path": "", "query_string": b"",
        "headers": [(k.encode(), v.encode()) for k, v in {"origin": origin, **headers}.items()],
        "client": ("127.0.0.1", 1), "server": ("api", 80),
    }
    left, asked, sent, ahead = iter(chunks), 0, [], []

    async def receive():  # nothing is taken from `chunks` until the body is asked for
        nonlocal asked
        asked += 1
        if asked == 1:
            ahead.append(next(left, None))
        chunk = ahead.pop()
        if chunk is None:
            return {"type": "http.disconnect"}
        ahead.append(next(left, None))
        return {"type": "http.request", "body": chunk, "more_body": ahead[0] is not None}

    async def send(message):
        sent.append(message)

    await app(scope, receive, send)
    return _Answer(sent, asked)


def _split(body: bytes) -> list[bytes]:
    return [body[at : at + CHUNK] for at in range(0, len(body), CHUNK)]


# --- through the API: no database, nothing gets as far as a route ---


def test_a_large_content_length_is_refused_unread():
    from app.main import app

    def unreadable():
        raise AssertionError("the body was read")
        yield b""

    answer = asyncio.run(_call(app, VISIBILITY, {**JSON_TYPE, "content-length": str(SMALL + 1)}, unreadable()))
    assert (answer.status, answer.json(), answer.asked) == (413, TOO_LARGE, 0)


def test_a_body_with_no_length_is_counted():
    from app.main import app

    answer = asyncio.run(_call(app, VISIBILITY, {**JSON_TYPE, **CHUNKED}, repeat(b" " * CHUNK, MANY)))
    assert (answer.status, answer.json()) == (413, TOO_LARGE)
    assert answer.asked == SMALL // CHUNK + 1  # the chunk that passes the limit is the last one asked for


@pytest.mark.parametrize(
    "headers",
    [{"content-length": "2", **CHUNKED}, {"content-length": "2"}, {"content-length": "-1"}, {"content-length": "1e3"}],
    ids=["length-and-chunked", "length-too-small", "negative", "not-decimal"],
)
def test_a_length_that_cannot_be_trusted_does_not_lift_the_limit(headers):
    from app.main import app

    answer = asyncio.run(_call(app, VISIBILITY, {**JSON_TYPE, **headers}, _split(b" " * (SMALL + 1))))
    assert (answer.status, answer.json()) == (413, TOO_LARGE)


@pytest.mark.parametrize(
    "method, path, content_type",
    [
        ("POST", "/upload", "application/x-www-form-urlencoded"),
        ("POST", "/upload", "application/json"),
        ("POST", "/upload", "multipart/mixed; boundary=x"),
        ("POST", "/upload/", "multipart/form-data; boundary=x"),
        ("POST", VISIBILITY, "multipart/form-data; boundary=x"),
        ("PUT", "/upload", "multipart/form-data; boundary=x"),
        ("POST", "/upload", "application/x-www-form-urlencoded; a=multipart/form-data"),
        ("GET", "/health", "application/json"),
    ],
)
def test_only_a_multipart_post_to_upload_may_be_large(method, path, content_type):
    from app.main import app

    headers = {"content-type": content_type, "content-length": str(SMALL + 1)}
    answer = asyncio.run(_call(app, path, headers, [b"x" * (SMALL + 1)], method=method))
    assert (answer.status, answer.json(), answer.asked) == (413, TOO_LARGE, 0)


def test_a_plain_form_to_upload_is_refused_when_large():
    from app.main import app

    headers = {"content-type": "application/x-www-form-urlencoded", **CHUNKED}
    answer = asyncio.run(_call(app, "/upload", headers, repeat(b"a=1&" * (CHUNK // 4), MANY)))
    assert (answer.status, answer.json()) == (413, TOO_LARGE)


def test_the_refusal_has_cors_headers():
    from app.main import app

    async def scenario():
        async with api_client(app) as api:
            return await api.post(VISIBILITY, content=b" " * (SMALL + 1), headers=JSON_TYPE)

    refused = asyncio.run(scenario())
    assert refused.status_code == 413
    assert refused.headers["access-control-allow-origin"] == ORIGIN
    assert refused.headers["access-control-allow-credentials"] == "true"


def test_a_write_from_another_site_is_refused_before_its_body_is_read():
    from app.main import app

    answer = asyncio.run(_call(app, VISIBILITY, {**JSON_TYPE, **CHUNKED}, repeat(b" " * CHUNK, MANY), origin="https://example.test"))
    assert (answer.status, answer.asked) == (403, 0)


def test_a_get_does_not_wait_for_a_body():
    from app.main import app

    answer = asyncio.run(_call(app, "/health", {}, method="GET"))
    assert (answer.status, answer.asked) == (200, 0)


# --- what the app behind the limit receives ---


def _behind_the_limit(
    headers: dict, messages: list[dict], reads: int, *, kind: str = "http", path: str = "/x"
) -> tuple[list[dict], int]:
    """The first `reads` messages the app behind the limit receives, and how many were taken from the server."""
    from app.body_limit import BodyLimitMiddleware

    got, taken = [], 0

    async def app(scope, receive, send):
        for _ in range(reads):
            got.append(await receive())

    async def receive():
        nonlocal taken
        taken += 1
        return messages[taken - 1]

    async def send(message):
        raise AssertionError(f"the limit answered: {message}")

    scope = {"type": kind, "method": "POST", "path": path, "headers": [(k.encode(), v.encode()) for k, v in headers.items()]}
    asyncio.run(BodyLimitMiddleware(app)(scope, receive, send))
    return got, taken


def _part(body: bytes, more: bool = True) -> dict:
    return {"type": "http.request", "body": body, "more_body": more}


def test_the_app_gets_the_whole_body_once_and_then_what_the_server_says():
    gone = {"type": "http.disconnect"}
    got, taken = _behind_the_limit(CHUNKED, [_part(b"ab"), _part(b""), _part(b"cd", False), gone], 2)
    assert got == [_part(b"abcd", False), gone] and taken == 4


def test_the_multipart_type_of_an_upload_is_read_in_any_letter_case():
    large = _part(b"x" * (SMALL + 1), False)
    headers = {"content-type": "Multipart/Form-Data; boundary=x", "content-length": str(SMALL + 1)}
    got, _ = _behind_the_limit(headers, [large], 1, path="/upload")
    assert got == [large]


def test_a_content_length_of_exactly_the_limit_passes():
    """One byte more is refused unread (above)."""
    whole = _part(b"x" * SMALL, False)
    got, _ = _behind_the_limit({"content-length": str(SMALL)}, [whole], 1)
    assert got == [whole]


def test_a_large_length_beside_chunked_is_not_believed():
    small = _part(b"ab", False)
    got, _ = _behind_the_limit({"content-length": str(SMALL + 1), **CHUNKED}, [small], 1)
    assert got == [small]


def test_a_disconnect_while_the_body_arrives_reaches_the_app():
    """The part that arrived is not passed on as if it were the whole body."""
    gone = {"type": "http.disconnect"}
    got, _ = _behind_the_limit(CHUNKED, [_part(b"ab"), gone], 1)
    assert got == [gone]


def test_a_websocket_passes_untouched():
    message = {"type": "websocket.receive", "bytes": b"x" * (SMALL + 1)}
    got, _ = _behind_the_limit({"content-length": str(SMALL + 1)}, [message], 1, kind="websocket")
    assert got == [message]


# --- with the database: what the routes do ---


@needs_mongo
def test_a_large_json_body_is_refused_before_it_is_parsed(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        async with await owner_client(app) as owner, api_client(app) as guest:
            book = await _insert_book(await User.find_one(User.role == "owner"), "public")
            path = f"/books/{book.id}/visibility"
            bodies = {
                "a field the route does not take": json.dumps({"visibility": "private", "x": "x" * SMALL}),
                "a body the route would accept": '{"visibility":"private"' + " " * SMALL + "}",
                "no JSON at all": "{" * (SMALL + 1),
            }
            for who in (guest, owner):
                for name, body in bodies.items():
                    refused = await who.post(path, content=body, headers=JSON_TYPE)
                    assert (refused.status_code, refused.json()) == (413, TOO_LARGE), name
                    assert len(refused.content) < 100, name
        assert (await LibraryBook.get(book.id)).visibility == "public"  # the route did not run

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_body_at_the_limit_reaches_the_route_whole(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import LibraryBook, User
        from app.main import app

        async with await owner_client(app) as owner:
            book = await _insert_book(await User.find_one(User.role == "owner"), "public")
            cookie = "; ".join(f"{name}={value}" for name, value in owner.cookies.items())
        start, end = b'{"visibility":"private"', b"}"
        body = start + b" " * (SMALL - len(start) - len(end)) + end
        assert len(body) == SMALL and len(_split(body)) > 1
        answer = await _call(app, f"/books/{book.id}/visibility", {**JSON_TYPE, **CHUNKED, "cookie": cookie}, _split(body))
        assert answer.status == 200, answer.body
        assert (await LibraryBook.get(book.id)).visibility == "private"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_multipart_upload_is_untouched(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        pdf = _pdf() + b"\n%" + b"x" * (4 * SMALL)
        async with await owner_client(app) as owner:
            added = await owner.post("/upload", files={"file": ("book.pdf", pdf, "application/pdf")})
        assert added.status_code == 200, added.text

    _run(monkeypatch, tmp_path, scenario)
