"""A free run at work (app/jobs/free_run.py): it plans what is left, counts its accepted pages once, records what every
call cost, and starts no call once the pages or the day's budget are used up.

The fake worker of test_generate_journey.py and test_busy.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL;
skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import math
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import Request
from fastapi.responses import JSONResponse, PlainTextResponse

import test_generate_journey as journey
from helpers import api_client, claim_next, make_user, sign_in
from test_busy import Places, _job, _pages, _quick, _until
from test_provider_stop import LIMIT_TEXT, _refusal

pytestmark = journey.pytestmark

WORDS = 3 * 60 * 7  # in the three chapters of the test book, without their titles: its page budget is 6 to 8
NOT_NOW = "PanelSummary could not draw right now. The pages drawn so far stay. Try again later."
NOT_NOW_NO_PAGES = "PanelSummary could not draw right now. Try again later."
OUR_FAULT = "Something went wrong on our side. The pages drawn so far stay. Try again later."
OUR_FAULT_NO_PAGES = "Something went wrong on our side. Try again later."
READING, PLAN, PAGE = "BOOK_UNDERSTANDING", "ADAPTATION_PLAN", "MANGA_PAGE"


class Worker(Places):
    """The fake worker with a plan of ``planned`` pages (never more than it was told), a price for each call, and calls
    that wait, fail, are refused or get no answer when a test says so. A call is named (goal, page).

    Like the real one (apps/agent-worker/src/server.ts) it keeps a run that SUCCEEDED: asked for the same run id again,
    it answers with that run and pays for nothing."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.planned = 3
        self.core_claims = 0  # in the notes on the book, when it is not one for each chapter
        self.plan_inputs: list[dict] = []
        self.prices: dict = {}  # by goal or by (goal, page); else a cent
        self.no_cost: set = set()  # calls whose answer names no cost
        self.fails: dict = {}  # how often a call fails before it works
        self.refuses: dict = {}  # call -> (provider code, how often)
        self.errors: dict = {}  # call -> the error of its first answer
        self.silent: dict = {}  # call -> how its first answer gets lost: "late", "cut" or "unreadable"
        self.waits: set = set()  # calls that stay at work while they are in here
        self.asked: list = []
        self.kept: dict[str, dict] = {}  # run id -> the answer of a run that worked
        self.paid: list = []  # the run ids that the model worked on, in the order they came
        self.at_work: set[str] = set()
        self.stop_cost = None  # what a stopped call says it cost; None: it never answers
        self.stopped_runs: set[str] = set()
        self.refusal_cost = 0.0
        self.http: dict = {}  # call -> (status, body) of its first answer
        self.turned_away: dict = {}  # goal -> (status, body) of every answer: no run starts

    async def cancel(self, run_id: str):
        self.stopped_runs.add(run_id)
        return await super().cancel(run_id)

    async def runs(self, request: Request):
        body = await request.json()
        call, run_id = (body["goal_type"], body["input"].get("page_number")), body["run_id"]
        if call[0] in self.full_for or self.active >= self.places:
            return await super().runs(request)
        self.asked.append(call)
        if call[0] in self.turned_away:
            status, answer = self.turned_away[call[0]]
            return JSONResponse(answer, status_code=status)
        while run_id in self.at_work:
            await asyncio.sleep(0.01)
        if run_id in self.kept:
            return self.kept[run_id]
        self.at_work.add(run_id)
        try:
            answer = await self._work_on(call, body, request)
        finally:
            self.at_work.discard(run_id)
        if isinstance(answer, dict) and answer["state"] == "SUCCEEDED":
            self.kept[run_id] = answer
        return answer

    async def _work_on(self, call, body, request: Request):
        goal, _ = call
        self.paid.append(body["run_id"])
        if goal == PLAN:
            self.plan_inputs.append(body["input"])
        while call in self.waits:
            await asyncio.sleep(0.01)
            if self.stop_cost is not None and body["run_id"] in self.stopped_runs:
                trace = {"tokens": {"input": 10, "output": 5}, "cost_usd": self.stop_cost}
                return {"run_id": body["run_id"], "state": "CANCELLED", "error": {"code": "CANCELLED"}, "trace": trace}
        if call in self.http:
            status, answer = self.http.pop(call)
            return JSONResponse(answer, status_code=status)
        lost = self.silent.pop(call, None)
        if lost == "late":
            await asyncio.sleep(1.2)
        elif lost == "cut":
            return JSONResponse({}, status_code=502)
        elif lost == "unreadable":
            return PlainTextResponse("<html>", status_code=200)
        code, times = self.refuses.get(call, ("", 0))
        if times:
            self.refuses[call] = (code, times - 1)
            refusal = _refusal(code, body["run_id"], {"provider": "minimax"})
            refusal["trace"]["cost_usd"] = self.refusal_cost
            return refusal
        if call in self.errors:
            return {"run_id": body["run_id"], "state": "FAILED", "error": self.errors.pop(call)}
        answer = await super().runs(request)
        if goal == PAGE and answer["state"] == "SUCCEEDED":  # each picture is another one
            render = answer["result"]["render"]
            render["svg"] = render["svg"].replace("</svg>", f"<!-- {len(self.paid)} --></svg>")
            render["svg_hash"] = f"hash {len(self.paid)}"
        if self.fails.get(call):
            self.fails[call] -= 1
            answer = {**answer, "state": "FAILED", "result": None, "error": {"code": "NO_SUBMISSION", "message": "fake failure"}}
        elif goal == READING and self.core_claims:
            claims = answer["result"]["understanding"]["claims"]
            answer["result"]["understanding"]["claims"] = [{**claims[n % 3], "id": f"k{n + 1}"} for n in range(self.core_claims)]
        elif goal == PLAN:
            plan = answer["result"]["plan"]
            told = (body["input"].get("pages") or {}).get("max", self.planned)
            many = [{**plan["pages"][n % len(plan["pages"])], "page_number": n + 1} for n in range(min(self.planned, told))]
            kept = {claim for page in many for claim in page["claims"]}
            rest = [claim["id"] for claim in body["input"]["understanding"]["claims"] if claim["id"] not in kept]
            plan.update(pages=many, omitted=[{"claim": claim, "reason": "no page left"} for claim in rest])
        answer["trace"]["cost_usd"] = self.prices.get(call, self.prices.get(goal, 0.01))
        if call in self.no_cost:
            del answer["trace"]["cost_usd"]
        return answer

    def pages_asked(self) -> list[int]:
        return [page for goal, page in self.asked if goal == PAGE]


def _run(tmp_path, monkeypatch, scenario, *, used=0, **env):
    """``scenario(api, worker, book_id, user)`` with the parsed book of a member who has used so many free pages."""
    from app.jobs import generate

    _quick(monkeypatch)
    monkeypatch.setattr(journey, "FakeWorker", Worker)
    monkeypatch.setattr(generate, "CANCEL_TRACE_WAIT_SECONDS", 0.2)

    async def main(_owner_api, worker, _book):
        from app.jobs.runner import execute
        from app.main import app

        user = await make_user("member", google_sub="sub-reader", free_pages_used=used)
        pdf = tmp_path / "theirs.pdf"
        journey._make_three_chapter_pdf(pdf)
        async with api_client(app, token=await sign_in(user)) as api:
            up = (await api.post("/upload", files={"file": ("theirs.pdf", pdf.read_bytes(), "application/pdf")})).json()
            await execute(await claim_next())
            await scenario(api, worker, up["book"]["id"], user)

    journey._run(tmp_path, monkeypatch, main, **{"MAKING": "open", **env})


async def _press(api, book_id, **body) -> str:
    answer = await api.post(f"/books/{book_id}/editions", json=body)
    assert answer.status_code == 200, answer.text
    return answer.json()["edition"]["id"]


async def _work() -> None:
    """The runner takes the next job and works on it to its end."""
    from app.jobs.runner import execute

    await asyncio.wait_for(execute(await claim_next()), 30)


async def _go_on(api, edition_id, route="resume") -> None:
    answer = await api.post(f"/editions/{edition_id}/{route}")
    assert answer.status_code == 200, answer.text
    await _work()


async def _edition(edition_id):
    from bson import ObjectId

    from app.documents import Edition

    return await Edition.get(ObjectId(edition_id))


async def _used(user) -> int:
    from app.documents import User

    return (await User.get(user.id)).free_pages_used


async def _set_used(user, pages) -> None:
    from app.documents import User

    await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"free_pages_used": pages}})


def _today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


async def _spent(day=None) -> float:
    from app.free_pages import spent_on

    return await spent_on(day or _today())


async def _others_spend(usd, day=None) -> None:
    """What another free run spent on this day."""
    from app.free_pages import spend

    await spend("a" * 24, usd, datetime.fromisoformat(f"{day or _today()}T12:00:00+00:00"))


async def _open_holds() -> list[str]:
    from app.documents import SpendDay

    rows = await SpendDay.get_motor_collection().find({}).to_list(None)
    return [run for row in rows for run, money in row["runs"].items() if money.get("open")]


async def _states(edition_id) -> list[str]:
    return [page.status for page in await _pages(edition_id)]


async def _die(task) -> None:
    """The runner's process ends in the middle: nothing more is written, and the lease runs out."""
    from app.documents import GenerationJob, utcnow

    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    past = {"lease_owner": "gone:1", "lease_expires_at": utcnow() - timedelta(minutes=1)}
    await GenerationJob.get_motor_collection().update_many({"status": "running"}, {"$set": past})


# --- the plan is cut to what is left ---


@pytest.mark.parametrize("used, pages", [(7, 3), (9, 1), (3, 7), (2, None), (0, None)])
def test_a_free_plan_is_cut_to_the_pages_left(tmp_path, monkeypatch, used, pages):
    async def scenario(api, worker, book_id, user):
        worker.planned = 8
        edition_id = await _press(api, book_id)
        await _work()
        [asked] = worker.plan_inputs
        if pages is None:  # the largest plan such a book can get fits
            assert asked["pages"] == {"max": 8}
        else:
            assert asked["pages"] == {"min": max(1, pages - 2), "max": pages, "target": pages}
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted) == ("complete", pages or 8)
        assert await _used(user) == used + (pages or 8)

    _run(tmp_path, monkeypatch, scenario, used=used)


