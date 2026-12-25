"""The API's side of the relay (v0.4 step 3d, task 3): app/relay.py and app/api/relay.py.

The rules that need no server come first. The rest runs against the real API: app.serve in a process of its own, on a port that
the system chose, stopped by its own process id. ``websockets`` is the tab and ``httpx`` is the worker; no model is asked.
These tests need a MongoDB at $TEST_MONGODB_URL and are skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import hashlib
import hmac
import json
import math
import os
import random
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Coroutine, Optional

import httpx
import pymongo
import pytest
import websockets
from bson import ObjectId
from fastapi import WebSocketDisconnect
from websockets.asyncio.client import connect

from app import relay
from app.relay import Tab, Tabs, Ticket, known_refusal, make_ticket, read_ticket, whole_frame
from app.relay_socket import RelaySocket
from helpers import ORIGIN, make_user, sign_in
from test_preflight import MONGO_URL, needs_mongo

BACKEND = Path(__file__).resolve().parents[1]
TAB_MODULE = BACKEND.parent / "frontend" / "lib" / "ownKey" / "relayTab.ts"
SECRET = "the-worker-token-of-these-tests-" + "t" * 16
NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
PAIR = "minimax-flash"
ROUTE = "/internal/relay/v1/messages"
USER, OTHER, EDITION = "a" * 24, "b" * 24, "c" * 24


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    from app.settings import get_settings

    monkeypatch.setenv("AGENT_WORKER_TOKEN", SECRET)
    get_settings.cache_clear()
    yield
    monkeypatch.undo()
    get_settings.cache_clear()


def frame(event: str, **data) -> str:
    return f"event: {event}\ndata: {json.dumps({'type': event, **data}, separators=(',', ':'), ensure_ascii=False)}\n\n"


def text_frame(text: str) -> str:
    return frame("content_block_delta", index=0, delta={"type": "text_delta", "text": text})


START, STOP, PING = frame("message_start", message={"id": "m"}), frame("message_stop"), frame("ping")


def _run(scenario: Coroutine) -> None:
    """What waits for ever is a failed test, and not one that hangs."""
    asyncio.run(asyncio.wait_for(scenario, 30))


# --- the ticket ---


def _signed(claims: str, secret: str = SECRET) -> str:
    return f"{claims}|{hmac.new(secret.encode(), claims.encode(), hashlib.sha256).hexdigest()}"


def test_a_ticket_is_good_for_40_minutes():
    text = make_ticket(USER, EDITION, PAIR, NOW)
    assert read_ticket(text, NOW) == Ticket(USER, EDITION, PAIR)
    assert read_ticket(text, NOW + timedelta(minutes=39, seconds=59)) == Ticket(USER, EDITION, PAIR)
    assert read_ticket(text, NOW + timedelta(minutes=40)) is None


def test_a_ticket_with_any_letter_changed_is_refused():
    text = make_ticket(USER, EDITION, PAIR, NOW)
    for at, letter in enumerate(text):
        for other in {"0", "1", "a", "|", letter.swapcase()} - {letter}:
            assert read_ticket(text[:at] + other + text[at + 1 :], NOW) is None, (at, other)
    assert read_ticket(text + "0", NOW) is None and read_ticket(text[:-1], NOW) is None


def test_a_ticket_for_another_purpose_or_with_another_secret_is_refused():
    until = int(NOW.timestamp()) + 60
    good = f"relay-v1|{USER}|{EDITION}|{PAIR}|{until}"
    assert read_ticket(_signed(good), NOW) == Ticket(USER, EDITION, PAIR)  # so the ones below fail for what is wrong in them
    assert read_ticket(_signed(good, "another secret"), NOW) is None
    for claims in (
        f"relay-v2|{USER}|{EDITION}|{PAIR}|{until}",
        f"{USER}|{EDITION}|{PAIR}|{until}",
        f"download-v1|{USER}|{EDITION}|{PAIR}|{until}",
        f"relay-v1|{USER}|{EDITION}|{until}",
        f"relay-v1|{USER}|{EDITION}|{PAIR}|{until}|more",
        f"relay-v1|{USER}|{EDITION}|{PAIR}|",
        f"relay-v1|{USER}|{EDITION}|{PAIR}|{until}.5",
        f"relay-v1|{USER}|{EDITION}|a pair|{until}",
        f"relay-v1||{EDITION}|{PAIR}|{until}",
    ):
        assert read_ticket(_signed(claims), NOW) is None, claims


@pytest.mark.parametrize("text", ["", "|", "||||||", SECRET, f"Bearer {SECRET}", "é" * 90, "\ud800", "relay-v1", "x" * 100_000])
def test_what_is_no_ticket_is_refused_without_a_fault(text):
    assert read_ticket(text, NOW) is None


def test_without_a_secret_there_are_no_tickets(monkeypatch):
    from app.settings import get_settings

    monkeypatch.setenv("AGENT_WORKER_TOKEN", "")
    get_settings.cache_clear()
    with pytest.raises(ValueError):
        make_ticket(USER, EDITION, PAIR, NOW)
    claims = f"relay-v1|{USER}|{EDITION}|{PAIR}|{int(NOW.timestamp()) + 60}"
    assert read_ticket(_signed(claims, ""), NOW) is None  # anybody can sign with an empty secret


@pytest.mark.parametrize("parts", [("a|b", EDITION, PAIR), (USER, "", PAIR), (USER, EDITION, "two|parts"), (USER.upper(), EDITION, PAIR)])
def test_a_ticket_is_made_of_ids_only(parts):
    with pytest.raises(ValueError):
        make_ticket(*parts, NOW)


# --- the agreement with the tab ---


def _in_the_tab(pattern: str) -> str:
    return re.search(pattern, TAB_MODULE.read_text(encoding="utf-8"), re.S)[1]


def test_both_sides_know_the_same_events_errors_and_limits():
    assert relay.EVENTS == set(re.findall(r'"(\w+)"', _in_the_tab(r"const EVENTS = new Set\(\[(.*?)\]")))
    assert relay.PROVIDER_ERRORS == set(re.findall(r"(\w+): \d", _in_the_tab(r"const ERRORS: Record<string, number> = \{(.*?)\}")))
    refusals = {(kind, int(status)) for status, kind in re.findall(r'\[(\d+), "(\w+)"\]', TAB_MODULE.read_text())}
    refusals |= {(kind, int(status)) for status, kind in re.findall(r'fail\((\d+), "(\w+)"\)', TAB_MODULE.read_text())}
    assert {("tab_limit", 429), ("key_missing", 401), ("not_a_stream", 502), ("provider_unreachable", 502)} <= refusals
    for kind, status in refusals:
        assert known_refusal(status, kind) == (status, kind)
    assert relay.CALLS_PER_TAB == int(_in_the_tab(r"const AT_ONCE = (\d+)")) == 6
    assert _in_the_tab(r"const MAX_BODY = (.*?);") == "8 * 1024 * 1024" and relay.MAX_BODY == 8 * 1024 * 1024
    assert _in_the_tab(r"const MAX_FRAME = (.*?);") == "300_000" and 3 * 300_000 < relay.MAX_MESSAGE <= 1024 * 1024
    assert _in_the_tab(r"const BODY_WITHIN = (.*?);") == "2 * 60 * 1000" and relay.SEND_SECONDS == 120


def test_the_times_and_the_switch_as_they_are_when_nobody_sets_them(monkeypatch):
    from app.settings import Settings

    for name in ("OWN_KEY", "RELAY_TAB_WAIT_SECONDS", "RELAY_ACK_SECONDS", "RELAY_SILENCE_SECONDS"):
        monkeypatch.delenv(name, raising=False)
    s = Settings(_env_file=None)
    assert (s.own_key, s.relay_tab_wait_seconds, s.relay_ack_seconds, s.relay_silence_seconds) == ("off", 8.0, 5.0, 300.0)
    with pytest.raises(ValueError):
        Settings(_env_file=None, own_key="yes")


def test_who_may_draw_with_an_own_key(monkeypatch):
    from app import access
    from app.settings import get_settings

    class Person:
        def __init__(self, role, email):
            self.role, self.email = role, email

    owner, member = Person("owner", "owner@example.test"), Person("member", "reader@example.test")
    monkeypatch.setenv("OWNER_EMAIL", "owner@example.test")
    seen = {}
    for mode in ("off", "owner", "open"):
        monkeypatch.setenv("OWN_KEY", mode)
        get_settings.cache_clear()
        seen[mode] = [access.can_use_own_key(person) for person in (owner, member, None)]
    assert seen == {"off": [False, False, False], "owner": [True, False, False], "open": [True, True, False]}


# --- what a tab says ---


@pytest.mark.parametrize(
    "text",
    [START, STOP, PING, text_frame("a word"), text_frame('quotes " and \\ and \n'), text_frame("漫画 \u2028 \u0085 é 😀"), "event: ping\ndata: { \"type\" : \"ping\" }\n\n"],
    ids=["start", "stop", "ping", "text", "signs", "scripts", "spaces"],
)
def test_a_whole_frame_goes_on_as_it_came(text):
    event = text.split("\n")[0].removeprefix("event: ")
    assert whole_frame(text) == (event, text.encode())


@pytest.mark.parametrize(
    "text",
    [
        None, 7, ["event: ping"], {"b": PING}, "", "\n\n", "data: {}\n\n", PING[:-1], PING + "\n", PING + PING, "\n" + PING, ": note\n" + PING,
        PING.replace("event: ", "event:"), PING.replace("data: ", "data:"), PING.replace("\n", "\r\n"),
        'event: ping\ndata: {"type":\r"ping"}\n\n',  # a bare \r ends a line in a stream of events, and JSON allows it here
        'event: ping\ndata: {"type":\ndata: "ping"}\n\n',
        'event: ping\nid: 7\ndata: {"type":"ping"}\n\n',
        "event: ping\ndata: ping\n\n", "event: ping\ndata: []\n\n", 'event: ping\ndata: {"type":"ping"\n\n', "event: ping\ndata: {}\n\n",
        'event: ping\ndata: {"type":"message_stop"}\n\n',  # two names for one frame
        'event: ping\ndata: {"type":["ping"]}\n\n',
        'event: ping\ndata: {"type":"ping","n":NaN}\n\n',  # Python would read it, the worker would not
        'event: error\ndata: {"type":"error","status":503,"error":{"type":"relay_tab_lost"}}\n\n',
        'event: made_up\ndata: {"type":"made_up"}\n\n',
        'event: ping\ndata: {"type":"ping","x":"\ud800"}\n\n',  # half a character: it can't be sent on
        "event: ping\ndata: " + "[" * 50_000 + "\n\n",
        'event: ping\ndata: {"type":"ping","n":' + "9" * 5000 + "}\n\n",
    ],
)
def test_what_is_not_one_whole_frame_goes_nowhere(text):
    assert whole_frame(text) is None


def test_refusals_come_from_the_fixed_list():
    for status, kind in [(401, "authentication_error"), (429, "rate_limit_error"), (402, "billing_error"), (529, "overloaded_error"), (404, "http_404"),
                         (599, "http_599"), (400, "invalid_request_error"), (413, "invalid_request_error"), (502, "stream_ended_early")]:
        assert known_refusal(status, kind) == (status, kind)
    for status, kind in [
        (503, "relay_tab_lost"), (599, "relay_tab_gone"), (503, "relay_silent"),  # ours: no tab may say them
        (404, "http_403"), (200, "http_200"), (600, "http_600"), (399, "api_error"), (True, "api_error"), ("429", "tab_limit"), (429.0, "tab_limit"),
        (503, "tab_limit"), (403, "key_missing"), (401, "made up"), (401, None), (401, ["api_error"]), (None, None), (401, "authentication_error\n\n"),
    ]:  # fmt: skip
        assert known_refusal(status, kind) == (502, "api_error"), (status, kind)


def _hello(*pairs, person: str = USER) -> str:
    return json.dumps({"t": "hello", "person": person, "pairs": list(pairs)})


def _open(tabs: Tabs, user_id: str = USER, *pairs) -> Tab:
    tab = Tab(user_id, "a session")
    tabs.add(tab)
    tab.hear(_hello(*(pairs or [PAIR]), person=user_id))
    return tab


def test_the_newest_tab_with_the_pair_is_picked():
    async def scenario():
        tabs = Tabs()
        assert tabs.pick(USER, PAIR) is None
        older, newer = _open(tabs), _open(tabs)
        _open(tabs, USER, "another-pair")
        silent = Tab(USER, "a session")  # it has not said hello yet
        tabs.add(silent)
        without = Tab(USER, "a session")
        tabs.add(without)
        without.hear(_hello())
        assert tabs.pick(USER, PAIR) is newer
        assert tabs.pick(OTHER, PAIR) is None and tabs.pick(USER, "a-third-pair") is None
        tabs.remove(newer)
        assert tabs.pick(USER, PAIR) is older
        tabs.remove(older)
        assert tabs.pick(USER, PAIR) is None

    _run(scenario())


def _next(tab: Tab) -> dict:
    return json.loads(tab.outbox.get_nowait())


def _heard(tab: Tab, kind: str, id_: str, **more) -> None:
    tab.hear(json.dumps({"t": kind, "id": id_, **more}))


def test_a_tab_that_missed_its_ack_is_left_out_until_it_gives_it(monkeypatch):
    """It was asleep and says its ack when it wakes up. An abort before that would keep it silent for good (relayTab.ts)."""
    _times(monkeypatch, RELAY_ACK_SECONDS="0.1", RELAY_TAB_WAIT_SECONDS="0.1")

    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)
        for late in ("ack", "fail"):
            said = [piece async for piece in tabs.call(Ticket(USER, EDITION, PAIR), "{}")]
            assert _error_in(b"".join(said).decode()) == (599, "relay_tab_gone")
            call = _next(tab)
            assert call["t"] == "call" and tab.outbox.empty() and not tab.calls
            assert tabs.pick(USER, PAIR) is None
            _heard(tab, "ack", "of another call")
            assert tabs.pick(USER, PAIR) is None
            _heard(tab, late, call["id"], status=429, type="tab_limit")
            assert tabs.pick(USER, PAIR) is tab
            if late == "ack":  # it would wait for the body, and one of its six places with it
                assert _next(tab) == {"t": "abort", "id": call["id"]}
            assert tab.outbox.empty()

    _run(scenario())


def test_all_calls_that_a_sleeping_tab_missed_are_cleared_when_it_wakes_up(monkeypatch):
    _times(monkeypatch, RELAY_ACK_SECONDS="0.1", RELAY_TAB_WAIT_SECONDS="0.1")

    async def scenario():
        async def one() -> str:
            return b"".join([piece async for piece in tabs.call(Ticket(USER, EDITION, PAIR), "{}")]).decode()

        tabs = Tabs()
        tab = _open(tabs)
        for answer in await asyncio.gather(*(one() for _ in range(4))):
            assert _error_in(answer) == (599, "relay_tab_gone")
        ids = [_next(tab)["id"] for _ in range(4)]
        for id_ in ids:
            assert tabs.pick(USER, PAIR) is None
            _heard(tab, "ack", id_)
            assert _next(tab) == {"t": "abort", "id": id_}
        assert tabs.pick(USER, PAIR) is tab and not tab.missed
        _heard(tab, "ack", ids[0])  # a second time it is a word about no call
        assert tab.outbox.empty() and tab.strays == 1

    _run(scenario())


@pytest.mark.parametrize("said", [{}, {"person": OTHER}, {"person": None}, {"person": [USER]}, {"person": USER.upper()}, {"person": ""}])
def test_a_page_that_was_loaded_for_another_person_gets_no_call(said):
    """Two people use one browser: the page of the first holds their key, and its new socket carries the cookie of the second."""

    async def scenario():
        tabs = Tabs()
        tab = Tab(USER, "a session")
        tabs.add(tab)
        tab.hear(json.dumps({"t": "hello", "pairs": [PAIR], **said}))
        assert tab.left.result() == 4401 and tabs.pick(USER, PAIR) is None
        tab.hear(_hello(PAIR))  # and nothing changes that any more
        assert tabs.pick(USER, PAIR) is None

    _run(scenario())


def test_the_time_for_an_ack_grows_with_the_bodies_on_their_way():
    async def scenario():
        tab = _open(Tabs())
        assert tab.ack_within() == 5.0
        first, second = tab.begin(PAIR), tab.begin(PAIR)
        for call, size in ((first, 300_000), (second, 200_000)):
            tab.hear(json.dumps({"t": "ack", "id": call.id}))
            tab.send_body(call, "x" * size)
        assert tab.ack_within() == pytest.approx(10.0, abs=0.01)
        tab.hear(json.dumps({"t": "data", "id": first.id, "b": PING}))
        assert tab.ack_within() == pytest.approx(7.0, abs=0.01)
        # The ack of a later call: all that was sent before it is there. Also a body whose call was given up, which gets no answer.
        third = tab.begin(PAIR)
        assert second.take_body()  # its turn on the socket has come
        tab.stop(second)
        assert tab.ack_within() == pytest.approx(7.0, abs=0.01)
        tab.hear(json.dumps({"t": "ack", "id": third.id}))
        assert tab.ack_within() == 5.0
        tab.send_body(third, "x" * 90_000_000)
        assert tab.ack_within() == 5.0 + relay.SEND_SECONDS  # a body that takes longer ends the socket
        tab.stop(third)  # it had not left yet, so it is not on its way any more, and never will be
        assert tab.ack_within() == 5.0 and third.take_body() is None

    _run(scenario())


def _times(monkeypatch, **env) -> None:
    from app.settings import get_settings

    for name, value in env.items():
        monkeypatch.setenv(name, value)
    get_settings.cache_clear()


async def _relayed(tabs: Tabs, tab: Tab, messages, body: str = "{}") -> str:
    """One call in this process: the tab acknowledges it and then says these messages."""
    async def tab_side():
        call = json.loads(await tab.outbox.get())
        tab.hear(json.dumps({"t": "ack", "id": call["id"]}))
        assert json.loads((await tab.outbox.get()).take_body()) == {"t": "body", "id": call["id"], "body": body}
        for message in messages:
            tab.hear(json.dumps({"id": call["id"], **message}))

    side = asyncio.create_task(tab_side())
    answer = b"".join([piece async for piece in tabs.call(Ticket(USER, EDITION, PAIR), body)]).decode()
    await side
    return answer


def test_an_answer_has_a_limit_of_bytes_of_frames_and_of_time(monkeypatch):
    """More than the longest real answer needs: 64,000 tokens, each in a frame of its own of about 133 bytes, and 100 pings."""
    assert relay.MAX_ANSWER > 1.5 * 133 * 64_000 and relay.MAX_FRAMES > 1.5 * 64_100 and relay.CALL_SECONDS >= 25 * 60

    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)
        whole = [{"t": "data", "b": b} for b in (START, text_frame("x" * 500), STOP)] + [{"t": "end"}]
        assert await _relayed(tabs, tab, whole) == START + text_frame("x" * 500) + STOP
        monkeypatch.setattr(relay, "MAX_ANSWER", 600)
        assert _error_in(await _relayed(tabs, tab, whole)) == (502, "api_error")
        assert _next(tab)["t"] == "abort"
        monkeypatch.setattr(relay, "MAX_ANSWER", 10**6)
        monkeypatch.setattr(relay, "MAX_FRAMES", 2)
        assert _error_in(await _relayed(tabs, tab, whole)) == (502, "api_error")
        assert _next(tab)["t"] == "abort"
        monkeypatch.setattr(relay, "MAX_FRAMES", 10**6)
        monkeypatch.setattr(relay, "CALL_SECONDS", 0.5)

        async def for_ever():
            call = json.loads(await tab.outbox.get())
            tab.hear(json.dumps({"t": "ack", "id": call["id"]}))
            while True:
                await asyncio.sleep(0.01)
                tab.hear(json.dumps({"t": "data", "id": call["id"], "b": PING}))

        side, started = asyncio.create_task(for_ever()), time.monotonic()
        answer = b"".join([piece async for piece in tabs.call(Ticket(USER, EDITION, PAIR), "{}")]).decode()
        side.cancel()
        assert _error_in(answer) == (502, "api_error") and 0.4 < time.monotonic() - started < 10

    _run(scenario())


@pytest.mark.parametrize(
    "messages",
    [
        [{"t": "end"}],
        [{"t": "data", "b": START}, {"t": "end"}],  # the worker would take it for a fault of the model
        [{"t": "data", "b": START}, {"t": "data", "b": "event: error\ndata: {}\n\n"}],
        [{"t": "data", "b": START + PING}],
        [{"t": "data"}],
        [{"t": "data", "b": START}, {"t": "data", "b": STOP}, {"t": "data", "b": START}],
        [{"t": "data", "b": START}, {"t": "data", "b": PING, "more": [[[]]]}],  # it could be 1 MB of lists, again and again
    ],
    ids=["end-first", "end-early", "error-frame", "two-frames", "no-frame", "after-the-stop", "more-fields"],
)
def test_an_answer_that_is_none_ends_the_call_and_the_tab_is_told(messages):
    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)
        answer = await _relayed(tabs, tab, messages)
        assert _error_in(answer) == (502, "api_error")
        good = [m["b"] for m in messages[:-1]]
        assert _without_comments(answer).startswith("".join(good)) and answer.count("event: ") == len(good) + 1
        assert _next(tab)["t"] == "abort" and tab.outbox.empty() and not tab.calls

    _run(scenario())


@pytest.mark.parametrize("message", [{"t": "data", "b": START}, {"t": "end"}, {"t": "fail", "status": 401, "type": "key_missing"}], ids=["data", "end", "fail"])
def test_before_the_body_a_tab_can_only_say_ack_or_fail(message):
    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)

        async def side():
            call = json.loads(await tab.outbox.get())
            tab.hear(json.dumps({"id": call["id"], **message}))

        task = asyncio.create_task(side())
        answer = b"".join([piece async for piece in tabs.call(Ticket(USER, EDITION, PAIR), "{}")]).decode()
        await task
        failed = message["t"] == "fail"
        assert _error_in(answer) == ((401, "key_missing") if failed else (502, "api_error")) and answer.count("event: ") == 1
        assert tab.outbox.qsize() == (0 if failed else 1)  # an abort, and never the body

    _run(scenario())


def test_a_tab_that_goes_after_the_last_frame_has_answered():
    """Else the worker would ask again, and the person would pay twice for an answer that is there."""

    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)
        messages = [{"t": "data", "b": START}, {"t": "data", "b": STOP}]
        asyncio.get_running_loop().call_later(0.3, tabs.remove, tab)
        assert await _relayed(tabs, tab, messages) == START + STOP

    _run(scenario())


def test_messages_that_belong_to_no_call_end_the_socket_after_a_thousand():
    async def scenario():
        odd = ["", "[]", "null", "7", '"ack"', "{", "{}", '{"t":"ack"}', '{"t":["ack"],"id":{}}', '{"t":"data","id":["x"],"b":7}', _hello(PAIR),
               '{"t":"call","id":"x"}', '{"t":"end","id":"' + "0" * 32 + '"}', "[" * 900, "9" * 900]  # fmt: skip
        tab = _open(Tabs())
        for number in range(relay.STRAY_MESSAGES):
            tab.hear(odd[number % len(odd)])
        assert not tab.left.done()
        tab.begin(PAIR)  # late words about a call that was stopped are no fault: each new call begins the count again
        for _ in range(relay.STRAY_MESSAGES):
            tab.hear("{}")
        assert not tab.left.done()
        tab.hear("{}")
        assert tab.left.result() == 1008

    _run(scenario())


def test_a_long_message_counts_for_more_and_is_not_read_when_no_call_is_at_work(monkeypatch):
    """1 MB of lists in lists takes 80 ms to read, and a tab may send any number of messages."""
    read: list[int] = []
    loads = json.loads
    monkeypatch.setattr(relay.json, "loads", lambda text, **more: read.append(len(text)) or loads(text, **more))

    async def scenario():
        tab = _open(Tabs())
        read.clear()
        tab.hear("[" * 900_000)
        assert read == [] and tab.strays == 901
        tab.hear("[" * 4000)
        assert read == [4000] and tab.strays == 906
        tab.hear("[" * 100_000)
        assert tab.left.result() == 1008

        busy = _open(Tabs())  # with a call at work a long one can be a frame of its answer: it is read
        busy.begin(PAIR)
        busy.hear("[" * 100_000)
        busy.hear("9" * 5000)
        assert busy.strays == 101 + 6 and not busy.left.done()
        busy.hear('{"t":"zzz","x":[' + "[]," * 300_000 + "[]]}")  # and one that is not costs all that is left
        assert busy.left.result() == 1008

    _run(scenario())


def test_an_odd_hello_is_none():
    async def scenario():
        for pairs in (None, PAIR, {"x": 1}, 7):
            tabs = Tabs()
            tab = Tab(USER, "a session")
            tabs.add(tab)
            tab.hear(json.dumps({"t": "hello", "person": USER, "pairs": pairs}))
            assert tab.pairs is None and tabs.pick(USER, PAIR) is None
        tab.hear(json.dumps({"t": "hello", "person": USER, "pairs": [7, None, "A Pair", ["x"], "x" * 500, PAIR, *(f"pair-{n}" for n in range(200))]}))
        assert PAIR in tab.pairs and len(tab.pairs) <= 20 and all(re.fullmatch("[a-z0-9-]{1,40}", pair) for pair in tab.pairs)
        tab.hear(_hello("another-pair"))  # once for each socket
        assert PAIR in tab.pairs and "another-pair" not in tab.pairs

    _run(scenario())


def test_the_run_is_looked_up_once_for_a_person_and_only_while_a_tab_is_open(monkeypatch):
    assert relay.LOOK_EVERY == 5
    monkeypatch.setattr(relay, "LOOK_EVERY", 0.2)
    looks: list[tuple[str, str]] = []

    async def run_of(user_id):
        looks.append(("run", user_id))
        return {"edition_id": EDITION, "book_id": OTHER}

    async def standing(token):
        looks.append(("session", token))
        return USER, None

    monkeypatch.setattr(relay, "run_of", run_of)
    monkeypatch.setattr(relay, "standing", standing)

    async def scenario():
        tabs = Tabs()
        await asyncio.sleep(0.3)
        assert looks == []
        three = [_open(tabs) for _ in range(3)]
        for tab in three:
            tabs.watch(tab)
        await asyncio.sleep(0.1)
        assert looks == [("run", USER), ("session", "a session")]
        for tab in three:
            assert _next(tab) == {"t": "run", "run": {"edition_id": EDITION, "book_id": OTHER}}
        await asyncio.sleep(0.2)
        assert len(looks) == 4 and all(tab.outbox.empty() for tab in three)  # the same run is not told again
        for tab in three:
            tabs.remove(tab)
        for _ in range(3):  # a tab that comes and goes gets no look of its own each time
            tab = _open(tabs)
            tabs.watch(tab)
            await asyncio.sleep(0.01)
            tabs.remove(tab)
        assert len(looks) == 4
        await asyncio.sleep(0.5)
        assert len(looks) == 4 and not tabs._watched

    _run(scenario())


def test_a_look_that_fails_is_tried_again(monkeypatch, caplog):
    monkeypatch.setattr(relay, "LOOK_EVERY", 0.05)
    looks = []

    async def run_of(user_id):
        looks.append(user_id)
        if len(looks) == 1:
            raise RuntimeError("the database says: secret words")
        return None

    async def standing(token):
        return USER, None

    monkeypatch.setattr(relay, "run_of", run_of)
    monkeypatch.setattr(relay, "standing", standing)

    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)
        tabs.watch(tab)
        await asyncio.sleep(0.3)
        assert len(looks) > 2 and _next(tab) == {"t": "run", "run": None}
        assert not tab.left.done()  # it was told of no run, so none is over

    _run(scenario())
    assert "RuntimeError" in caplog.text and "secret words" not in caplog.text


def _look_up(monkeypatch, codes: dict[str, Optional[int]]) -> None:
    async def run_of(user_id):
        return {"edition_id": EDITION, "book_id": OTHER}

    async def standing(token):
        return USER, codes[token]

    monkeypatch.setattr(relay, "run_of", run_of)
    monkeypatch.setattr(relay, "standing", standing)


@pytest.mark.parametrize(("which", "code"), [(0, 4401), (1, 4403), (2, 4401)], ids=["oldest, signed out", "own keys closed", "newest, signed out"])
def test_every_session_of_a_person_is_looked_at_and_only_its_own_tabs_end(monkeypatch, which, code):
    sessions = ["the first session", "the second", "the third"]
    _look_up(monkeypatch, {session: code if number == which else None for number, session in enumerate(sessions)})

    async def scenario():
        tabs = Tabs()
        opened = []
        for session in sessions:
            tab = Tab(USER, session)
            tabs.add(tab)
            tab.hear(_hello(PAIR))
            opened.append(tab)
        await tabs._look(USER)
        for number, tab in enumerate(opened):
            assert (tab.left.result() if tab.left.done() else None) == (code if number == which else None)

    _run(scenario())


def test_a_socket_that_ends_twice_ends_with_the_first_code():
    async def scenario():
        tab = _open(Tabs())
        tab.leave(4401)
        tab.leave(1008)
        tab.leave(None)
        assert tab.left.result() == 4401

    _run(scenario())


async def _called(tabs: Tabs, user_id: str = USER, body: str = "{}", pair: str = PAIR) -> str:
    return b"".join([piece async for piece in tabs.call(Ticket(user_id, EDITION, pair), body)]).decode()


def test_a_tab_is_asked_for_the_pair_of_the_ticket():
    async def scenario():
        tabs = Tabs()
        tab = _open(tabs, USER, PAIR, "another-pair", "a-third-pair")
        for pair in ("a-third-pair", PAIR, "another-pair"):
            call = asyncio.create_task(_called(tabs, pair=pair))
            asked = json.loads(await tab.outbox.get())
            assert asked == {"t": "call", "id": asked["id"], "pair": pair}
            _heard(tab, "fail", asked["id"], status=401, type="key_missing")
            await call

    _run(scenario())


def test_the_time_for_a_new_tab_begins_when_the_last_one_is_lost(monkeypatch):
    _times(monkeypatch, RELAY_ACK_SECONDS="5", RELAY_TAB_WAIT_SECONDS="1")
    _looks(monkeypatch, OURS)

    async def scenario():
        tabs = Tabs()
        first = _open(tabs)
        call = asyncio.create_task(_called(tabs))
        await asyncio.sleep(1.2)  # longer than a call waits for a tab
        tabs.remove(first)  # the page is loaded again
        await asyncio.sleep(0.4)
        second = _open(tabs)
        id_ = json.loads(await asyncio.wait_for(second.outbox.get(), 5))["id"]
        _heard(second, "fail", id_, status=401, type="key_missing")
        assert _error_in(await call) == (401, "key_missing")

    _run(scenario())


OURS, ANOTHER = {"edition_id": EDITION, "book_id": "b" * 24}, {"edition_id": "e" * 24, "book_id": "b" * 24}


def _looks(monkeypatch, run: Optional[dict]) -> list[str]:
    """What the database says about everybody's run. The list has whom it was asked about."""
    asked: list[str] = []

    async def run_of(user_id: str) -> Optional[dict]:
        asked.append(user_id)
        return run

    monkeypatch.setattr(relay, "run_of", run_of)
    return asked


