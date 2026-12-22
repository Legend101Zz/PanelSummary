"""A free run at work (app/jobs/free_run.py): it plans what is left, counts its accepted pages once, records what every
call cost, and starts no call once the pages or the day's budget are used up.

The fake worker of test_generate_journey.py and test_busy.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL;
skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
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
READING, PLAN, PAGE = "BOOK_UNDERSTANDING", "ADAPTATION_PLAN", "MANGA_PAGE"


class Worker(Places):
    """The fake worker with a plan of ``planned`` pages (never more than it was told), a price for each call, and calls
    that wait, fail, are refused or get no answer when a test says so. A call is named (goal, page)."""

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

    async def runs(self, request: Request):
        body = await request.json()
        goal, page = body["goal_type"], body["input"].get("page_number")
        call = (goal, page)
        if goal in self.full_for or self.active >= self.places:
            return await super().runs(request)
        self.asked.append(call)
        if goal == PLAN:
            self.plan_inputs.append(body["input"])
        while call in self.waits:
            await asyncio.sleep(0.01)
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
            return _refusal(code, body["run_id"], {"provider": "minimax"})
        if call in self.errors:
            return {"run_id": body["run_id"], "state": "FAILED", "error": self.errors.pop(call)}
        answer = await super().runs(request)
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
            assert set(asked) == {"book", "understanding"}
        else:
            assert asked["pages"] == {"min": min(6, pages), "max": pages, "target": pages}
        edition = await _edition(edition_id)
        assert (edition.status, edition.pages_accepted) == ("complete", pages or 8)
        assert await _used(user) == used + (pages or 8)

    _run(tmp_path, monkeypatch, scenario, used=used)


def test_the_cut_of_the_plan():
    from app.preflight import free_plan_pages

    assert free_plan_pages(WORDS, 3, 8) is None  # the budget of such a book is 6 to 8
    assert free_plan_pages(WORDS, 3, 7) == {"min": 6, "max": 7, "target": 7}
    assert free_plan_pages(5794, 2, 10) == {"min": 9, "max": 10, "target": 10}
    assert free_plan_pages(5794, 2, 22) is None
    # What the plan goal does and an estimate cannot: a page for every three core claims, and halves rounded up.
    assert free_plan_pages(WORDS, 3, 10, core_claims=24) is None
    assert free_plan_pages(WORDS, 3, 10, core_claims=25) == {"min": 9, "max": 10, "target": 10}
    assert free_plan_pages(2730, 2, 10) == {"min": 4, "max": 10, "target": 10}


def test_a_book_with_many_core_claims_is_cut_too(tmp_path, monkeypatch):
    async def scenario(api, worker, book_id, user):
        worker.core_claims = 40
        await _press(api, book_id)
        await _work()
        # by its words alone this book gets 8 pages at most, and 10 are left; with 40 core claims the goal asks for 14
        assert worker.plan_inputs[0]["pages"] == {"min": 10, "max": 10, "target": 10}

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


def _watch_the_ends(monkeypatch) -> list:
    """The open holds at each write that takes an edition out of its "at work" status."""
    from motor.motor_asyncio import AsyncIOMotorCollection

    from app.documents import ACTIVE_EDITION_STATUSES

    real, seen = AsyncIOMotorCollection.update_one, []

    async def update_one(self, which, update, *args, **kwargs):
        status = update.get("$set", {}).get("status") if isinstance(update, dict) else None
        if self.name == "editions" and status is not None and status not in ACTIVE_EDITION_STATUSES:
            seen.append((status, await _open_holds()))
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
        worker.waits = {(PAGE, 1)} if at_work else set()
        task = asyncio.create_task(execute(await claim_next())) if at_work else None
        if at_work:
            await _until(lambda: (PAGE, 1) in worker.asked)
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
        assert (edition.status, edition.error, job.status, job.error) == ("failed", NOT_NOW, "failed", NOT_NOW)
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