def test_the_cut_of_the_plan():
    from app.preflight import free_plan_pages

    assert free_plan_pages(WORDS, 3, 8) == {"max": 8}  # the budget of such a book is 6 to 8
    assert free_plan_pages(WORDS, 3, 7) == {"min": 5, "max": 7, "target": 7}
    assert free_plan_pages(5794, 2, 10) == {"min": 8, "max": 10, "target": 10}
    assert free_plan_pages(5794, 2, 22) == {"max": 22}
    # The usual case: a long book, whose own least is 27 pages. A plan outside the two numbers is refused, and that is a
    # paid turn, so there is always room below the most.
    assert free_plan_pages(17_550, 3, 10) == {"min": 8, "max": 10, "target": 10}
    assert free_plan_pages(17_550, 3, 3) == {"min": 1, "max": 3, "target": 3}
    assert free_plan_pages(17_550, 3, 2) == {"min": 1, "max": 2, "target": 2}
    assert free_plan_pages(17_550, 3, 1) == {"min": 1, "max": 1, "target": 1}
    # The goal rounds halves up.
    assert free_plan_pages(2730, 2, 10) == {"min": 4, "max": 10, "target": 10}
    assert free_plan_pages(2730, 2, 11) == {"max": 11}
    # It would give a page for every three core claims, and more pages with them. Nobody was told of those. The claims
    # do not raise the least either.
    assert free_plan_pages(WORDS, 3, 10, core_claims=18) == {"max": 8}
    assert free_plan_pages(WORDS, 3, 10, core_claims=19) == {"min": 6, "max": 8, "target": 8}
    assert free_plan_pages(WORDS, 3, 10, core_claims=60) == {"min": 6, "max": 8, "target": 8}
    assert free_plan_pages(500, 1, 10, core_claims=9) == {"max": 5}
    for core_claims in (10, 13, 30, 200):
        assert free_plan_pages(500, 1, 10, core_claims=core_claims) == {"min": 3, "max": 5, "target": 5}


def _goal_budget(words, sections, core_claims):
    """``pageBudget`` of the plan goal (apps/agent-worker/src/goals/adaptation-plan.ts), with its rounding."""
    least = max(sections * 2, -(-core_claims // 3), math.floor(words / 650 + 0.5), 3)
    most = max(least + 2, min(140, math.floor(words / 260 + 0.5)))
    return {"min": least, "max": most, "target": min(most, max(least, math.floor(words / 400 + 0.5)))}


def test_the_plan_the_promise_and_the_hold_are_one_number():
    from app import starts
    from app.preflight import free_plan_pages, high_cost, most_pages

    for words in [*range(1, 3200, 7), 390, 650, 1300, 1625, 2210, 2730, 3250, 40_000]:
        for sections in (1, 2, 3, 5, 9):
            for left in (1, 2, 4, 5, 9, 10):
                promised = most_pages(words, sections, left)
                assert 1 <= promised <= left
                assert starts.cost_of_all(words, sections, left) == high_cost(words, promised)
                for core_claims in (0, 1, 10, 25, 200):
                    told = _goal_budget(words, sections, core_claims) | free_plan_pages(words, sections, left, core_claims=core_claims)
                    assert 1 <= told["min"] <= told["target"] <= told["max"] == promised, (words, sections, left, core_claims, told)
                    assert told["min"] <= max(1, promised - 2), (words, sections, left, core_claims, told)


def test_a_book_with_many_core_claims_is_cut_too(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.core_claims = 40
        await _press(api, book_id)
        await _work()
        # by its words this book gets 8 pages at most, and that was said; with 40 core claims the goal would ask for 14
        assert worker.plan_inputs[0]["pages"] == {"min": 6, "max": 8, "target": 8}

    _run(tmp_path, monkeypatch, scenario)


# --- the pages that count ---


@pytest.mark.parametrize("fails, states, counted", [(1, ["accepted"] * 3, 3), (2, ["accepted", "failed", "accepted"], 2)])
def test_each_accepted_page_counts_once(tmp_path, monkeypatch, fails, states, counted):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PAGE, 2): fails}
        edition_id = await _press(api, book_id)
        await _work()
        assert (await _states(edition_id), await _used(user)) == (states, counted)
        if fails == 2:  # drawn later, it counts then
            await _go_on(api, edition_id)
            assert (await _states(edition_id), await _used(user)) == (["accepted"] * 3, 3)

    _run(tmp_path, monkeypatch, scenario)


def test_a_job_that_is_claimed_again_counts_no_page_again(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        held = await _open_holds()
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(500):
            if await _states(edition_id) == ["accepted", "drawing", "accepted"] and await _used(user) == 2:
                break
            await asyncio.sleep(0.01)
        await _die(task)
        assert (await _used(user), await _open_holds()) == (2, held) and held == [edition_id]
        worker.waits.clear()
        await _work()  # the same job, with the hold it had
        assert (await _edition(edition_id)).status == "complete"
        assert await _used(user) == 3
        assert sorted(worker.pages_asked()) == [1, 2, 2, 3]
        assert await _open_holds() == []

    _run(tmp_path, monkeypatch, scenario)


def test_a_page_that_two_runners_drew_counts_once(tmp_path, monkeypatch):
    """The answer to a runner that lost the job can still come after the next one drew the page: the first copy stays."""

    async def scenario(api, worker, book_id, user):
        from app.documents import EditionPage
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 2)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(500):
            if await _used(user) == 2:
                break
            await asyncio.sleep(0.01)
        theirs = {"status": "accepted", "svg": "<svg>theirs</svg>"}
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": theirs})
        await _set_used(user, 3)  # and the other runner counted it
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert (await _states(edition_id), await _used(user)) == (["accepted"] * 3, 3)
        assert (await _pages(edition_id))[1].svg == "<svg>theirs</svg>"
        assert await _spent() == pytest.approx(0.05)  # both were paid for

    _run(tmp_path, monkeypatch, scenario)


def test_a_runner_that_dies_between_a_page_and_its_count_counts_one_too_few(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs import free_run
        from app.jobs.runner import execute

        real, reached = free_run.count_page, asyncio.Event()

        async def dies_at_the_second(who):
            if await _used(user) == 1:
                reached.set()
                await asyncio.sleep(60)
            await real(who)

        monkeypatch.setattr(free_run, "count_page", dies_at_the_second)
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await asyncio.wait_for(reached.wait(), 10)
        await _die(task)
        assert (await _states(edition_id), await _used(user)) == (["accepted", "accepted", "pending"], 1)
        monkeypatch.setattr(free_run, "count_page", real)
        await _work()
        assert await _states(edition_id) == ["accepted"] * 3
        assert worker.pages_asked() == [1, 2, 3]  # page 2 is there: it is neither drawn nor counted again
        assert await _used(user) == 2

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_a_run_with_no_pages_left_stops_before_it_reads_the_book(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _set_used(user, 10)
        await _work()
        assert worker.asked == []
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (edition.status, edition.error) == ("failed", "You used your 10 free pages.")
        stop = edition.provider_stop
        assert datetime.fromisoformat(stop.pop("at"))
        assert stop == {"code": "FREE_PAGES_OUT", "stage": "understanding", "page": None, "resets_at": None}
        assert (job.status, job.message, job.error) == ("failed", "You used your 10 free pages.", "You used your 10 free pages.")
        assert (await _spent(), await _open_holds()) == (0, [])

    _run(tmp_path, monkeypatch, scenario)


def test_a_run_whose_pages_are_all_drawn_ends_complete_with_none_left(tmp_path, monkeypatch):
    """The runner died after the last page and before the end: there is nothing to pay for, so nothing stops the run."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.jobs.runner import execute

        real, reached = generate.finalize, asyncio.Event()

        async def dies(*args):
            reached.set()
            await asyncio.sleep(60)

        monkeypatch.setattr(generate, "finalize", dies)
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await asyncio.wait_for(reached.wait(), 10)
        await _die(task)
        monkeypatch.setattr(generate, "finalize", real)
        assert await _used(user) == 10
        calls = len(worker.asked)
        await _work()
        assert ((await _edition(edition_id)).status, len(worker.asked)) == ("complete", calls)

    _run(tmp_path, monkeypatch, scenario, used=7)


def test_resuming_with_two_pages_left_draws_two(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.planned = 6
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        assert await _states(edition_id) == ["pending"] * 6
        await _set_used(user, 8)
        await _go_on(api, edition_id, "approve-plan")
        assert await _states(edition_id) == ["accepted"] * 2 + ["pending"] * 4
        await _set_used(user, 8)
        await _go_on(api, edition_id)
        assert await _states(edition_id) == ["accepted"] * 4 + ["pending"] * 2
        assert sorted(worker.pages_asked()) == [1, 2, 3, 4]
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted, edition.pages_failed) == ("failed", 4, 0)
        assert (edition.provider_stop["code"], edition.provider_stop["page"]) == ("FREE_PAGES_OUT", 5)
        assert [p.attempts for p in await _pages(edition_id)] == [1, 1, 1, 1, 0, 0]
        assert await _used(user) == 10

    _run(tmp_path, monkeypatch, scenario)


def test_a_page_waits_for_the_ones_before_it(tmp_path, monkeypatch):
    """Two are left: page 3 may be drawn only when page 1 or 2 fails, and then before page 4."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.planned, worker.waits, worker.fails = 5, {(PAGE, 1), (PAGE, 2)}, {(PAGE, 1): 2}
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        await _set_used(user, 8)
        assert (await api.post(f"/editions/{edition_id}/approve-plan")).status_code == 200
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: len(worker.pages_asked()) == 2)
        await asyncio.sleep(0.3)
        assert sorted(worker.pages_asked()) == [1, 2]
        worker.waits = {(PAGE, 2)}
        await _until(lambda: 3 in worker.pages_asked())
        worker.waits = set()
        await asyncio.wait_for(task, 10)
        assert await _states(edition_id) == ["failed", "accepted", "accepted", "pending", "pending"]
        assert (await _used(user), sorted(worker.pages_asked())) == (10, [1, 1, 2, 3])

    _run(tmp_path, monkeypatch, scenario)


def test_an_error_after_a_page_was_counted_gives_its_place_to_no_other(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate

        real = generate._mark_timing

        async def fails(edition_id, key):
            if key == "first_page_at":
                raise ConnectionError("away")
            await real(edition_id, key)

        monkeypatch.setattr(generate, "_mark_timing", fails)
        worker.planned = 4
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        await _set_used(user, 9)
        await _go_on(api, edition_id, "approve-plan")
        assert await _states(edition_id) == ["accepted"] + ["pending"] * 3
        assert (await _used(user), worker.pages_asked()) == (10, [1])

    _run(tmp_path, monkeypatch, scenario)


def test_stop_ends_a_page_that_waits_for_another(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 1)}
        edition_id = await _press(api, book_id, review_plan=True)
        await _work()
        await _set_used(user, 9)
        assert (await api.post(f"/editions/{edition_id}/approve-plan")).status_code == 200
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: worker.pages_asked())
        await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 10)
        assert worker.pages_asked() == [1]
        assert ((await _edition(edition_id)).status, await _states(edition_id)) == ("cancelled", ["pending"] * 3)
        worker.waits.clear()

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2")