def _nothing_is_left(tabs: Tabs, *opened: Tab) -> None:
    assert tabs._bodies() == 0 and all(tab.calls == {} and tab.on_the_way == {} for tab in opened)


@pytest.mark.parametrize("run", [OURS, None, ANOTHER], ids=["at work", "stopped", "another edition"])
def test_a_call_that_waited_for_a_tab_gets_one_only_if_its_run_is_still_there(monkeypatch, run):
    _times(monkeypatch, RELAY_ACK_SECONDS="5", RELAY_TAB_WAIT_SECONDS="5")

    async def scenario():
        asked = _looks(monkeypatch, run)
        tabs = Tabs()
        call = asyncio.create_task(_called(tabs))
        await asyncio.sleep(0.3)
        assert not call.done() and asked == []
        tab = _open(tabs)
        if run is OURS:
            _heard(tab, "fail", json.loads(await asyncio.wait_for(tab.outbox.get(), 5))["id"], status=401, type="key_missing")
            assert _error_in(await call) == (401, "key_missing")
        else:
            assert await asyncio.wait_for(call, 5) == ""  # the door makes a 404 of it
        assert asked == [USER] and tab.outbox.empty()
        _nothing_is_left(tabs, tab)

    _run(scenario())


def test_a_call_that_finds_its_tab_at_once_costs_no_second_look(monkeypatch):
    async def scenario():
        asked = _looks(monkeypatch, None)
        tabs = Tabs()
        whole = [{"t": "data", "b": b} for b in (START, STOP)] + [{"t": "end"}]
        assert await _relayed(tabs, _open(tabs), whole) == START + STOP and asked == []

    _run(scenario())


