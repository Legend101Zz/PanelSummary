"""Only an upload may have a large body.

FastAPI reads and parses a request's body before it runs the route or its dependencies, so before it knows who
asks: a guest could make the one API process parse megabytes. A ``POST /upload`` that is multipart passes
untouched (the upload route reads it). Every other request may have a body of at most ``SMALL_BODY`` bytes, or
it is refused before any route runs. (The relay's route is answered in front of this one, with a limit of its own:
app/api/relay.py.)
A pure ASGI middleware: it reads at most the limit (and the chunk that passes it), then replays what it read.
"""

from __future__ import annotations

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

SMALL_BODY = 64 * 1024
REFUSAL = "That request is too large."


def _is_upload(scope: Scope, headers: Headers) -> bool:
    content_type = headers.get("content-type", "").split(";")[0].strip().lower()
    return scope["method"] == "POST" and scope["path"] == "/upload" and content_type == "multipart/form-data"


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp, most: int = SMALL_BODY) -> None:
        self.app = app
        self.most = most

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        length, chunked = headers.get("content-length"), "transfer-encoding" in headers
        if _is_upload(scope, headers) or (length is None and not chunked):  # neither header: there is no body
            await self.app(scope, receive, send)
            return
        refuse = JSONResponse({"detail": REFUSAL}, status_code=413)
        # The length is believed only to refuse early, and not beside Transfer-Encoding. Whatever it says, the body is counted.
        if not chunked and length.isdecimal() and int(length) > self.most:
            await refuse(scope, receive, send)
            return
        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                first = message  # what arrived is not the whole body, so it is not passed on
                break
            chunk = message.get("body", b"")
            if len(body) + len(chunk) > self.most:
                await refuse(scope, receive, send)
                return
            body += chunk
            if not message.get("more_body", False):
                first = {"type": "http.request", "body": bytes(body), "more_body": False}
                break
        replay: list[Message] = [first]
        del first, body  # the app alone holds it from here on: a call of the relay can take 25 minutes

        async def replayed() -> Message:
            return replay.pop() if replay else await receive()

        await self.app(scope, replayed, send)