# --- the money of the day ---


def test_the_day_cap_stops_a_run(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.planned, worker.waits = 6, {(PAGE, 3), (PAGE, 4)}
        worker.prices = {goal: 0.1 for goal in (READING, PLAN, PAGE)}
        edition_id = await _press(api, book_id)
        await _others_spend(9.5)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: len(worker.pages_asked()) == 4)  # 9.9 are spent, and two calls are going
        worker.waits = {(PAGE, 4)}  # page 3 comes back: 10.0
        for _ in range(500):
            if await _spent() == 10.0:
                break
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.3)
        assert sorted(worker.pages_asked()) == [1, 2, 3, 4]
        worker.waits = set()
        await asyncio.wait_for(task, 10)
        assert sorted(worker.pages_asked()) == [1, 2, 3, 4]
        assert await _states(edition_id) == ["accepted"] * 4 + ["pending"] * 2
        assert (await _spent(), await _used(user)) == (10.1, 4)
        edition, job = await _edition(edition_id), await _job(edition_id)
        stop, now = edition.provider_stop, datetime.now(timezone.utc)
        midnight = datetime(now.year, now.month, now.day, tzinfo=timezone.utc) + timedelta(days=1)
        assert (stop["code"], stop["stage"], stop["page"]) == ("FREE_DAY_CAP", "drawing", 5)
        assert datetime.fromisoformat(stop["resets_at"]) == midnight and datetime.fromisoformat(stop["at"]) <= now
        assert set(stop) == {"code", "at", "stage", "page", "resets_at"}
        assert (edition.status, edition.error) == ("failed", "Free pages are used up for today.")
        assert (job.status, job.error, job.message) == ("failed", "Free pages are used up for today.", "Free pages are used up for today.")
        assert [p.attempts for p in await _pages(edition_id)] == [1, 1, 1, 1, 0, 0]

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="2")


@pytest.mark.parametrize("before, stage, asked", [(10.0, "understanding", []), (9.95, "plan", [(READING, None)])])
def test_the_day_cap_stops_the_reading_and_the_plan(tmp_path, monkeypatch, before, stage, asked):
    async def scenario(api, worker, book_id, user):
        worker.prices = {READING: 0.05}
        edition_id = await _press(api, book_id)
        await _others_spend(before)
        await _work()
        assert worker.asked == asked
        stop = (await _edition(edition_id)).provider_stop
        assert (stop["code"], stop["stage"], stop["page"]) == ("FREE_DAY_CAP", stage, None)

    _run(tmp_path, monkeypatch, scenario)


def test_every_call_is_counted(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(READING, None): 1, (PLAN, None): 1, (PAGE, 1): 1, (PAGE, 2): 2}
        worker.prices = {READING: 0.031, PLAN: 0.017, (PAGE, 1): 0.0213, (PAGE, 2): 0.0329, (PAGE, 3): 0.0208}
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert edition.totals.calls == 9 and edition.totals.failed_calls == 5
        assert edition.totals.cost_usd == pytest.approx(2 * (0.031 + 0.017 + 0.0213 + 0.0329) + 0.0208)
        assert await _spent() == edition.totals.cost_usd
        await _go_on(api, edition_id)
        edition = await _edition(edition_id)
        assert edition.totals.calls == 10 and await _spent() == edition.totals.cost_usd

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("how", ["late", "cut", "unreadable"])
@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 2)], ids=lambda call: call[0])
def test_a_call_with_no_answer_is_counted_at_its_dear_price(tmp_path, monkeypatch, call, how):
    async def scenario(api, worker, book_id, user):
        from app.preflight import high_cost

        worker.silent = {call: how}
        edition_id = await _press(api, book_id)
        await _work()
        dear = round(high_cost(0, 1) if call[0] == PAGE else high_cost(WORDS, 0), 6)
        edition = await _edition(edition_id)
        told = [e for e in (await _job(edition_id)).events if "estimate" in e.message]
        assert [e.message for e in told] == [f"No answer came to a call. It counts as ${dear:.2f} today, which is an estimate."]
        assert told[0].stage == {READING: "understanding", PLAN: "plan", PAGE: "drawing"}[call[0]]
        # an answer nobody can read ends the run as it always did; the other two are asked for again
        assert edition.status == ("failed" if how == "unreadable" else "complete"), edition.error
        assert await _spent() == pytest.approx(edition.totals.cost_usd + dear)
        assert edition.totals.cost_usd == pytest.approx(0.01 * edition.totals.calls)
        assert worker.asked.count(call) == (1 if how == "unreadable" else 2)

    _run(tmp_path, monkeypatch, scenario, AGENT_CALL_TIMEOUT_SECONDS="0.8")


def _dear(calls: int, *, reading: bool = False) -> float:
    """What this many calls without an answer count: pages, or a reading or a plan of the test book."""
    from app.preflight import high_cost

    return calls * round(high_cost(WORDS, 0) if reading else high_cost(0, 1), 6)


async def _told_of_no_answer(edition_id) -> list[str]:
    return [event.stage for event in (await _job(edition_id)).events if "No answer came to a call" in event.message]


@pytest.mark.parametrize("then", ["it goes on", "it dies again", "it was stopped"])
def test_the_pages_at_work_when_the_runner_died_are_counted(tmp_path, monkeypatch, then):
    """Their answers reached nobody and the calls were paid for: four at once, at every restart of the runner."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.planned, worker.waits = 6, {(PAGE, number) for number in (2, 3, 4, 5, 6)}
        edition_id = await _press(api, book_id)

        async def dies_with_four_at_work(calls):
            task = asyncio.create_task(execute(await claim_next()))
            await _until(lambda: len(worker.pages_asked()) == calls)
            await _die(task)

        await dies_with_four_at_work(5)
        assert await _states(edition_id) == ["accepted", *["drawing"] * 4, "pending"]
        assert await _spent() == pytest.approx(0.03)  # the reading, the plan and page 1: all that is known so far
        lost = 4
        if then == "it dies again":
            await dies_with_four_at_work(9)
            assert await _spent() == pytest.approx(0.03 + _dear(4))
            lost = 8
        elif then == "it was stopped":
            assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        worker.waits.clear()
        await _work()
        edition = await _edition(edition_id)
        assert edition.status == ("cancelled" if then == "it was stopped" else "complete")
        assert edition.totals.cost_usd == pytest.approx(0.03 if then == "it was stopped" else 0.08)
        assert await _spent() == pytest.approx(edition.totals.cost_usd + _dear(lost))
        assert await _told_of_no_answer(edition_id) == ["drawing"] * lost
        assert await _open_holds() == []

    _run(tmp_path, monkeypatch, scenario, PAGE_ATTEMPTS="3")


@pytest.mark.parametrize("then", ["it goes on", "it was stopped", "its account is gone"])
@pytest.mark.parametrize("goal, stage", [(READING, "understanding"), (PLAN, "plan")])
def test_a_reading_or_a_plan_at_work_when_the_runner_died_is_counted(tmp_path, monkeypatch, goal, stage, then):
    async def scenario(api, worker, book_id, user):
        from app.documents import User
        from app.jobs.runner import execute

        worker.waits = {(goal, None)}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: (goal, None) in worker.asked)
        await _die(task)
        before = 0.01 if goal == PLAN else 0.0
        assert await _spent() == pytest.approx(before)
        if then == "it was stopped":
            assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        elif then == "its account is gone":
            await User.get_motor_collection().delete_one({"_id": user.id})
        worker.waits.clear()
        await _work()
        edition = await _edition(edition_id)
        assert edition.status == ("complete" if then == "it goes on" else "cancelled")
        assert await _spent() == pytest.approx((0.05 if then == "it goes on" else before) + _dear(1, reading=True))
        assert await _told_of_no_answer(edition_id) == [stage]

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("at", ["before the reading", "between the reading and the plan", "between the plan and the pages"])
def test_a_runner_that_died_with_no_call_at_work_adds_nothing(tmp_path, monkeypatch, at):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.jobs.runner import execute

        real, reached = generate._set_edition, asyncio.Event()
        last = {"before the reading": "understanding", "between the reading and the plan": "planning"}.get(at, "drawing")

        async def dies(edition, **fields):
            if fields.get("status") == last:
                reached.set()
                await asyncio.sleep(60)
            await real(edition, **fields)

        monkeypatch.setattr(generate, "_set_edition", dies)
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await asyncio.wait_for(reached.wait(), 10)
        await _die(task)
        monkeypatch.setattr(generate, "_set_edition", real)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, await _told_of_no_answer(edition_id)) == ("complete", [])
        assert await _spent() == edition.totals.cost_usd == 0.05

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("call", [(READING, None), (PAGE, 1)], ids=lambda call: call[0])
def test_the_owners_run_that_was_cut_off_is_in_no_sum(tmp_path, monkeypatch, call):
    """The day's budget is for the free pages: the owner's own money is not in it, and no event speaks of it."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.waits = {call}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: call in worker.asked)
        await _die(task)
        worker.waits.clear()
        await _work()
        assert (await _edition(edition_id)).status == "complete"
        assert await _told_of_no_answer(edition_id) == [] and await _spent() == 0

    _run_in("owner", tmp_path, monkeypatch, scenario)


