"""The relay: a call of the worker goes to the open tab of the person whose key pays for it, and the answer comes back.

For a run on a person's own model key the worker sends its request to ``POST /internal/relay/v1/messages`` with a ticket in the
place of a key. The ticket says whose tab it is for. The body goes over a WebSocket to that tab; the tab adds the key, asks
the provider and sends the answer back frame by frame. The key never comes here. The messages on the socket are written down at
the head of ``frontend/lib/ownKey/relayTab.ts``; the route and the socket are in ``app/api/relay.py``.

A tab is a stranger, also when its person is signed in: they can change what their browser sends. So a tab can only speak about
the calls that it was given itself, only whole frames of an answer go on to the worker, and a refusal is a status and a type
from a fixed list. Nothing that a tab says is written into a log or an error.

The tabs are in the memory of this process, so there must be one API process only: ``python -m app.serve`` sees to it.
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import hashlib
import hmac
import json
import logging
import re
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, AsyncIterator, Iterator, Literal, Optional, Union

from app.access import can_use_own_key
from app.documents import LIVE_RUN, GenerationJob, as_utc, utcnow
from app.sessions import session_user
from app.settings import get_settings

log = logging.getLogger(__name__)

# The codes that end a socket for good. After any other code the tab comes back by itself.
NO_SESSION, NOT_ALLOWED = 4401, 4403

CALLS_PER_TAB = 6  # as many as the tab takes at once
SOCKETS_PER_PERSON = 10  # a few open pages, and those of a laptop that slept, which take about 90 seconds to go
SOCKETS_IN_ALL = 300  # well under the 1,024 open files that a service has by default
TURNED_AWAY_AT_ONCE = 50  # sockets that are being closed because their person may not have one

MAX_BODY = 8 * 1024 * 1024  # bytes of a request; the largest measured has 2 MB
MAX_BODIES = 96 * 1024 * 1024  # bytes of all bodies that are on their way to tabs: 48 of the largest measured
MAX_MESSAGE = 1_000_000  # bytes of one message of a tab; its longest frame comes to 900 KB
# One answer. The longest that a goal allows has 64,000 tokens: with each in a frame of its own of about 133 bytes that is
# 8.5 MB, and 100 pings of the tab come on top.
MAX_ANSWER = 16 * 1024 * 1024  # bytes
MAX_FRAMES = 130_000
CALL_SECONDS = 25 * 60  # the time of the longest goal: the worker has hung up by then
STRAY_MESSAGES = 1000  # that speak of no call at work, since the tab got its last call; the last words of a stopped call are some.
# A long one counts for each 1,000 characters: 1 MB of lists in lists takes 80 ms to read.
SHORT = 4000  # characters; a longer message is not even read while no call is at work

HELLO_SECONDS = 10
SEND_SECONDS = 120  # for one message to a tab
BODY_SECONDS = 110  # for a body to be sent, from the ack on: after 120 the tab drops the call without a word (BODY_WITHIN there)
LOOK_EVERY = 5  # seconds between two looks at a person's run and sessions
GOODBYE_SECONDS = 5  # for the last message before a socket is closed
COMMENT_EVERY = 15  # seconds between two signs of life to the worker, whose library gives up after 300 without a byte
BYTES_A_SECOND = 100_000  # the slowest connection that is not taken for a tab that is gone
_PAUSE = 0.1
SLOW_ACK = 1  # seconds after which the run is looked up again before the body goes to the tab


# --- the ticket ---

_PAIR = r"[a-z0-9-]{1,40}"
_TICKET = re.compile(rf"(relay-v1\|([0-9a-f]{{24}})\|([0-9a-f]{{24}})\|({_PAIR})\|([0-9]{{1,12}}))\|([0-9a-f]{{64}})")
TICKET_TIME = timedelta(minutes=40)  # longer than the longest goal


@dataclass(frozen=True)
class Ticket:
    user_id: str
    edition_id: str
    pair: str


def _signature(claims: str) -> str:
    return hmac.new(get_settings().agent_worker_token.encode(), claims.encode(), hashlib.sha256).hexdigest()


def make_ticket(user_id: str, edition_id: str, pair: str, now: datetime) -> str:
    """What the worker sends in the place of a key. It is for one person, one edition and one pair, for 40 minutes."""
    claims = f"relay-v1|{user_id}|{edition_id}|{pair}|{int((as_utc(now) + TICKET_TIME).timestamp())}"
    text = f"{claims}|{_signature(claims)}"
    if not get_settings().agent_worker_token or not _TICKET.fullmatch(text):
        raise ValueError("a ticket needs the worker's token, two ids and a pair")
    return text


def read_ticket(text: str, now: datetime) -> Optional[Ticket]:
    found = _TICKET.fullmatch(text)
    if not found or not get_settings().agent_worker_token:
        return None
    claims, user_id, edition_id, pair, until, signature = found.groups()
    if not hmac.compare_digest(_signature(claims), signature) or as_utc(now).timestamp() >= int(until):
        return None
    return Ticket(user_id, edition_id, pair)


# --- what the database says ---


async def run_of(user_id: str) -> Optional[dict[str, str]]:
    """The run that is drawn, or waits to be, on this person's own key. They have one at a time (an index holds that).
    After Stop there is none, also while the runner has not looked yet or is dead: each further call would cost them money."""
    row = await GenerationJob.get_motor_collection().find_one(
        {"started_by": user_id, "lane": "own_key", "status": LIVE_RUN["status"], "cancel_requested": {"$ne": True}},
        {"edition_id": 1, "book_id": 1},
    )
    return {"edition_id": row["edition_id"], "book_id": row["book_id"]} if row else None


async def is_at_work(ticket: Ticket) -> bool:
    """Whether the ticket's person has a run at work and it is the ticket's: a ticket ends with its run."""
    run = await run_of(ticket.user_id)
    return run is not None and run["edition_id"] == ticket.edition_id


async def standing(token: Optional[str]) -> tuple[Optional[str], Optional[int]]:
    """Whose session this is, and the code to refuse their socket with (None: they may have one)."""
    user = await session_user(token, utcnow())
    if user is None:
        return None, NO_SESSION
    return str(user.id), None if can_use_own_key(user) else NOT_ALLOWED


# --- what a tab may say ---

EVENTS = frozenset(
    {"message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop", "ping"}
)
PROVIDER_ERRORS = frozenset(
    {
        "authentication_error", "permission_error", "rate_limit_error", "billing_error",
        "overloaded_error", "api_error", "invalid_request_error", "not_found_error",
    }
)  # fmt: skip
TAB_ERRORS = {"tab_limit": 429, "key_missing": 401, "provider_unreachable": 502, "not_a_stream": 502, "stream_ended_early": 502}
"""The errors that the tab finds itself, each with its one status."""

Refusal = tuple[int, str]
UNUSABLE: Refusal = (502, "api_error")
"""What an answer comes to that can't be used."""

