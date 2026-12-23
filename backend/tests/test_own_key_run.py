"""A run on a person's own model key (app/jobs/own_key_run.py): it never calls with ours, costs the site nothing, pauses when
the person's tab, key or account says no, and holds whatever a stranger's browser answers.

The fake worker of test_free_run.py with the second way in, ``/internal/v2/relay-runs``: no model is called and no key is
there. Needs a MongoDB at $TEST_MONGODB_URL; skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

import pytest
from bson import ObjectId
from fastapi import Request
from fastapi.responses import Response

import test_free_run as free
import test_free_views as views
import test_generate_journey as journey
from helpers import api_client, claim_next, sign_in
from test_busy import _job, _pages
from test_free_run import OUR_FAULT, OUR_FAULT_NO_PAGES, PAGE, PLAN, READING, Worker, _die, _edition, _open_holds, _spent, _states, _used, _work
from test_provider_stop import LIMIT_TEXT, _refusal

pytestmark = journey.pytestmark

REPO = Path(__file__).resolve().parents[2]
PAIR = "minimax-flash"
OWN = {"lane": "own_key", "pair": PAIR}
NOT_USABLE = "The answer could not be used."
CLOSED = "PanelSummary stopped drawing with your own key. Try again later."
NOT_OPEN = "Drawing with your own key is not open yet."
TOO_OFTEN = "You started drawing with your own key 10 times today. Try again tomorrow."
STAY = " The pages drawn so far stay."
# Each stop: what a person reads when no page is drawn yet, and when one is.
WORDS = {
    "OWN_KEY_AWAY": ("Paused while you were away.",) * 2,
    "OWN_KEY_WRONG": ("MiniMax said your key is wrong.", "MiniMax said your key is wrong." + STAY),
    "OWN_KEY_NO_CREDIT": ("Your MiniMax account has no credit left. Add credit at MiniMax, then keep drawing.",) * 2,
    "OWN_KEY_LIMIT": ("Your MiniMax key reached its limit. Try again later.", "Your MiniMax key reached its limit." + STAY + " Try again later."),
    "OWN_KEY_UNAVAILABLE": ("MiniMax did not answer.", "MiniMax did not answer." + STAY),
    "OWN_KEY_CLOSED": (CLOSED, "PanelSummary stopped drawing with your own key." + STAY + " Try again later."),
}  # fmt: skip
PROVIDERS_OWN_WORDS = (LIMIT_TEXT, "Token Plan", "invalid api key", "Overloaded", "rate_limit_error", "authentication_error")


class OwnKeyWorker(Worker):
    """The fake worker with the way in for runs on a person's own key. It writes down what came on which way."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.on_our_key: list[dict] = []
        self.relayed: list[dict] = []
        self.at_once = self.most = 0
        self.stops: dict = {}  # call -> (stop code, how often)
        self.changes: dict = {}  # call -> what its first answer is turned into
        self.app.post("/internal/v2/relay-runs")(self.relay_runs)

    async def runs(self, request: Request):
        self.on_our_key.append(await request.json())
        return await super().runs(request)

    async def relay_runs(self, request: Request):
        self.relayed.append(await request.json())
        self.at_once += 1
        self.most = max(self.most, self.at_once)
        try:
            return await super().runs(request)
        finally:
            self.at_once -= 1

    async def _work_on(self, call, body, request: Request):
        code, times = self.stops.get(call, ("", 0))
        if times:
            while call in self.waits:
                await asyncio.sleep(0.01)
            self.stops[call] = (code, times - 1)
            self.paid.append(body["run_id"])
            refused = _refusal("PROVIDER_LIMIT", body["run_id"], {"provider": "minimax", "model": body["model"], "turns": 2})
            refused["error"]["code"] = code  # with the words of the provider still in it: the server is the second net
            refused["trace"]["tokens"] = {"input": 1000, "output": 100, "cache_read": 0, "cache_write": 0}
            return refused
        answer = await super()._work_on(call, body, request)
        return self.changes.pop(call)(answer) if call in self.changes else answer


class OldWorker(Worker):
    """A worker from before own keys, or one that was given no RELAY_URL: it has the one way in only."""


def _run(tmp_path, monkeypatch, scenario, *, worker=OwnKeyWorker, **env):
    monkeypatch.setattr(free, "Worker", worker)
    free._run(tmp_path, monkeypatch, scenario, **{"OWN_KEY": "open", **env})


def _run_views(tmp_path, monkeypatch, scenario, **env):
    monkeypatch.setattr(views, "Worker", OwnKeyWorker)
    views._run(tmp_path, monkeypatch, scenario, **{"OWN_KEY": "open", **env})


async def _press(api, book_id, **body) -> str:
    return await free._press(api, book_id, **{**OWN, **body})


async def _go_on(api, edition_id, route="resume", **body) -> None:
    answer = await api.post(f"/editions/{edition_id}/{route}", json=body or None)
    assert answer.status_code == 200, answer.text
    await _work()


def _setting(monkeypatch, name: str, value: str) -> None:
    """As a restart with another setting."""
    from app.settings import get_settings

    monkeypatch.setenv(name, value)
    get_settings.cache_clear()


async def _everything_stored() -> str:
    """Every row of the database, as text."""
    from app.documents import Edition

    db = Edition.get_motor_collection().database
    return json.dumps({name: await db[name].find({}).to_list(None) for name in await db.list_collection_names()}, default=str)


async def _money_of_the_site() -> list:
    from app.documents import SpendDay

    return await SpendDay.get_motor_collection().find({}).to_list(None)


async def _starts(counter="own_key") -> int:
    from app.documents import FreeStart

    return sum(row.get(counter, 0) for row in await FreeStart.get_motor_collection().find({}).to_list(None))


def _tomorrow() -> str:
    today = datetime.now(timezone.utc).date()
    return datetime.combine(today + timedelta(days=1), time(), timezone.utc).isoformat()


async def _another_book(user, **fields):
    from app.documents import BookSource, LibraryBook

    [book] = await LibraryBook.find(LibraryBook.owner_id == str(user.id)).limit(1).to_list()
    source = await BookSource.find_one(BookSource.book_id == str(book.id))
    other = LibraryBook(**{**book.model_dump(exclude={"id", "revision_id"}), "pdf_hash": "f" * 64, **fields})
    await other.insert()
    await BookSource(**{**source.model_dump(exclude={"id", "revision_id"}), "book_id": str(other.id)}).insert()
    return str(other.id)


# --- the table of models ---


def test_the_pair_is_the_one_of_the_tab_and_of_the_goals():
    from app.pairs import PAIRS

    assert list(PAIRS) == [PAIR]
    pair = PAIRS[PAIR]
    tab = (REPO / "frontend/lib/ownKey/pairs.ts").read_text(encoding="utf-8")
    for value in (pair.id, pair.provider, pair.label, pair.model):
        assert f'"{value}"' in tab, value
    goals = {"understanding": "book-understanding", "plan": "adaptation-plan", "page": "manga-page"}
    for stage, file in goals.items():
        text = (REPO / f"apps/agent-worker/src/goals/{file}.ts").read_text(encoding="utf-8")
        assert set(re.findall(r"maxCostUsd: ([\d.]+)", text)) == {str(pair.stage_caps_usd[stage])}, stage


@pytest.mark.parametrize("replay", ["andersen-18", "happy-prince-two-tales"])
def test_the_prices_give_the_cost_of_every_real_receipt(replay):
    from app.pairs import PAIRS

    calls = json.loads((REPO / f"scripts/fixtures/replays/{replay}/receipts.json").read_text(encoding="utf-8"))["calls"]
    assert len(calls) >= 20
    for call in calls:
        assert (call["model"], call["cost_basis"]) == (PAIRS[PAIR].model, PAIRS[PAIR].price_source)
        assert PAIRS[PAIR].cost(call["tokens"]) == pytest.approx(call["cost_usd"], abs=1e-6)


# --- our key and our money ---