def test_a_run_counts_the_words_of_its_text_as_its_person_was_told(tmp_path, monkeypatch):
    """A text with few spaces has more words than one can split it into (app/sources/pdf_source.py): the promise, the
    hold, the plan and the price of a lost call go by the same number."""

    async def scenario(api, worker, book_id, user):
        from bson import ObjectId

        from app.documents import BookSource, LibraryBook, SpendDay
        from app.preflight import high_cost

        counted = 5100
        units = (await BookSource.find_one(BookSource.book_id == book_id)).units
        for unit in units:
            unit["word_count"] = counted // len(units)
        await BookSource.get_motor_collection().update_one({"book_id": book_id}, {"$set": {"units": units}})
        await LibraryBook.get_motor_collection().update_one({"_id": ObjectId(book_id)}, {"$set": {"word_count": counted}})
        worker.silent = {(READING, None): "cut"}
        edition_id = await _press(api, book_id)
        [day] = await SpendDay.find_all().to_list()
        assert day.runs[edition_id].estimate == pytest.approx(high_cost(counted, 10), abs=1e-6)
        await _work()
        assert worker.plan_inputs[0]["pages"] == {"min": 8, "max": 10, "target": 10}
        assert await _spent() == pytest.approx(0.05 + high_cost(counted, 0), abs=1e-6)

    _run(tmp_path, monkeypatch, scenario)


def test_a_stopped_call_without_its_receipt_is_counted_too(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute
        from app.preflight import high_cost

        worker.waits = {(PAGE, 1)}
        edition_id = await _press(api, book_id, section_ids=["s1"])
        worker.planned = 1
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: worker.pages_asked())
        await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 10)
        assert (await _edition(edition_id)).status == "cancelled"
        assert await _spent() == pytest.approx(0.02 + high_cost(0, 1), abs=1e-6)
        worker.waits.clear()

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2")


def test_a_call_that_never_left_costs_nothing(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.worker_client import WorkerNotSent

        real, down = generate.run_goal, []

        async def run_goal(goal, *args, **kwargs):
            if len(down) < 3:
                down.append(goal)
                raise WorkerNotSent("agent worker unreachable: ConnectError")
            return await real(goal, *args, **kwargs)

        monkeypatch.setattr(generate, "run_goal", run_goal)
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, len(down)) == ("complete", 3)
        assert await _spent() == edition.totals.cost_usd == 0.05

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("wait", ["after a lost answer", "for a place"])
def test_the_budget_is_checked_before_every_attempt(tmp_path, monkeypatch, wait):
    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.jobs.runner import execute

        monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [0.5] * 4)
        monkeypatch.setattr(generate, "BUSY_RETRY_SECONDS", 0.5)
        if wait == "for a place":
            worker.full_for = {PAGE}
        else:
            worker.silent = {(PAGE, 1): "cut"}
        worker.planned = 1
        edition_id = await _press(api, book_id, section_ids=["s1"])
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: worker.refused or worker.pages_asked())
        await _others_spend(9.99)
        worker.full_for = set()
        await asyncio.wait_for(task, 10)
        assert worker.pages_asked() == ([1] if wait == "after a lost answer" else [])
        assert (await _edition(edition_id)).provider_stop["code"] == "FREE_DAY_CAP"
        [page] = await _pages(edition_id)  # a try that may have been paid for counts, one that was not does not
        assert (page.status, page.attempts) == ("pending", 1 if wait == "after a lost answer" else 0)

    _run(tmp_path, monkeypatch, scenario)


def test_the_check_reads_the_day_each_time(tmp_path, monkeypatch):
    """Other runs spend too: what ``spend`` answered last says nothing about now."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import free_run

        real = free_run.spend

        async def spend(edition_id, usd, now):
            await real(edition_id, usd, now)
            if len(worker.pages_asked()) == 1:
                await _others_spend(9.97)  # with the three calls of this run: 10.00
            return 0.0

        monkeypatch.setattr(free_run, "spend", spend)
        edition_id = await _press(api, book_id)
        await _work()
        assert worker.pages_asked() == [1]
        assert (await _edition(edition_id)).provider_stop["code"] == "FREE_DAY_CAP"

        # and the other way round: a number it answered is not kept
        async def dear(edition_id, usd, now):
            await real(edition_id, usd, now)
            return 99.0

        monkeypatch.setattr(free_run, "spend", dear)
        from app.settings import get_settings

        monkeypatch.setattr(get_settings(), "free_daily_usd", 20.0)
        await _go_on(api, edition_id)
        assert (await _edition(edition_id)).status == "complete"

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("full", [False, True], ids=["room in the new day", "the new day is used up"])
def test_a_run_that_crosses_midnight(tmp_path, monkeypatch, full):
    async def scenario(api, worker, book_id, user):
        from app.documents import SpendDay
        from app.jobs import free_run

        now = datetime.now(timezone.utc)
        tomorrow = now + timedelta(days=1)
        next_day = tomorrow.date().isoformat()
        # the first page was asked for before midnight and answers after it
        monkeypatch.setattr(free_run, "utcnow", lambda: tomorrow if worker.pages_asked() else now)
        if full:
            await _others_spend(9.98, next_day)
        worker.prices = {READING: 0.03, PLAN: 0.02}
        edition_id = await _press(api, book_id)
        await _work()
        rows = {row["_id"]: row["runs"].get(edition_id) for row in await SpendDay.get_motor_collection().find({}).to_list(None)}
        assert rows[_today()]["spent"] == pytest.approx(0.05) and rows[_today()]["estimate"] > 0
        edition = await _edition(edition_id)
        if not full:
            assert edition.status == "complete"
            assert rows[next_day] == {"spent": pytest.approx(0.03)}  # no hold there
        else:
            assert worker.pages_asked() == [1, 2]  # 9.98, 9.99, 10.00
            assert edition.provider_stop["code"] == "FREE_DAY_CAP"
            after = datetime(tomorrow.year, tomorrow.month, tomorrow.day, tzinfo=timezone.utc) + timedelta(days=1)
            assert datetime.fromisoformat(edition.provider_stop["resets_at"]) == after
        assert await _open_holds() == []

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 1)], ids=lambda call: call[0])
@pytest.mark.parametrize("error", [None, "BAD_INPUT", "WORKER_ERROR"])
def test_a_receipt_without_a_cost(tmp_path, monkeypatch, call, error):
    async def scenario(api, worker, book_id, user):
        if error is None:
            worker.no_cost = {call}
        else:
            worker.errors = {call: {"code": error, "message": "it fell over"}}  # an answer with no trace at all
        edition_id = await _press(api, book_id)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted) == ("complete", 3), edition.error
        assert await _spent() == edition.totals.cost_usd == pytest.approx(0.04 if error is None else 0.05)

    _run(tmp_path, monkeypatch, scenario)


# --- the end of a run ---


def _watch_the_ends(monkeypatch, look=None) -> list:
    """What ``look`` sees (the open holds) at each write that takes an edition out of its "at work" status."""
    from motor.motor_asyncio import AsyncIOMotorCollection

    from app.documents import ACTIVE_EDITION_STATUSES

    real, seen = AsyncIOMotorCollection.update_one, []

    async def update_one(self, which, update, *args, **kwargs):
        status = update.get("$set", {}).get("status") if isinstance(update, dict) else None
        if self.name == "editions" and status is not None and status not in ACTIVE_EDITION_STATUSES:
            seen.append((status, await (look or _open_holds)()))
        return await real(self, which, update, *args, **kwargs)

    monkeypatch.setattr(AsyncIOMotorCollection, "update_one", update_one)
    return seen


ENDS = {
    "complete": "complete",
    "failed pages": "completed_with_failures",
    "review": "awaiting_plan_review",
    "failed": "failed",
    "out of pages": "failed",
    "day used up": "failed",
    "refused": "failed",
    "cancelled": "cancelled",
    "crashed": "failed",
}


@pytest.mark.parametrize("ending", ENDS)
def test_the_end_of_a_run_settles_it(tmp_path, monkeypatch, ending):
    async def scenario(api, worker, book_id, user):
        from app.free_pages import committed_on
        from app.jobs import generate
        from app.jobs.runner import execute

        edition_id = await _press(api, book_id, review_plan=ending == "review")
        assert await _open_holds() == [edition_id]
        if ending == "failed pages":
            worker.fails = {(PAGE, 1): 2}
        elif ending == "failed":
            worker.fails = {(PLAN, None): 2}
        elif ending == "out of pages":
            await _set_used(user, 10)
        elif ending == "day used up":
            await _others_spend(10)
        elif ending == "refused":
            worker.refuses = {(PAGE, 1): ("PROVIDER_LIMIT", 1)}
        elif ending == "cancelled":
            worker.waits = {(PAGE, 1)}
        elif ending == "crashed":

            async def broken(*args):
                raise KeyError("a bug")

            monkeypatch.setattr(generate, "finalize", broken)
        ends = _watch_the_ends(monkeypatch)
        task = asyncio.create_task(execute(await claim_next()))
        if ending == "cancelled":
            await _until(lambda: worker.pages_asked())
            await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 10)
        worker.waits.clear()
        assert ends == [(ENDS[ending], [])]  # nothing was held any more when a claim could first take it
        assert (await _edition(edition_id)).status == ENDS[ending]
        assert await committed_on(_today()) == await _spent()

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2")


@pytest.mark.parametrize("what", ["the book", "the account"])
@pytest.mark.parametrize("during", [READING, PAGE])
def test_a_deletion_during_a_run_settles_it_and_the_money_stays_counted(tmp_path, monkeypatch, what, during):
    async def scenario(api, worker, book_id, user):
        from bson import ObjectId

        from app import deletion
        from app.documents import FreePagesRecord, GenerationJob, LibraryBook, User
        from app.jobs.runner import execute

        call = (during, 2 if during == PAGE else None)
        worker.waits = {call}
        await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: call in worker.asked)
        if during == PAGE:
            for _ in range(500):
                if await _used(user) == 2:  # pages 1 and 3 are drawn
                    break
                await asyncio.sleep(0.01)
        if what == "the book":
            await deletion.delete_book(await LibraryBook.get(ObjectId(book_id)))
        else:
            await deletion.delete_account(await User.get(user.id))
        worker.waits.clear()  # the answer arrives after the deletion
        await asyncio.wait_for(task, 15)
        calls = len(worker.asked)
        assert calls == (1 if during == READING else 5)
        assert (await _spent(), await _open_holds()) == (pytest.approx(0.01 * calls), [])
        assert await GenerationJob.find(GenerationJob.kind == "generate").count() == 0
        if what == "the account" and during == PAGE:
            [record] = await FreePagesRecord.find_all().to_list()
            # the page that came late is in the kept book, so it counts; a new account of this person starts from there
            assert record.pages_used == 3

    _run(tmp_path, monkeypatch, scenario)


def test_a_run_that_lost_its_lease_settles_nothing(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob, utcnow
        from app.jobs.runner import execute

        worker.waits = {(PAGE, 1)}
        edition_id = await _press(api, book_id)
        ends = _watch_the_ends(monkeypatch)
        job = await claim_next()
        task = asyncio.create_task(execute(job))
        await _until(lambda: worker.pages_asked())
        taken = {"lease_owner": "other:1", "lease_expires_at": utcnow() - timedelta(seconds=1)}
        await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": taken})
        await asyncio.wait_for(task, 10)
        assert (ends, await _open_holds()) == ([], [edition_id])
        assert (await _edition(edition_id)).status == "drawing"
        worker.waits.clear()
        await _work()
        assert ends == [("complete", [])]
        assert await _used(user) == 3

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="1")


@pytest.mark.parametrize("ending", ["complete", "review", "failed", "refused", "cancelled"])
def test_a_run_that_another_runner_has_writes_no_end(tmp_path, monkeypatch, ending):
    """Its heartbeat has not noticed yet. The hold is the other runner's now, so the status stays "at work" too: with
    another one somebody could go on with the manga, and the other runner would close that new hold."""

    async def scenario(api, worker, book_id, user):
        from app.documents import ACTIVE_EDITION_STATUSES, GenerationJob
        from app.jobs.generate import mark_cancelled
        from app.jobs.runner import execute

        last = (PLAN, None) if ending == "review" else (PAGE, 3)
        worker.waits = {last}
        if ending == "failed":
            worker.silent = {last: "unreadable"}
        elif ending == "refused":
            worker.refuses = {last: ("PROVIDER_LIMIT", 1)}
        edition_id = await _press(api, book_id, review_plan=ending == "review")
        ends = _watch_the_ends(monkeypatch)
        job = await claim_next()
        task = asyncio.create_task(execute(job))
        await _until(lambda: last in worker.asked)
        await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": {"lease_owner": "other:1"}})
        if ending == "cancelled":
            await mark_cancelled(job)
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert (ends, await _open_holds()) == ([], [edition_id])
        assert (await _edition(edition_id)).status in ACTIVE_EDITION_STATUSES
        assert (await _job(edition_id)).status == "running"

    _run(tmp_path, monkeypatch, scenario)


def test_a_member_whose_account_is_gone_pays_for_no_call(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import User

        edition_id = await _press(api, book_id)
        await User.get_motor_collection().delete_one({"_id": user.id})
        await _work()
        assert (worker.asked, (await _edition(edition_id)).status, await _open_holds()) == ([], "cancelled", [])

    _run(tmp_path, monkeypatch, scenario)


# --- a page that is drawn again ---


async def _redraw(api, edition_id, page) -> None:
    answer = await api.post(f"/editions/{edition_id}/pages/{page}/redraw")
    assert answer.status_code == 200, answer.text


@pytest.mark.parametrize("lane", ["owner", "free"])
def test_a_redraw_gets_a_new_picture(tmp_path, monkeypatch, lane):
    """The worker keeps its finished runs for half an hour: the first picture may not come back as the new one."""

    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _work()
        pictures = {(await _pages(edition_id))[1].svg}
        for again in (1, 2):
            paid = len(worker.paid)
            await _redraw(api, edition_id, 2)
            await _work()
            page = (await _pages(edition_id))[1]
            pictures.add(page.svg)
            assert (len(pictures), len(worker.paid)) == (again + 1, paid + 1)
            assert (page.status, len(page.receipts), len({r["run_id"] for r in page.receipts})) == ("accepted", again + 1, again + 1)
        assert await _used(user) == (5 if lane == "free" else 0)

    _run_in(lane, tmp_path, monkeypatch, scenario)


def test_a_plan_for_more_pages_than_are_left_is_not_taken(tmp_path, monkeypatch):
    """The runner died while the worker made the plan. By the time the plan is asked for again, fewer pages are left."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.planned, worker.waits = 8, {(PLAN, None)}
        edition_id = await _press(api, book_id)
        await _set_used(user, 6)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: worker.plan_inputs)
        await _die(task)
        worker.waits.clear()
        await _until(lambda: any("-plan-" in run_id for run_id in worker.kept))
        await _set_used(user, 8)
        await _work()
        assert [asked["pages"]["max"] for asked in worker.plan_inputs] == [4, 2]
        assert ((await _edition(edition_id)).status, await _states(edition_id)) == ("complete", ["accepted"] * 2)

    _run(tmp_path, monkeypatch, scenario)