_FRAME = re.compile(r"event: (\w+)\ndata: ([^\r\n]+)\n\n", re.ASCII)


def _no_number(name: str) -> None:
    raise ValueError("NaN and Infinity are no JSON")


def whole_frame(text: Any) -> Optional[tuple[str, bytes]]:
    """The event of a frame and its bytes as they came, or None when it is not exactly one frame of an answer."""
    found = _FRAME.fullmatch(text) if isinstance(text, str) else None
    if not found or found[1] not in EVENTS:
        return None
    try:
        data = json.loads(found[2], parse_constant=_no_number)
        if isinstance(data, dict) and data.get("type") == found[1]:
            return found[1], text.encode()
    except (ValueError, RecursionError):  # no JSON, lists in lists without end, or half a character
        pass
    return None


def known_refusal(status: Any, kind: Any) -> Refusal:
    """The status and the type that a tab gave, when they are from the list; else that the answer can't be used."""
    if type(status) is not int or not isinstance(kind, str) or not 400 <= status <= 599:
        return UNUSABLE
    if kind in PROVIDER_ERRORS or kind == f"http_{status}" or TAB_ERRORS.get(kind) == status:
        return status, kind
    return UNUSABLE


Heard = Union[bytes, Refusal, Literal["ack", "end", "lost"]]
"""What a call waits for: a frame, a refusal, or one of three words. "lost": the socket is gone."""


def _message(kind: str, **more: Any) -> str:
    return json.dumps({"t": kind, **more}, ensure_ascii=False)


