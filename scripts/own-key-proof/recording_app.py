"""The real API, with a recorder around it: every request and every socket message the API receives is written to
PROOF_RECORDING before the app sees it: address, headers and body. Started as the API is: ``uvicorn recording_app:app``.

The product has no such recorder and must not get one.
"""

from __future__ import annotations

import asyncio
import os
from urllib.parse import unquote_to_bytes

import sitecustomize as guard

TEST_SOCKET = "/own-key-proof/socket"
DEAF_SOCKET = "/own-key-proof/deaf-socket"
AFTER_THE_APP_S = 2  # so long the end of a socket is waited for when the app is done with it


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
            messages: asyncio.Queue = asyncio.Queue()
            reader = asyncio.create_task(self.read_to_the_end(receive, messages))
            try:
                await self.app(scope, messages.get, send)
            finally:  # also when the app ends with an error
                await asyncio.wait([reader], timeout=AFTER_THE_APP_S)
                reader.cancel()
            return
        await self.app(scope, receive, send)

    async def whole_body(self, receive):
        """The body is read to its end here, also one that the app would refuse unread, and then handed on."""
        messages, body = [], []
        try:
            while True:
                message = await receive()
                messages.append(message)
                body.append(message.get("body", b""))
                if message["type"] != "http.request" or not message.get("more_body"):
                    break
        finally:  # also when the API is stopped in the middle of a body
            if any(body):
                self.write("body", *body)
        messages.reverse()

        async def replayed():
            return messages.pop() if messages else await receive()

        return replayed

    async def read_to_the_end(self, receive, messages: asyncio.Queue) -> None:
        """Every message of a socket is read here as it comes, also one that the app never reads, and then handed on."""
        while True:
            message = await receive()
            for part in ("text", "bytes", "reason"):  # the reason comes with the end of a socket
                if message.get(part):
                    content = message[part]
                    self.write(f"socket {part}", content.encode() if isinstance(content, str) else content)
            messages.put_nowait(message)
            if message["type"] == "websocket.disconnect":
                return


def with_test_socket(app):
    """The app, and two socket addresses of the proof's own: every run sends them a text and some bytes, so the recorder
    is tested with socket messages although the product has no socket yet. The second one reads none of them."""

    async def either(scope, receive, send) -> None:
        if scope["type"] != "websocket" or scope["path"] not in (TEST_SOCKET, DEAF_SOCKET):
            await app(scope, receive, send)
            return
        await receive()  # "websocket.connect"
        await send({"type": "websocket.accept"})
        if scope["path"] == DEAF_SOCKET:
            await asyncio.sleep(0.2)
            await send({"type": "websocket.close", "code": 4401})
            return
        while (await receive())["type"] != "websocket.disconnect":
            await send({"type": "websocket.send", "text": "received"})

    return either


async def test_event_loop() -> None:
    """The guard tests itself once more, with the event loop that uvicorn chose."""
    loop = asyncio.get_running_loop()
    with guard.must_note("connection of the event loop"):
        await loop.create_connection(asyncio.Protocol, "192.0.2.1", 443)
    with guard.must_note("lookup of the event loop"):
        await loop.getaddrinfo("example.invalid", 443)
    with guard.must_note("process of the event loop"):
        await loop.subprocess_exec(asyncio.SubprocessProtocol, "/nonexistent/program")
    guard.write_line(guard="tested the event loop", loop=type(loop).__module__)


def tested_first(app):
    async def started(scope, receive, send) -> None:
        if scope["type"] == "lifespan":
            await test_event_loop()
        await app(scope, receive, send)

    return started


def _app():
    from app.main import app as product

    return tested_first(Recorder(with_test_socket(product), os.environ["PROOF_RECORDING"]))


if "PROOF_RECORDING" in os.environ:
    app = _app()