def test_a_plan_that_got_lost_is_taken_when_it_still_fits(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.silent = {(PLAN, None): "late"}
        await _press(api, book_id)
        await _work()
        assert (worker.asked.count((PLAN, None)), len([r for r in worker.paid if "-plan-" in r])) == (2, 1)

    _run(tmp_path, monkeypatch, scenario, used=6, AGENT_CALL_TIMEOUT_SECONDS="0.8")


REDRAWN_NOT = ["refused", "day used up", "failed twice", "stopped", "stopped while it waited", "a bug", "stopped after a restart"]


@pytest.mark.parametrize("missing", [False, True], ids=["nothing else is missing", "page 4 is missing"])
@pytest.mark.parametrize("how", REDRAWN_NOT)
def test_a_page_that_was_not_drawn_again_comes_back_as_it_was(tmp_path, monkeypatch, how, missing):
    """It was drawn and counted. Shown again, it is not counted again, and the manga is as complete as it was."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.jobs.runner import execute

        worker.planned = 4
        if missing:
            worker.fails = {(PAGE, 4): 2}
        edition_id = await _press(api, book_id)
        await _work()
        before = (await _pages(edition_id))[1]
        used, spent = await _used(user), await _spent()
        if missing:
            worker.waits = {(PAGE, 4)}  # and page 4 gets no answer in this run either
        await _redraw(api, edition_id, 2)

        async def shown():
            return [page.status for page in await _pages(edition_id) if page.svg]

        ends = _watch_the_ends(monkeypatch, shown)
        if how == "refused":
            worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        elif how == "day used up":
            await _others_spend(10)
        elif how == "failed twice":
            worker.fails = {(PAGE, 2): 2, (PAGE, 4): 2}
            worker.waits.clear()
        elif how == "a bug":
            worker.fails = {(PAGE, 4): 2}
            worker.waits.clear()
            real = generate.receipt_from

            def broken(goal, run_id, outcome):
                if "-page2-" in run_id:
                    raise KeyError("a bug")
                return real(goal, run_id, outcome)

            monkeypatch.setattr(generate, "receipt_from", broken)
        elif how in ("stopped", "stopped after a restart"):
            worker.waits |= {(PAGE, 2)}
        if how == "stopped while it waited":
            await api.post(f"/editions/{edition_id}/cancel")
            assert await claim_next() is None
        else:
            asked = len(worker.asked)
            task = asyncio.create_task(execute(await claim_next()))
            if how in ("stopped", "stopped after a restart"):
                await _until(lambda: len(worker.asked) > asked)
                if how == "stopped after a restart":
                    await _die(task)
                await api.post(f"/editions/{edition_id}/cancel")
            if how == "refused":
                await _until(lambda: not worker.refuses[(PAGE, 2)][1])
                worker.waits.clear()
                worker.fails = {(PAGE, 4): 1}
            await (_work() if how == "stopped after a restart" else asyncio.wait_for(task, 15))
        worker.waits.clear()

        after, edition = (await _pages(edition_id))[1], await _edition(edition_id)
        assert (after.status, after.svg, after.error) == ("accepted", before.svg, None)
        assert (await _used(user), await _open_holds()) == (used, []) and await _spent() >= spent
        assert (edition.pages_accepted, await _states(edition_id)) == (3 if missing else 4, ["accepted"] * 3 + [(await _states(edition_id))[3]])
        assert ends and all(seen == ["accepted"] * (3 if missing else 4) for _, seen in ends)
        if not missing:
            assert (edition.status, edition.pages_failed, edition.error, edition.provider_stop) == ("complete", 0, None, None)
            assert edition.coverage["core_not_conveyed"] == []
        else:
            ended = {"failed twice": "completed_with_failures", "stopped": "cancelled", "stopped while it waited": "cancelled", "stopped after a restart": "cancelled"}
            assert edition.status == ended.get(how, "failed")
            assert edition.pages_failed == (await _states(edition_id)).count("failed")
        assert await claim_next() is None

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2", PAGE_ATTEMPTS="2")


@pytest.mark.parametrize("how", ["stopped", "a bug"])
def test_the_numbers_count_the_page_that_came_back(tmp_path, monkeypatch, how):
    """Pages 3 and 4 are missing and page 2 is to be drawn again. Page 4 gets drawn, then the run ends."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate
        from app.jobs.runner import execute

        worker.planned = 4
        worker.fails = {(PAGE, 3): 2, (PAGE, 4): 2}
        edition_id = await _press(api, book_id)
        await _work()
        assert (await _states(edition_id), await _used(user)) == (["accepted", "accepted", "failed", "failed"], 2)
        worker.fails = {(PAGE, 3): 2}
        worker.waits = {(PAGE, 2), (PAGE, 3)}
        await _redraw(api, edition_id, 2)
        real = generate.receipt_from

        def broken(goal, run_id, outcome):
            if how == "a bug" and "-page2-" in run_id:
                raise KeyError("a bug")
            return real(goal, run_id, outcome)

        monkeypatch.setattr(generate, "receipt_from", broken)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(1000):
            if (await _states(edition_id))[3] == "accepted" and (await _edition(edition_id)).pages_accepted == 2:
                break
            await asyncio.sleep(0.01)
        if how == "stopped":
            await api.post(f"/editions/{edition_id}/cancel")
        else:
            worker.waits.clear()
        await asyncio.wait_for(task, 15)
        worker.waits.clear()
        edition, states = await _edition(edition_id), await _states(edition_id)
        assert (edition.status, edition.pages_accepted) == ("cancelled" if how == "stopped" else "failed", 3)
        assert (states[:2], states[3], edition.pages_failed) == (["accepted"] * 2, "accepted", states.count("failed"))
        assert await _used(user) == 3

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2", PAGE_ATTEMPTS="2")


def test_the_last_page_left_goes_to_another_page_than_the_redrawn_one(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PAGE, 1): 2}
        edition_id = await _press(api, book_id)
        await _work()
        old = (await _pages(edition_id))[2].svg
        await _set_used(user, 9)
        await _redraw(api, edition_id, 3)
        await _work()
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (await _states(edition_id), (await _pages(edition_id))[2].svg) == (["accepted"] * 3, old)
        assert (edition.status, edition.pages_accepted, edition.pages_failed, await _used(user)) == ("complete", 3, 0, 10)
        assert (job.status, job.error) == ("failed", "You used your 10 free pages.")  # why there is no new picture

    _run(tmp_path, monkeypatch, scenario)