@dataclass
class Call:
    """One request of the worker in one tab."""

    behind: list[str]  # the calls whose bodies were on their way to the tab before this one
    id: str = field(default_factory=lambda: secrets.token_hex(16))
    state: Literal["asked", "acknowledged", "answering", "over"] = "asked"
    heard: asyncio.Queue[Heard] = field(default_factory=asyncio.Queue)
    ended_by_the_tab: bool = False
    body: Optional[str] = None  # until its turn on the socket comes
    sent: bool = False
    size: int = 0
    frames: int = 0
    whole: bool = False  # the last frame of an answer is there

    async def next(self, within: float) -> Optional[Heard]:
        """The next thing the tab says about this call; None when it says nothing in that time."""
        if self.heard.empty():
            with contextlib.suppress(TimeoutError):
                return await asyncio.wait_for(self.heard.get(), within)
        return None if self.heard.empty() else self.heard.get_nowait()  # it may come just when the time ends

    def take_body(self) -> Optional[str]:
        """The message with the body, made only now: with its escapes it can have six times the size, and others may be waiting."""
        body, self.body = self.body, None
        return None if body is None else _message("body", id=self.id, body=body)

    def end(self, last: Heard, *, by_the_tab: bool = False) -> None:
        self.state, self.ended_by_the_tab = "over", by_the_tab
        self.heard.put_nowait(last)


_UNTOLD: dict[str, str] = {}  # equal to no run, and not to None, which is told too


class Tab:
    """One open socket of a person. It keeps the calls it was given, and knows of no others."""

    def __init__(self, user_id: str, token: Optional[str]) -> None:
        self.user_id, self.token = user_id, token
        self.pairs: Optional[frozenset[str]] = None  # None until it says hello
        self.calls: dict[str, Call] = {}
        # Messages, a call whose body is to be sent, or the code to close with after all before it.
        self.outbox: asyncio.Queue[Union[str, Call, int]] = asyncio.Queue()
        self.left: asyncio.Future[Optional[int]] = asyncio.get_running_loop().create_future()
        self.on_the_way: dict[str, int] = {}  # the bytes of each body that the tab may not have yet, by call
        self.missed: set[str] = set()  # the calls that it did not acknowledge in time, until it does
        self.strays = 0
        self.run: Optional[dict[str, str]] = _UNTOLD

    def leave(self, code: Optional[int]) -> None:
        """Ends the socket: with this code, or None when it is gone already."""
        if not self.left.done():
            self.left.set_result(code)

    # what the server says

    def _say(self, kind: str, **more: Any) -> None:
        self.outbox.put_nowait(_message(kind, **more))

    def begin(self, pair: str) -> Call:
        call = Call(behind=list(self.on_the_way))
        self.calls[call.id] = call
        self.strays = 0
        self._say("call", id=call.id, pair=pair)
        return call

    def ack_within(self) -> float:
        """The messages go one after the other, so a new call gets to the tab behind the bodies that are on their way."""
        return get_settings().relay_ack_seconds + min(SEND_SECONDS, sum(self.on_the_way.values()) / BYTES_A_SECOND)

    def send_body(self, call: Call, body: str) -> None:
        if call.state != "acknowledged":
            return  # the tab answered before it had a question, which ended the call
        call.state = "answering"
        self.on_the_way[call.id] = len(body.encode())
        call.body = body
        self.outbox.put_nowait(call)

    def stop(self, call: Call) -> None:
        """Nobody waits for this call any more. The tab is told, unless it ended the call itself."""
        self.calls.pop(call.id, None)
        call.state = "over"
        if call.body is not None:  # it has not left, and will not
            call.body = None
            self.on_the_way.pop(call.id, None)
        if not call.ended_by_the_tab and call.id not in self.missed:
            self._say("abort", id=call.id)

    def miss(self, call: Call) -> None:
        """It gave no ack in time: it may be asleep. It is not told, since a tab says nothing more after an abort, and nobody would
        ever know that it is awake again. It says its ack or fail then, and only an ack needs the abort."""
        self.missed.add(call.id)

    def tell(self, run: Optional[dict[str, str]]) -> None:
        """The run as it was just looked up. When the one that the tab was told of is over, the socket ends."""
        if run == self.run:
            return
        over = run is None and bool(self.run)
        self.run = run
        self._say("run", run=run)
        if over:
            self.outbox.put_nowait(NOT_ALLOWED)
            asyncio.get_running_loop().call_later(GOODBYE_SECONDS, self.leave, NOT_ALLOWED)  # a body may be before it

    # what the tab says

    def hear(self, text: str) -> None:
        """One message of the tab. What is not in the table of relayTab.ts, or speaks of no call that is at work in this
        tab, changes nothing; after too many of those the socket ends."""
        message = None
        if self.calls or len(text) <= SHORT:
            with contextlib.suppress(ValueError, RecursionError):
                message = json.loads(text)
        if not isinstance(message, dict) or not self._understood(message):
            self.strays += 1 + len(text) // 1000
            if self.strays > STRAY_MESSAGES:
                self.leave(1008)

    def _understood(self, message: dict[str, Any]) -> bool:
        kind, id_ = message.get("t"), message.get("id")
        if kind == "hello" and self.pairs is None and message.get("person") != self.user_id:
            self.leave(NO_SESSION)  # the page was loaded for somebody else, whose key it has: the cookie of this browser changed
            return True
        if kind == "hello" and self.pairs is None and isinstance(message.get("pairs"), list):
            self.pairs = frozenset(pair for pair in message["pairs"][:20] if isinstance(pair, str) and re.fullmatch(_PAIR, pair))
            return True
        if not isinstance(id_, str):
            return False
        if kind in ("ack", "fail") and id_ in self.missed:
            self.missed.discard(id_)  # it was slow or asleep, and it is there
            if kind == "ack":
                self._say("abort", id=id_)
            return True
        call = self.calls.get(id_)
        if call is None or call.state == "over":
            return False
        if kind in ("data", "end", "fail"):
            self.on_the_way.pop(id_, None)
        if kind == "ack" and call.state == "asked":
            for earlier in call.behind:  # they were sent before it, so they are there too
                self.on_the_way.pop(earlier, None)
            call.state = "acknowledged"
            call.heard.put_nowait("ack")
        elif kind == "data":
            self._frame(call, message.get("b") if len(message) == 3 else None)  # with more in it, it is not the table's
        elif kind == "end":
            call.end("end" if call.whole else UNUSABLE, by_the_tab=call.whole)
        elif kind == "fail":
            call.end(known_refusal(message.get("status"), message.get("type")), by_the_tab=True)
        else:
            return False
        return True

    def _frame(self, call: Call, text: Any) -> None:
        frame = whole_frame(text) if call.state == "answering" and not call.whole else None
        if frame is None:
            return call.end(UNUSABLE)
        event, data = frame
        call.frames += 1
        call.size += len(data)
        if call.frames > MAX_FRAMES or call.size > MAX_ANSWER:
            return call.end(UNUSABLE)
        call.whole = event == "message_stop"
        call.heard.put_nowait(data)


