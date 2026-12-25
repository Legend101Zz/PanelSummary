"""What the API's own log holds of the address of a request (app/serve.py, app/main.py): never what stands under ``/cards/s/``.

That is the address of the preview picture of a secret link. The log stays for two weeks, and more people may read it than the link
was sent to. The second half runs the real start command, with a small app in place of ours: it needs no database.
"""

from __future__ import annotations

import logging
import os
import re
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote, unquote

import pytest

import app.main  # noqa: F401 — for the process that runs the small app below: the rules for the log there count too
from app.serve import _hide_the_secret, without_the_secret

CARD = "Kq7-Zt_0aB3xWm9RfYh2LsVd8UjNc5PgEi1TkQo4uXb"
BOOK = "0123456789abcdef01234567"
LETTER_BY_LETTER = "".join(f"%{ord(one):02X}" for one in CARD)

SECRET = {
    f"/cards/s/{CARD}.png": "/cards/s/(hidden)",
    f"//cards/s/{CARD}.png": "//cards/s/(hidden)",
    f"/cards//s/{CARD}.png": "/cards//s/(hidden)",
    f"/cards/s//{CARD}.png": "/cards/s/(hidden)",
    f"/api/cards/s/{CARD}.png": "/api/cards/s/(hidden)",
    f"/cards/s/{CARD}": "/cards/s/(hidden)",
    f"/cards/s/{CARD}.png/": "/cards/s/(hidden)",
    f"/cards/s/{CARD}.png?size=2": "/cards/s/(hidden)",
    f"/cards/s/{CARD}.png?part={BOOK}": "/cards/s/(hidden)",
    f"/cards/s/{CARD}.png?part={CARD}&part=/cards/m/{BOOK}.png": "/cards/s/(hidden)",
    f"/cards/m/{BOOK}/3.png?part={CARD}": f"/cards/m/{BOOK}/3.png?(hidden)",
    f"/cards/s/{CARD}.png{'x' * 20_000}": "/cards/s/(hidden)",
    f"/cards/s/a%0Ab%20{CARD}.png": "/cards/s/(hidden)",
    f"/cards/s/{LETTER_BY_LETTER}.png": "/cards/s/(hidden)",
    f"/cards/%73/{CARD}.png": "/cards/s/(hidden)",
    f"/%63ards/s/{CARD}.png": "/cards/s/(hidden)",
    f"/cards%2Fs%2F{CARD}.png": "/cards/s/(hidden)",
    f"/cards/%2573/{CARD}.png": "/cards/s/(hidden)",  # written in code twice
    f"/CARDS/S/{CARD}.png": "/CARDS/S/(hidden)",
    f"/cards/s?card={CARD}": "/cards/(hidden)",
    f"/cards/s/?{CARD}": "/cards/s/(hidden)",
    f"/cards?s={CARD}": "/cards?(hidden)",
    f"/cards/{CARD}.png": "/cards/(hidden)",
    f"/cards/m/{CARD}.png": "/cards/(hidden)",
    f"/cards/./s/{CARD}.png": "/cards/(hidden)",
    f"/cards./s/{CARD}.png": "/cards/(hidden)",
    f"/cards/m/../s/{CARD}.png": "/cards/(hidden)",
    f"/cards/m/{BOOK}.png/../../s/{CARD}.png": "/cards/(hidden)",
    f"/cards/m/{BOOK}.png?from=/cards/s/{CARD}.png": f"/cards/m/{BOOK}.png?(hidden)",
    f"/feed?next=/cards/s/{CARD}.png": "/feed?next=/cards/s/(hidden)",
    f"/feed?next=cards/s/{CARD}.png": "/feed?next=cards/s/(hidden)",
    f"/%250Acards/s/{CARD}.png": "/%0Acards/s/(hidden)",  # it makes no line of its own
}
OPEN = [
    "/", "/health", "/cards", f"/cards/m/{BOOK}.png", f"/cards/m/{BOOK}/3.png", f"//cards/m/{BOOK}.png", f"/books/{BOOK}/pdf/page/3?size=2",
    "/feed?after=caf%C3%A9%20%2F", "/books?title=postcards", "/upload%20",
]  # fmt: skip
ERROR = """Traceback (most recent call last):
  File "/app/backend/app/api/cards.py", line 17, in <module>
    from app import access, cards
ModuleNotFoundError: No module named 'app.cards'
"""


def _shows_it(text: str) -> bool:
    """Or a piece of it that is long enough to look for."""
    for _ in range(4):
        if any(CARD[at : at + 8].lower() in text.lower() for at in range(len(CARD) - 7)):
            return True
        text = unquote(text)
    return False


@pytest.mark.parametrize("address", SECRET, ids=lambda address: address.replace(CARD, "CARD")[:50])
def test_the_secret_part_is_hidden(address):
    assert without_the_secret(address) == SECRET[address] and not _shows_it(SECRET[address])
    logged = quote(unquote(address))  # as uvicorn writes a path: taken out of its code once, and put into it again
    assert not _shows_it(without_the_secret(logged))


@pytest.mark.parametrize("address", OPEN)
def test_every_other_address_stands_as_it_is(address):
    assert without_the_secret(address) == address