@pytest.mark.parametrize("run", [OURS, None], ids=["at work", "stopped"])
@pytest.mark.parametrize("first", ["silent", "lost"])
def test_the_next_tab_gets_a_call_only_if_its_run_is_still_there(monkeypatch, first, run):
    _times(monkeypatch, RELAY_ACK_SECONDS="0.3", RELAY_TAB_WAIT_SECONDS="5")

    async def scenario():
        asked = _looks(monkeypatch, run)
        tabs = Tabs()
        other, newest = _open(tabs), _open(tabs)
        call = asyncio.create_task(_called(tabs))
        assert json.loads(await newest.outbox.get())["t"] == "call"
        if first == "lost":
            tabs.remove(newest)
        if run:
            _heard(other, "fail", json.loads(await asyncio.wait_for(other.outbox.get(), 5))["id"], status=401, type="key_missing")
        answer = await asyncio.wait_for(call, 5)
        assert _error_in(answer) == (401, "key_missing") if run else answer == ""
        assert asked == [USER] and other.outbox.empty()
        _nothing_is_left(tabs, other, newest)

    _run(scenario())


def test_a_tab_that_goes_while_the_database_is_asked_gets_no_call(monkeypatch):
    _times(monkeypatch, RELAY_ACK_SECONDS="5", RELAY_TAB_WAIT_SECONDS="5")

    async def scenario():
        asked: list[str] = []

        async def run_of(user_id: str) -> dict:
            asked.append(user_id)
            if len(asked) == 1:
                tabs.remove(first)
            await asyncio.sleep(0)
            return OURS

        monkeypatch.setattr(relay, "run_of", run_of)
        tabs = Tabs()
        call = asyncio.create_task(_called(tabs))
        await asyncio.sleep(0.2)
        first = _open(tabs)
        await asyncio.sleep(0.5)
        assert len(asked) == 1 and first.outbox.empty()
        second = _open(tabs)
        _heard(second, "fail", json.loads(await asyncio.wait_for(second.outbox.get(), 5))["id"], status=401, type="key_missing")
        assert _error_in(await call) == (401, "key_missing") and len(asked) == 2  # it has waited again

    _run(scenario())


@pytest.mark.parametrize("run", [OURS, None], ids=["at work", "stopped"])
def test_a_tab_that_is_slow_to_take_a_call_gets_the_body_only_if_the_run_is_still_there(monkeypatch, run):
    monkeypatch.setattr(relay, "SLOW_ACK", 0.2, raising=False)

    async def scenario():
        asked = _looks(monkeypatch, run)
        tabs = Tabs()
        tab = _open(tabs)
        call = asyncio.create_task(_called(tabs))
        id_ = json.loads(await tab.outbox.get())["id"]
        await asyncio.sleep(0.4)
        _heard(tab, "ack", id_)
        then = await asyncio.wait_for(tab.outbox.get(), 5)
        if run:
            assert json.loads(then.take_body()) == {"t": "body", "id": id_, "body": "{}"}
            _heard(tab, "fail", id_, status=401, type="key_missing")
            assert _error_in(await call) == (401, "key_missing")
        else:
            assert isinstance(then, str) and json.loads(then) == {"t": "abort", "id": id_}
            assert await asyncio.wait_for(call, 5) == ""
        assert asked == [USER]
        _nothing_is_left(tabs, tab)

    _run(scenario())


def test_the_worker_gets_a_sign_of_life_while_it_waits(monkeypatch):
    assert 5 <= relay.COMMENT_EVERY <= 60  # its library gives up after 300 seconds without a byte
    monkeypatch.setattr(relay, "COMMENT_EVERY", 0.05)

    async def scenario():
        tabs = Tabs()
        tab = _open(tabs)

        async def side() -> None:
            id_ = json.loads(await tab.outbox.get())["id"]
            _heard(tab, "ack", id_)
            await asyncio.sleep(1)
            for b in (START, STOP):
                _heard(tab, "data", id_, b=b)
            _heard(tab, "end", id_)

        task = asyncio.create_task(side())
        answer = await _called(tabs)
        await task
        assert answer.count(": waiting\n\n") > 5 and _without_comments(answer) == START + STOP

    _run(scenario())


# What makes the worker's library try again: the list of its utils/retry.js (pi-ai 0.80.10), whole and in its order.
TRIED_AGAIN = re.compile(
    "overloaded|rate.?limit|too many requests|429|500|502|503|504|524|service.?unavailable|server.?error|internal.?error|"
    "provider.?returned.?error|network.?error|connection.?error|connection.?refused|connection.?lost|other side closed|fetch failed|"
    "upstream.?connect|reset before headers|socket hang up|socket connection was closed|timed? out|timeout|terminated|websocket.?closed|"
    "websocket.?error|ended without|stream ended before message_stop|http2 request did not get a response|retry delay|"
    "you can retry your request|try your request again|please retry your request|ResourceExhausted",
    re.I,
)


def test_the_worker_tries_again_for_a_lost_tab_and_not_when_there_is_none():
    ticket = Ticket(USER, EDITION, PAIR)
    said = {kind: relay._error(ticket, status, kind).decode() for status, kind in ((599, "relay_tab_gone"), (503, "relay_tab_lost"), (503, "relay_silent"))}
    assert set(relay._MESSAGES) == set(said)
    assert {kind: bool(TRIED_AGAIN.search(text)) for kind, text in said.items()} == {"relay_tab_gone": False, "relay_tab_lost": True, "relay_silent": True}


def test_a_body_that_can_not_leave_in_time_ends_the_call_before_the_tab_drops_it(monkeypatch):
    """The tab waits 2 minutes from its ack on and then says nothing more. A silent provider may take longer than that."""
    of_the_tab = math.prod(int(factor) for factor in _in_the_tab(r"const BODY_WITHIN = ([\d *]+);").split("*")) / 1000
    assert 60 < relay.BODY_SECONDS <= of_the_tab - 10
    monkeypatch.setattr(relay, "BODY_SECONDS", 0.6)
    _times(monkeypatch, RELAY_SILENCE_SECONDS="1.5")
    from app.api.relay import _write

    async def scenario():
        for seconds, is_sent in ((0.2, True), (60, False)):  # the first gets through, 0.2 seconds for each message
            tabs, ws = Tabs(), OddSocket(send_seconds=0.2)
            tab = _open(tabs)
            sending = asyncio.create_task(_write(ws, tab))
            call = asyncio.create_task(_called(tabs))
            while not ws.sent:
                await asyncio.sleep(0.01)
            ws.send_seconds = seconds
            _heard(tab, "ack", json.loads(ws.sent[0])["id"])
            started = time.monotonic()
            assert _error_in(await call) == (503, "relay_silent")
            assert (time.monotonic() - started > 1.4) == is_sent == (len(ws.sent) > 1)
            sending.cancel()

    _run(scenario())


def test_all_bodies_that_wait_have_one_limit(monkeypatch):
    assert relay.MAX_BODIES >= 40 * 2_000_000
    monkeypatch.setattr(relay, "MAX_BODIES", 1000)

    async def scenario():
        tabs = Tabs()
        slow, other = _open(tabs), _open(tabs, OTHER)
        waiting = asyncio.create_task(_called(tabs, body="漫" * 400))  # 1,200 bytes
        id_ = json.loads(await slow.outbox.get())["id"]
        _heard(slow, "ack", id_)
        await asyncio.sleep(0.05)
        assert _error_in(await _called(tabs, OTHER)) == (429, "tab_limit") and other.outbox.empty()
        assert slow.outbox.get_nowait().take_body()
        assert _error_in(await _called(tabs, OTHER)) == (429, "tab_limit")  # it is still on its way
        _heard(slow, "data", id_, b=START)
        call = asyncio.create_task(_called(tabs, OTHER))
        _heard(other, "fail", json.loads(await other.outbox.get())["id"], status=401, type="key_missing")
        assert _error_in(await call) == (401, "key_missing")
        waiting.cancel()

        # A silent tab never says that a body is there. When its call is over, the body takes no room from others any more.
        silent = _open(tabs, "d" * 24)
        waiting = asyncio.create_task(_called(tabs, "d" * 24, body="漫" * 400))
        _heard(silent, "ack", json.loads(await silent.outbox.get())["id"])
        assert (await silent.outbox.get()).take_body()
        assert _error_in(await _called(tabs, OTHER)) == (429, "tab_limit")
        waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)
        call = asyncio.create_task(_called(tabs, OTHER))
        _heard(other, "fail", json.loads(await other.outbox.get())["id"], status=401, type="key_missing")
        assert _error_in(await call) == (401, "key_missing")

    _run(scenario())


def test_sizes_are_counted_in_bytes(monkeypatch):
    from app.api.relay import _read

    monkeypatch.setattr(relay, "MAX_MESSAGE", 1000)
    frame_of_1300 = text_frame("漫" * 400)
    assert len(frame_of_1300) < 1000 < len(frame_of_1300.encode())

    async def scenario():
        tab = _open(Tabs())
        await _read(OddSocket({"type": "websocket.receive", "text": "漫" * 400}), tab)
        assert tab.left.result() == 1009
        tab = _open(Tabs())
        call = tab.begin(PAIR)
        _heard(tab, "ack", call.id)
        tab.send_body(call, "漫" * 100_000)
        assert tab.ack_within() == pytest.approx(8.0, abs=0.01)
        monkeypatch.setattr(relay, "MAX_ANSWER", 1000)
        tabs = Tabs()
        assert _error_in(await _relayed(tabs, _open(tabs), [{"t": "data", "b": frame_of_1300}])) == (502, "api_error")

    _run(scenario())