def test_a_manga_with_an_own_key_costs_the_site_nothing(tmp_path, monkeypatch, caplog):
    async def scenario(api, worker, book_id, user):
        from app.relay import read_ticket, run_of

        edition_id = await _press(api, book_id)
        assert await run_of(str(user.id)) == {"edition_id": edition_id, "book_id": book_id}
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.lane, edition.pair, edition.pages_accepted) == ("complete", "own_key", PAIR, 3)
        assert (worker.on_our_key, len(worker.relayed)) == ([], 5)
        # no free page, no start of a free manga, none of the day's money
        assert (await _used(user), await _money_of_the_site(), await _starts("count"), await _starts()) == (0, [], 0, 1)

        now = datetime.now(timezone.utc)
        for body in worker.relayed:
            assert set(body["relay"]) == {"pair", "ticket"} and body["relay"]["pair"] == PAIR
            ticket = read_ticket(body["relay"]["ticket"], now)
            assert (ticket.user_id, ticket.edition_id, ticket.pair) == (str(user.id), edition_id, PAIR)
            assert body["model"] == "MiniMax-M3.1-Flash-Preview"
            assert set(body) == {"goal_type", "run_id", "input", "model", "thinking", "vision", "relay"}
        # it is over, and its tickets with it (the relay asks for the run at each call)
        assert await run_of(str(user.id)) is None
        told = [event.message for event in (await _job(edition_id)).events]
        assert "Reading the book (attempt 1)" in told and "Choosing what goes on each page (attempt 1)" in told
        kept = await _everything_stored() + caplog.text
        assert "relay-v1" not in kept
        assert not [body for body in worker.relayed if body["relay"]["ticket"] in kept]

    with caplog.at_level(logging.DEBUG):
        _run(tmp_path, monkeypatch, scenario)


def test_the_ticket_is_made_right_before_each_call(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app import relay

        made, real = [], relay.make_ticket

        def count(*args):
            made.append((args[-1], len(worker.relayed)))
            return real(*args)

        monkeypatch.setattr(relay, "make_ticket", count)
        worker.fails = {(PAGE, 2): 1}
        await _press(api, book_id)
        assert made == []  # not at the press
        await _work()
        assert len(made) == len(worker.relayed) == 6
        assert [before for _, before in made] == list(range(6))  # one after the other here: one page at a time
        assert all(abs((datetime.now(timezone.utc) - at).total_seconds()) < 30 for at, _ in made)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("who", ["a member", "the owner"])
def test_a_run_on_our_key_never_gets_a_ticket(tmp_path, monkeypatch, who):
    async def scenario(api, worker, book_id, user):
        from app import relay
        from app.main import app

        monkeypatch.setattr(relay, "make_ticket", lambda *args: pytest.fail("a ticket for a run on our key"))
        if who == "a member":
            edition_id = await free._press(api, book_id)
        else:
            owner = await _the_owner()
            async with api_client(app, token=await sign_in(owner)) as owners:
                edition_id = await free._press(owners, await _give(book_id, owner))
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.lane, edition.pair) == ("complete", "free" if who == "a member" else "owner", None)
        assert (edition.own_key_calls, edition.own_key_cost_usd) == (0, 0.0)
        assert worker.relayed == [] and len(worker.on_our_key) == 5
        assert all(set(body) == {"goal_type", "run_id", "input", "model", "thinking", "vision"} for body in worker.on_our_key)

    _run(tmp_path, monkeypatch, scenario)


async def _the_owner():
    from app.documents import User

    return await User.find_one(User.email == "owner@example.test")


async def _give(book_id, person) -> str:
    from app.documents import LibraryBook

    await LibraryBook.get_motor_collection().update_one({"_id": ObjectId(book_id)}, {"$set": {"owner_id": str(person.id)}})
    return book_id


def test_a_worker_from_before_gets_no_run_at_all(tmp_path, monkeypatch, caplog):
    """It would not know what ``relay`` means, and would draw with our key."""

    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _work()
        assert (worker.asked, worker.paid, worker.calls) == ([], [], [])
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (edition.status, edition.error, job.error) == ("failed", CLOSED, CLOSED)
        assert (edition.provider_stop["code"], edition.provider_stop["stage"]) == ("OWN_KEY_CLOSED", "understanding")
        assert (edition.stage_failures, edition.own_key_calls) == ([], 0)
        [line] = [record.getMessage() for record in caplog.records if "relay-runs" in record.getMessage()]
        assert "restart" in line and "RELAY_URL" in line

    _run(tmp_path, monkeypatch, scenario, worker=OldWorker)


def test_a_worker_from_before_uses_up_no_try_of_a_page(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        edition_id = await free._press(api, book_id, review_plan=True)
        await _work()
        before = list(worker.asked)
        await _go_on(api, edition_id, "approve-plan", **OWN)
        assert worker.asked == before
        assert [(page.status, page.attempts, page.receipts) for page in await _pages(edition_id)] == [("pending", 0, [])] * 3
        assert (await _edition(edition_id)).provider_stop["code"] == "OWN_KEY_CLOSED"

    _run(tmp_path, monkeypatch, scenario, worker=OldWorker)


@pytest.mark.parametrize("missing", ["the pair", "a pair that is known", "OWN_KEY", "OWN_KEY for members", "the worker's token"])
def test_whatever_is_missing_nothing_is_sent(tmp_path, monkeypatch, missing):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition
        from app.jobs.runner import execute

        edition_id = await _press(api, book_id)
        pair = {"the pair": None, "a pair that is known": "another-model"}
        if missing in pair:
            await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": {"pair": pair[missing]}})
        elif missing == "the worker's token":
            _setting(monkeypatch, "AGENT_WORKER_TOKEN", "")
        else:
            _setting(monkeypatch, "OWN_KEY", "off" if missing == "OWN_KEY" else "owner")
        await asyncio.wait_for(execute(await claim_next()), 30)
        assert (worker.asked, worker.on_our_key, worker.relayed) == ([], [], [])
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (edition.status, job.status) == ("failed", "failed")
        if missing == "the worker's token":
            assert edition.error == OUR_FAULT_NO_PAGES
        else:
            assert (edition.provider_stop["code"], edition.error) == ("OWN_KEY_CLOSED", CLOSED)
        assert await claim_next() is None  # nothing is left behind

    _run(tmp_path, monkeypatch, scenario)


def test_a_job_of_the_lane_without_its_run_is_not_sent(tmp_path, monkeypatch):
    """If the code that sets the run up ever forgets it, the job still must not fall back to our key."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.own_key_run import OwnKeyRun

        async def forgotten(*args):
            return None

        monkeypatch.setattr(OwnKeyRun, "of", forgotten)
        edition_id = await _press(api, book_id)
        await _work()
        assert (worker.on_our_key, worker.relayed) == ([], [])
        assert (await _edition(edition_id)).status == "failed"

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("first", ["free", "own_key"])
def test_the_two_ways_never_share_a_run_of_the_worker(tmp_path, monkeypatch, first):
    """The worker keeps a run that worked for half an hour and gives it to whoever asks for its id again. An answer made on
    our key is not one of a person's own, nor the other way round."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate

        monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [])
        owner = await _the_owner()
        await _give(book_id, owner)
        from app.main import app

        async with api_client(app, token=await sign_in(owner)) as owners:
            ours, theirs = {"lane": "owner"}, OWN
            begin, then = (theirs, ours) if first == "own_key" else (ours, theirs)
            real, lost = worker._work_on, []

            # That of the notes: a stage has the same name in each run until an answer about it is there.
            async def the_answer_gets_lost(call, body, request):
                answer = await real(call, body, request)
                if call == (READING, None) and not lost:
                    lost.append(answer)
                    worker.kept[body["run_id"]] = answer
                    return Response("<html>", status_code=502)
                return answer

            monkeypatch.setattr(worker, "_work_on", the_answer_gets_lost)
            edition_id = await free._press(owners, book_id, **begin)
            await _work()
            assert (await _edition(edition_id)).status == "failed" and lost
            await _go_on(owners, edition_id, **then)
            assert (await _edition(edition_id)).status == "complete"
            asked = [body["run_id"] for body in worker.on_our_key], [body["run_id"] for body in worker.relayed]
            assert asked[0] and asked[1] and not set(asked[0]) & set(asked[1])
            assert len([run_id for run_id in worker.paid if "understanding" in run_id]) == 2  # the model was asked again

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_a_place_in_the_worker_is_waited_for(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.full_for = {PAGE}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if worker.refused >= 4:
                break
            await asyncio.sleep(0.01)
        worker.full_for = set()
        await asyncio.wait_for(task, 120)
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted) == ("complete", 3) and worker.refused >= 4
        assert [page.attempts for page in await _pages(edition_id)] == [1, 1, 1]

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("status", [400, 401, 500, 502])
def test_the_words_of_the_worker_about_a_refused_request_are_not_kept(tmp_path, monkeypatch, caplog, status):
    """A refusal of the worker can quote the request, and in this one is the ticket."""

    async def scenario(api, worker, book_id, user):
        async def quotes(request: Request):
            body = await request.json()
            return Response(json.dumps({"error": {"code": "BAD_REQUEST", "message": f"no: {body['relay']['ticket']}"}}), status_code=status)

        for route in worker.app.router.routes:
            if route.path == "/internal/v2/relay-runs":
                worker.app.router.routes.remove(route)
        worker.app.post("/internal/v2/relay-runs")(quotes)
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.error, worker.on_our_key) == ("failed", OUR_FAULT_NO_PAGES, [])
        assert "relay-v1" not in await _everything_stored() + caplog.text

    with caplog.at_level(logging.DEBUG):
        _run(tmp_path, monkeypatch, scenario)