# --- what the worker gets ---

# Its library tries again when it finds certain numbers and words in an error (503, 429, "timeout", "connection error"). It must
# do so for a tab that was lost, and not when there is none: so these texts hold no such word.
_MESSAGES = {
    "relay_tab_lost": "The browser tab that draws with its own key went away during the call.",
    "relay_tab_gone": "No browser tab that draws with its own key took the call.",
    "relay_silent": "The browser tab that draws with its own key said nothing more.",
}
_COMMENT = b": waiting\n\n"


def _error(ticket: Ticket, status: int, kind: str) -> bytes:
    log.info("relay: a call for edition %s ended with %s %s", ticket.edition_id, status, kind)
    error = {"type": kind, "message": _MESSAGES.get(kind, "The call through the person's own browser was refused.")}
    return b"event: error\ndata: " + json.dumps({"type": "error", "status": status, "error": error}).encode() + b"\n\n"


class Tabs:
    """The open tabs of all people, each under its person's id: a call finds the tabs of its own person only."""

    def __init__(self) -> None:
        self._tabs: dict[str, list[Tab]] = {}  # the newest last
        self._watched: dict[str, asyncio.Task[None]] = {}
        self._sockets: collections.Counter[str] = collections.Counter()
        self._stopping = False

    def stop(self) -> None:
        """The API is told to stop. A call that waits for a tab ends now, with an error after which the worker tries again."""
        self._stopping = True

    def _bodies(self) -> int:
        """The bytes of all bodies that may not have reached their tabs yet, as long as somebody waits for the call."""
        return sum(size for tabs in self._tabs.values() for tab in tabs for id_, size in tab.on_the_way.items() if id_ in tab.calls)

    @contextlib.contextmanager
    def place(self, user_id: str) -> Iterator[bool]:
        """Counts a socket from before it is accepted until it is gone, and says whether there is room for it. An empty id
        stands for all who are turned away: they have places of their own and take none from the people."""
        if user_id:
            in_all = self._sockets.total() - self._sockets[""]
            free = self._sockets[user_id] < SOCKETS_PER_PERSON and in_all < SOCKETS_IN_ALL
        else:
            free = self._sockets[""] < TURNED_AWAY_AT_ONCE
        self._sockets[user_id] += free
        try:
            yield free
        finally:
            self._sockets[user_id] -= free
            if not self._sockets[user_id]:
                del self._sockets[user_id]

    def add(self, tab: Tab) -> None:
        self._tabs.setdefault(tab.user_id, []).append(tab)

    def remove(self, tab: Tab) -> None:
        """The socket is gone, or will be. Its calls end now."""
        tabs = self._tabs[tab.user_id]
        tabs.remove(tab)
        if not tabs:
            del self._tabs[tab.user_id]
        for call in tab.calls.values():
            if call.state != "over":
                call.end("end" if call.whole else "lost", by_the_tab=True)

    def pick(self, user_id: str, pair: str) -> Optional[Tab]:
        """The newest tab of this person that has a key for the pair and owes no ack."""
        for tab in reversed(self._tabs.get(user_id, [])):
            if tab.pairs and pair in tab.pairs and not tab.missed and not tab.left.done():
                return tab
        return None

    async def call(self, ticket: Ticket, body: str) -> AsyncIterator[bytes]:
        """The answer to one request of the worker, as a stream of events. It ends with the last frame, or with an error.

        The door looked the run up a moment ago. Whenever the call had to wait since then, it is looked up again before a tab gets
        anything: after Stop nothing may cost the person money. When the run is over the stream ends without a single piece."""
        settings, now = get_settings(), asyncio.get_running_loop().time
        alone_since = now()
        waited = False
        while True:
            tab = self.pick(ticket.user_id, ticket.pair)
            if tab is None:
                if self._stopping:
                    yield _error(ticket, 503, "relay_tab_lost")
                    return
                if now() - alone_since >= settings.relay_tab_wait_seconds:
                    yield _error(ticket, 599, "relay_tab_gone")
                    return
                await asyncio.sleep(_PAUSE)
                waited = True
                continue
            if waited:
                if not await is_at_work(ticket):
                    return
                waited = False
                continue  # the tab may have gone meanwhile
            if len(tab.calls) >= CALLS_PER_TAB or self._bodies() > MAX_BODIES:
                yield _error(ticket, 429, "tab_limit")
                return
            within, begun = tab.ack_within(), now()
            call = tab.begin(ticket.pair)
            try:
                said = await call.next(within)
                if said is None:
                    tab.miss(call)  # another tab is asked, if there is one
                    waited = True
                    continue
                if said == "lost":
                    alone_since = now()  # nothing was asked of the provider yet: the next tab gets the call
                    waited = True
                    continue
                if said != "ack":
                    yield _error(ticket, *said)
                    return
                if now() - begun > SLOW_ACK and not await is_at_work(ticket):
                    return
                tab.send_body(call, body)
                body = ""  # a call can last 25 minutes, and nobody needs it any more
                heard_at, until = now(), now() + CALL_SECONDS

                def silent_at() -> float:
                    silence = settings.relay_silence_seconds
                    return heard_at + (silence if call.sent else min(silence, BODY_SECONDS))

                while True:
                    if now() >= until:
                        yield _error(ticket, *UNUSABLE)
                        return
                    said = await call.next(max(0.01, min(COMMENT_EVERY, silent_at() - now(), until - now())))
                    if said is None:
                        if now() >= silent_at():
                            yield _error(ticket, 503, "relay_silent")
                            return
                        yield _COMMENT
                        continue
                    heard_at = now()
                    if said == "end":
                        return
                    if said == "lost":
                        yield _error(ticket, 503, "relay_tab_lost")
                        return
                    if not isinstance(said, bytes):
                        yield _error(ticket, *said)
                        return
                    yield said
            finally:
                tab.stop(call)  # also when the worker goes away: then this generator is closed where it stands

    # the run and the sessions

    def watch(self, tab: Tab) -> None:
        """Called when a tab said hello. A person is looked after once, however many tabs they have, for as long as one is open."""
        if tab.user_id not in self._watched:
            self._watched[tab.user_id] = asyncio.create_task(self._watch(tab.user_id))

    async def _watch(self, user_id: str) -> None:
        try:
            while user_id in self._tabs:
                try:
                    await self._look(user_id)
                except Exception as error:  # the database may be away for a moment. The text could quote anything
                    log.warning("relay: a look at a person's run failed (%s)", type(error).__name__)
                await asyncio.sleep(LOOK_EVERY)  # also after the last tab: one that comes back meanwhile gets no look of its own
        finally:
            del self._watched[user_id]

    async def _look(self, user_id: str) -> None:
        run = await run_of(user_id)
        codes = {token: (await standing(token))[1] for token in {tab.token for tab in self._tabs.get(user_id, [])}}
        for tab in list(self._tabs.get(user_id, [])):
            if codes.get(tab.token) is not None:
                tab.leave(codes[tab.token])
            elif tab.pairs is not None:
                tab.tell(run)


tabs = Tabs()