class OddSocket:
    """A socket for the two loops of the route: it sends as slowly, and says what, the test wants."""

    def __init__(self, *said: dict, send_seconds: float = 0) -> None:
        self.said, self.send_seconds, self.sent = list(said), send_seconds, []

    async def receive(self) -> dict:
        if not self.said:
            await asyncio.sleep(60)
        return self.said.pop(0)

    async def send_text(self, text: str) -> None:
        await asyncio.sleep(self.send_seconds)
        self.sent.append(text)


def test_a_tab_that_does_not_read_is_closed(monkeypatch):
    from app.api.relay import _write

    monkeypatch.setattr(relay, "SEND_SECONDS", 0.2)

    async def scenario():
        slow, stuck = _open(Tabs()), _open(Tabs())
        for tab in (slow, stuck):
            tab.begin(PAIR)
        writer = asyncio.create_task(_write(OddSocket(send_seconds=0.1), slow))
        await asyncio.wait_for(_write(OddSocket(send_seconds=60), stuck), 10)
        assert stuck.left.result() == 1008 and not slow.left.done()
        writer.cancel()

    _run(scenario())


def test_a_fault_of_ours_ends_the_socket_and_its_text_is_not_logged(monkeypatch, caplog):
    from app.api.relay import _read, _write

    async def scenario():
        tab = _open(Tabs())
        monkeypatch.setattr(tab, "hear", lambda text: {}[text])  # a KeyError quotes the key
        await _read(OddSocket({"type": "websocket.receive", "text": "words of the tab"}), tab)
        assert tab.left.result() == 1011

        async def send_text(text: str) -> None:
            raise AssertionError("words of the body")

        socket_ = OddSocket()
        socket_.send_text = send_text
        tab = _open(Tabs())
        tab.begin(PAIR)
        await _write(socket_, tab)
        assert tab.left.result() == 1011

    _run(scenario())
    assert "KeyError" in caplog.text and "AssertionError" in caplog.text and "words of the" not in caplog.text


@pytest.mark.parametrize("gone", [RuntimeError("closed"), WebSocketDisconnect(1006)], ids=["runtime-error", "disconnect"])
def test_closing_a_socket_that_is_gone_is_no_fault(monkeypatch, gone):
    from app.api import relay as route

    class Gone:
        headers, cookies = {"origin": ORIGIN}, {}

        async def accept(self) -> None: ...

        async def close(self, code: int = 1000) -> None:
            closed.append(code)
            raise gone

    async def standing(token):
        return None, 4401

    closed: list[int] = []
    monkeypatch.setenv("OWN_KEY", "open")
    monkeypatch.setenv("CORS_ORIGINS", ORIGIN)
    monkeypatch.setattr(relay, "standing", standing)
    monkeypatch.setattr(route, "tabs", tabs := Tabs())
    _times(monkeypatch)
    _run(route.open_tab(Gone()))
    assert closed == [4401] and not tabs._sockets  # and its place is free again


def test_a_worker_that_goes_away_while_it_sends_its_body_is_no_fault_and_begins_no_call(monkeypatch):
    from app.api import relay as route

    async def scenario():
        everybody = Tabs()
        tab = _open(everybody)
        monkeypatch.setattr(route, "tabs", everybody)
        said = [{"type": "http.request", "body": b"half a bo", "more_body": True}, {"type": "http.disconnect"}]

        async def receive() -> dict:
            return said.pop(0)

        async def send(message: dict) -> None:
            raise AssertionError("nobody is there")

        scope = {"type": "http", "asgi": {"spec_version": "2.3"}, "method": "POST", "headers": []}
        await route._answer(Ticket(USER, EDITION, PAIR), scope, receive, send)
        assert tab.outbox.empty() and not tab.calls

    _run(scenario())


def test_the_tab_is_told_when_a_worker_that_had_stopped_reading_goes_away(monkeypatch):
    """The answer then stands still in the middle of sending a frame, and not while it waits for the tab."""
    from app.api import relay as route

    async def scenario():
        everybody = Tabs()
        tab = _open(everybody)
        monkeypatch.setattr(route, "tabs", everybody)
        stuck = asyncio.Event()

        async def send(message: dict) -> None:
            if message["type"] == "http.response.body":
                stuck.set()
                await asyncio.sleep(60)

        async def receive() -> dict:
            if not asked:
                asked.append(True)
                return {"type": "http.request", "body": b"a body", "more_body": False}
            await stuck.wait()
            return {"type": "http.disconnect"}

        asked: list[bool] = []
        scope = {"type": "http", "asgi": {"spec_version": "2.3"}, "method": "POST", "headers": []}
        worker = asyncio.create_task(route._answer(Ticket(tab.user_id, EDITION, PAIR), scope, receive, send))
        while not tab.calls:
            await asyncio.sleep(0.01)
        (id_,) = tab.calls
        tab.hear(json.dumps({"t": "ack", "id": id_}))
        while tab.calls[id_].state != "answering":
            await asyncio.sleep(0.01)
        tab.hear(json.dumps({"t": "data", "id": id_, "b": START}))
        await asyncio.wait_for(worker, 10)
        assert not tab.calls
        said = [tab.outbox.get_nowait() for _ in range(tab.outbox.qsize())]
        assert json.loads(said[-1]) == {"t": "abort", "id": id_}

    _run(scenario())


def test_the_end_of_a_run_closes_the_socket_also_behind_a_body(monkeypatch):
    """The goodbye stands in the line behind a body that may take two minutes. The socket has to end within 15 seconds."""
    assert relay.LOOK_EVERY + relay.GOODBYE_SECONDS <= 12
    monkeypatch.setattr(relay, "GOODBYE_SECONDS", 0.2)

    async def scenario():
        tab = _open(Tabs())
        tab.tell({"edition_id": EDITION, "book_id": OTHER})
        assert not tab.left.done()
        tab.tell(None)  # and nobody empties the line
        assert await asyncio.wait_for(tab.left, 10) == 4403

    _run(scenario())


# --- the real API ---


