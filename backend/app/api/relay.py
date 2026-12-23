"""The two ends of the relay (app/relay.py): the socket of a person's open tab, and the route for the worker.

``WS /relay`` checks ``Origin`` itself, because the middleware in app/origin.py sees HTTP only, and a page of another site could
open a socket with this site's cookie. Such a page, and everybody while own keys are closed, is refused as at an address that has
no socket. A browser can read the code of a socket only if it was accepted: so a tab of our own site that may not stay is
accepted and closed at once, with nothing read or sent in between, and stops trying.

``POST /internal/relay/v1/messages`` is no route of the app: ``RelayDoor`` stands in front of the Origin check, since the worker
sends none, and of the limit for bodies, since these are large. Whoever has no good ticket gets a 404 before the body is read,
as for every other address under ``/internal/``.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import logging

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, StreamingResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import relay
from app.body_limit import BodyLimitMiddleware
from app.documents import utcnow
from app.relay import Call, Tab, Ticket, tabs
from app.sessions import session_cookie_name
from app.settings import get_settings

log = logging.getLogger(__name__)
router = APIRouter()

ROUTE = "/internal/relay/v1/messages"
NOT_THERE = JSONResponse({"detail": "Not Found"}, status_code=404)  # as for an address without a route


# --- the tab ---


@router.websocket("/relay")
async def open_tab(ws: WebSocket) -> None:
    if get_settings().own_key == "off" or ws.headers.get("origin") not in get_settings().cors_origins_list:
        await ws.close()  # not accepted: nobody learns that there is a socket, and none has to be looked after
        return
    token = ws.cookies.get(session_cookie_name())
    user_id, code = await relay.standing(token)
    with tabs.place(user_id if user_id and code is None else "") as free:
        if not free:
            await ws.close()  # not accepted, so the browser is told of no code, and the tab tries again by itself
            return
        await ws.accept()
        if user_id and code is None:
            code = await _serve(ws, Tab(user_id, token))
        if code is not None:
            with contextlib.suppress(RuntimeError, WebSocketDisconnect):  # it went away meanwhile
                await ws.close(code)


async def _serve(ws: WebSocket, tab: Tab) -> int | None:
    """Until the tab goes or has to go: the code to close with, or None when it is gone."""
    tabs.add(tab)
    work = [asyncio.create_task(_read(ws, tab)), asyncio.create_task(_write(ws, tab))]
    try:
        return await tab.left
    finally:
        tabs.remove(tab)
        for task in work:
            task.cancel()
        await asyncio.gather(*work, return_exceptions=True)


async def _read(ws: WebSocket, tab: Tab) -> None:
    try:
        async with asyncio.timeout(relay.HELLO_SECONDS) as hello:
            while not tab.left.done():
                message = await ws.receive()
                if message["type"] == "websocket.disconnect":
                    return tab.leave(None)
                text = message.get("text")
                if text is None:
                    return tab.leave(1003)
                if len(text.encode()) > relay.MAX_MESSAGE:
                    return tab.leave(1009)
                tab.hear(text)
                if tab.pairs is not None and hello.when() is not None:
                    hello.reschedule(None)
                    tabs.watch(tab)
                await asyncio.sleep(0)  # a tab that sends without end takes turns with everybody else
    except TimeoutError:
        tab.leave(1008)
    except Exception as error:  # a fault of ours. Its text could quote the tab
        log.error("relay: reading from a tab failed (%s)", type(error).__name__)
        tab.leave(1011)


async def _write(ws: WebSocket, tab: Tab) -> None:
    try:
        while True:
            message = await tab.outbox.get()
            if isinstance(message, int):
                return tab.leave(message)
            text = message.take_body() if isinstance(message, Call) else message
            if text is None:
                continue  # the call was over before its body had its turn
            async with asyncio.timeout(relay.SEND_SECONDS):
                await ws.send_text(text)
            if isinstance(message, Call):
                message.sent = True
            del message, text  # a body: nobody needs it while this waits for the next message
    except TimeoutError:
        tab.leave(1008)  # it does not read, or far too slowly
    except (RuntimeError, WebSocketDisconnect):
        tab.leave(None)
    except Exception as error:  # a fault of ours, as above
        log.error("relay: writing to a tab failed (%s)", type(error).__name__)
        tab.leave(1011)


# --- the worker ---


class RelayDoor:
    """Answers everything under ``/internal/`` itself, and hands all else on untouched."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith("/internal/"):
            await self.app(scope, receive, send)
            return
        ticket = await _good_ticket(Request(scope))
        if ticket is None:
            await NOT_THERE(scope, receive, send)
            return
        await BodyLimitMiddleware(functools.partial(_answer, ticket), most=relay.MAX_BODY)(scope, receive, send)


async def _good_ticket(request: Request) -> Ticket | None:
    """The ticket of this call, when it is good and its run is at work."""
    # The path of the scope and not of `request.url`, which is made with the Host header: a stranger can write anything there.
    if request.method != "POST" or request.scope["path"] != ROUTE or get_settings().own_key == "off":
        return None
    ticket = relay.read_ticket(request.headers.get("x-api-key", ""), utcnow())
    return ticket if ticket and await relay.is_at_work(ticket) else None


async def _answer(ticket: Ticket, scope: Scope, receive: Receive, send: Send) -> None:
    try:
        body = [(await Request(scope, receive).body()).decode()]
    except ClientDisconnect:
        return
    except UnicodeDecodeError:
        await JSONResponse({"detail": "That is no text."}, status_code=400)(scope, receive, send)
        return
    held: list[Message] = []

    async def send_late(message: Message) -> None:
        """The status waits for the first piece. When the run ended while the call waited for a tab there is none, and the worker
        gets the answer that the door gives after the end of a run."""
        if message["type"] == "http.response.start":
            held.append(message)
        elif held and not message.get("more_body"):
            await NOT_THERE(scope, receive, send)
        else:
            if held:
                await send(held.pop())
            await send(message)

    # Closed here whatever happens: when the worker goes away in the middle, that is what tells the tab. (The list lets go of the
    # body, so that the call alone holds it, and only until it is sent.)
    async with contextlib.aclosing(tabs.call(ticket, body.pop())) as answer:
        await StreamingResponse(answer, media_type="text/event-stream")(scope, receive, send_late)