# --- why it pauses ---


@pytest.mark.parametrize("call, stage, drawn", [((READING, None), "understanding", 0), ((PLAN, None), "plan", 0), ((PAGE, 2), "drawing", 1)])
@pytest.mark.parametrize("code", list(WORDS))
def test_each_stop_ends_the_run_at_once_and_loses_nothing(tmp_path, monkeypatch, caplog, code, call, stage, drawn):
    async def scenario(api, worker, book_id, user):
        worker.stops = {call: (code, 1)}
        edition_id = await _press(api, book_id)
        await _work()
        assert worker.asked.count(call) == 1 and worker.asked[-1] == call  # no second try, and nothing after it
        edition, job = await _edition(edition_id), await _job(edition_id)
        said = WORDS[code][min(drawn, 1)]
        assert (edition.status, edition.error, job.error, job.message, edition.pages_accepted) == ("failed", said, said, said, drawn)
        stop = edition.provider_stop
        page = 2 if call[0] == PAGE else None
        assert {key: stop[key] for key in stop if key != "at"} == {"code": code, "stage": stage, "page": page, "resets_at": None, "lane": "own_key"}
        if call[0] == PAGE:
            assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("accepted", 1), ("pending", 0), ("pending", 0)]
        # what the provider said is nowhere, whatever the worker let through
        kept = await _everything_stored() + caplog.text
        assert not [words for words in PROVIDERS_OWN_WORDS if words in kept]
        assert await claim_next() is None

        await _go_on(api, edition_id)  # Keep drawing
        edition = await _edition(edition_id)
        assert (edition.status, edition.error, edition.provider_stop, edition.pages_accepted) == ("complete", None, None, 3)
        assert worker.on_our_key == [] and (await _used(user), await _money_of_the_site()) == (0, [])
        run_ids = [body["run_id"] for body in worker.relayed]
        assert len(set(run_ids)) == len(run_ids) == 6  # each call has a receipt of its own

    with caplog.at_level(logging.DEBUG):
        _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("code", ["PROVIDER_LIMIT", "PROVIDER_AUTH", "PROVIDER_UNAVAILABLE"])
def test_a_code_of_our_own_account_is_never_taken_for_the_person_s(tmp_path, monkeypatch, code):
    """The worker should never send one for such a run. If it does, it says nothing of a wrong key, and none of its words."""

    async def scenario(api, worker, book_id, user):
        worker.refuses = {(PAGE, 2): (code, 1)}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.provider_stop["code"], edition.error) == ("OWN_KEY_UNAVAILABLE", WORDS["OWN_KEY_UNAVAILABLE"][1])
        kept = await _everything_stored()
        assert not [words for words in (*PROVIDERS_OWN_WORDS, "PROVIDER_") if words in kept]

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_a_tab_that_goes_away_while_two_pages_are_drawn(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.planned, worker.waits = 6, {(PAGE, 1), (PAGE, 2)}
        worker.stops = {(PAGE, n): ("OWN_KEY_AWAY", 1) for n in (3, 4)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if worker.at_once == 2:
                break
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.3)
        assert sorted(worker.pages_asked()) == [1, 2] and worker.most == 2  # as many as the worker has places for
        worker.waits.clear()
        await asyncio.wait_for(task, 120)
        pages = await _pages(edition_id)
        assert [page.status for page in pages] == ["accepted", "accepted"] + ["pending"] * 4
        assert all((page.status, page.attempts) == ("pending", 0) for page in pages if page.status != "accepted")
        assert (await _edition(edition_id)).provider_stop["code"] == "OWN_KEY_AWAY"
        drawn = {page.page_number: page.svg_hash for page in pages if page.status == "accepted"}
        worker.stops = {}  # the first of the two ended the run: whether the other was asked for by then is a matter of time
        await _go_on(api, edition_id)
        pages = await _pages(edition_id)
        assert [page.status for page in pages] == ["accepted"] * 6
        assert {n: pages[n - 1].svg_hash for n in drawn} == drawn  # not drawn again

    _run(tmp_path, monkeypatch, scenario)


def test_an_ordinary_failure_is_tried_again_and_told_plainly(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PAGE, 2): 2}
        worker.errors = {(PAGE, 3): {"code": "WORKER_ERROR", "message": "invalid api key"}}
        edition_id = await _press(api, book_id)
        await _work()
        view = (await api.get(f"/editions/{edition_id}")).json()
        assert view["status"] == "completed_with_failures"
        assert [page["error"] for page in view["pages"]] == [None, "fake failure", None]
        assert (await _pages(edition_id))[2].attempts == 2
        assert "invalid api key" not in await _everything_stored()

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("code, words", [("OWN_KEY_BAD_ANSWER", NOT_USABLE), ("OWN_KEY_BAD_REQUEST", "Something went wrong on our side.")])
def test_what_the_worker_or_the_provider_turns_down_is_a_failed_try(tmp_path, monkeypatch, code, words):
    """The two codes of the worker for an own key that do not end the run: another try can go well."""

    async def scenario(api, worker, book_id, user):
        worker.errors = {(PAGE, 2): {"code": code, "message": "what the browser said"}}
        edition_id = await _press(api, book_id)
        await _work()
        page = (await _pages(edition_id))[1]
        assert (page.status, page.attempts, (await _edition(edition_id)).status) == ("accepted", 2, "complete")
        assert page.receipts[0]["error"] == {"code": code, "message": words}
        assert "what the browser said" not in await _everything_stored()

    _run(tmp_path, monkeypatch, scenario)


# --- a free run goes on with an own key ---