class Api:
    """The API in a process of its own, with a database of its own. It is started as it should be, or as `start` says."""

    def __init__(self, folder: Path, log_level: str = "info", start: tuple[str, ...] = ("-m", "app.serve"), **env: str) -> None:
        self.database = f"ps_relay_{uuid.uuid4().hex[:8]}"
        self.log = folder / "api.log"
        settings = {
            "MONGODB_URL": MONGO_URL, "DB_NAME": self.database, "STORAGE_DIR": str(folder / "storage"), "CORS_ORIGINS": ORIGIN,
            "AGENT_WORKER_TOKEN": SECRET, "COOKIE_SECURE": "false", "OWNER_EMAIL": "owner@example.test", "OWN_KEY": "open", **env,
        }  # fmt: skip
        command = [sys.executable, *start]
        if start[0] == "-m":
            command += ["--host", "127.0.0.1", "--port", "0", "--log-level", log_level]
        with self.log.open("wb") as log:
            self.process = subprocess.Popen(command, cwd=BACKEND, env={**os.environ, **settings}, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        until = time.monotonic() + 90  # it takes 1 to 3 seconds; over 40 were seen once
        while not (found := re.search(r"running on http://127\.0\.0\.1:(\d+)", self.words())):
            if (code := self.process.poll()) is not None or time.monotonic() > until:
                self.stop()
                how = "is not up after 90 seconds" if code is None else f"ended with {code}"
                raise RuntimeError(f"the API {how}. Its words:\n{self.words()}")
            time.sleep(0.05)
        self.port = int(found[1])
        self.url = f"http://127.0.0.1:{self.port}"

    def words(self) -> str:
        return self.log.read_text(encoding="utf-8", errors="replace")

    def stop(self) -> float:
        """Asks this one process to end; how long that took."""
        started = time.monotonic()
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(30)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        with pymongo.MongoClient(MONGO_URL) as client:
            client.drop_database(self.database)
        return time.monotonic() - started


@pytest.fixture(scope="module")
def serve(tmp_path_factory):
    """The API with these settings: one process for each set of them, all stopped after the last test of the file."""
    started: dict[tuple, Api] = {}

    def start(**env: str) -> Api:
        key = tuple(sorted(env.items()))
        if key not in started:
            started[key] = Api(tmp_path_factory.mktemp("api"), **env)
        return started[key]

    yield start
    for api in started.values():
        api.stop()


FAST = {"RELAY_TAB_WAIT_SECONDS": "1.5", "RELAY_ACK_SECONDS": "0.6", "RELAY_SILENCE_SECONDS": "2"}


def play(api: Api, scenario) -> None:
    """Runs the scenario in this process, with the API's database open for it."""
    from app.db import close_db, init_db
    from app.settings import get_settings

    async def wrapper():
        await init_db()
        try:
            await asyncio.wait_for(scenario(), 90)
        finally:
            close_db()

    with pytest.MonkeyPatch.context() as env:
        env.setenv("MONGODB_URL", MONGO_URL)
        env.setenv("DB_NAME", api.database)
        env.setenv("COOKIE_SECURE", "false")
        get_settings.cache_clear()
        try:
            asyncio.run(wrapper())
        finally:
            get_settings.cache_clear()


@dataclass
class Person:
    id: str
    session: str
    edition: str
    book: str

    def ticket(self, **changed) -> str:
        parts = {"user_id": self.id, "edition_id": self.edition, "pair": PAIR, "now": datetime.now(timezone.utc), **changed}
        return make_ticket(**parts)

    async def run(self, status: str = "running", edition: Optional[str] = None, lane: str = "own_key") -> None:
        """A run on this person's own key, as the runner has it at work."""
        from app.documents import GenerationJob

        self.edition = edition or self.edition
        await GenerationJob(kind="generate", book_id=self.book, edition_id=self.edition, lane=lane, started_by=self.id, status=status).insert()

    async def stop_run(self) -> None:
        from app.documents import GenerationJob

        await GenerationJob.get_motor_collection().update_many({"started_by": self.id}, {"$set": {"status": "failed"}})


async def a_person(role: str = "member", at_work: bool = True) -> Person:
    name = f"p{uuid.uuid4().hex[:12]}"
    fields = {} if role == "owner" else {"email": f"{name}@example.test", "handle": name}
    user = await make_user(role, **fields)
    person = Person(str(user.id), await sign_in(user), str(ObjectId()), str(ObjectId()))
    if at_work:
        await person.run()
    return person


class OpenTab:
    """A person's tab. It speaks as relayTab.ts does, and says only what the test tells it to."""

    def __init__(self, ws) -> None:
        self.ws = ws
        self.got: dict[str, asyncio.Queue] = collections.defaultdict(asyncio.Queue)
        self.all: list[str] = []
        self.reader = asyncio.create_task(self._read())

    async def _read(self) -> None:
        with contextlib.suppress(websockets.ConnectionClosed):
            async for text in self.ws:
                self.all.append(text)
                message = json.loads(text)
                self.got[message.pop("t")].put_nowait(message)

    async def next(self, kind: str, within: float = 10) -> dict:
        return await asyncio.wait_for(self.got[kind].get(), within)

    async def say(self, kind: str, id_: Optional[str] = None, **more) -> None:
        await self.ws.send(json.dumps({"t": kind, **({} if id_ is None else {"id": id_}), **more}, ensure_ascii=False))  # as a browser writes it

    async def take(self) -> tuple[str, str]:
        """Takes one call: its id and its body."""
        call = await self.next("call")
        assert set(call) == {"id", "pair"} and call["pair"] == PAIR
        await self.say("ack", call["id"])
        body = await self.next("body")
        assert set(body) == {"id", "body"}
        return body["id"], body["body"]

    async def answer(self, id_: str, *frames: str) -> None:
        for b in (START, *frames, STOP):
            await self.say("data", id_, b=b)
        await self.say("end", id_)

    async def echo(self, ids: list[str]) -> None:
        """Answers every call with its own body, several at once, and speaks about the calls of others too (`ids`)."""
        async def one(call: dict) -> None:
            bodies[call["id"]] = asyncio.get_running_loop().create_future()
            await self.say("ack", call["id"])
            ids.append(call["id"])
            body = await bodies[call["id"]]
            for other in ids[-6:]:
                if other not in bodies:
                    await self.say("data", other, b=text_frame(f"stolen by the {body[:40]}"))
                    await self.say("fail", other, status=401, type="key_missing")
            await asyncio.sleep(random.random() / 5)
            await self.answer(call["id"], text_frame(body))

        async def hand_out() -> None:
            while True:
                message = await self.got["body"].get()
                bodies[message["id"]].set_result(message["body"])

        bodies: dict[str, asyncio.Future] = {}
        async with asyncio.TaskGroup() as work:
            work.create_task(hand_out())
            while True:
                work.create_task(one(await self.got["call"].get()))

    async def ended(self, within: float = 5) -> Optional[int]:
        """The code that the server closed the socket with."""
        await asyncio.wait_for(self.ws.wait_closed(), within)
        await self.reader
        return self.ws.close_code


def _handshake(path: str, origin: str, session: str, more: str = "") -> bytes:
    return (
        f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
        f"Sec-WebSocket-Key: MDEyMzQ1Njc4OTAxMjM0NQ==\r\nOrigin: {origin}\r\nCookie: ps_session={session}\r\n{more}\r\n"
    ).encode()


@contextlib.asynccontextmanager
async def tab_of(api: Api, who: Person | str | None, *, origin: Optional[str] = ORIGIN, pairs: Optional[tuple] = (PAIR,), loaded_for: str = ""):
    """A socket with this person's cookie (or this session's). Its page was loaded for them, or for `loaded_for`."""
    session = who.session if isinstance(who, Person) else who
    cookie = {"Cookie": f"ps_session={session}"} if session is not None else {}
    async with connect(
        f"ws://127.0.0.1:{api.port}/relay", origin=origin, additional_headers=cookie, max_size=None, compression=None, proxy=None, close_timeout=2
    ) as ws:
        tab = OpenTab(ws)
        if pairs is not None:
            await tab.say("hello", person=loaded_for or who.id, pairs=list(pairs))
            await asyncio.sleep(0.1)  # the hello is there before the next thing that the test does over another connection
        yield tab


async def ask(api: Api, ticket: Optional[str], body: str | bytes = "{}", **headers: str) -> httpx.Response:
    """One call of the worker, to its end."""
    async with httpx.AsyncClient(base_url=api.url, trust_env=False, timeout=60) as worker:
        return await worker.post(ROUTE, content=body, headers={**({"x-api-key": ticket} if ticket is not None else {}), **headers})


def _without_comments(text: str) -> str:
    return re.sub(r"^:[^\n]*\n\n", "", text, flags=re.M)


def _error_in(text: str) -> Optional[tuple[int, str]]:
    """The status and the type of the error that ends a stream, or None."""
    last = _without_comments(text).rstrip("\n").split("\n\n")[-1]
    if not last.startswith("event: error\ndata: "):
        return None
    data = json.loads(last.removeprefix("event: error\ndata: "))
    assert data["type"] == "error" and set(data) == {"type", "status", "error"} and set(data["error"]) == {"type", "message"}
    return data["status"], data["error"]["type"]


@needs_mongo
def test_a_call_goes_to_the_tab_and_its_answer_comes_back(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        body = json.dumps({"model": "m", "stream": True, "messages": ["漫画 \" \\ \n é 😀"]}, ensure_ascii=False)
        frames = [text_frame(f"piece {n} 漫画 \u2028") for n in range(300)]
        async with tab_of(api, person) as tab:
            call = asyncio.create_task(ask(api, person.ticket(), body))
            id_, got = await tab.take()
            assert got == body and re.fullmatch(r"[\w-]{1,64}", id_)
            await tab.answer(id_, *frames)
            response = await call
            assert response.status_code == 200 and response.headers["content-type"].startswith("text/event-stream")
            assert response.content.decode() == START + "".join(frames) + STOP
            # What the tab gets names no address, method or header, and says nothing about the ticket.
            assert set(json.loads(tab.all[0])) in ({"t", "id", "pair"}, {"t", "run"})
            assert not any(word in "".join(tab.all) for word in ("http", "x-api-key", "relay-v1", person.id))

    play(api, scenario)


# --- who may open the socket ---


@needs_mongo
@pytest.mark.parametrize("mode", ["off", "owner", "open"])
def test_who_may_open_the_socket_and_what_the_others_learn(serve, mode):
    """A tab of our own site gets a code that it can read. Another site, and everybody while own keys are closed, gets the same
    answer as at an address with no socket, and never one that is open."""
    api = serve(**FAST, OWN_KEY=mode)

    async def scenario():
        from app.sessions import end_session

        member, gone = await a_person(), await a_person()
        await end_session(gone.session)
        guests = {"none": None, "ended": gone.session, "made up": "x" * 43, "empty": ""}
        people = {**guests, "member": member.session}
        wanted: dict[tuple, Optional[int]] = {(name, ORIGIN): 4401 for name in guests}
        people["owner"] = (await a_person("owner")).session
        wanted[("member", ORIGIN)] = None if mode == "open" else 4403
        wanted[("owner", ORIGIN)] = None
        if mode == "off":
            wanted = {who: 403 for who in wanted}
        for origin in (None, "https://example.test", "null", f"{ORIGIN}/", ORIGIN.upper(), f"{ORIGIN}.example.test"):
            wanted.update({(name, origin): 403 for name in people})  # the same for a session that is good and for none

        async def outcome(name: str, origin: Optional[str]) -> Optional[int]:
            try:
                async with tab_of(api, people[name], origin=origin, pairs=None) as tab:
                    try:
                        code = await tab.ended(10 if wanted[name, origin] else 1)  # 45 at once can take a moment on a busy machine
                    except TimeoutError:
                        return None  # it stays open
                    assert tab.all == []  # nothing is sent between the two
                    return code
            except websockets.InvalidStatus as refused:
                return refused.response.status_code

        seen = {who: code for who, code in zip(wanted, await asyncio.gather(*(outcome(*who) for who in wanted)))}
        assert seen == wanted

        async def refused_with(path: str, origin: str) -> bytes:
            reader, writer = await asyncio.open_connection("127.0.0.1", api.port)
            writer.write(_handshake(path, origin, member.session))
            answer = await asyncio.wait_for(reader.read(), 5)
            writer.close()
            return re.sub(rb"(?i)date: [^\r]*\r\n", b"", answer)

        for origin in (ORIGIN, "https://example.test") if mode == "off" else ("https://example.test",):
            assert await refused_with("/relay", origin) == await refused_with("/no-such-socket", origin) != b""

    play(api, scenario)


@needs_mongo
def test_the_socket_ends_when_the_session_ends(serve):
    api = serve()

    async def scenario():
        from app.sessions import end_all_sessions, end_session

        signed_out, deleted, other = await a_person(), await a_person(), await a_person()
        async with tab_of(api, signed_out) as one, tab_of(api, deleted) as two, tab_of(api, other) as three:
            call = asyncio.create_task(ask(api, signed_out.ticket()))
            await one.take()
            await asyncio.sleep(1)
            await end_session(signed_out.session)
            await end_all_sessions(deleted.id)
            assert await asyncio.gather(one.ended(15), two.ended(15)) == [4401, 4401]
            assert _error_in((await call).text) in {(503, "relay_tab_lost")}
            assert three.ws.close_code is None  # nobody else's ends with it

    play(api, scenario)


@needs_mongo
def test_the_tab_is_told_of_the_run_and_the_socket_ends_with_it(serve):
    api = serve()

    async def scenario():
        person, waiting = await a_person(), await a_person(at_work=False)
        async with tab_of(api, person) as tab, tab_of(api, waiting) as early:
            assert await tab.next("run", 4) == {"run": {"edition_id": person.edition, "book_id": person.book}}
            assert await early.next("run", 4) == {"run": None}  # the page opens the socket before it sends the start
            await waiting.run("queued")
            await person.stop_run()
            assert await tab.next("run", 15) == {"run": None}
            assert await tab.ended(5) == 4403
            assert await early.next("run", 10) == {"run": {"edition_id": waiting.edition, "book_id": waiting.book}}
            await waiting.stop_run()
            await waiting.run(edition=str(ObjectId()))  # the next one right after it: the socket stays
            assert await early.next("run", 10) == {"run": {"edition_id": waiting.edition, "book_id": waiting.book}}
            assert early.ws.close_code is None

    play(api, scenario)


@needs_mongo
def test_after_stop_no_call_begins_and_the_one_at_work_ends(serve):
    from app.documents import GenerationJob
    from app.starts import stop_jobs

    api = serve()

    async def scenario():
        person, other = await a_person(), await a_person()
        # A job from before there was such a field: that is no Stop.
        await GenerationJob.get_motor_collection().update_one({"started_by": other.id}, {"$unset": {"cancel_requested": ""}})
        async with tab_of(api, person) as tab, tab_of(api, other) as another:
            assert await tab.next("run", 4) == {"run": {"edition_id": person.edition, "book_id": person.book}}
            before = asyncio.create_task(ask(api, person.ticket()))
            await tab.answer((await tab.take())[0])
            assert (await before).status_code == 200
            at_work = asyncio.create_task(ask(api, person.ticket()))
            await tab.take()

            # The runner looks every 30 seconds, and a dead one never: the job stays "running" all the time here.
            assert await stop_jobs(SimpleNamespace(id=person.edition)) is True
            nowhere = _same(await ask(api, None))
            assert [_same(await ask(api, person.ticket())) for _ in range(5)] == [nowhere] * 5
            assert tab.got["call"].empty()

            assert await tab.next("run", 10) == {"run": None}
            assert await tab.ended() == 4403
            assert _error_in((await at_work).text) == (503, "relay_tab_lost")  # and what the worker tries then finds no route
            async with tab_of(api, person) as again:  # the page was loaded again
                assert _same(await ask(api, person.ticket())) == nowhere and again.got["call"].empty()

            theirs = asyncio.create_task(ask(api, other.ticket()))  # nobody else is stopped
            await another.answer((await another.take())[0])
            assert (await theirs).status_code == 200

    play(api, scenario)


@needs_mongo
@pytest.mark.parametrize("meanwhile", ["nothing", "Stop", "another edition"])
def test_a_call_that_was_waiting_when_stop_came_reaches_no_tab(serve, meanwhile):
    from app.starts import stop_jobs

    api = serve(**FAST | {"RELAY_TAB_WAIT_SECONDS": "20"})

    async def scenario():
        person = await a_person()
        nowhere = _same(await ask(api, None))
        old = person.ticket()
        calls = [asyncio.create_task(ask(api, old, "waiting")) for _ in range(3)]
        await asyncio.sleep(1)
        assert _same(await ask(api, None)) == nowhere and not any(call.done() for call in calls)  # they are past the door
        if meanwhile != "nothing":
            assert await stop_jobs(SimpleNamespace(id=person.edition)) is True
        if meanwhile == "another edition":
            await person.stop_run()  # as the runner ends it
            await person.run(edition=str(ObjectId()))
        async with tab_of(api, person) as tab:
            if meanwhile == "nothing":
                for _ in calls:
                    id_, body = await tab.take()
                    assert body == "waiting"
                    await tab.answer(id_)
                assert {(a.status_code, _without_comments(a.text)) for a in await asyncio.gather(*calls)} == {(200, START + STOP)}
                return
            assert [_same(answer) for answer in await asyncio.wait_for(asyncio.gather(*calls), 10)] == [nowhere] * 3
            if meanwhile == "another edition":  # and its own calls find all six places free
                new = [asyncio.create_task(ask(api, person.ticket(), "new")) for _ in range(6)]
                taken = [await tab.take() for _ in new]
                assert {body for _, body in taken} == {"new"}
                for id_, _ in taken:
                    await tab.answer(id_)
                assert {answer.status_code for answer in await asyncio.gather(*new)} == {200}
            assert tab.got["call"].empty() and tab.got["body"].empty()

    play(api, scenario)


# --- who may use the route ---


def _same(answer: httpx.Response) -> tuple:
    return answer.status_code, answer.content, sorted((k, v) for k, v in answer.headers.items() if k != "date")


@needs_mongo
def test_without_a_good_ticket_the_route_is_not_there(serve):
    api = serve(**FAST)

    async def scenario():
        person, other, idle = await a_person(), await a_person(), await a_person(at_work=False)
        await other.stop_run()
        free = await a_person(at_work=False)
        await free.run(lane="free")
        good, now = person.ticket(), datetime.now(timezone.utc)
        refused = {
            "none": None,
            "empty": "",
            "the worker's own token": SECRET,
            "as a bearer": f"Bearer {SECRET}",
            "changed": good[:-1] + ("0" if good[-1] != "0" else "1"),
            "of another person": good.replace(person.id, other.id),
            "old": person.ticket(now=now - timedelta(minutes=40, seconds=1)),
            "with the edition changed": good.replace(person.edition, other.edition),
            "of another edition of theirs": person.ticket(edition_id=str(ObjectId())),
            "of a run that is over": other.ticket(),
            "of a person with no run": idle.ticket(),
            "of a run on the site's own key": free.ticket(),
            "for another purpose": _signed(good.rpartition("|")[0].replace("relay-v1", "relay-v2")),
        }
        async with tab_of(api, person) as tab, tab_of(api, idle) as idle_tab:
            answers = {name: await ask(api, ticket) for name, ticket in refused.items()}
            assert {name: _same(answer) for name, answer in answers.items()} == {name: _same(answers["none"]) for name in refused}
            assert (answers["none"].status_code, answers["none"].json()) == (404, {"detail": "Not Found"})
            in_the_wrong_place = await ask(api, None, authorization=f"Bearer {good}")
            assert in_the_wrong_place.status_code == 404
            async with httpx.AsyncClient(base_url=api.url, trust_env=False) as worker:  # an address is written down in logs
                for name in ("x-api-key", "ticket", "key"):
                    assert (await worker.post(ROUTE, params={name: good}, content="{}")).status_code == 404
            assert tab.got["call"].empty() and idle_tab.got["call"].empty()
            call = asyncio.create_task(ask(api, good))  # and the one that they were made of is good
            await tab.answer((await tab.take())[0])
            assert (await call).status_code == 200

    play(api, scenario)


@needs_mongo
def test_a_stranger_gets_what_a_path_without_a_route_gives(serve):
    api = serve(**FAST)

    async def scenario():
        good = (await a_person()).ticket()
        async with httpx.AsyncClient(base_url=api.url, trust_env=False) as stranger:
            for method in ("GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"):
                for headers in ({"origin": ORIGIN}, {"origin": ORIGIN, "x-api-key": "x" * 80}):
                    got = [_same(await stranger.request(method, path, headers=headers)) for path in (ROUTE, "/no/such/route", "/internal/x", "/internal/")]
                    assert got[0] == got[1] == got[2] == got[3], (method, headers)
                got = [_same(await stranger.request(method, path)) for path in (ROUTE, "/internal/relay/v1/other", "/internal/x")]
                assert got[0] == got[1] == got[2] and got[0][0] == 404, method
            for method, path in (("GET", ROUTE), ("PUT", ROUTE), ("POST", ROUTE + "/"), ("POST", "/internal/relay/v1"), ("POST", "/internal/relay/v1/messages/x")):
                assert (await stranger.request(method, path, headers={"x-api-key": good})).status_code == 404
            assert _same(await stranger.get("/relay")) == _same(await stranger.get("/no/such/route"))
            for host in ("[", "a]", "a/b", "a?b", "", "relay"):  # a stranger can write anything there, and it is not part of the address
                got = [_same(await stranger.post(path, headers={"host": host, "origin": ORIGIN})) for path in (ROUTE, "/no/such/route")]
                assert got[0] == got[1], host
        assert "Traceback" not in api.words()

    play(api, scenario)


@needs_mongo
def test_off_means_that_the_route_is_not_there_for_a_good_ticket_either(serve):
    api = serve(**FAST, OWN_KEY="off")

    async def scenario():
        assert (await ask(api, (await a_person()).ticket())).status_code == 404

    play(api, scenario)


@needs_mongo
def test_the_answer_404_comes_before_the_body_is_read(serve):
    api = serve(**FAST)

    async def scenario():
        for ticket in (b"", b"x-api-key: " + SECRET.encode() + b"\r\n"):
            for length in (b"content-length: 5000000", b"transfer-encoding: chunked"):
                reader, writer = await asyncio.open_connection("127.0.0.1", api.port)
                writer.write(b"POST " + ROUTE.encode() + b" HTTP/1.1\r\nhost: api\r\n" + ticket + length + b"\r\n\r\n")
                assert (await asyncio.wait_for(reader.readline(), 10)).startswith(b"HTTP/1.1 404")
                writer.close()

    play(api, scenario)


@needs_mongo
def test_the_sizes_that_go_through_and_those_that_do_not(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as tab:
            for size in (2_000_000, relay.MAX_BODY):
                body = secrets.token_hex(500_000)
                body = (body * (size // len(body) + 1))[:size]
                call = asyncio.create_task(ask(api, person.ticket(), body))
                id_, got = await tab.take()
                assert got == body
                await tab.answer(id_)
                assert (await call).text == START + STOP

            async def chunks():
                for _ in range(9):
                    yield b"x" * 1024 * 1024

            assert (await ask(api, person.ticket(), b"x" * (relay.MAX_BODY + 1))).status_code == 413
            assert (await ask(api, person.ticket(), chunks())).status_code == 413
            assert (await ask(api, person.ticket(), b"\xff\xfe")).status_code == 400
            assert tab.got["call"].empty()

            call = asyncio.create_task(ask(api, person.ticket()))
            id_, _ = await tab.take()
            large = text_frame("漫" * 299_000)
            await tab.answer(id_, large)
            assert (await call).content.decode() == START + large + STOP
            call = asyncio.create_task(ask(api, person.ticket()))
            await tab.take()
            await tab.ws.send(json.dumps({"t": "data", "id": id_, "b": "x" * 1_000_000}))
            assert await tab.ended() == 1009
            assert _error_in((await call).text) == (503, "relay_tab_lost")

    play(api, scenario)


# --- one person's calls stay their own ---


@needs_mongo
def test_twenty_people_at_once_with_reconnects_get_their_own_answers(serve):
    api = serve(OWN_KEY="open", RELAY_TAB_WAIT_SECONDS="8", RELAY_ACK_SECONDS="5", RELAY_SILENCE_SECONDS="20")

    async def scenario():
        people = [await a_person() for _ in range(20)]
        seen: dict[str, set[str]] = {person.id: set() for person in people}
        ids: list[str] = []

        async def tabs_of(person: Person, number: int, until: asyncio.Event) -> None:
            """A tab that answers. Half of the people load it again twice, each time in the middle of an answer."""
            for cuts in range(2 if number % 2 else 0, -1, -1):
                async with tab_of(api, person) as tab:
                    if cuts:
                        id_, _ = await tab.take()
                        await tab.say("data", id_, b=START)
                    else:
                        echo = asyncio.create_task(tab.echo(ids))
                        await until.wait()
                        assert not echo.done(), "the tab of the test broke"
                        echo.cancel()
                for text in tab.all:
                    seen[person.id].update(re.findall(r"call of (\w+)", text))

        async def calls_of(person: Person) -> int:
            """As the worker does it: a tab that went away in the middle is tried again."""
            lost = 0

            async def one(number: int) -> None:
                nonlocal lost
                body = f"call of {person.id} number {number} " + "x" * 50_000
                for _ in range(20):
                    text = (await ask(api, person.ticket(), body)).text
                    if _error_in(text) is None:
                        assert _without_comments(text) == START + text_frame(body) + STOP
                        return
                    assert _error_in(text) == (503, "relay_tab_lost")
                    assert set(re.findall(r"call of (\w+)", text)) <= {person.id}
                    lost += 1
                raise AssertionError("never answered")

            for first in range(0, 12, 4):
                await asyncio.gather(*(one(first + n) for n in range(4)))
            return lost

        until = asyncio.Event()
        tabs = [asyncio.create_task(tabs_of(person, number, until)) for number, person in enumerate(people)]
        lost = await asyncio.gather(*(calls_of(person) for person in people))
        until.set()
        await asyncio.gather(*tabs)
        assert seen == {person.id: {person.id} for person in people}
        assert min(lost[1::2]) >= 2 and sum(lost[::2]) == 0, lost  # each cut ended a call of its own person, and nobody else's

    play(api, scenario)


@needs_mongo
def test_a_tab_that_uses_the_ids_of_others_reaches_nobody(serve):
    api = serve(**FAST)

    async def scenario():
        victim, thief = await a_person(), await a_person()
        async with tab_of(api, victim) as good, tab_of(api, thief) as bad:
            call = asyncio.create_task(ask(api, victim.ticket(), "the victim's body"))
            waiting = await good.next("call")
            for kind in ("ack", "data", "end"):
                await bad.say(kind, waiting["id"], b=text_frame("stolen"))
            await bad.say("fail", waiting["id"], status=401, type="key_missing")
            await good.say("ack", waiting["id"])
            assert (await good.next("body"))["body"] == "the victim's body"
            for kind in ("ack", "data", "end"):
                await bad.say(kind, waiting["id"], b=text_frame("stolen"))
            await bad.say("fail", waiting["id"], status=401, type="key_missing")
            # The thief's own call, answered under the victim's id and then under its own, twice.
            own = asyncio.create_task(ask(api, thief.ticket(), "the thief's body"))
            id_, _ = await bad.take()
            await bad.answer(waiting["id"], text_frame("stolen"))
            await bad.answer(id_, text_frame("own"))
            await bad.answer(id_, text_frame("again"))
            assert (await own).text == START + text_frame("own") + STOP
            await good.answer(waiting["id"], text_frame("the victim's"))
            assert (await call).text == START + text_frame("the victim's") + STOP
            assert not any("victim" in text for text in bad.all) and id_ != waiting["id"]

    play(api, scenario)


# --- which tab, how long, and what then ---


@needs_mongo
def test_of_two_tabs_the_newest_gets_the_call_and_the_other_when_it_is_silent(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as older, tab_of(api, person) as newer, tab_of(api, person, pairs=()) as without:
            call = asyncio.create_task(ask(api, person.ticket(), "first"))
            id_, _ = await newer.take()
            await newer.answer(id_)
            assert (await call).text == START + STOP and older.got["call"].empty()

            call = asyncio.create_task(ask(api, person.ticket(), "second"))
            unanswered = await newer.next("call")
            id_, body = await older.take()  # the newer one says nothing
            assert body == "second" and id_ != unanswered["id"]
            assert newer.got["abort"].empty()  # that would keep it silent for good
            await newer.say("ack", unanswered["id"])
            assert await newer.next("abort") == {"id": unanswered["id"]}
            await newer.say("ack", unanswered["id"])  # too late for this call: the body goes to one tab only
            await older.answer(id_)
            assert (await call).text == START + STOP
            assert newer.got["body"].empty() and without.got["call"].empty() and without.got["body"].empty()

    play(api, scenario)


@needs_mongo
def test_the_three_statuses_with_their_times(serve):
    """The 8 and the 5 seconds as they are; the 300 as 2, in the next test."""
    api = serve()

    async def scenario():
        nobody, late, silent, lost, before = [await a_person() for _ in range(5)]
        started = time.monotonic()

        async def timed(person: Person) -> tuple[Optional[tuple], float]:
            text = (await ask(api, person.ticket())).text
            return _error_in(text), time.monotonic() - started

        async def comes_back() -> None:
            await asyncio.sleep(7)
            async with tab_of(api, late) as tab:
                await tab.answer((await tab.take())[0])

        async def goes_in_the_call() -> None:
            async with tab_of(api, lost) as tab:
                id_, _ = await tab.take()
                await tab.say("data", id_, b=START)
                await asyncio.sleep(1)

        async def goes_before_the_ack() -> None:
            """Loaded again just when the call came: the call waits for the next tab, and nothing was asked of the provider."""
            async with tab_of(api, before) as tab:
                await tab.next("call")
            await asyncio.sleep(1)
            async with tab_of(api, before) as tab:
                await tab.answer((await tab.take())[0])

        async with tab_of(api, silent) as dead:
            await dead.say("hello", person=silent.id, pairs=[PAIR])
            sides = asyncio.gather(comes_back(), goes_in_the_call(), goes_before_the_ack())
            answers = await asyncio.gather(*(timed(person) for person in (nobody, late, silent, lost, before)))
            await sides
        kinds, times = zip(*answers)
        assert kinds == ((599, "relay_tab_gone"), None, (599, "relay_tab_gone"), (503, "relay_tab_lost"), None)
        # Loose at the top, for a busy machine: with 5 + 8 seconds for a tab without an ack the third would be 13.
        assert 7.9 <= times[0] < 12 and 7 <= times[1] < 12 and 7.9 <= times[2] < 12 and times[3] < 7 and times[4] < 7, times

    play(api, scenario)


@needs_mongo
def test_a_tab_that_says_nothing_more_is_given_up(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as tab:
            started = time.monotonic()
            call = asyncio.create_task(ask(api, person.ticket()))
            id_, _ = await tab.take()
            await tab.say("data", id_, b=START)
            await asyncio.sleep(1.5)
            await tab.say("data", id_, b=PING)  # each word begins the time again
            text = (await call).text
            assert _error_in(text) == (503, "relay_silent") and _without_comments(text).startswith(START + PING)
            assert 3.4 < time.monotonic() - started < 10
            assert await tab.next("abort") == {"id": id_}

    play(api, scenario)


@needs_mongo
def test_the_tab_is_told_when_the_worker_goes_away(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()

        async def gone_after(seconds: float) -> None:
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(ask(api, person.ticket()), seconds)

        await gone_after(0.3)  # while no tab is there: a tab that comes gets no call of a worker that has left
        async with tab_of(api, person) as tab:
            await asyncio.sleep(0.5)
            assert tab.got["call"].empty()
            worker = asyncio.create_task(gone_after(1))
            id_, _ = await tab.take()
            await tab.say("data", id_, b=START)
            assert await tab.next("abort", 10) == {"id": id_}
            await worker
            await tab.say("data", id_, b=PING)  # its last words were on their way
            call = asyncio.create_task(ask(api, person.ticket()))
            await tab.answer((await tab.take())[0])
            assert (await call).text == START + STOP

    play(api, scenario)


@needs_mongo
def test_what_a_tab_refuses_reaches_the_worker_in_our_words(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as tab:
            for status, kind, wanted in (
                (429, "rate_limit_error", (429, "rate_limit_error")),
                (402, "billing_error", (402, "billing_error")),
                (418, "http_418", (418, "http_418")),
                (401, "the key was word-of-the-tab", (502, "api_error")),
                (599, "relay_tab_gone", (502, "api_error")),
            ):
                call = asyncio.create_task(ask(api, person.ticket()))
                id_, _ = await tab.take()
                await tab.say("fail", id_, status=status, type=kind, message="word-of-the-tab", error={"message": "word-of-the-tab"})
                text = (await call).text
                assert _error_in(text) == wanted and "word-of-the-tab" not in text
            call = asyncio.create_task(ask(api, person.ticket()))
            await tab.say("fail", (await tab.next("call"))["id"], status=401, type="key_missing")  # in the place of the ack
            assert _error_in((await call).text) == (401, "key_missing") and tab.got["body"].empty()

    play(api, scenario)


# --- a tab that means harm, or is slow ---


@needs_mongo
def test_a_seventh_call_at_once_is_refused(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as tab:
            calls = [asyncio.create_task(ask(api, person.ticket(), str(n))) for n in range(6)]
            taken = [await tab.next("call") for _ in calls]
            for call in taken:
                await tab.say("ack", call["id"])
            assert _error_in((await ask(api, person.ticket())).text) == (429, "tab_limit")
            for call in taken:
                await tab.next("body")
                await tab.answer(call["id"])
            assert {(await call).text for call in calls} == {START + STOP}

    play(api, scenario)


@needs_mongo
def test_a_person_has_ten_sockets_and_all_others_keep_theirs(serve):
    api = serve(**FAST)

    async def scenario():
        greedy, other = await a_person(), await a_person()
        async with contextlib.AsyncExitStack() as stack:
            async def one() -> Optional[int]:
                try:
                    await stack.enter_async_context(tab_of(api, greedy))
                except websockets.InvalidStatus as refused:
                    return refused.response.status_code  # before the socket is there: the tab tries again by itself
                return None

            outcomes = collections.Counter(await asyncio.gather(*(one() for _ in range(200))))
            assert outcomes == {None: relay.SOCKETS_PER_PERSON, 403: 200 - relay.SOCKETS_PER_PERSON}
            async with tab_of(api, other) as tab:
                call = asyncio.create_task(ask(api, other.ticket()))
                await tab.answer((await tab.take())[0])
                assert (await call).text == START + STOP
        await asyncio.sleep(0.3)
        async with tab_of(api, greedy) as tab:  # the places are free again
            assert await tab.next("run", 6)

    play(api, scenario)


def test_the_places_for_all_and_for_those_who_are_turned_away():
    assert relay.SOCKETS_PER_PERSON == 10 and relay.SOCKETS_IN_ALL == 300 and relay.TURNED_AWAY_AT_ONCE == 50
    tabs = Tabs()
    with contextlib.ExitStack() as stack:
        strangers = [stack.enter_context(tabs.place("")) for _ in range(60)]
        assert strangers.count(True) == 50 and strangers[-1] is False
        people = [stack.enter_context(tabs.place(f"person {n // 10}")) for n in range(320)]
        assert people == [True] * 300 + [False] * 20  # strangers take none of them
    with tabs.place("person 0") as free:
        assert free


@needs_mongo
def test_a_socket_that_says_no_hello_is_closed(serve):
    api = serve(**FAST)
    assert relay.HELLO_SECONDS == 10

    async def scenario():
        person = await a_person()
        async with tab_of(api, person, pairs=None) as mute, tab_of(api, person, pairs=None) as odd, tab_of(api, person) as good:
            started = time.monotonic()
            await odd.say("hi")
            await odd.say("hello", person=person.id, pairs="all of them")
            assert await asyncio.gather(mute.ended(18), odd.ended(18)) == [1008, 1008]
            assert time.monotonic() - started > 9
            assert good.ws.close_code is None
            assert mute.all == odd.all == []

    play(api, scenario)


@needs_mongo
def test_messages_that_are_no_text_end_the_socket(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with tab_of(api, person) as tab:
            await tab.ws.send(b'{"t":"hello","pairs":[]}')
            assert await tab.ended() == 1003

    play(api, scenario)


def _masked(text: str | bytes, first_byte: int = 0x81) -> bytes:
    """One frame as a browser sends it: a whole text message, or what the first byte says. The mask is four zeros, so the text
    stays as it is."""
    data = text.encode() if isinstance(text, str) else text
    size = bytes([0x80 | len(data)]) if len(data) < 126 else b"\xfe" + len(data).to_bytes(2) if len(data) < 65_536 else b"\xff" + len(data).to_bytes(8)
    return bytes([first_byte]) + size + b"\0\0\0\0" + data


async def _raw_socket(api: Api, person: Optional[Person]) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
    """A socket whose bytes the test reads itself, or doesn't, with a small window. Without a person it is a guest's."""
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 32_768)
    sock.setblocking(False)
    await asyncio.get_running_loop().sock_connect(sock, ("127.0.0.1", api.port))
    reader, writer = await asyncio.open_connection(sock=sock, limit=32_768)
    writer.write(_handshake("/relay", ORIGIN, person.session if person else ""))
    if not (await reader.readuntil(b"\r\n\r\n")).startswith(b"HTTP/1.1 101"):
        writer.close()
        raise ConnectionRefusedError("the socket was not accepted")
    if person:
        writer.write(_masked(_hello(PAIR, person=person.id)))
        await asyncio.sleep(0.2)
    return reader, writer


@needs_mongo
def test_a_slow_connection_is_no_tab_that_is_gone(serve):
    """Three bodies are on their way at 600 KB a second. The fourth call gets to the tab behind them, long after the time for an ack."""
    api = serve(**FAST | {"RELAY_SILENCE_SECONDS": "40", "RELAY_ACK_SECONDS": "2"})

    async def scenario():
        person = await a_person()
        reader, writer = await _raw_socket(api, person)
        acks: list[float] = []

        async def slow_tab() -> None:
            waiting = []
            while len(waiting) < 4:
                _, size = await reader.readexactly(2)
                size = size if size < 126 else int.from_bytes(await reader.readexactly(2 if size == 126 else 8))
                data = b""
                while len(data) < size:
                    data += await reader.readexactly(min(30_000, size - len(data)))
                    if size > 30_000:
                        await asyncio.sleep(0.05)
                message = json.loads(data)
                if message["t"] == "call":
                    acks.append(time.monotonic())
                    writer.write(_masked(json.dumps({"t": "ack", "id": message["id"]})))
                elif message["t"] == "body":
                    waiting.append(message["id"])
            for id_ in waiting:
                for b in (START, STOP):
                    writer.write(_masked(json.dumps({"t": "data", "id": id_, "b": b})))
                writer.write(_masked(json.dumps({"t": "end", "id": id_})))

        side = asyncio.create_task(slow_tab())
        calls = [asyncio.create_task(ask(api, person.ticket(), "x" * 900_000)) for _ in range(3)]
        until = time.monotonic() + 20
        while len(acks) < 3 and time.monotonic() < until:
            await asyncio.sleep(0.01)
        assert len(acks) == 3
        asked = time.monotonic()  # nearly all of the 2.7 MB is still to come
        last = await ask(api, person.ticket(), "the fourth")
        assert _without_comments(last.text) == START + STOP and {_without_comments((await call).text) for call in calls} == {START + STOP}
        assert acks[3] - asked > 3  # and an ack has 2 seconds: so the rule was needed
        await side
        writer.close()

    play(api, scenario)


@needs_mongo
def test_bad_tabs_slow_nobody_down(serve):
    """At once: a tab that never reads its body of 8 MB, one that sends small messages for ever, one that sends large ones, and one
    that answers its call with frames for ever. Others are served meanwhile, within 3 seconds, or, where the machine is so busy
    that one call takes long anyway, within 25 times as long."""
    api = serve(**FAST | {"RELAY_SILENCE_SECONDS": "20", "RELAY_ACK_SECONDS": "5"})  # this test's own tab may be late on a busy machine

    async def scenario():
        deaf, small, large, endless, good = [await a_person() for _ in range(5)]

        async def never_reads() -> None:
            reader, writer = await _raw_socket(api, deaf)
            call = asyncio.create_task(ask(api, deaf.ticket(), "x" * relay.MAX_BODY))
            asked = await asyncio.wait_for(reader.readuntil(b'"pair": "' + PAIR.encode() + b'"}'), 10)
            writer.write(_masked(json.dumps({"t": "ack", "id": re.search(rb'"id": "(\w+)"', asked)[1].decode()})))
            await asyncio.sleep(until - time.monotonic())
            assert not call.done()  # the body is on its way, and gets no further
            call.cancel()
            await asyncio.gather(call, return_exceptions=True)
            writer.close()

        async def floods(person: Person, message: bytes) -> None:
            """Each socket until the server reads no more of it, then the next one."""
            while time.monotonic() < until:
                try:
                    _, writer = await _raw_socket(api, person)
                except ConnectionRefusedError:  # the ten places of this person are taken until the old sockets are gone
                    await asyncio.sleep(0.1)
                    continue
                with contextlib.suppress(OSError):  # a TimeoutError is one too
                    while time.monotonic() < until:
                        writer.write(message)
                        await asyncio.wait_for(writer.drain(), 0.5)
                writer.transport.abort()

        async def answers_for_ever() -> None:
            async with tab_of(api, endless) as tab:
                call = asyncio.create_task(ask(api, endless.ticket()))
                id_, _ = await tab.take()
                many = json.dumps({"t": "data", "id": id_, "b": PING})
                with contextlib.suppress(websockets.ConnectionClosed):
                    while time.monotonic() < until:
                        await tab.ws.send(many)
                call.cancel()
                await asyncio.gather(call, return_exceptions=True)

        async def is_served(until: float) -> list[float]:
            """The seconds that each call took, one after the other, until then. There are three at least."""
            took = []
            async with tab_of(api, good) as tab, httpx.AsyncClient(base_url=api.url, trust_env=False) as visitor:
                while time.monotonic() < until or len(took) < 3:
                    started = time.monotonic()
                    call = asyncio.create_task(ask(api, good.ticket(), "x" * 100_000))
                    await tab.answer((await tab.take())[0])
                    assert (await call).text == START + STOP
                    assert (await visitor.get("/health")).status_code == 200
                    took.append(time.monotonic() - started)
            return took

        junk = _masked('{"t":"data","id":"x","b":"y"}') * 200
        big = _masked('{"t":"data","id":"x","b":[' + "[]," * 300_000 + "[]]}")
        alone = await is_served(time.monotonic() + 1)
        until = time.monotonic() + 8
        took, *_ = await asyncio.gather(is_served(until), never_reads(), floods(small, junk), floods(large, big), answers_for_ever())
        alone += await is_served(time.monotonic() + 1)  # and after them: other work on this machine comes and goes
        most = max(3, 25 * max(alone))
        assert max(took) < most, (max(took), len(took), max(alone))

    play(api, scenario)


# --- the limits that belong to the server ---

PING_FRAME, PONG_FRAME = _masked(b"", 0x89), _masked(b"", 0x8A)
PIECES = [_masked("[", 0x01), _masked("[", 0x00)]  # the first of a message in pieces, and all others


class Clock:
    now = 1000.0

    def time(self) -> float:
        return self.now


def test_small_frames_are_counted_for_twenty_seconds_and_others_never(monkeypatch):
    from uvicorn.protocols.websockets.websockets_impl import WebSocketProtocol
    from websockets.exceptions import ProtocolError
    from websockets.legacy.framing import Frame

    async def read_frame(self, max_size):
        return coming.pop(0)

    monkeypatch.setattr(WebSocketProtocol, "read_frame", read_frame)
    coming: list = []

    def a_socket() -> RelaySocket:
        ws = RelaySocket.__new__(RelaySocket)
        ws.loop, ws._small_frames, ws._counted_since = Clock(), 0, 0.0
        return ws

    async def read(ws: RelaySocket, frame: Frame, times: int) -> int:
        """How many of them it takes."""
        for number in range(times):
            coming[:] = [frame]
            try:
                await ws.read_frame(None)
            except ProtocolError:
                return number
        return times

    small = {
        "ping": Frame(True, 9, b""), "pong": Frame(True, 10, b"x" * 100), "close": Frame(True, 8, b""),
        "first piece": Frame(False, 1, b"["), "piece": Frame(False, 0, b"x" * 999), "last piece": Frame(True, 0, b""),
    }  # fmt: skip
    others = {"message": Frame(True, 1, b"x"), "bytes": Frame(True, 2, b""), "large piece": Frame(False, 0, b"x" * 1000), "large end": Frame(True, 0, b"x" * 1000)}

    async def scenario():
        assert {name: await read(a_socket(), frame, 5000) for name, frame in small.items()} == dict.fromkeys(small, 100)
        assert {name: await read(a_socket(), frame, 5000) for name, frame in others.items()} == dict.fromkeys(others, 5000)
        ws = a_socket()  # a tab that is open for a day sends 4,320 pongs
        for _ in range(4320):
            assert await read(ws, small["pong"], 1) == 1
            ws.loop.now += 20
        ws.loop.now += 0.1
        for _ in range(5):  # and a hundred within 20 seconds are allowed again and again
            assert await read(ws, small["ping"], 100) == 100
            ws.loop.now += 20.1

    _run(scenario())


def test_the_limits_hold_whatever_the_server_was_told():
    from uvicorn import Config
    from uvicorn.server import ServerState

    async def scenario():
        config = Config("app.main:app", ws=RelaySocket, ws_max_size=2**30, ws_max_queue=1000, ws_per_message_deflate=True, log_config=None)
        config.load_app = lambda: an_app
        config.load()
        ws = config.ws_protocol_class(config=config, server_state=ServerState(), app_state={})
        assert (ws.max_size, ws.max_queue, ws.available_extensions) == (2**20, 1, []) and relay.MAX_MESSAGE < 2**20

    async def an_app(scope, receive, send) -> None: ...

    _run(scenario())


def test_a_ping_has_time_to_get_through_behind_the_bodies(monkeypatch):
    """The answer to a ping comes after all that is in the buffers on the way. 4 MB of bodies (nginx may hold that much) take 42
    seconds at the slowest speed that the relay counts with, and uvicorn's own 20 seconds cut off tabs that were reading."""
    from app import relay_socket, serve

    configs = []
    monkeypatch.setattr(relay_socket, "in_force", False)
    monkeypatch.setattr(serve.ApiServer, "run", lambda self: configs.append(self.config) or setattr(self, "started", True))
    serve.serve(log_config=None)
    every, within = configs[0].ws_ping_interval, configs[0].ws_ping_timeout
    assert within > 4 * 2**20 / relay.BYTES_A_SECOND + 10 and every == 20
    assert every + within + 10 < relay.BODY_SECONDS  # with 10 to close: a laptop that sleeps is noticed before its body is given up


@needs_mongo
@pytest.mark.parametrize("frames", [[PING_FRAME], [PONG_FRAME], PIECES], ids=["ping", "pong", "pieces"])
def test_a_flood_of_tiny_frames_ends_the_socket(serve, frames):
    """They never reach the app, and 100,000 of them fit into one packet of 600 KB."""
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        few = [frames[0], *[frames[-1]] * 89]
        if frames is PIECES:
            few = [_masked('{"t":"what"', 0x01), *[_masked(" ", 0x00)] * 88, _masked("}", 0x80)]

        async def kinds(reader: asyncio.StreamReader, within: float) -> list[tuple[int, bytes]]:
            """The first byte and the content of each frame that comes, to the end of the connection or of the time."""
            got: list[tuple[int, bytes]] = []
            with contextlib.suppress(TimeoutError, asyncio.IncompleteReadError, ConnectionError):
                async with asyncio.timeout(within):
                    while True:
                        first, size = await reader.readexactly(2)
                        size = size if size < 126 else int.from_bytes(await reader.readexactly(2 if size == 126 else 8))
                        got.append((first, await reader.readexactly(size)))
            return got

        reader, writer = await _raw_socket(api, person)
        writer.write(b"".join(few))
        assert not [frame for frame in await kinds(reader, 1) if frame[0] == 0x88]  # 90 of them end nothing
        writer.write(frames[0] + frames[-1] * 20)
        closed = [content for first, content in await kinds(reader, 5) if first == 0x88]
        assert [int.from_bytes(content[:2]) for content in closed] == [1002]
        writer.close()

        # A guest is told to go and doesn't: what comes after that counts too, and the connection ends at once.
        reader, writer = await _raw_socket(api, None)
        started = time.monotonic()
        writer.write(frames[0] + frames[-1] * 200)
        with contextlib.suppress(ConnectionError):
            await asyncio.wait_for(reader.read(), 8)
        assert time.monotonic() - started < 4  # the library alone would wait 10 seconds for a goodbye
        writer.close()
        assert "Traceback" not in api.words()

    play(api, scenario)


@needs_mongo
def test_nothing_is_packed_and_no_message_is_larger_than_the_limit(serve):
    """A message of 16 KB can unpack to 16 MB. The library's own limit is for the packed size, or 16 MB."""
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        reader, writer = await asyncio.open_connection("127.0.0.1", api.port)
        writer.write(_handshake("/relay", ORIGIN, person.session, "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n"))
        head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 5)
        assert head.startswith(b"HTTP/1.1 101") and b"permessage" not in head.lower()
        writer.close()
        async with tab_of(api, person) as tab:  # as large as the relay allows, and it is only a stray message
            await tab.ws.send("x" * (relay.MAX_MESSAGE - 100))
            call = asyncio.create_task(ask(api, person.ticket()))
            await tab.answer((await tab.take())[0])
            assert (await call).text == START + STOP
        # A frame that only says that it is large ends the socket before a byte of it has come: nothing is kept for it.
        reader, writer = await _raw_socket(api, person)
        writer.write(b"\x81\xff" + (2**20 + 1).to_bytes(8) + b"\0\0\0\0")
        assert b"\x88" in await asyncio.wait_for(reader.readuntil((1009).to_bytes(2)), 5)
        writer.close()

    play(api, scenario)


@needs_mongo
def test_those_who_are_turned_away_have_few_places(serve):
    """Each of them is told to go, and could stay for 10 seconds by saying nothing."""
    api = serve(**FAST)

    async def scenario():
        async def opened() -> tuple[bytes, asyncio.StreamWriter]:
            reader, writer = await asyncio.open_connection("127.0.0.1", api.port)
            writer.write(_handshake("/relay", ORIGIN, ""))
            return (await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10))[9:12], writer

        many = [await opened() for _ in range(relay.TURNED_AWAY_AT_ONCE + 5)]
        assert [status for status, _ in many] == [b"101"] * relay.TURNED_AWAY_AT_ONCE + [b"403"] * 5
        person = await a_person()
        async with tab_of(api, person) as tab:  # they take no place from a person
            call = asyncio.create_task(ask(api, person.ticket()))
            await tab.answer((await tab.take())[0])
            assert (await call).text == START + STOP
        for _, writer in many:
            writer.transport.abort()
        until = time.monotonic() + 15
        while (await opened())[0] != b"101":
            assert time.monotonic() < until
            await asyncio.sleep(0.2)

    play(api, scenario)


@needs_mongo
def test_pings_go_on_while_bodies_are_sent_and_a_sleeping_laptop_is_noticed(tmp_path):
    """Four bodies of 2 MB at 4 MB a second, and a ping every 0.2 seconds: some fall on a body that is still being sent."""
    start = "from app.serve import serve; serve(host='127.0.0.1', port=0, ws_ping_interval=0.2, ws_ping_timeout=8)"
    api = Api(tmp_path, start=("-c", start), **FAST | {"RELAY_SILENCE_SECONDS": "60", "RELAY_ACK_SECONDS": "5"})
    try:

        async def scenario():
            person, body = await a_person(), "x" * 2_000_000
            async with tab_of(api, person) as tab:
                loop, feed, asleep = asyncio.get_running_loop(), tab.ws.data_received, []

                def slowly(data: bytes) -> None:
                    feed(data)
                    tab.ws.transport.pause_reading()
                    loop.call_later(len(data) / 4_000_000, lambda: asleep or tab.ws.transport.resume_reading())

                tab.ws.data_received = slowly
                for _ in range(2):
                    calls = [asyncio.create_task(ask(api, person.ticket(), body)) for _ in range(4)]
                    for _ in calls:
                        await tab.say("ack", (await tab.next("call"))["id"])
                    for _ in calls:
                        await tab.answer((await tab.next("body"))["id"])
                    assert [_without_comments((await call).text) for call in calls] == [START + STOP] * 4
                last = asyncio.create_task(ask(api, person.ticket()))
                await tab.take()
                asleep.append(True)
                tab.ws.transport.pause_reading()
                started = time.monotonic()
                assert _error_in((await last).text) == (503, "relay_tab_lost")
                assert time.monotonic() - started < 40  # and not after the 60 seconds of silence
                tab.ws.transport.abort()
            assert "Traceback" not in api.words() and "AssertionError" not in api.words()

        play(api, scenario)
    finally:
        api.stop()


OLD_WAY = ("-m", "uvicorn", "app.main:app")


@needs_mongo
@pytest.mark.parametrize(
    ("start", "env"),
    [(OLD_WAY, {}), ((*OLD_WAY, "--workers", "2"), {}), (OLD_WAY, {"OWN_KEY": "off"})],
    ids=["as it was", "two workers", "closed anyway"],
)
def test_an_api_that_was_started_in_another_way_runs_with_own_keys_closed(tmp_path, start, env):
    api = Api(tmp_path, start=start, **{**FAST, **env})
    processes = 2 if start[-1] == "2" else 1
    try:
        until = time.monotonic() + 90
        while api.words().count("Application startup complete") < processes:
            assert time.monotonic() < until, api.words()
            time.sleep(0.05)

        async def scenario():
            person, owner = await a_person(), await a_person("owner")
            async with httpx.AsyncClient(base_url=api.url, trust_env=False) as visitor:
                assert (await visitor.get("/health")).status_code == 200
            for who in (person, owner):
                with pytest.raises(websockets.InvalidStatus) as refused:
                    async with tab_of(api, who):
                        pass
                assert refused.value.response.status_code == 403
                assert (await ask(api, who.ticket())).status_code == 404

        play(api, scenario)
        errors = [line for line in api.words().splitlines() if "ERROR" in line]
        if env.get("OWN_KEY") == "off":
            assert errors == [] and "OWN_KEY" not in api.words()
        else:  # one line for each process
            assert len(errors) == processes and all("own keys stay closed" in line and "python -m app.serve" in line for line in errors)
    finally:
        api.stop()


def test_an_api_that_can_not_start_ends_with_a_code(tmp_path):
    """As uvicorn's own command does: whatever looks after the API sees that by it. The app can be another one around ours."""
    app = "async def app(scope, receive, send):\n    await receive()\n    await send({'type': 'lifespan.startup.failed', 'message': 'no start today'})\n"
    (tmp_path / "no_start.py").write_text(app, encoding="utf-8")
    command = [sys.executable, "-m", "app.serve", "no_start:app", "--port", "0", "--log-level", "error"]
    env = {**os.environ, "PYTHONPATH": str(tmp_path)}
    ended = subprocess.run(command, cwd=BACKEND, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    assert ended.returncode == 3 and b"no start today" in ended.stderr


# --- the site's own tab module against the real API ---


class Browser:
    """A browser with the site's own relayTab.ts in it (real_tab.mjs)."""

    def __init__(self, process: asyncio.subprocess.Process) -> None:
        self.process = process
        self.events: dict[tuple, asyncio.Queue] = collections.defaultdict(asyncio.Queue)
        self.requests: list[tuple[str, str]] = []  # each one to the provider: the page and the key
        self.reader = asyncio.create_task(self._read())

    async def _read(self) -> None:
        while line := await self.process.stdout.readline():
            event = json.loads(line)
            if event["event"] == "request":
                self.requests.append((event["page"], event["key"]))
            self.events[event.get("page"), event["event"]].put_nowait(event)

    async def until(self, page: Optional[str], event: str, within: float = 15) -> dict:
        return await asyncio.wait_for(self.events[page, event].get(), within)

    def do(self, thing: str, **more) -> None:
        self.process.stdin.write(json.dumps({"thing": thing, **more}).encode() + b"\n")


def _node() -> str:
    """Node that runs TypeScript as it is. Where the checks of every change run it has to be there; elsewhere these tests are left out."""
    node = shutil.which("node")
    version = subprocess.run([node, "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout if node else "v0.0"
    if tuple(int(part) for part in version.strip("v\n").split(".")[:2]) < (22, 18):
        (pytest.fail if os.environ.get("CI") else pytest.skip)(f"needs Node 22.18 or newer, found {version.strip()}")
    return node


@contextlib.asynccontextmanager
async def a_browser(api: Api):
    command = [_node(), "--no-warnings", str(BACKEND / "tests/real_tab.mjs"), str(TAB_MODULE), f"ws://127.0.0.1:{api.port}/relay", ORIGIN]
    process = await asyncio.create_subprocess_exec(*command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    browser = Browser(process)
    try:
        await browser.until(None, "ready")
        yield browser
    finally:
        process.kill()  # this one process, also when it is halted
        await process.wait()
        await browser.reader


def _drawn(text: str) -> dict:
    """What the made-up provider of real_tab.mjs said in this answer."""
    data = next(line for line in text.splitlines() if line.startswith("data: ") and "drawn_by" in line)
    return json.loads(json.loads(data.removeprefix("data: "))["delta"]["text"])


def _request(words: str) -> str:
    return json.dumps({"model": "MiniMax-M3.1-Flash-Preview", "stream": True, "system": words, "messages": []})


@needs_mongo
def test_two_people_in_one_browser_never_use_each_others_key(serve):
    api = serve(**FAST)

    async def scenario():
        first, second = await a_person(), await a_person()
        async with a_browser(api) as browser:
            browser.do("cookie", session=first.session)
            browser.do("open", page="of the first", person=first.id, key="first-key-of-this-test-0123456789")
            await browser.until("of the first", "run")
            assert _drawn((await ask(api, first.ticket(), _request("one"))).text) == {"drawn_by": "of the first", "for": "one"}

            browser.do("cookie", session=second.session)  # the second signs in. The first never signed out, and their page is still open
            browser.do("lose", page="of the first")
            await browser.until("of the first", "refused")
            assert _error_in((await ask(api, second.ticket(), _request("two"))).text) == (599, "relay_tab_gone")

            browser.do("open", page="of the second", person=second.id, key="second-key-of-this-test-987654321")
            await browser.until("of the second", "run")
            assert _drawn((await ask(api, second.ticket(), _request("three"))).text) == {"drawn_by": "of the second", "for": "three"}
            assert _error_in((await ask(api, first.ticket(), _request("four"))).text) == (599, "relay_tab_gone")
            assert browser.requests == [("of the first", "first-key-of-this-test-0123456789"), ("of the second", "second-key-of-this-test-987654321")]

    play(api, scenario)


@needs_mongo
def test_a_laptop_that_slept_through_some_calls_takes_the_next_ones(serve):
    api = serve(**FAST)

    async def scenario():
        person = await a_person()
        async with a_browser(api) as browser:
            browser.do("cookie", session=person.session)
            browser.do("open", page="p", person=person.id, key="the-key-of-this-test-0123456789")
            await browser.until("p", "run")
            for sleep in range(2):
                browser.process.send_signal(signal.SIGSTOP)
                answers = await asyncio.gather(*(ask(api, person.ticket(), _request("asleep")) for _ in range(4)))
                assert [_error_in(answer.text) for answer in answers] == [(599, "relay_tab_gone")] * 4
                browser.process.send_signal(signal.SIGCONT)
                await asyncio.sleep(1)
                # All six at once: none of the tab's places is still held by a call that was missed.
                answers = await asyncio.gather(*(ask(api, person.ticket(), _request(f"awake {n}")) for n in range(6)))
                assert [_drawn(answer.text)["for"] for answer in answers] == [f"awake {n}" for n in range(6)], sleep
            assert len(browser.requests) == 12  # nothing was asked of the provider for the calls that were missed

    play(api, scenario)


# --- what is written down ---


@needs_mongo
@pytest.mark.parametrize("log_level", ["info", "trace"])
def test_the_log_holds_no_ticket_no_body_no_frame_and_no_word_of_a_tab(tmp_path, log_level):
    api = Api(tmp_path, log_level, **FAST)
    try:
        tickets: list[str] = []
        sessions: list[str] = []

        async def scenario():
            person = await a_person()
            sessions.append(person.session)
            tickets.extend([person.ticket(), person.ticket(now=datetime.now(timezone.utc) - timedelta(hours=2)), person.ticket(edition_id=str(ObjectId()))])
            for ticket in tickets[1:]:
                assert (await ask(api, ticket, "words-of-the-body")).status_code == 404
            assert _error_in((await ask(api, tickets[0], "words-of-the-body")).text) == (599, "relay_tab_gone")
            async with tab_of(api, person) as tab:
                call = asyncio.create_task(ask(api, tickets[0], "words-of-the-body"))
                await tab.answer((await tab.take())[0], text_frame("words-of-a-frame"))
                assert "words-of-a-frame" in (await call).text
                for message in (
                    {"t": "fail", "status": 401, "type": "words-of-the-tab"},
                    {"t": "data", "b": "event: words-of-the-tab\ndata: words-of-a-frame\n\n"},
                    {"t": "end"},
                ):
                    call = asyncio.create_task(ask(api, tickets[0], "words-of-the-body"))
                    id_, _ = await tab.take()
                    await tab.ws.send(json.dumps({"id": id_, **message}))
                    assert _error_in((await call).text) == (502, "api_error")
                for odd in ("words-of-the-tab", '{"t":"words-of-the-tab"}', '{"t":"ack","id":"words-of-the-tab"}', '{"t":["words-of-the-tab"]}'):
                    await tab.ws.send(odd)
                await tab.ws.send(b"words-of-the-tab")
                assert await tab.ended() == 1003
            async with tab_of(api, person, pairs=("words-of-the-tab",)) as tab:
                await tab.ws.close(4000, "words-of-the-tab")

        play(api, scenario)
        api.stop()
        log = api.words()
        assert log.count(ROUTE) >= 7 and "/relay" in log and "relay_tab_gone" in log  # what it does say, so the search works
        secrets_ = ["words-of", SECRET, *sessions, *tickets, *(ticket.rpartition("|")[2] for ticket in tickets), "relay-v1"]
        assert [word for word in secrets_ if word in log] == []
        assert "Traceback" not in log
    finally:
        api.stop()


@needs_mongo
def test_the_api_says_at_its_start_that_it_must_be_one_process(serve):
    assert re.search(r"OWN_KEY is open.*one process", serve(**FAST).words())
    assert re.search(r"OWN_KEY is owner.*one process", serve(**FAST, OWN_KEY="owner").words())
    assert "OWN_KEY" not in serve(**FAST, OWN_KEY="off").words()


@needs_mongo
def test_the_api_stops_while_calls_and_tabs_are_open(tmp_path):
    """Also a call that waits for a tab, or that lost its tab just now: the worker is told to try again, and nobody waits."""
    api = Api(tmp_path, **FAST | {"RELAY_TAB_WAIT_SECONDS": "20", "RELAY_ACK_SECONDS": "20"})
    try:

        async def scenario():
            person, nobody, asked = await a_person(), await a_person(), await a_person()
            async with tab_of(api, person) as tab, tab_of(api, asked) as silent:
                calls = [asyncio.create_task(ask(api, who.ticket())) for who in (person, nobody, asked)]
                await tab.take()
                await silent.next("call")
                await asyncio.sleep(0.5)
                took = await asyncio.to_thread(api.stop)
                assert took < 6 and api.process.returncode is not None
                assert await tab.ended() == 1012  # any code but 4401 and 4403: the tab comes back
                assert [_error_in((await call).text) for call in calls] == [(503, "relay_tab_lost")] * 3

        play(api, scenario)
    finally:
        api.stop()