def test_an_address_written_in_code_many_times_takes_no_time():
    begun = time.process_time()
    for address in (f"/{'%25' * 20_000}", f"/%{'25' * 30_000}", "/cards" * 10_000, "cards/m/" * 10_000, f"/cards{'/' * 60_000}"):
        without_the_secret(address)
    assert time.process_time() - begun < 1


def test_a_fault_in_the_rule_hides_the_address_and_keeps_the_line():
    """What a filter raises comes out where uvicorn writes its line: the request would get no answer."""
    fault = f"/\udcff/cards/s/{CARD}.png"
    with pytest.raises(UnicodeEncodeError):
        without_the_secret(fault)
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d', ("127.0.0.1:5000", "GET", fault, "1.1", 200), None)
    assert _hide_the_secret(record) is True
    assert record.getMessage() == '127.0.0.1:5000 - "GET (hidden) HTTP/1.1" 200'


# --- the real command ---


async def small_app(scope, receive, send):
    """In place of ours. Every picture is "not here", and at one address it falls over."""
    if scope["type"] == "lifespan":
        while (await receive())["type"] != "lifespan.shutdown":
            await send({"type": "lifespan.startup.complete"})
        await send({"type": "lifespan.shutdown.complete"})
    elif scope["type"] == "websocket":
        await receive()
        await send({"type": "websocket.close"})
    elif scope["method"] == "PUT":
        raise RuntimeError("the database is away")
    else:
        await send({"type": "http.response.start", "status": 404, "headers": []})
        await send({"type": "http.response.body", "body": b""})


async def broken_app(scope, receive, send):
    await receive()
    await send({"type": "lifespan.startup.failed", "message": ERROR})


def _said(port: int, request: str) -> str:
    """The first line of the answer. By hand, for a client would put the address right."""
    with socket.create_connection(("127.0.0.1", port), timeout=10) as line:
        line.sendall(request.encode())
        return line.recv(1000).decode(errors="replace").partition("\r\n")[0]


def _start(app: str, log: Path, level: str = "info") -> subprocess.Popen:
    here = Path(__file__).parent
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(here), str(here.parent)])}
    command = [sys.executable, "-m", "app.serve", f"test_serve_log:{app}", "--port", "0", "--log-level", level]
    with log.open("wb") as out:
        return subprocess.Popen(command, cwd=here.parent, env=env, stdin=subprocess.DEVNULL, stdout=out, stderr=out)


@pytest.fixture(params=["info", "trace"])
def server(tmp_path, request):
    """Its port, and a function that stops it and gives all that it has said."""
    log = tmp_path / "log"
    process = _start("small_app", log, request.param)

    def words() -> str:
        return log.read_text(errors="replace")

    def stop() -> str:
        process.send_signal(signal.SIGINT)
        process.wait(timeout=20)
        return words()

    try:
        until = time.monotonic() + 60
        while not (found := re.search(r"running on http://127\.0\.0\.1:(\d+)", words())):
            assert process.poll() is None and time.monotonic() < until, words()
            time.sleep(0.05)
        yield int(found[1]), stop
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def test_the_log_of_the_real_command_does_not_hold_it(server):
    port, stop = server
    rest = "Host: api\r\nConnection: close\r\n\r\n"
    for address in (*SECRET, *OPEN):
        assert _said(port, f"GET {address} HTTP/1.1\r\n{rest}").split()[1] == "404", address
    secret = f"/cards/s/{CARD}.png"
    assert " 404" in _said(port, f"GET http://site.example.test{secret} HTTP/1.1\r\n{rest}")
    assert " 404" in _said(port, f"DELETE {secret} HTTP/1.1\r\n{rest}")
    assert " 500" in _said(port, f"PUT {secret} HTTP/1.1\r\n{rest}")
    for refused in (f"GET {secret} HTTP/9.9\r\n{rest}", f"GET {secret}\x01 HTTP/1.1\r\n{rest}", f"NO SUCH THING {secret} HTTP/1.1\r\n{rest}"):
        assert " 400" in _said(port, refused), refused
    upgrade = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==\r\n"
    assert " 403" in _said(port, f"GET {secret}?a=b HTTP/1.1\r\n{upgrade}Host: api\r\n\r\n")

    log = stop()
    assert not _shows_it(log), [line[:300] for line in log.splitlines() if _shows_it(line)][:5]
    lines = re.findall(r'"([A-Z]+) (\S+) HTTP/1\.1" (\d+) ', log)
    assert len(lines) == len(SECRET) + len(OPEN) + 3  # none is lost
    assert ("DELETE", "/cards/s/(hidden)", "404") in lines and ("PUT", "/cards/s/(hidden)", "500") in lines
    assert ("GET", f"/cards/m/{BOOK}/3.png", "404") in lines and ("GET", "/feed?after=caf%C3%A9%20%2F", "404") in lines
    assert '"WebSocket /cards/s/(hidden)" 403' in log and "RuntimeError: the database is away" in log
    assert "scope=" not in log and "< GET" not in log  # the trace is off (app/main.py), whatever level is asked for


def test_the_error_of_a_start_that_failed_is_told_whole(tmp_path):
    """It names our file cards.py, and that is no address."""
    process = _start("broken_app", tmp_path / "log")
    try:
        assert process.wait(timeout=60) == 3
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    assert ERROR in (tmp_path / "log").read_text()