def test_an_ended_edition_that_lacks_a_drawn_page_gets_it_back(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, EditionPage

        edition_id = await _press(api, book_id)
        await _die_before_the_job_ends(monkeypatch)
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": {"status": "pending"}})
        await Edition.get_motor_collection().update_one({}, {"$set": {"status": "cancelled", "pages_accepted": 2}})
        calls = len(worker.asked)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted, await _states(edition_id)) == ("complete", 3, ["accepted"] * 3)
        assert (len(worker.asked), await _used(user), (await _job(edition_id)).status) == (calls, 3, "succeeded")

    _run(tmp_path, monkeypatch, scenario)


def test_a_kept_book_does_not_lose_the_page_that_was_to_be_drawn_again(tmp_path, monkeypatch):
    """The account went when a runner had just taken the redraw. The manga stays for those who read it."""

    async def scenario(api, worker, book_id, user):
        from bson import ObjectId

        from app.documents import KeptBook, LibraryBook
        from app.jobs.runner import execute

        edition_id = await _press(api, book_id)
        await _work()
        await _redraw(api, edition_id, 2)
        job, paid = await claim_next(), len(worker.paid)
        await KeptBook.get_motor_collection().insert_one({"_id": ObjectId(book_id)})
        await LibraryBook.get_motor_collection().delete_one({"_id": ObjectId(book_id)})
        await execute(job)
        assert (await _states(edition_id), (await _edition(edition_id)).status) == (["accepted"] * 3, "complete")
        assert (len(worker.paid), await _open_holds()) == (paid, [])

    _run(tmp_path, monkeypatch, scenario)


def test_the_owners_redraw_that_fails_stays_as_it_was(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await _work()
        worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        await _redraw(api, edition_id, 2)
        await _work()
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted, await _states(edition_id)) == ("failed", 2, ["accepted", "pending", "accepted"])

    _run_in("owner", tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("answer", ["failed", "refused", "stopped", "the last try failed"])
def test_a_page_that_another_runner_drew_is_not_written_over(tmp_path, monkeypatch, answer):
    async def scenario(api, worker, book_id, user):
        from app.documents import EditionPage
        from app.jobs.runner import execute

        worker.waits, call = {(PAGE, 2)}, (PAGE, 2)
        if answer == "refused":
            worker.refuses = {call: ("PROVIDER_UNAVAILABLE", 2)}
        elif answer == "stopped":
            worker.stop_cost = 0.01
        else:
            worker.fails = {call: 2}
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        for _ in range(500):
            if await _used(user) == 2:
                break
            await asyncio.sleep(0.01)
        theirs = {"status": "accepted", "svg": "<svg>theirs</svg>", "error": None, "spec": {"claims": ["k2"]}}
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": theirs})
        await _set_used(user, 3)
        if answer == "stopped":
            await api.post(f"/editions/{edition_id}/cancel")
        else:
            worker.waits.clear()
        await asyncio.wait_for(task, 10)
        worker.waits.clear()
        page = (await _pages(edition_id))[1]
        assert (page.status, page.svg, page.error, await _used(user)) == ("accepted", "<svg>theirs</svg>", None, 3)
        assert worker.pages_asked().count(2) == 1  # and it is not asked for again
        assert (await _edition(edition_id)).status == "complete"

    _run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2", PAGE_ATTEMPTS="1" if answer == "the last try failed" else "2")


@pytest.mark.parametrize("status", ["drawing", "failed"])
def test_a_page_that_comes_just_before_a_write_is_not_written_over(tmp_path, monkeypatch, status):
    """The runner that has the job now stores the page between the last look of the old one and its write: that of a new
    try, or that of the end of the last one."""

    async def scenario(api, worker, book_id, user):
        from app.documents import EditionPage
        from app.jobs import generate

        pages = EditionPage.get_motor_collection()
        this = {"page_number": 2}
        theirs = {"status": "accepted", "svg": "<svg>theirs</svg>", "error": None, "spec": {"claims": ["k2"]}}
        came = []

        def meets(name):
            real = getattr(generate, name)

            async def write(page, *args, **kwargs):
                if (page.page_number, page.status) == (2, status) and not came:
                    came.append(await pages.update_one({**this, "edition_id": page.edition_id}, {"$set": theirs}))
                return await real(page, *args, **kwargs)

            monkeypatch.setattr(generate, name, write)

        meets("_store_page_once")
        meets("_save_page")
        worker.fails = {(PAGE, 2): 1} if status == "failed" else {}
        edition_id = await _press(api, book_id)
        await _work()
        assert len(came) == 1
        page = (await _pages(edition_id))[1]
        assert (page.status, page.svg, page.error) == ("accepted", "<svg>theirs</svg>", None)
        assert worker.pages_asked().count(2) == (1 if status == "failed" else 0)
        assert await _used(user) == 2  # theirs is counted by the runner that stored it
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted, edition.pages_failed) == ("complete", 3, 0)

    _run(tmp_path, monkeypatch, scenario, PAGE_ATTEMPTS="1")


def test_storing_a_free_page(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import EditionPage
        from app.jobs.generate import _store_page_once
        from app.jobs.runner import BookGone

        page = EditionPage(edition_id="1" * 24, page_number=1, section_id="s1", status="drawing")
        await page.insert()
        page.status = "accepted"
        assert await _store_page_once(page) is True
        assert await _store_page_once(page) is False  # it is there already
        await EditionPage.get_motor_collection().delete_one({"_id": page.id})
        with pytest.raises(BookGone):  # deleted with its book: it is not made again
            await _store_page_once(page)
        assert await EditionPage.find_all().count() == 0

    _run(tmp_path, monkeypatch, scenario)


# --- nothing is sent after Stop (every lane) ---

GONE = {
    "stopped": {"$set": {"cancel_requested": True}},
    "taken by another runner": {"$set": {"lease_owner": "other:1"}},
    "deleted": None,
}


@pytest.mark.parametrize("lane", ["owner", "free"])
@pytest.mark.parametrize("what", GONE)
@pytest.mark.parametrize("during", ["the reading", "the plan", "a page", "the wait after a lost answer"])
def test_nothing_is_sent_once_the_run_was_stopped(tmp_path, monkeypatch, during, what, lane):
    """The heartbeat looks every 30 seconds: each call looks for itself."""

    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob
        from app.jobs import generate
        from app.jobs.runner import execute

        call = {"the reading": (READING, None), "the plan": (PLAN, None)}.get(during, (PAGE, 1))
        if during == "the wait after a lost answer":
            monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [0.5] * 4)
            worker.silent = {call: "cut"}
        else:
            worker.waits = {call}
        edition_id = await _press(api, book_id)
        job = await claim_next()
        task = asyncio.create_task(execute(job))
        await _until(lambda: call in worker.asked)
        jobs = GenerationJob.get_motor_collection()
        await (jobs.delete_one({"_id": job.id}) if GONE[what] is None else jobs.update_one({"_id": job.id}, GONE[what]))
        asked = len(worker.asked)
        worker.waits.clear()
        await asyncio.wait_for(task, 10)
        assert len(worker.asked) == asked
        if what == "taken by another runner":
            assert (await _edition(edition_id)).status in ("understanding", "planning", "drawing")
        else:
            assert (await _edition(edition_id)).status == "cancelled"

    _run_in(lane, tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("lane", ["owner", "free"])
@pytest.mark.parametrize("what", ["the look for Stop", "the budget"])
def test_a_database_that_is_away_for_a_moment_does_not_end_the_run(tmp_path, monkeypatch, what, lane):
    async def scenario(api, worker, book_id, user):
        from pymongo.errors import AutoReconnect

        from app.jobs import free_run, generate

        where, name = (generate, "taken_by_another") if what == "the look for Stop" else (free_run, "spent_on")
        real, failed = getattr(where, name), []

        async def away(*args):
            if len(failed) < 4:
                failed.append(len(worker.asked))
                raise AutoReconnect("mongo.internal:27017 is away")
            return await real(*args)

        monkeypatch.setattr(where, name, away)
        edition_id = await _press(api, book_id)
        await _work()
        assert (await _edition(edition_id)).status == "complete"
        if what == "the look for Stop" or lane == "free":
            assert failed == [0] * 4  # nothing was sent while nobody knew whether it may be

    _run_in(lane, tmp_path, monkeypatch, scenario)


def test_a_fault_of_ours_in_the_look_ends_the_run(tmp_path, monkeypatch):
    """It is no database that comes back: waiting for it would never end."""

    async def scenario(api, worker, book_id, user):
        from app.jobs import generate

        async def broken(_job_id):
            raise TypeError("a bug")

        edition_id = await _press(api, book_id)
        monkeypatch.setattr(generate, "taken_by_another", broken)
        await _work()
        assert (worker.asked, (await _edition(edition_id)).status) == ([], "failed")

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 1)], ids=lambda call: call[0])
def test_a_stopped_call_with_its_receipt_is_counted(tmp_path, monkeypatch, call):
    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        worker.waits, worker.stop_cost = {call}, 0.07
        edition_id = await _press(api, book_id)
        task = asyncio.create_task(execute(await claim_next()))
        await _until(lambda: call in worker.asked)
        before = {READING: 0, PLAN: 1, PAGE: 2}[call[0]]
        await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 10)
        assert (await _edition(edition_id)).status == "cancelled"
        assert await _spent() == pytest.approx(0.01 * before + 0.07)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1", JOB_LEASE_SECONDS="2")