@pytest.mark.parametrize("code", ["PROVIDER_LIMIT", "PROVIDER_AUTH", "PROVIDER_UNAVAILABLE"])
@pytest.mark.parametrize("ending", ["it ends", "it pauses"])
def test_a_stopped_free_run_goes_on_with_an_own_key(tmp_path, monkeypatch, code, ending):
    async def scenario(who, worker, book_id, user):
        worker.refuses = {(PAGE, 2): (code, 2 if code == "PROVIDER_UNAVAILABLE" else 1)}
        edition_id = await free._press(who.writer, book_id)
        await _work()
        assert (await _edition(edition_id)).provider_stop["code"] == code
        used, money, ours = await _used(user), await _money_of_the_site(), len(worker.on_our_key)
        spent = await _spent()
        assert used == 1 and spent > 0

        if ending == "it pauses":
            worker.stops = {(PAGE, 3): ("OWN_KEY_WRONG", 1)}
        await _go_on(who.writer, edition_id, **OWN)
        edition = await _edition(edition_id)
        assert (edition.lane, edition.pair) == ("own_key", PAIR)
        assert (edition.status, edition.pages_accepted) == (("complete", 3) if ending == "it ends" else ("failed", 2))
        assert len(worker.on_our_key) == ours and [body["input"]["page_number"] for body in worker.relayed] == [2, 3]
        # what the free part used stays used, and nothing is added to it
        assert (await _used(user), await _money_of_the_site(), await _starts("count"), await _starts("again")) == (used, money, 1, 0)
        assert await _open_holds() == []

        for api in (who.writer, who.guest, who.other):
            answers = await views._every_answer(api, book_id, edition_id)
            answers["cancel"] = (await api.post(f"/editions/{edition_id}/cancel")).json()
            told = json.dumps(answers)
            assert not [words for words in (*PROVIDERS_OWN_WORDS, "PROVIDER_", "provider_error\": {") if words in told]
        calls = (await who.writer.get(f"/editions/{edition_id}/receipts")).json()["calls"]
        # Those of the free part as before; those on their own key in full.
        theirs = [call for call in calls if call.get("lane") == "own_key"]
        assert len(theirs) == 2 and all(call["model"] and "cost_basis" in call for call in theirs)
        rest = [call for call in calls if call not in theirs]
        assert len(rest) == len(worker.on_our_key) and all(set(call) <= views.TOLD for call in rest)
        # the site owner still reads what the provider said of our account
        full = (await who.owner.get(f"/editions/{edition_id}/receipts")).json()["calls"]
        assert [call["lane"] for call in full].count("free") == ours
        assert any((call["error"] or {}).get("code") == code and call["error"]["provider_message"] for call in full)

    _run_views(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("lane", [None, "owner", "free"])
def test_the_words_about_an_old_page_stay_hidden_after_the_change(tmp_path, monkeypatch, lane):
    """The page failed in a run on our key; the run on the own key stops before it comes to that page. What a run of before
    wrote may be the provider's; what a free run wrote is told."""

    async def scenario(who, worker, book_id, user):
        from app.documents import Edition, EditionPage

        worker.fails = {(PAGE, 2): 2}
        edition_id = await free._press(who.writer, book_id)
        await _work()
        words = "MiniMax: invalid api key" if lane != "free" else "fake failure"
        page = (await _pages(edition_id))[1]
        receipts = [{key: value for key, value in receipt.items() if key != "lane"} | ({"lane": lane} if lane else {}) for receipt in page.receipts]
        old = {"status": "failed", "error": {"code": "X", "message": words}, "receipts": receipts}
        await EditionPage.get_motor_collection().update_one({"_id": page.id}, {"$set": old})
        await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": {"lane": lane}})
        answer = await who.writer.post(f"/editions/{edition_id}/resume", json=OWN)
        assert answer.status_code == 200, answer.text  # it waits in its line, and no page was touched yet
        view = (await who.writer.get(f"/editions/{edition_id}")).json()
        assert (view["lane"], view["pages"][1]["status"]) == ("own_key", "failed")
        assert view["pages"][1]["error"] == (words if lane == "free" else None)
        one = (await who.writer.get(f"/editions/{edition_id}/pages/2")).json()["error"]
        assert one == ({"code": "X", "message": words} if lane == "free" else None)

    _run_views(tmp_path, monkeypatch, scenario)


def test_a_stop_is_told_by_the_lane_it_was_made_in():
    """A start on an own key clears the stop of the run before it. Should one of ours ever stand there, it says no more."""
    from types import SimpleNamespace

    from app.api.editions import _told_stop, told_stop_code

    said = {"code": "PROVIDER_LIMIT", "message": LIMIT_TEXT, "at": None, "stage": "drawing", "page": 2, "resets_at": None}
    for lane in ({}, {"lane": "free"}, {"lane": "owner"}):
        edition = SimpleNamespace(lane="own_key", provider_stop=said | lane)
        assert told_stop_code(edition, site_owner=False) == "FREE_NOT_WORKING"
        assert LIMIT_TEXT not in str(_told_stop(edition, site_owner=False))
    theirs = SimpleNamespace(lane="own_key", provider_stop={"code": "OWN_KEY_LIMIT", "lane": "own_key"})
    assert told_stop_code(theirs, site_owner=False) == "OWN_KEY_LIMIT" and _told_stop(theirs, site_owner=False) == theirs.provider_stop


def test_a_refused_change_leaves_the_free_run_as_it_was(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import FreeStart

        worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        edition_id = await free._press(who.writer, book_id)
        await _work()
        before = (await _edition(edition_id)).model_dump()
        await FreeStart.get_motor_collection().update_many({}, {"$set": {"own_key": 10}})
        answer = await who.writer.post(f"/editions/{edition_id}/resume", json=OWN)
        assert answer.status_code == 409
        assert answer.json()["detail"] == {"code": "OWN_KEY_TODAY", "message": TOO_OFTEN, "resets_at": _tomorrow()}
        assert (await _edition(edition_id)).model_dump() == before
        view = (await who.writer.get(f"/editions/{edition_id}")).json()
        assert (view["lane"], view["provider_stop"]["code"]) == ("free", "FREE_NOT_WORKING")

    _run_views(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_an_own_key_start_that_takes_over_a_dead_free_start_closes_its_hold(tmp_path, monkeypatch):
    """The process of the free start died between its money and its job: nobody else would give the money back."""

    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, GenerationJob, utcnow

        edition_id = await free._press(api, book_id)
        await GenerationJob.get_motor_collection().delete_many({"edition_id": edition_id})
        await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": {"updated_at": utcnow() - timedelta(minutes=2)}})
        assert await _open_holds() == [edition_id]
        await _go_on(api, edition_id, **OWN)
        assert (await _edition(edition_id)).status == "complete"
        assert (await _open_holds(), await _spent(), await _used(user), worker.on_our_key) == ([], 0, 0, [])

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("route", ["resume", "pages/1/redraw"])
def test_a_manga_on_an_own_key_never_goes_back_to_ours_by_itself(tmp_path, monkeypatch, route):
    async def scenario(api, worker, book_id, user):
        worker.stops = {(PAGE, 3): ("OWN_KEY_AWAY", 1)}
        edition_id = await _press(api, book_id)
        await _work()
        path = f"/editions/{edition_id}/{route}"
        # What their own browser answered is not drawn on with our key and our money.
        for body in ({"lane": "free"}, {"lane": "owner"}):
            answer = await api.post(path, json=body)
            assert (answer.status_code, answer.json()["detail"]) == (
                422, "This manga is drawn with your own key, so it goes on with your own key." if body["lane"] == "free" else "This lane is not open to you.",
            )  # fmt: skip
        _setting(monkeypatch, "OWN_KEY", "off")
        answer = await api.post(path)
        assert (answer.status_code, answer.json()["detail"]) == (403, NOT_OPEN)
        _setting(monkeypatch, "OWN_KEY", "open")
        await _go_on(api, edition_id, route)  # nothing said: the key it had
        assert ((await _edition(edition_id)).lane, worker.on_our_key) == ("own_key", [])

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


# --- the answers come from a stranger's browser ---


def _with(**trace):
    return lambda answer: {**answer, "trace": {**answer["trace"], **trace}}


GOOD = {"input": 20_000, "output": 5000, "cache_read": 100_000, "cache_write": 0}


@pytest.mark.parametrize(
    "tokens",
    [
        {**GOOD, "output": -5_000_000_000},
        {**GOOD, "input": 1e300},
        {**GOOD, "cache_read": 0.5},
        {**GOOD, "cache_write": 10**18},
        {**GOOD, "output": "5000"},
        {**GOOD, "input": True},
        {**GOOD, "output": 1_400_000},  # whole and possible, but no page may cost $1.68
        ["many"],
    ],
    ids=["below nothing", "beyond the database", "a part", "far too many", "a text", "a yes", "too dear", "a list"],
)
@pytest.mark.parametrize("state", ["it worked", "it was refused"])
def test_invented_usage_counts_as_nothing_and_the_answer_is_not_taken(tmp_path, monkeypatch, tokens, state):
    async def scenario(api, worker, book_id, user):
        invented = _with(tokens=tokens, cost_usd=-6000.0)
        if state == "it was refused":
            worker.changes = {(PAGE, 2): lambda answer: {**invented(answer), "state": "FAILED", "result": None, "error": {"code": "OWN_KEY_LIMIT"}}}
        else:
            worker.changes = {(PAGE, 2): invented}
        edition_id = await _press(api, book_id)
        await _work()
        page, edition = (await _pages(edition_id))[1], await _edition(edition_id)
        assert page.receipts[0]["state"] == "FAILED"
        assert (page.receipts[0]["cost_usd"], page.receipts[0]["tokens"]["output"]) == (0.0, 0)
        if state == "it was refused":
            assert edition.provider_stop["code"] == "OWN_KEY_LIMIT"
        else:
            assert (edition.status, page.attempts) == ("complete", 2)
            assert page.receipts[0]["error"] == {"code": "OWN_KEY_BAD_ANSWER", "message": NOT_USABLE}
        assert edition.totals.output_tokens == edition.own_key_calls * 5 - (5 if state == "it worked" else 0) or state == "it was refused"
        assert 0 < edition.own_key_cost_usd < 0.001 and 0 < edition.totals.cost_usd < 0.001

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_the_cost_is_counted_from_the_tokens(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.changes = {(READING, None): _with(tokens=GOOD, cost_usd=0.0, turns=4), (PAGE, 1): _with(tokens={**GOOD, "total": -3}, cost_usd=99.0, turns=7)}
        worker.stops = {(PAGE, 2): ("OWN_KEY_AWAY", 1)}
        edition_id = await _press(api, book_id)
        await _work()
        dear = (20_000 * 0.3 + 5000 * 1.2 + 100_000 * 0.06) / 1e6
        rest = (10 * 0.3 + 5 * 1.2) / 1e6 + (1000 * 0.3 + 100 * 1.2) / 1e6  # the plan, and the call that was cut off
        edition = await _edition(edition_id)
        assert edition.own_key_cost_usd == pytest.approx(2 * dear + rest)
        assert edition.own_key_calls == 4 + 1 + 7 + 2  # the requests to the model, as the worker counted them
        assert edition.totals.cost_usd == pytest.approx(2 * dear + rest)
        assert (await _pages(edition_id))[0].receipts[0]["tokens"]["total"] == 125_000
        view = (await api.get(f"/editions/{edition_id}")).json()
        assert (view["own_key_calls"], view["own_key_cost_usd"]) == (14, round(2 * dear + rest, 6))

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_one_model_draws_all_three_stages(tmp_path, monkeypatch):
    """Whatever the site draws with, and whatever the edition began with."""

    async def scenario(api, worker, book_id, user):
        worker.refuses = {(PLAN, None): ("PROVIDER_LIMIT", 1)}
        edition_id = await free._press(api, book_id)
        await _work()
        assert {body["model"] for body in worker.on_our_key} == {"MiniMax-M3"}
        await _go_on(api, edition_id, **OWN)
        other = await _press(api, await _another_book(user))
        await _work()
        assert [(await _edition(one)).status for one in (edition_id, other)] == ["complete"] * 2
        assert len(worker.relayed) == 4 + 5 and {body["model"] for body in worker.relayed} == {"MiniMax-M3.1-Flash-Preview"}
        assert (await _edition(other)).policy["page_model"] == "MiniMax-M3.1-Flash-Preview"

    models = {f"{goal}_MODEL": "MiniMax-M3" for goal in ("UNDERSTANDING", "PLAN", "PAGE")}
    _run(tmp_path, monkeypatch, scenario, **models)


def test_the_part_on_the_own_key_is_told_apart_from_the_whole(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        edition_id = await free._press(api, book_id)
        await _work()
        ours = (await _edition(edition_id)).totals.cost_usd
        await _go_on(api, edition_id, **OWN)
        edition = await _edition(edition_id)
        assert ours > 0.02 and edition.own_key_cost_usd == pytest.approx(2 * 9e-6)
        assert edition.totals.cost_usd == pytest.approx(ours + edition.own_key_cost_usd)
        assert await _spent() == pytest.approx(ours)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def _many_pages(count):
    def change(answer):
        plan = answer["result"]["plan"]
        plan["pages"] = [{**plan["pages"][n % len(plan["pages"])], "page_number": n + 1} for n in range(count)]
        return answer

    return change


def test_a_plan_longer_than_its_book_allows_is_refused_before_any_page(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        # 1,260 words in three chapters: a budget of 8 pages, and half as much again
        worker.changes = {(PLAN, None): _many_pages(13)}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.page_total, edition.pages_accepted) == ("complete", 3, 3)  # the second plan was a good one
        [refused] = edition.stage_failures
        assert (refused["state"], refused["lane"]) == ("FAILED", "own_key")
        assert refused["error"] == {"code": "OWN_KEY_BAD_ANSWER", "message": "The plan has more pages than this book can have."}

        other = await _another_book(user)
        real = worker._work_on

        async def always_too_long(call, body, request):
            answer = await real(call, body, request)
            return _many_pages(1000)(answer) if call == (PLAN, None) else answer

        monkeypatch.setattr(worker, "_work_on", always_too_long)
        edition_id = await _press(api, other)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.error, edition.page_total) == ("failed", OUR_FAULT_NO_PAGES, 0)
        assert await _pages(edition_id) == [] and edition.plan_id is None

    _run(tmp_path, monkeypatch, scenario)


def test_the_longest_plan_that_a_book_allows_is_taken(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.changes = {(PLAN, None): _many_pages(12)}
        edition_id = await _press(api, book_id)
        await _work()
        assert (await _edition(edition_id)).pages_accepted == 12

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("claims, told", [(0, None), (30, None), (31, {"min": 6, "max": 12, "target": 12}), (90, {"min": 6, "max": 12, "target": 12})])
def test_many_claims_do_not_make_the_goal_ask_for_a_plan_that_is_refused(tmp_path, monkeypatch, claims, told):
    """The goal wants a page for every three core claims. Where that is more than the book may have, it is told so, as in a
    free run; everywhere else it is asked exactly as a run on our key is."""

    async def scenario(api, worker, book_id, user):
        worker.core_claims = claims
        await _press(api, book_id)
        await _work()
        assert worker.plan_inputs[0].get("pages") == told

    _run(tmp_path, monkeypatch, scenario)


def _bigger(place, letters):
    def change(answer):
        target = answer["result"]
        for key in place[:-1]:
            target = target[key]
        target[place[-1]] = "x" * letters
        return answer

    return change


@pytest.mark.parametrize(
    "call, place, fits, too_big",
    [
        ((READING, None), ("understanding", "made_up"), 160_000, 175_000),
        ((PLAN, None), ("plan", "made_up"), 55_000, 65_000),
        ((PAGE, 2), ("spec", "made_up"), 1_150_000, 1_250_000),
    ],
)
def test_an_answer_that_is_twice_the_longest_real_one_is_not_stored(tmp_path, monkeypatch, call, place, fits, too_big):
    async def scenario(api, worker, book_id, user):
        worker.changes = {call: _bigger(place, too_big)}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        failed = edition.stage_failures if call[0] != PAGE else (await _pages(edition_id))[1].receipts[:1]
        assert [receipt["error"]["code"] for receipt in failed] == ["OWN_KEY_BAD_ANSWER"]
        assert edition.status == "complete" and "x" * 1000 not in await _everything_stored()

        other = await _another_book(user)
        worker.changes = {call: _bigger(place, fits)}
        edition_id = await _press(api, other)
        await _work()
        assert (await _edition(edition_id)).stage_failures == [] and "x" * fits in await _everything_stored()

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("value", ['"\\ud800"', "1" + "0" * 30, '{"a\\u0000b": 1}'], ids=["half a character", "a huge number", "a name with a zero in it"])
def test_what_the_database_cannot_hold_is_a_failed_try(tmp_path, monkeypatch, value):
    async def scenario(api, worker, book_id, user):
        def change(answer):
            answer["result"]["understanding"]["made_up"] = "HERE"
            return Response(json.dumps(answer).replace('"HERE"', value), media_type="application/json")

        worker.changes = {(READING, None): change}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert edition.status == "complete"
        assert [receipt["error"]["code"] for receipt in edition.stage_failures] == ["OWN_KEY_BAD_ANSWER"]

    _run(tmp_path, monkeypatch, scenario)


def test_half_a_character_in_the_story_of_a_call_is_no_reason_to_lose_its_answer(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        def change(answer):
            return Response(json.dumps(_with(stop_reason="HERE")(answer)).replace("HERE", "\\ud800"), media_type="application/json")

        worker.changes = {(PAGE, 2): change}
        edition_id = await _press(api, book_id)
        await _work()
        page = (await _pages(edition_id))[1]
        assert (page.status, page.attempts, page.receipts[0]["stop_reason"]) == ("accepted", 1, "?")

    _run(tmp_path, monkeypatch, scenario)


def test_an_answer_that_was_turned_down_does_not_come_back(tmp_path, monkeypatch):
    """The worker keeps each answer for half an hour. By its old name, "Try again" would get the one that was turned down."""

    async def scenario(api, worker, book_id, user):
        bad = _with(tokens=["many"])

        def first(answer):
            worker.changes = {(PAGE, 2): bad}
            return bad(answer)

        worker.changes = {(PAGE, 2): first}
        edition_id = await _press(api, book_id)
        await _work()
        assert await _states(edition_id) == ["accepted", "failed", "accepted"]
        await _go_on(api, edition_id)
        assert await _states(edition_id) == ["accepted"] * 3 and worker.pages_asked().count(2) == 3

    _run(tmp_path, monkeypatch, scenario)


def test_a_long_story_about_a_failed_call_is_cut(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        def change(answer):
            told = {"last_output_excerpt": "y" * 50_000, "tool_calls": [{"name": "z" * 50_000}], "stop_reason": "accepted"}
            return {**_with(**told)(answer), "state": "FAILED", "result": None, "error": {"code": "NO_SUBMISSION", "message": "no\nplan " * 5000}}

        worker.changes = {(PAGE, 2): change}
        edition_id = await _press(api, book_id)
        await _work()
        page = (await _pages(edition_id))[1]
        assert page.status == "accepted" and len(json.dumps(page.receipts[0])) < 5000
        assert page.receipts[0]["error"]["message"].startswith("no plan no plan") and page.receipts[0]["tokens"]["input"] == 10
        assert "y" * 5000 not in await _everything_stored()

    _run(tmp_path, monkeypatch, scenario)


# --- one run, ten starts a day ---


@pytest.mark.parametrize("route", ["new", "resume"])
def test_many_presses_at_once_make_one_run(tmp_path, monkeypatch, route):
    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob

        path = f"/books/{book_id}/editions"
        if route == "resume":
            worker.stops = {(PAGE, 2): ("OWN_KEY_AWAY", 1)}
            path = f"/editions/{await _press(api, book_id)}/resume"
            await _work()
        before = await _starts()
        answers = await asyncio.gather(*(api.post(path, json=OWN) for _ in range(8)))
        assert [answer.status_code for answer in answers] == [200] * 8, [answer.text for answer in answers]
        assert sorted(answer.json()["already_running"] for answer in answers) == [False] + [True] * 7
        live = {"status": "queued", "lane": "own_key", "started_by": str(user.id)}
        assert await GenerationJob.get_motor_collection().count_documents(live) == 1
        assert await _starts() == before + 1

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_one_run_at_a_time_for_each_person(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition

        other = await _another_book(user)
        paths = [f"/books/{one}/editions" for one in (book_id, other)]
        answers = await asyncio.gather(*(api.post(path, json=OWN) for path in paths))
        assert sorted(answer.status_code for answer in answers) == [200, 409]
        [no] = [answer.json()["detail"] for answer in answers if answer.status_code == 409]
        assert no == {"code": "ONE_RUN", "message": "You already have a manga being drawn. Wait until it is done, or stop it.", "resets_at": None}
        assert (await Edition.find_all().count(), await _starts()) == (1, 1)  # the other press left nothing and used nothing
        # A free one beside it is another line, as before.
        waits = other if answers[0].status_code == 200 else book_id
        assert (await api.post(f"/books/{waits}/editions", json={"lane": "free"})).status_code == 200

    _run(tmp_path, monkeypatch, scenario)


def test_ten_starts_a_day_new_ones_and_others_together(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import FreeStart

        worker.stops = {(READING, None): ("OWN_KEY_AWAY", 50)}
        edition_id = await _press(api, book_id)
        await _work()
        for _ in range(8):
            await _go_on(api, edition_id)
        assert await _starts() == 9
        path, body = f"/books/{book_id}/editions", {**OWN, "review_plan": True}
        assert (await api.post(path, json=body)).status_code == 200  # the tenth
        await _work()
        for url, sent in ((path, body), (f"/editions/{edition_id}/resume", OWN)):
            answer = await api.post(url, json=sent)
            assert answer.status_code == 409
            assert answer.json()["detail"] == {"code": "OWN_KEY_TODAY", "message": TOO_OFTEN, "resets_at": _tomorrow()}
        assert await _starts() == 10
        assert (await _starts("count"), await _starts("again")) == (0, 0)  # the free ones are counted apart
        # another day
        [row] = await FreeStart.get_motor_collection().find({}).to_list(None)
        await FreeStart.get_motor_collection().insert_one({**row, "_id": row["_id"][:-10] + "2020-01-01"})
        await FreeStart.get_motor_collection().delete_one({"_id": row["_id"]})
        assert (await api.post(path, json=body)).status_code == 200

    _run(tmp_path, monkeypatch, scenario)


def test_a_row_of_the_day_from_before_own_keys_has_room(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import FreeStart

        await _press(api, book_id)
        await FreeStart.get_motor_collection().update_many({}, {"$unset": {"own_key": ""}, "$set": {"count": 1, "again": 5}})
        assert (await api.post(f"/books/{await _another_book(user)}/editions", json=OWN)).json()["detail"]["code"] == "ONE_RUN"
        await _work()
        await _press(api, await _another_book(user, pdf_hash="e" * 64))

    _run(tmp_path, monkeypatch, scenario)


def test_an_approval_is_a_part_of_the_run_that_made_the_plan(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.lane, await _starts()) == ("awaiting_plan_review", "own_key", 1)
        await _go_on(api, edition_id, "approve-plan")
        assert ((await _edition(edition_id)).status, await _starts(), worker.on_our_key) == ("complete", 1, [])

    _run(tmp_path, monkeypatch, scenario)


def test_the_site_owner_draws_with_an_own_key_and_back_as_often_as_they_like(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.main import app

        owner = await _the_owner()
        await _give(book_id, owner)
        async with api_client(app, token=await sign_in(owner)) as owners:
            worker.stops = {(PAGE, 2): ("OWN_KEY_AWAY", 12)}
            edition_id = await _press(owners, book_id)
            await _work()
            for _ in range(11):
                await _go_on(owners, edition_id)
            assert (await _starts(), worker.on_our_key) == (0, [])
            view = (await owners.get(f"/editions/{edition_id}")).json()
            assert (view["error"], view["lane"], view["go_on"]["can_start"]) == (WORDS["OWN_KEY_AWAY"][1], "own_key", True)
            await _go_on(owners, edition_id, lane="owner")
            edition = await _edition(edition_id)
            assert (edition.status, edition.lane, edition.pair) == ("complete", "owner", None)
            assert [body["input"]["page_number"] for body in worker.on_our_key] == [2, 3]
        # with OWN_KEY=owner nobody else has it
        answer = await api.post(f"/books/{await _give(book_id, user)}/editions", json=OWN)
        assert (answer.status_code, answer.json()["detail"]) == (403, NOT_OPEN)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1", OWN_KEY="owner")


# --- who may ask for it ---


def test_the_body_of_a_start(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition

        path = f"/books/{book_id}/editions"
        choose, not_open = "Choose a model from the list.", "This lane is not open to you."
        for body, said in (
            ({"lane": "own_key"}, choose),
            ({"lane": "own_key", "pair": "gpt-image"}, choose),
            ({"lane": "own_key", "pair": ""}, choose),
            ({"pair": PAIR}, "A model can be chosen only for a key of your own."),
            ({"lane": "free", "pair": PAIR}, "A model can be chosen only for a key of your own."),
            ({"lane": "owner"}, not_open),
        ):
            answer = await api.post(path, json=body)
            assert (answer.status_code, answer.json()["detail"]) == (422, said), body
        for body in ({"lane": "own_key", "pair": "x" * 5000}, {"lane": "ours"}, {"lane": "own_key", "pair": 7}, {**OWN, "key": "made-up"}):
            answer = await api.post(path, json=body)
            assert answer.status_code == 422 and "x" * 100 not in answer.text and "made-up" not in answer.text, body
        assert (await Edition.find_all().count(), await _starts()) == (0, 0)

    _run(tmp_path, monkeypatch, scenario)


def test_own_keys_that_are_closed_answer_403_whatever_the_pair(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition

        edition_id = await free._press(api, book_id, review_plan=True)
        await _work()

        async def all_refused(*paths):
            for path in paths:
                for body in (OWN, {"lane": "own_key", "pair": "another"}, {"lane": "own_key"}):
                    answer = await api.post(path, json=body)
                    assert (answer.status_code, answer.json()) == (403, {"detail": NOT_OPEN}), path

        await all_refused(f"/books/{book_id}/editions", f"/editions/{edition_id}/approve-plan")
        assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        await all_refused(f"/editions/{edition_id}/resume", f"/editions/{edition_id}/pages/1/redraw")
        assert (await Edition.find_one({})).lane == "free" and await _starts() == 0

    _run(tmp_path, monkeypatch, scenario, OWN_KEY="off")


def test_only_the_person_of_the_book_starts_one_and_only_while_making_is_open(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        for api, status in ((who.guest, 401), (who.other, 403), (who.owner, 403)):
            assert (await api.post(f"/books/{book_id}/editions", json=OWN)).status_code == status
        views._making(monkeypatch, "owner")
        assert (await who.writer.post(f"/books/{book_id}/editions", json=OWN)).status_code == 403

    _run_views(tmp_path, monkeypatch, scenario)


# --- nothing gets stuck ---


@pytest.mark.parametrize("how", ["stop", "the book is removed", "the account is deleted"])
def test_the_end_that_a_person_gives_it_in_the_middle(tmp_path, monkeypatch, how):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, GenerationJob
        from app.jobs.runner import execute
        from app.relay import run_of

        worker.waits, worker.stop_cost = {(PAGE, 2)}, 0.01
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if await _states(edition_id) == ["accepted", "drawing", "pending"]:
                break
            await asyncio.sleep(0.01)
        if how == "stop":
            assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        elif how == "the book is removed":
            assert (await api.post(f"/books/{book_id}/remove")).status_code == 200
        else:
            assert (await api.post("/auth/delete", json={"handle": user.handle})).status_code == 200
        await asyncio.wait_for(task, 120)
        assert await run_of(str(user.id)) is None and await claim_next() is None and worker.on_our_key == []
        assert await GenerationJob.find(GenerationJob.status == "running").count() == 0
        if how == "stop":
            edition = await _edition(edition_id)
            assert (edition.status, edition.pages_accepted, await _states(edition_id)) == ("cancelled", 1, ["accepted", "pending", "pending"])
            # what the stopped call had used too, counted from its tokens like that of the three before it
            assert edition.own_key_cost_usd == pytest.approx(4 * 9e-6)
            worker.waits.clear()
            await _go_on(api, edition_id)
            assert (await _edition(edition_id)).status == "complete"
        else:
            [edition] = await Edition.find_all().to_list()  # the book has a page: it is kept, with no person
            assert (edition.status, edition.started_by, edition.job_id) == ("cancelled", None, None)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1", JOB_LEASE_SECONDS="15")  # the runner looks for a stop every 5 seconds


def test_a_run_whose_person_is_gone_is_not_a_pause(tmp_path, monkeypatch):
    """Nobody is there who could go on with it."""

    async def scenario(api, worker, book_id, user):
        from app.documents import User

        edition_id = await _press(api, book_id)
        await User.get_motor_collection().delete_one({"_id": user.id})
        await _work()
        edition = await _edition(edition_id)
        assert (worker.asked, edition.status, edition.provider_stop) == ([], "cancelled", None)

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("call", [(READING, None), (PAGE, 2)])
@pytest.mark.parametrize("how", ["stop", "the account is deleted"])
def test_a_call_that_ends_because_its_person_ended_the_run_is_not_a_pause(tmp_path, monkeypatch, how, call):
    """Whoever deletes the account loses the tab's socket with it, and the relay knows no run any more: the calls come back
    as if somebody had gone away, before the runner has looked for a Stop."""

    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, GenerationJob
        from app.jobs.runner import execute

        worker.waits, worker.stops = {call}, {call: ("OWN_KEY_CLOSED", 1)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if worker.asked[-1:] == [call]:
                break
            await asyncio.sleep(0.01)
        if how == "stop":
            answer = await api.post(f"/editions/{edition_id}/cancel")
        else:
            answer = await api.post("/auth/delete", json={"handle": user.handle})
        assert answer.status_code == 200, answer.text
        worker.waits.clear()
        await asyncio.wait_for(task, 120)
        assert worker.stops[call][1] == 0  # the runner had the answer, and did not cut the call off
        for edition in await Edition.find_all().to_list():
            assert (edition.status, edition.error, edition.provider_stop) == ("cancelled", None, None)
        assert await GenerationJob.find(GenerationJob.status == "failed").count() == 0

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("then", ["the same setting", "OWN_KEY is off"])
def test_a_restart_of_the_runner_in_the_middle(tmp_path, monkeypatch, then):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute
        from app.relay import run_of

        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if await _states(edition_id) == ["accepted", "drawing", "pending"]:
                break
            await asyncio.sleep(0.01)
        await _die(task)
        worker.waits.clear()
        if then == "OWN_KEY is off":
            _setting(monkeypatch, "OWN_KEY", "off")
            asked = len(worker.relayed)
            await _work()
            edition = await _edition(edition_id)
            assert (edition.status, edition.provider_stop["code"], edition.pages_accepted) == ("failed", "OWN_KEY_CLOSED", 1)
            assert (len(worker.relayed), await _states(edition_id)) == (asked, ["accepted", "pending", "pending"])
            assert await run_of(str(user.id)) is None
            _setting(monkeypatch, "OWN_KEY", "open")
            await _go_on(api, edition_id)
        else:
            await _work()  # the same job
        assert (await _edition(edition_id)).status == "complete" and worker.on_our_key == []
        assert [page.attempts for page in await _pages(edition_id)] in ([1, 1, 1], [1, 2, 1])

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_the_own_key_closes_in_the_middle_of_a_run(tmp_path, monkeypatch):
    """The API says 404 to the worker, which says OWN_KEY_CLOSED; and before the next call the runner looks itself."""

    async def scenario(api, worker, book_id, user):
        def close(answer):
            _setting(monkeypatch, "OWN_KEY", "off")
            return answer

        worker.changes = {(PAGE, 1): close}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.error, edition.pages_accepted) == ("failed", WORDS["OWN_KEY_CLOSED"][1], 1)
        assert (edition.provider_stop["stage"], edition.provider_stop["page"], worker.pages_asked()) == ("drawing", 2, [1])
        assert [(page.status, page.attempts) for page in await _pages(edition_id)] == [("accepted", 1), ("pending", 0), ("pending", 0)]

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("ends", ["the tab goes away", "a crash", "stopped while it waits", "no try goes well"])
def test_a_page_that_was_to_be_drawn_again_comes_back_as_it_was(tmp_path, monkeypatch, ends):
    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _work()
        before = [page.svg_hash for page in await _pages(edition_id)]
        assert (await api.post(f"/editions/{edition_id}/pages/2/redraw")).status_code == 200
        if ends == "the tab goes away":
            worker.stops = {(PAGE, 2): ("OWN_KEY_AWAY", 1)}
        elif ends == "a crash":
            worker.changes = {(PAGE, 2): lambda answer: {**answer, "result": {"spec": {}}}}
        elif ends == "no try goes well":
            worker.fails = {(PAGE, 2): 2}
        if ends == "stopped while it waits":
            assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        else:
            await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted) == ("complete", 3)
        assert [page.svg_hash for page in await _pages(edition_id)] == before
        job = await _job(edition_id)
        if ends == "the tab goes away":
            assert (job.status, job.error) == ("failed", WORDS["OWN_KEY_AWAY"][1])
        elif ends == "a crash":
            assert (job.status, job.error) == ("failed", OUR_FAULT)

    _run(tmp_path, monkeypatch, scenario)


def test_a_runner_that_lost_the_job_writes_no_end(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if await _states(edition_id) == ["accepted", "drawing", "accepted"]:
                break
            await asyncio.sleep(0.01)
        theirs = {"lease_owner": "another:1", "lease_expires_at": datetime.now(timezone.utc) + timedelta(minutes=5)}
        worker.stops = {}
        real = worker._work_on

        async def away(call, body, request):
            await real(call, body, request)
            await GenerationJob.get_motor_collection().update_one({"edition_id": edition_id}, {"$set": theirs})
            return {"run_id": body["run_id"], "state": "FAILED", "error": {"code": "OWN_KEY_AWAY"}, "trace": {}}

        # The answer comes just when another runner takes the job: that one goes on with it.
        await GenerationJob.get_motor_collection().update_one({"edition_id": edition_id}, {"$set": theirs})
        worker.waits.clear()
        await asyncio.wait_for(task, 120)
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (edition.status, job.status, job.lease_owner) == ("drawing", "running", "another:1")

    _run(tmp_path, monkeypatch, scenario)


def test_a_page_that_two_runners_drew_is_the_first_one(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import EditionPage
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(3000):
            if await _states(edition_id) == ["accepted", "drawing", "accepted"]:
                break
            await asyncio.sleep(0.01)
        theirs = {"status": "accepted", "svg": "<svg>theirs</svg>"}
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": theirs})
        worker.waits.clear()
        await asyncio.wait_for(task, 120)
        assert (await _pages(edition_id))[1].svg == "<svg>theirs</svg>"

    _run(tmp_path, monkeypatch, scenario)


def test_an_ended_edition_that_lacks_a_drawn_page_gets_it_back(tmp_path, monkeypatch):
    """The runner died after it wrote the end of "Draw this page again" and before that of its job."""

    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, EditionPage

        edition_id = await _press(api, book_id)
        await free._die_before_the_job_ends(monkeypatch)
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": {"status": "pending"}})
        await Edition.get_motor_collection().update_one({}, {"$set": {"status": "cancelled", "pages_accepted": 2}})
        calls = len(worker.asked)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted, await _states(edition_id)) == ("complete", 3, ["accepted"] * 3)
        assert len(worker.asked) == calls

    _run(tmp_path, monkeypatch, scenario)


# --- what the screens are told ---


def test_me_says_whether_own_keys_are_open_and_which_run_is_at_work(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        async def own(api):
            me = (await api.get("/auth/me")).json()
            return me["own_key"], me["own_key_run"]

        assert [await own(api) for api in (who.writer, who.other, who.owner, who.guest)] == [(True, None)] * 3 + [(False, None)]
        edition_id = await _press(who.writer, book_id)
        assert await own(who.writer) == (True, {"edition_id": edition_id, "book_id": book_id})
        assert await own(who.other) == (True, None)
        _setting(monkeypatch, "OWN_KEY", "owner")
        assert (await own(who.writer), await own(who.owner)) == ((False, None), (True, None))
        _setting(monkeypatch, "OWN_KEY", "off")
        assert (await own(who.writer), await own(who.owner)) == ((False, None), (False, None))
        _setting(monkeypatch, "OWN_KEY", "open")
        await _work()
        assert await own(who.writer) == (True, None)

    _run_views(tmp_path, monkeypatch, scenario)


def test_the_estimate_for_an_own_key(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        path = f"/books/{book_id}/preflight"
        estimate = (await who.writer.get(path)).json()
        cost, pages = estimate["estimated_cost_usd"], estimate["estimated_manga_pages"]
        assert estimate["own_key"] == {
            "pair": PAIR, "label": "MiniMax M3.1 Flash", "low_usd": cost["low"], "high_usd": cost["high"], "data_mb": 12 + 5 * pages["high"],
        }  # fmt: skip
        assert (await who.writer.get(path, params={"section_ids": "s1"})).json()["own_key"]["data_mb"] < estimate["own_key"]["data_mb"]
        assert (await who.owner.get(path)).json()["own_key"] is None  # it is not theirs to draw
        _setting(monkeypatch, "OWN_KEY", "owner")
        assert (await who.writer.get(path)).json()["own_key"] is None
        _setting(monkeypatch, "OWN_KEY", "open")
        views._making(monkeypatch, "owner")
        assert (await who.writer.get(path)).json()["own_key"] is None

    _run_views(tmp_path, monkeypatch, scenario)


def test_an_edition_says_its_pair_and_cost_to_those_who_may_edit_it(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        worker.stops = {(PAGE, 2): ("OWN_KEY_WRONG", 1)}
        edition_id = await _press(who.writer, book_id)
        view = (await who.writer.get(f"/editions/{edition_id}")).json()
        assert (view["lane"], view["pair"], view["queue"], view["go_on"]) == ("own_key", PAIR, {"ahead": 0, "closed": False}, None)
        assert {view["policy"][f"{goal}_model"] for goal in ("understanding", "plan", "page")} == {"MiniMax-M3.1-Flash-Preview"}
        await _work()
        for api in (who.writer, who.owner):
            view = (await api.get(f"/editions/{edition_id}")).json()
            assert (view["pair"], view["own_key_calls"] > 0, view["own_key_cost_usd"] > 0) == (PAIR, True, True)
            assert (view["error"], view["failed_stage"]) == (WORDS["OWN_KEY_WRONG"][1], "drawing")
            stop = view["provider_stop"]
            assert (stop["code"], stop["stage"], stop["page"], stop["resets_at"]) == ("OWN_KEY_WRONG", "drawing", 2, None)
        shelf = (await who.writer.get("/books")).json()[0]["latest_edition"]
        assert (shelf["provider_stop"], shelf["go_on"]["can_start"]) == ({"code": "OWN_KEY_WRONG"}, True)
        for api in (who.guest, who.other):
            view = (await api.get(f"/editions/{edition_id}")).json()
            assert (view["lane"], view["pair"], view["own_key_calls"], view["own_key_cost_usd"]) == (None, None, 0, 0.0)
            assert (view["provider_stop"], view["error"], view["go_on"]) == (None, None, None)

    _run_views(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_go_on_says_what_the_press_would_be_answered(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import FreeStart, GenerationJob

        worker.stops = {(PAGE, 2): ("OWN_KEY_AWAY", 9)}
        edition_id = await _press(who.writer, book_id)
        await _work()
        path = f"/editions/{edition_id}"

        async def says(can_start, code=None, message=None, resets_at=None):
            expected = {"can_start": can_start, "code": code, "message": message, "resets_at": resets_at}
            stored = await _everything_stored()
            assert (await who.writer.get(path)).json()["go_on"] == expected
            assert (await who.writer.get("/books")).json()[0]["latest_edition"]["go_on"] == expected
            assert await _everything_stored() == stored  # it is told, and nothing is taken

        async def refused(status, detail):
            answer = await who.writer.post(f"{path}/resume")
            assert (answer.status_code, answer.json()["detail"]) == (status, detail)

        await free._set_used(user, 10)  # no free page is needed
        await says(True)
        for api in (who.owner, who.other, who.guest):
            assert (await api.get(path)).json()["go_on"] is None

        busy = GenerationJob(kind="generate", book_id="b" * 24, edition_id="e" * 24, lane="free", started_by=str(user.id))
        await busy.insert()
        await says(True)  # a free run on another book is another line
        await GenerationJob.get_motor_collection().update_one({"_id": busy.id}, {"$set": {"lane": "own_key"}})
        one = "You already have a manga being drawn. Wait until it is done, or stop it."
        await says(False, "ONE_RUN", one)
        await refused(409, {"code": "ONE_RUN", "message": one, "resets_at": None})
        await busy.delete()

        await FreeStart.get_motor_collection().update_many({}, {"$set": {"own_key": 10}})
        await says(False, "OWN_KEY_TODAY", TOO_OFTEN, _tomorrow())
        await refused(409, {"code": "OWN_KEY_TODAY", "message": TOO_OFTEN, "resets_at": _tomorrow()})
        await FreeStart.get_motor_collection().update_many({}, {"$set": {"own_key": 9}})

        _setting(monkeypatch, "OWN_KEY", "off")
        await says(False, "OWN_KEY_NOT_OPEN", NOT_OPEN)
        await refused(403, NOT_OPEN)
        _setting(monkeypatch, "OWN_KEY", "open")
        views._making(monkeypatch, "owner")
        await says(False)
        views._making(monkeypatch, "open")
        await says(True)
        assert (await who.writer.post(f"{path}/resume")).status_code == 200

    _run_views(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_the_site_s_day_knows_nothing_of_own_keys(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        before = (await who.owner.get("/status")).json()["free_today"]
        edition_id = await _press(who.writer, book_id)
        await _work()
        assert (await _edition(edition_id)).own_key_cost_usd > 0
        assert (await who.owner.get("/status")).json()["free_today"] == before
        assert before["spent_usd"] == before["held_usd"] == before["runs"] == 0

    _run_views(tmp_path, monkeypatch, scenario)
