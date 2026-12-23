"""The real API, with a recorder around it: every request and every socket message the API receives is written to
PROOF_RECORDING before the app sees it: address, headers and body. Started as the API is: ``uvicorn recording_app:app``.

The product has no such recorder and must not get one.
"""

from __future__ import annotations

import os
from urllib.parse import unquote_to_bytes

import sitecustomize as guard

TEST_SOCKET = "/own-key-proof/socket"


class Recorder:
    def __init__(self, app, file: str):
        self.app = app
        self.file = os.open(file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)

    def write(self, title: str, *parts: bytes) -> None:
        left = memoryview(b"\n>>> " + title.encode() + b"\n" + b"".join(parts))
        while left:
            left = left[os.write(self.file, left) :]

    def write_head(self, scope) -> None:
        address = scope.get("raw_path") or scope["path"].encode()
        if scope.get("query_string"):
            address += b"?" + scope["query_string"]
        headers = b"".join(name + b": " + value + b"\n" for name, value in scope["headers"])
        self.write(f"{scope['type']} {scope.get('method', 'socket')}", address, b"\n", unquote_to_bytes(address), b"\n", headers)

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            self.write_head(scope)
            receive = await self.whole_body(receive)
        elif scope["type"] == "websocket":
            self.write_head(scope)
            receive = self.each_message(receive)
        await self.app(scope, receive, send)

    async def whole_body(self, receive):
        """The body is read to its end here, also one that the app would refuse unread, and then handed on."""
        messages, body = [], []
        while True:
            message = await receive()
            messages.append(message)
            body.append(message.get("body", b""))
            if message["type"] != "http.request" or not message.get("more_body"):
                break
        if any(body):
            self.write("body", *body)
        messages.reverse()

        async def replayed():
            return messages.pop() if messages else await receive()

        return replayed

    def each_message(self, receive):
        async def recorded():
            message = await receive()
            for part in ("text", "bytes", "reason"):  # the reason comes with the end of a socket
                if message.get(part):
                    content = message[part]
                    self.write(f"socket {part}", content.encode() if isinstance(content, str) else content)
            return message

        return recorded


def with_test_socket(app):
    """The app, and one socket address of the proof's own: every run sends it a text and some bytes, so the recorder is
    tested with socket messages although the product has no socket yet."""

    async def either(scope, receive, send) -> None:
        if scope["type"] != "websocket" or scope["path"] != TEST_SOCKET:
            await app(scope, receive, send)
            return
        await receive()  # "websocket.connect"
        await send({"type": "websocket.accept"})
        while (await receive())["type"] != "websocket.disconnect":
            await send({"type": "websocket.send", "text": "received"})

    return either


def guard_uvloop() -> None:
    """uvicorn's event loop connects without Python's own sockets, so the guard cannot see that: it is asked here."""
    import uvloop

    def asks_first(name: str, address_of) -> None:
        original = getattr(uvloop.Loop, name)

        async def asked(self, *args, **more):
            address = address_of(*args, **more)
            if address is not None:
                guard.only_local(*address)
            return await original(self, *args, **more)

        setattr(uvloop.Loop, name, asked)

    asks_first("create_connection", lambda _factory, host=None, port=None, **_: host and (host, port))
    asks_first("getaddrinfo", lambda host, _port=None, **_: host and (host,))
    asks_first("sock_connect", lambda _sock, address: address[:2] if isinstance(address, tuple) else guard.refuse(f"the socket file {address!r}"))
    asks_first("create_datagram_endpoint", lambda *_, **__: guard.refuse("a datagram"))
    asks_first("create_unix_connection", lambda *_, **__: guard.refuse("a socket file"))


async def test_uvloop_guard() -> None:
    import asyncio

    loop = asyncio.get_running_loop()
    guard.testing = True
    for attempt in (loop.create_connection(asyncio.Protocol, "192.0.2.1", 443), loop.getaddrinfo("example.invalid", 443)):
        try:
            await attempt
        except guard.Refused:
            continue
        raise SystemExit("own-key proof: the guard let the event loop through")
    guard.testing = False
    guard.note(guard="tested the event loop", loop=type(loop).__module__)


def tested_first(app):
    async def started(scope, receive, send) -> None:
        if scope["type"] == "lifespan":
            await test_uvloop_guard()
        await app(scope, receive, send)

    return started


def _app():
    guard_uvloop()
    from app.main import app as product

    return tested_first(Recorder(with_test_socket(product), os.environ["PROOF_RECORDING"]))


if "PROOF_RECORDING" in os.environ:
    app = _app()