@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 1)], ids=lambda call: call[0])
def test_a_refused_call_that_cost_something_is_counted(tmp_path, monkeypatch, call):
    async def scenario(api, worker, book_id, user):
        worker.refuses, worker.refusal_cost = {call: ("PROVIDER_LIMIT", 1)}, 0.07
        edition_id = await _press(api, book_id)
        await _work()
        before = {READING: 0, PLAN: 1, PAGE: 2}[call[0]]
        assert await _spent() == pytest.approx(0.01 * before + 0.07) == (await _edition(edition_id)).totals.cost_usd

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


# --- a job that is claimed again after its edition ended (every lane) ---


def _run_in(lane, tmp_path, monkeypatch, scenario, **env):
    """``scenario(api, worker, book_id, user)`` with a member's book, or with the owner's."""
    if lane == "free":
        return _run(tmp_path, monkeypatch, scenario, **env)

    async def owners(_api, worker, _book_id, _user):
        from app.documents import LibraryBook, User
        from app.main import app

        owner = await User.find_one(User.email == "owner@example.test")
        book = await LibraryBook.find_one(LibraryBook.owner_id == str(owner.id))
        async with api_client(app, token=await sign_in(owner)) as api:
            await scenario(api, worker, str(book.id), owner)

    return _run(tmp_path, monkeypatch, owners, **env)


async def _raw(edition_id) -> tuple:
    """Everything stored about an edition and its pages."""
    from bson import ObjectId

    from app.documents import Edition, EditionPage

    pages = await EditionPage.get_motor_collection().find({"edition_id": edition_id}).sort("page_number", 1).to_list(None)
    return await Edition.get_motor_collection().find_one({"_id": ObjectId(edition_id)}), pages


async def _die_before_the_job_ends(monkeypatch, during=None) -> None:
    """The runner takes the next job, ends its edition and dies before it ends the job."""
    from app.jobs import runner

    real, reached = runner.finish, asyncio.Event()

    async def dies(*args, **kwargs):
        reached.set()
        await asyncio.sleep(60)

    monkeypatch.setattr(runner, "finish", dies)
    task = asyncio.create_task(runner.execute(await claim_next()))
    if during is not None:
        await during()
    await asyncio.wait_for(reached.wait(), 15)
    await _die(task)
    monkeypatch.setattr(runner, "finish", real)


ENDED = {  # how it ended: the status of the edition, and the one its job gets
    "complete": ("complete", "succeeded"),
    "complete, and Stop came late": ("complete", "succeeded"),
    "failed pages": ("completed_with_failures", "completed_with_failures"),
    "review": ("awaiting_plan_review", "succeeded"),
    "failed": ("failed", "failed"),
    "refused": ("failed", "failed"),
    "cancelled": ("cancelled", "cancelled"),
}


@pytest.mark.parametrize("lane", ["owner", "free"])
@pytest.mark.parametrize("ending", ENDED)
def test_a_job_whose_edition_has_ended_just_finishes(tmp_path, monkeypatch, ending, lane):
    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob, SpendDay

        edition_id = await _press(api, book_id, review_plan=ending == "review")
        during = None
        if ending == "failed pages":
            worker.fails = {(PAGE, 1): 2}
        elif ending == "failed":
            worker.fails = {(PLAN, None): 2}
        elif ending == "refused":
            worker.refuses = {(PAGE, 1): ("PROVIDER_LIMIT", 1)}
        elif ending == "cancelled":
            worker.waits = {(PAGE, 1)}

            async def during():
                await _until(lambda: (PAGE, 1) in worker.asked)
                await api.post(f"/editions/{edition_id}/cancel")

        await _die_before_the_job_ends(monkeypatch, during)
        worker.waits.clear()
        before, calls, used = await _raw(edition_id), len(worker.asked), await _used(user)
        assert (before[0]["status"], (await _job(edition_id)).status) == (ENDED[ending][0], "running")
        if ending == "complete, and Stop came late":
            await GenerationJob.get_motor_collection().update_one({"edition_id": edition_id}, {"$set": {"cancel_requested": True}})
        if lane == "free":  # a hold that somehow stayed open
            await SpendDay.get_motor_collection().update_one({"_id": _today()}, {"$set": {f"runs.{edition_id}.open": True}})
        await _work()
        assert await _raw(edition_id) == before
        assert (len(worker.asked), await _used(user), await _open_holds()) == (calls, used, [])
        job = await _job(edition_id)
        assert (job.status, job.lease_owner) == (ENDED[ending][1], None) and job.finished_at is not None
        assert job.error == before[0]["error"]
        assert await claim_next() is None

    _run_in(lane, tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="2")


@pytest.mark.parametrize("at_work", [False, True], ids=["the new run waits", "the new run is at work"])
def test_a_job_claimed_again_while_a_new_run_of_the_book_goes_on(tmp_path, monkeypatch, at_work):
    """A book has one open edition: the old one may not be opened again beside it."""

    async def scenario(api, worker, book_id, user):
        from app.jobs.runner import execute

        old = await _press(api, book_id)
        await _die_before_the_job_ends(monkeypatch)
        before, old_job = await _raw(old), await claim_next()
        new = await _press(api, book_id)
        assert new != old
        worker.asked.clear()
        pages = {(PAGE, 1), (PAGE, 2), (PAGE, 3)}
        worker.waits = set(pages) if at_work else set()
        task = asyncio.create_task(execute(await claim_next())) if at_work else None
        if at_work:  # until the new run stands still: every call it can make is asked for, and held
            await _until(lambda: pages <= set(worker.asked))
        calls = len(worker.asked)
        await asyncio.wait_for(execute(old_job), 10)
        assert (await _raw(old), (await _job(old)).status, len(worker.asked)) == (before, "succeeded", calls)
        assert (await _edition(new)).status == ("drawing" if at_work else "queued")
        worker.waits.clear()
        await (asyncio.wait_for(task, 10) if at_work else _work())
        assert (await _edition(new)).status == "complete"

    _run_in("owner", tmp_path, monkeypatch, scenario)


def test_an_edition_that_names_another_job_is_left_to_it(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.fails = {(PLAN, None): 2}
        edition_id = await _press(api, book_id)
        await _die_before_the_job_ends(monkeypatch)
        old_job = await claim_next()
        answer = await api.post(f"/editions/{edition_id}/resume")
        assert answer.status_code == 200, answer.text
        before, calls = await _raw(edition_id), len(worker.asked)
        assert (before[0]["status"], before[0]["job_id"] != str(old_job.id)) == ("queued", True)
        from app.jobs.runner import execute

        await asyncio.wait_for(execute(old_job), 10)
        assert (await _raw(edition_id), len(worker.asked)) == (before, calls)
        await _work()  # the resume, which starts as usual
        assert (await _edition(edition_id)).status == "complete"
        assert await claim_next() is None

    _run_in("owner", tmp_path, monkeypatch, scenario)


def test_the_hold_of_the_later_job_stays_open(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        from app.documents import Edition

        edition_id = await _press(api, book_id)
        await Edition.get_motor_collection().update_one({}, {"$set": {"job_id": "f" * 24}})
        await _work()
        assert (worker.asked, (await _edition(edition_id)).status, await _open_holds()) == ([], "queued", [edition_id])

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", ["owner", "free"])
def test_an_edition_that_waits_for_this_job_starts_as_usual(tmp_path, monkeypatch, lane):
    """Also when a runner took the job before and died before it wrote anything."""

    async def scenario(api, worker, book_id, user):
        edition_id = await _press(api, book_id)
        await claim_next()
        await _die(asyncio.create_task(asyncio.sleep(0)))
        assert (await _edition(edition_id)).status == "queued"
        await _work()
        assert ((await _edition(edition_id)).status, (await _job(edition_id)).status) == ("complete", "succeeded")

    _run_in(lane, tmp_path, monkeypatch, scenario)


def test_a_job_without_an_edition_ends_as_failed(tmp_path, monkeypatch):
    """Not claimed again and again: its fault is recorded, as before."""

    async def scenario(api, worker, book_id, user):
        from app.documents import GenerationJob

        job = await GenerationJob(kind="generate", book_id=book_id, lane="owner").insert()
        await _work()
        assert (await GenerationJob.get(job.id)).status in ("failed", "cancelled") and worker.asked == []
        assert await claim_next() is None

    _run_in("owner", tmp_path, monkeypatch, scenario)


# --- what a member is told, and the owner's runs ---

REFUSED = {
    "the limit at a page": ({(PAGE, 2): ("PROVIDER_LIMIT", 1)}, "drawing"),
    "the limit at the reading": ({(READING, None): ("PROVIDER_LIMIT", 1)}, "understanding"),
    "the limit at the plan": ({(PLAN, None): ("PROVIDER_LIMIT", 1)}, "plan"),
    "the key at a page": ({(PAGE, 1): ("PROVIDER_AUTH", 1)}, "drawing"),
    "away twice": ({(PAGE, 1): ("PROVIDER_UNAVAILABLE", 2)}, "drawing"),
    "away twice at the plan": ({(PLAN, None): ("PROVIDER_UNAVAILABLE", 2)}, "plan"),
}
PROVIDER_WORDS = ("minimax", "plan", "credits", "key", "token", "overloaded", "rate_limit", "authentication", "2056")


@pytest.mark.parametrize("how", REFUSED)
def test_our_account_is_never_named_to_a_member(tmp_path, monkeypatch, how):
    refuses, stage = REFUSED[how]

    async def scenario(api, worker, book_id, user):
        worker.refuses = dict(refuses)
        edition_id = await _press(api, book_id)
        await _work()
        edition, job = await _edition(edition_id), await _job(edition_id)
        told = NOT_NOW if "accepted" in await _states(edition_id) else NOT_NOW_NO_PAGES
        assert (edition.status, edition.error, job.status, job.error) == ("failed", told, "failed", told)
        [(code, _)] = refuses.values()
        assert (edition.provider_stop["code"], edition.provider_stop["stage"]) == (code, stage)
        said = [job.message, job.error, edition.error, *(e.message for e in job.events)]
        said += [str(page.error) for page in await _pages(edition_id) if page.error]
        for text in said:
            assert not [word for word in PROVIDER_WORDS if word in text.lower()], text
        # the provider's own words are kept for the site owner, in one place beside the receipts
        if code == "PROVIDER_LIMIT":
            assert edition.provider_stop["message"] == LIMIT_TEXT

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("drawn", [False, True])
def test_the_pages_that_stay_are_named_only_when_there_are_any(tmp_path, monkeypatch, drawn):
    """Page 1 is still being drawn when page 2 is refused: what is said at the end is about the end."""

    async def scenario(api, worker, book_id, user):
        worker.waits, worker.refuses = {(PAGE, 1)}, {(PAGE, 2): ("PROVIDER_AUTH", 1)}
        if not drawn:
            worker.refuses[(PAGE, 1)] = ("PROVIDER_AUTH", 1)
        edition_id = await _press(api, book_id)
        work = asyncio.create_task(_work())

        for _ in range(500):
            if any("could not draw" in event.message for event in (await _job(edition_id)).events):
                break
            await asyncio.sleep(0.01)
        worker.waits.clear()
        await asyncio.wait_for(work, 10)
        edition, job = await _edition(edition_id), await _job(edition_id)
        told = NOT_NOW if drawn else NOT_NOW_NO_PAGES
        assert await _states(edition_id) == ["accepted" if drawn else "pending", "pending", "pending"]
        assert (edition.error, job.error, job.message, edition.provider_stop["page"]) == (told, told, told, 2)
        assert [e.message for e in job.events if "could not draw" in e.message][0] == f"Page 2: {NOT_NOW_NO_PAGES}"

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="2")


@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 1)], ids=lambda call: call[0])
@pytest.mark.parametrize("code", ["PROVIDER_UNAVAILABLE", "ERROR", "RUNTIME_ERROR", "WORKER_ERROR"])
def test_a_failed_attempt_does_not_name_it_either(tmp_path, monkeypatch, call, code):
    """The worker's text is about the model's work, or it may be the provider's: only the first is repeated."""

    async def scenario(api, worker, book_id, user):
        worker.errors = {call: {"code": code, "message": f"MiniMax: {LIMIT_TEXT}, invalid api key"}}
        worker.fails = {call: 1}
        edition_id = await _press(api, book_id)
        await _work()
        job, edition = await _job(edition_id), await _edition(edition_id)
        said = [job.message, job.error or "", edition.error or "", *(e.message for e in job.events)]
        said += [str(page.error) for page in await _pages(edition_id) if page.error]
        assert not [text for text in said if any(word in text.lower() for word in ("minimax", "credits", "key", "token plan"))]
        if call[0] == PAGE:
            assert "Page 1 attempt 1 failed: Something went wrong on our side." in said
            assert "Page 1 attempt 2 failed: fake failure" in said

    _run(tmp_path, monkeypatch, scenario)


