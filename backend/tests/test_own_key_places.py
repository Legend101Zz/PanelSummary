"""The places of the worker for calls on a person's own key (RELAY_MAX_CONCURRENCY). Two manga of that lane are at work at once
and share them in turn; a call that waits for one uses up nothing, and ends like any other when its person or the site says no.

The fake worker of test_own_key_run.py with a number of places, as the real one counts them. Needs a MongoDB at
$TEST_MONGODB_URL; skipped if none is reachable.
"""

from __future__ import annotations

import asyncio

import pytest
from fastapi import Request
from fastapi.responses import JSONResponse, PlainTextResponse

import test_free_run as free
import test_generate_journey as journey
from helpers import api_client, claim_next, make_user, sign_in
from test_busy import WAITING_WORDS, _job, _pages, _until
from test_free_run import PAGE, _edition, _states, _work
from test_own_key_run import OWN, OwnKeyWorker, _press, _run, _setting

pytestmark = journey.pytestmark


class Turns(OwnKeyWorker):
    """It refuses a call when all its places are taken, holds each page until the test lets it go, and writes down in which
    order they came: (edition, page)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.places, self.planned = 1, 4
        self.at: list[tuple[str, int]] = []
        self.began: list[tuple[str, int]] = []
        self.let_go: set[tuple[str, int]] = set()
        self.holding = True
        self.breaks: dict[int, str] = {}  # page -> how its first answer is none

    async def relay_runs(self, request: Request):
        if self.at_once >= self.places:
            self.refused += 1
            return JSONResponse({"error": {"code": "AT_CAPACITY", "message": "full"}}, status_code=429)
        return await super().relay_runs(request)

    async def _work_on(self, call, body, request: Request):
        if call[0] == PAGE:
            this = (body["run_id"].split("-")[0], call[1])
            self.began.append(this)
            self.at.append(this)
            try:
                while self.holding and this not in self.let_go and body["run_id"] not in self.stopped_runs:
                    await asyncio.sleep(0.005)
            finally:
                self.at.remove(this)
            how = self.breaks.pop(call[1], None)
            if how:
                return JSONResponse({}, status_code=502) if how == "no answer" else PlainTextResponse("<html>", status_code=200)
        return await super()._work_on(call, body, request)


async def _someone_else() -> str:
    return await sign_in(await make_user("member", google_sub="sub-writer", email="writer@example.test", handle="writer"))


async def _their_book(tmp_path, others) -> str:
    pdf = (tmp_path / "theirs.pdf").read_bytes() + b"\n% another file"
    up = (await others.post("/upload", files={"file": ("other.pdf", pdf, "application/pdf")})).json()
    await _work()
    return up["book"]["id"]


def _in_turns(tmp_path, monkeypatch, scenario, places=1, **env):
    """``scenario(api, worker, first, second)`` with the two approved manga of two people, and nothing drawn yet. Each is
    ``(api, edition id)``."""

    async def main(api, worker, book_id, user):
        from app.main import app

        worker.places = places
        async with api_client(app, token=await _someone_else()) as others:
            planned = []
            for one, book in ((api, book_id), (others, await _their_book(tmp_path, others))):
                planned.append((one, await _press(one, book, review_plan=True)))
                await _work()
            await scenario(api, worker, *planned)
            assert worker.on_our_key == [] and worker.refused == 0  # what the runner sends, the worker has a place for

    _run(tmp_path, monkeypatch, main, worker=Turns, **{"RELAY_MAX_CONCURRENCY": str(places), **env})


async def _begin(who) -> asyncio.Task:
    from app.jobs.runner import execute

    api, edition_id = who
    assert (await api.post(f"/editions/{edition_id}/approve-plan", json=OWN)).status_code == 200
    return asyncio.create_task(execute(await claim_next()))


async def _wait_with(worker, *asked: tuple) -> None:
    """Until each of these (who, how many) has asked for so many pages, and every place is taken or nobody waits."""
    for (_, edition_id), many in asked:
        for _ in range(2000):
            if (await _states(edition_id)).count("drawing") == many:
                break
            await asyncio.sleep(0.005)
        else:
            raise AssertionError(await _states(edition_id))
    await asyncio.sleep(0.05)  # the row is written a moment before the call is asked for
    await _until(lambda: len(worker.at) == min(worker.places, sum(many for _, many in asked)))


async def _left(who) -> int:
    return 4 - (await _states(who[1])).count("accepted")


@pytest.mark.parametrize("places, order", [(1, "ABABABAB"), (2, "AABABABB")])
def test_two_manga_get_the_free_places_in_turn(tmp_path, monkeypatch, places, order):
    """Each time a call ends, the place goes to the manga that has less at work: so nobody waits for more than the call of the
    other that is at work, however many calls that one has waiting."""

    async def scenario(api, worker, first, second):
        tasks = [await _begin(first)]
        await _wait_with(worker, (first, 2))
        assert len(worker.at) == places  # one manga alone has them all, up to its two
        tasks.append(await _begin(second))
        while left := [(who, min(2, await _left(who))) for who in (first, second)]:
            if not any(many for _, many in left):
                break
            await _wait_with(worker, *left)
            this = worker.at[0]
            worker.let_go.add(this)
            for _ in range(2000):
                if (await _states(this[0]))[this[1] - 1] == "accepted":
                    break
                await asyncio.sleep(0.005)
        await asyncio.wait_for(asyncio.gather(*tasks), 10)
        assert "".join("AB"[edition == second[1]] for edition, _ in worker.began) == order
        for who in (first, second):
            assert (await _edition(who[1])).status == "complete"
            assert [page.attempts for page in await _pages(who[1])] == [1, 1, 1, 1]

    _in_turns(tmp_path, monkeypatch, scenario, places)


def test_the_wait_for_a_place_has_no_end_and_costs_nothing(tmp_path, monkeypatch):
    """The other manga can hold the place for longer than a run waits for a worker that is full (30 minutes)."""

    async def scenario(api, worker, first, second):
        from app.jobs import generate

        one = await _begin(first)
        await _wait_with(worker, (first, 2))
        monkeypatch.setattr(generate, "BUSY_WAIT_LIMIT_SECONDS", 0.2)
        two = await _begin(second)
        await _wait_with(worker, (first, 2), (second, 2))
        await asyncio.sleep(0.6)
        assert not one.done() and not two.done() and len(worker.began) == 1
        told = [event.message for event in (await _job(second[1])).events]
        assert told.count(WAITING_WORDS) == 1
        worker.holding = False
        await asyncio.wait_for(asyncio.gather(one, two), 10)
        for who in (first, second):
            assert (await _edition(who[1])).status == "complete"
            assert [page.attempts for page in await _pages(who[1])] == [1, 1, 1, 1]

    _in_turns(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("how", ["stop", "the account is deleted", "own keys are closed", "the runner ends"])
def test_a_call_that_waits_for_a_place_ends_at_once_with_its_run(tmp_path, monkeypatch, how):
    async def scenario(api, worker, first, second):
        from app import relay
        from app.documents import User

        one = await _begin(first)
        await _wait_with(worker, (first, 2))
        two = await _begin(second)
        await _wait_with(worker, (first, 2), (second, 2))
        tickets, real = [], relay.make_ticket
        monkeypatch.setattr(relay, "make_ticket", lambda *args: tickets.append(args[1]) or real(*args))
        others, edition_id = second
        if how == "stop":
            assert (await others.post(f"/editions/{edition_id}/cancel")).status_code == 200
        elif how == "the account is deleted":
            other = await User.find_one(User.handle == "writer")
            assert (await others.post("/auth/delete", json={"handle": other.handle})).status_code == 200
        elif how == "own keys are closed":
            _setting(monkeypatch, "OWN_KEY", "off")
        else:
            two.cancel()
        await asyncio.wait({two}, timeout=3)
        assert two.done() and [edition for edition, _ in worker.began] == [first[1]] and tickets == []
        if how == "own keys are closed":
            edition = await _edition(edition_id)
            assert (edition.status, edition.provider_stop["code"], edition.pages_accepted) == ("failed", "OWN_KEY_CLOSED", 0)
            _setting(monkeypatch, "OWN_KEY", "open")
        elif how == "stop":
            assert (await _edition(edition_id)).status == "cancelled"
        if how in ("stop", "own keys are closed"):
            assert [(page.status, page.attempts) for page in await _pages(edition_id)] == [("pending", 0)] * 4

        # nobody is left in the line who would get the place of the other manga, and nothing of it is lost
        worker.holding = False
        await asyncio.wait_for(one, 10)
        done = await _edition(first[1])
        if how != "own keys are closed":  # that one may have looked while they were
            assert (done.status, done.pages_accepted) == ("complete", 4)

    _in_turns(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("how", ["stop", "away", "a failed try", "no answer", "unreadable", "it is cut off", "own keys are closed"])
def test_a_place_comes_back_however_its_call_ends(tmp_path, monkeypatch, how):
    async def scenario(api, worker, first, second):
        worker.stop_cost = 0.01  # a stopped call comes back
        one = await _begin(first)
        await _wait_with(worker, (first, 2))
        two = await _begin(second)
        await _wait_with(worker, (first, 2), (second, 2))
        [(_, page)] = worker.at  # the first of the two that were asked for at once
        if how == "stop":
            assert (await api.post(f"/editions/{first[1]}/cancel")).status_code == 200
        elif how == "away":
            worker.stops = {(PAGE, page): ("OWN_KEY_AWAY", 1)}
        elif how == "a failed try":
            worker.fails = {(PAGE, page): 1}
        elif how in ("no answer", "unreadable"):
            worker.breaks = {page: how}
        elif how == "it is cut off":
            one.cancel()
            await _until(lambda: worker.refused)  # the worker still has the call: the next one waits for it as it did before
        elif how == "own keys are closed":
            _setting(monkeypatch, "OWN_KEY", "off")
            worker.let_go.add(worker.at[0])
            await asyncio.wait_for(asyncio.gather(one, two), 10)
            _setting(monkeypatch, "OWN_KEY", "open")
            assert (await second[0].post(f"/editions/{second[1]}/resume", json=OWN)).status_code == 200
            two = asyncio.create_task(_work())
        worker.holding = False
        await asyncio.wait_for(asyncio.gather(one, two, return_exceptions=True), 15)
        done = await _edition(second[1])
        assert (done.status, done.pages_accepted) == ("complete", 4), done.error
        if how == "it is cut off":
            worker.refused = 0

    _in_turns(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("code", ["OWN_KEY_AWAY", "OWN_KEY_WRONG"])
def test_a_stop_reaches_the_page_that_gets_the_place(tmp_path, monkeypatch, code):
    """The place of the call that was refused goes to the next page of the same manga, before the refusal is stored."""

    async def scenario(api, worker, first, second):
        from app.jobs import generate

        real = generate._count_call

        async def slowly(*args):
            await asyncio.sleep(0.3)
            return await real(*args)

        monkeypatch.setattr(generate, "_count_call", slowly)
        one = await _begin(first)
        await _wait_with(worker, (first, 2))
        [(_, page)] = worker.at
        worker.stops, worker.holding = {(PAGE, page): (code, 1)}, False
        await asyncio.wait_for(one, 10)
        assert worker.began == [(first[1], page)]
        assert (await _edition(first[1])).provider_stop["code"] == code
        assert [(page.status, page.attempts) for page in await _pages(first[1])] == [("pending", 0)] * 4
        told = [event.message for event in (await _job(first[1])).events if event.message.startswith("Page ")]
        assert len(told) == 1  # the reason, once

    _in_turns(tmp_path, monkeypatch, scenario)


def test_a_manga_on_our_key_needs_no_place(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.main import app

        worker.places = 1
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        async with api_client(app, token=await _someone_else()) as others:
            theirs = await _their_book(tmp_path, others)
            one = await _begin((api, edition_id))
            await _wait_with(worker, ((api, edition_id), 2))
            free_one = await free._press(others, theirs)
            two = asyncio.create_task(_work())
            await _until(lambda: len(worker.on_our_key) >= 3)  # its reading, its plan and a page
            assert len(worker.relayed) == 3 and not one.done()
            worker.holding = False
            await asyncio.wait_for(asyncio.gather(one, two), 15)
            assert (await _edition(free_one)).status == "complete"

    _run(tmp_path, monkeypatch, scenario, worker=Turns, RELAY_MAX_CONCURRENCY="1")


def test_the_number_of_places_is_the_worker_s():
    """The same name and the same number as the worker's (apps/agent-worker/src/index.ts), which refuses the same values."""
    from pydantic import ValidationError

    from app.settings import Settings

    assert Settings(_env_file=None).relay_max_concurrency == 4
    assert Settings(_env_file=None, relay_max_concurrency="2").relay_max_concurrency == 2
    for wrong in ("", "0", "-1", "two"):
        with pytest.raises(ValidationError):
            Settings(_env_file=None, relay_max_concurrency=wrong)
