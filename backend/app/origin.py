"""Writes must come from our own site.

A request that is not GET, HEAD or OPTIONS has to carry an ``Origin`` header listed in the CORS origins,
or it is refused before any route runs. The list comes from the settings, which are read once when the API starts,
so a change to it needs a restart.
A pure ASGI middleware: it never touches the body, so uploads stream as before.
"""

from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.settings import get_settings

_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
REFUSAL = "This request did not come from the PanelSummary site."


class OriginCheckMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in _SAFE_METHODS:
            await self.app(scope, receive, send)
            return
        origin = next((value.decode("latin-1") for key, value in scope["headers"] if key == b"origin"), None)
        if origin is None or origin not in get_settings().cors_origins_list:
            await JSONResponse({"detail": REFUSAL}, status_code=403)(scope, receive, send)
            return
        await self.app(scope, receive, send)