INSIDE = ("minimax", "token", "mongo", "e11000", "error", "http", "worker", "database", "27017", "attempt")


@pytest.mark.parametrize("lane", ["owner", "free"])
@pytest.mark.parametrize("how", ["no token", "the worker's own text", "the database", "a duplicate key", "the plan failed", "unreadable"])
def test_a_member_never_reads_what_went_wrong_inside(tmp_path, monkeypatch, caplog, how, lane):
    detail = {
        "no token": "AGENT_WORKER_TOKEN is not configured",
        "the worker's own text": "HTTP 500",
        "the database": "ServerSelectionTimeoutError: mongo.internal:27017",
        "a duplicate key": "DuplicateKeyError: E11000",
        "the plan failed": "plan failed after 2 attempts",
        "unreadable": "JSONDecodeError",
    }[how]
    jobs = []

    async def scenario(api, worker, book_id, user):
        from pymongo.errors import DuplicateKeyError, ServerSelectionTimeoutError

        from app.jobs import generate
        from app.settings import get_settings

        edition_id = await _press(api, book_id)
        raised = {"the database": ServerSelectionTimeoutError("mongo.internal:27017"), "a duplicate key": DuplicateKeyError("E11000 key")}.get(how)
        if raised is not None:

            async def broken(*args, **kwargs):
                raise raised

            monkeypatch.setattr(generate, "store_understanding", broken)
        elif how == "no token":
            monkeypatch.setattr(get_settings(), "agent_worker_token", "")
        elif how == "the worker's own text":
            monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [])
            worker.http = {(READING, None): (500, {"error": "Internal Server Error", "message": "MiniMax said: your token plan"})}
        elif how == "the plan failed":
            worker.fails = {(PLAN, None): 2}
        else:
            worker.silent = {(READING, None): "unreadable"}
        await _work()
        edition, job = await _edition(edition_id), await _job(edition_id)
        jobs.append(str(job.id))
        assert (edition.status, job.status) == ("failed", "failed")
        if lane == "owner":  # as it always was
            assert edition.error == job.error and detail in job.error
            return
        assert (edition.error, job.error) == (OUR_FAULT_NO_PAGES, OUR_FAULT_NO_PAGES)
        for text in [job.message, *(e.message for e in job.events)]:
            assert not [word for word in INSIDE if word in text.lower().replace("(attempt", "").replace(": attempt", "")], text

    with caplog.at_level("INFO"):
        _run_in(lane, tmp_path, monkeypatch, scenario)
    said = [r.getMessage() + (r.exc_text or "") for r in caplog.records if r.name == "panelsummary.runner" and "failed" in r.getMessage()]
    assert [text for text in said if jobs[0] in text and detail in text]
    if lane == "free":
        assert not [text for text in said if "theirs" in text or "Chapter" in text]


@pytest.mark.parametrize("call", [(READING, None), (PLAN, None), (PAGE, 1)], ids=lambda call: call[0])
def test_a_timeout_is_told_in_our_words(tmp_path, monkeypatch, call):
    """Its text can be the last error of the provider."""

    async def scenario(api, worker, book_id, user):
        worker.errors = {call: {"code": "TIMEOUT", "message": f"529 {LIMIT_TEXT}"}}
        edition_id = await _press(api, book_id)
        await _work()
        said = [e.message for e in (await _job(edition_id)).events]
        assert [text for text in said if text.endswith("failed: The model took too long to answer.")]
        assert not [text for text in said if "529" in text or "Token" in text]

    _run(tmp_path, monkeypatch, scenario)


def test_the_owners_run_is_not_checked_counted_or_cut(tmp_path, monkeypatch):
    async def scenario(_api, worker, _book_id, _user):
        from app.documents import FreePagesRecord, LibraryBook, SpendDay, User
        from app.jobs import free_run
        from app.main import app

        for name in ("spend", "spent_on", "settle", "count_page"):

            async def never(*args, _name=name, **kwargs):
                raise AssertionError(f"{_name} was asked for the owner")

            monkeypatch.setattr(free_run, name, never)
        owner = await User.find_one(User.email == "owner@example.test")
        await _set_used(owner, 99)
        book = await LibraryBook.find_one(LibraryBook.owner_id == str(owner.id))
        async with api_client(app, token=await sign_in(owner)) as api:
            worker.planned, worker.refuses = 8, {(PAGE, 8): ("PROVIDER_LIMIT", 1)}
            edition_id = await _press(api, str(book.id))
            await _work()
            assert set(worker.plan_inputs[0]) == {"book", "understanding"}
            edition, job = await _edition(edition_id), await _job(edition_id)
            told = f"MiniMax refused the request: {LIMIT_TEXT[:-1]}). Nothing more was sent. Resume when the limit resets or after you add credits."
            assert (edition.error, job.error, job.message) == (told, told, "Stopped: the model provider refused the request")
            assert set(edition.provider_stop) == {"code", "type", "http_status", "message", "at", "stage", "page"}
            said = [e.message for e in job.events]
            assert said[:2] == ["MiniMax is working on the understanding (attempt 1)", "MiniMax is working on the plan (attempt 1)"]
            await _go_on(api, edition_id)
            assert [e.message for e in (await _job(edition_id)).events][:2] == [
                "Reusing the accepted understanding", "Reusing the accepted plan",
            ]  # fmt: skip
        assert (await _edition(edition_id)).status == "complete"
        assert await _used(owner) == 99
        assert await SpendDay.find_all().count() == await FreePagesRecord.find_all().count() == 0

    _run(tmp_path, monkeypatch, scenario, FREE_DAILY_USD="0")


@pytest.mark.parametrize("goal", [READING, PLAN, PAGE])
def test_a_worker_that_does_not_know_us_costs_nothing(tmp_path, monkeypatch, goal):
    """A wrong token on our server: every try is turned away, and none of it is on the day."""

    async def scenario(api, worker, book_id, user):
        worker.turned_away = {goal: (401, {"error": {"code": "UNAUTHORIZED", "message": "service token required"}})}
        edition_id = await _press(api, book_id)
        await _work()
        edition, before = await _edition(edition_id), {READING: 0, PLAN: 1, PAGE: 2}[goal]
        assert (edition.status, edition.error) == ("failed", OUR_FAULT_NO_PAGES)
        assert len([call for call in worker.asked if call[0] == goal]) > 1 and len(worker.paid) == before
        assert (round(await _spent(), 4), await _used(user), await _open_holds()) == (0.01 * before, 0, [])
        assert goal != PAGE or [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 0)] * 3
        worker.turned_away = {}
        await _go_on(api, edition_id)
        assert ((await _edition(edition_id)).status, await _used(user)) == ("complete", 3)

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("stopped", [False, True], ids=["it waits", "it was stopped"])
def test_a_run_with_a_key_of_its_persons_own_never_calls_with_ours(tmp_path, monkeypatch, stopped):
    """While own keys are closed, the job of such a run ends before anything is sent."""

    async def scenario(api, worker, book_id, user):
        from app.documents import Edition, GenerationJob

        edition_id = await _press(api, book_id)
        await GenerationJob.get_motor_collection().update_many({"kind": "generate"}, {"$set": {"lane": "own_key", "cancel_requested": stopped}})
        await Edition.get_motor_collection().update_many({}, {"$set": {"lane": "own_key", "pair": "minimax-flash"}})
        await _work()
        edition, job = await _edition(edition_id), await _job(edition_id)
        assert (worker.asked, await _spent(), await _used(user)) == ([], 0, 0)
        if stopped:
            assert (edition.status, job.status) == ("cancelled", "cancelled")
        else:
            closed = "PanelSummary stopped drawing with your own key. Try again later."
            assert (edition.status, edition.error) == ("failed", closed)
            assert (job.status, job.error) == ("failed", closed)
        assert await claim_next() is None

    _run(tmp_path, monkeypatch, scenario)
