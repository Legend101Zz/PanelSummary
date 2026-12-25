"""A worker with a limited number of places (v0.4 step 3b). A full worker is a wait, not a fault, and a call that
never got an answer never uses up a page's last try.

The fake worker of test_generate_journey.py. Needs a MongoDB at $TEST_MONGODB_URL; skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import threading

import fitz
import httpx
import pytest
from fastapi import Request
from fastapi.responses import JSONResponse

import test_generate_journey as journey
from helpers import claim_next

pytestmark = journey.pytestmark

WAITING_WORDS = "Waiting for a free place to draw."


class Places(journey.FakeWorker):
    """The fake worker with a number of places. Above it the answer is the real worker's: 429 AT_CAPACITY."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.places = 100
        self.seconds = 0.0  # how long a call takes
        self.active = 0
        self.refused = 0
        self.refused_pages: set[int] = set()
        self.full_for: set[str] = set()  # goals that always find the worker full
        self.full_for_pages: set[int] = set()  # the same for single pages
        self.drop_once: set[int] = set()  # pages whose first call goes out and gets no answer
        self.hold: set[tuple[int, int]] = set()  # (page, try) that stays at work until it is cancelled
        self.held = threading.Event()
        self.stopped = threading.Event()
        self.limit_on: set[int] = set()  # pages the model provider refuses

    async def cancel(self, run_id: str):
        self.stopped.set()
        return await super().cancel(run_id)

    async def runs(self, request: Request):
        body = await request.json()
        goal, page = body["goal_type"], body["input"].get("page_number")
        if page in self.drop_once:
            self.drop_once.discard(page)
            self.calls.append({"goal_type": goal, "page": page, "run_id": body["run_id"]})
            return JSONResponse({"error": {"code": "GATEWAY"}}, status_code=502)
        if goal in self.full_for or page in self.full_for_pages or self.active >= self.places:
            self.refused += 1
            if page is not None:
                self.refused_pages.add(page)
            return JSONResponse({"error": {"code": "AT_CAPACITY", "message": "worker is running 4 goals"}}, status_code=429)
        self.active += 1
        try:
            if page is not None and any(body["run_id"].endswith(f"-page{p}-a{t}") for p, t in self.hold):
                self.hold.clear()
                self.calls.append({"goal_type": goal, "page": page, "run_id": body["run_id"]})
                self.held.set()
                await asyncio.to_thread(self.stopped.wait, 20)
                trace = {"model": body["model"], "tokens": {"input": 10, "output": 5}, "cost_usd": 0.001}
                return {"run_id": body["run_id"], "state": "CANCELLED", "error": {"code": "CANCELLED"}, "trace": trace}
            await asyncio.sleep(self.seconds)
            if page in self.limit_on:
                self.calls.append({"goal_type": goal, "page": page, "run_id": body["run_id"]})
                await asyncio.sleep(0.3)  # the other page has found the worker full by now
                self.full_for = {goal}  # long enough for the runner to read the refusal
                threading.Timer(0.5, self.full_for.clear).start()
                return {"run_id": body["run_id"], "state": "FAILED", "error": {"code": "PROVIDER_LIMIT", "message": "limit"}, "trace": {}}
            return await super().runs(request)
        finally:
            self.active -= 1


def _quick(monkeypatch, *, pause: float = 0.05, limit: float = 30.0) -> None:
    """The waits of the runner, short enough for a test. ``raising=False``: the names are part of what is tested."""
    from app.jobs import generate, runner

    monkeypatch.setattr(journey, "FakeWorker", Places)
    monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [0.01] * 4)
    monkeypatch.setattr(generate, "BUSY_RETRY_SECONDS", pause, raising=False)
    monkeypatch.setattr(generate, "BUSY_LOOK_SECONDS", 0.02, raising=False)
    monkeypatch.setattr(generate, "BUSY_WAIT_LIMIT_SECONDS", limit, raising=False)
    monkeypatch.setattr(runner, "HEARTBEAT_MIN_SECONDS", 0.05, raising=False)


async def _until(true, seconds: float = 10) -> None:
    for _ in range(int(seconds / 0.01)):
        if true():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("it did not happen")


async def _start(api, book, *, section_ids=None) -> tuple[str, asyncio.Task]:
    """Press Generate and start the job as the runner does."""
    from app.jobs.runner import execute

    body = {"section_ids": section_ids} if section_ids else {}
    edition_id = (await api.post(f"/books/{book['id']}/editions", json=body)).json()["edition"]["id"]
    return edition_id, asyncio.create_task(execute(await claim_next()))


async def _pages(edition_id: str) -> list:
    from app.documents import EditionPage

    return await EditionPage.find(EditionPage.edition_id == edition_id).sort("+page_number").to_list()


async def _job(edition_id: str):
    from app.documents import GenerationJob

    return (await GenerationJob.find(GenerationJob.edition_id == edition_id).sort("-created_at").to_list())[0]


async def _resume_and_run(api, edition_id: str) -> dict:
    from app.jobs.runner import execute

    assert (await api.post(f"/editions/{edition_id}/resume")).status_code == 200
    await execute(await claim_next())
    return (await api.get(f"/editions/{edition_id}")).json()


def test_two_runs_at_once_on_a_small_worker_both_end_complete(tmp_path, monkeypatch):
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        from app.jobs.runner import execute, fill_slots

        pdf = tmp_path / "four.pdf"
        doc = fitz.open()
        for i in range(4):
            page = doc.new_page()
            page.insert_text((72, 90), f"Chapter {i + 1}", fontsize=22)
            page.insert_textbox(fitz.Rect(72, 120, 520, 780), f"The heron stood in town number {i + 1}. " * 60, fontsize=10)
        doc.save(pdf)
        books = []
        for name in ("a.pdf", "b.pdf"):
            data = pdf.read_bytes() + (b"\n% " + name.encode())
            up = (await api.post("/upload", files={"file": (name, data, "application/pdf")})).json()
            await execute(await claim_next())
            books.append(up["book"]["id"])
        editions = [(await api.post(f"/books/{b}/editions")).json()["edition"]["id"] for b in books]
        worker.places, worker.seconds = 2, 0.15
        running: dict = {}
        await fill_slots(running)
        assert len(running) == 2
        await asyncio.wait_for(asyncio.gather(*running), 30)

        assert worker.refused > 4  # they did meet a full worker, more often than the retries would bear
        for edition_id in editions:
            edition = (await api.get(f"/editions/{edition_id}")).json()
            assert (edition["status"], edition["pages_accepted"]) == ("complete", 4), edition["error"]
            assert [p.attempts for p in await _pages(edition_id)] == [1, 1, 1, 1]
            said = [e.message for e in (await _job(edition_id)).events if e.message == WAITING_WORDS]
            assert said == [WAITING_WORDS]

    journey._run(tmp_path, monkeypatch, scenario)


def test_stop_during_the_wait_ends_at_once_with_no_call(tmp_path, monkeypatch):
    _quick(monkeypatch, pause=60)

    async def scenario(api, worker, book):
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book)
        await _until(lambda: worker.refused >= 3)
        refused, calls = worker.refused, len(worker.calls)
        worker.full_for = set()  # a place is free now: still nothing may be sent
        assert (await api.post(f"/editions/{edition_id}/cancel")).status_code == 200
        await asyncio.wait_for(task, 3)
        assert (worker.refused, len(worker.calls)) == (refused, calls)
        assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "cancelled"
        assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 0)] * 3
        done = await _resume_and_run(api, edition_id)
        assert done["status"] == "complete"

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_worker_that_stays_full_ends_the_run_as_before_and_uses_no_try(tmp_path, monkeypatch):
    _quick(monkeypatch, limit=0.3)

    async def scenario(api, worker, book):
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book)
        await asyncio.wait_for(task, 10)
        job = await _job(edition_id)
        assert job.status == "failed" and job.error.startswith("WorkerUnavailable: agent worker busy (429)")
        assert worker.refused > 3 * 2
        assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 0)] * 3
        worker.full_for = set()
        assert (await _resume_and_run(api, edition_id))["status"] == "complete"

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_full_worker_ends_the_run_once(tmp_path, monkeypatch):
    """The wait is the job's: when one call gives up, the pages after it do not wait as long once more, one by one."""
    _quick(monkeypatch, limit=0.4)

    async def scenario(api, worker, book):
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book)
        await asyncio.wait_for(task, 10)
        assert worker.refused_pages == {1}  # one page at a time here: pages 2 and 3 never asked
        job = await _job(edition_id)
        assert (job.status, job.error) == ("failed", "WorkerUnavailable: agent worker busy (429)")
        assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 0)] * 3

    journey._run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_a_page_that_waits_long_does_not_end_a_run_that_gets_places(tmp_path, monkeypatch):
    _quick(monkeypatch, limit=0.8)

    async def scenario(api, worker, book):
        worker.seconds, worker.full_for_pages = 0.5, {2}
        edition_id, task = await _start(api, book)
        await _until(lambda: 3 in [c["page"] for c in worker.calls if c["goal_type"] == "MANGA_PAGE"])
        worker.full_for_pages = set()  # page 2 has waited longer than the limit, and page 1 and 3 were drawn meanwhile
        await asyncio.wait_for(task, 10)
        edition = (await api.get(f"/editions/{edition_id}")).json()
        assert (edition["status"], edition["pages_accepted"]) == ("complete", 3), edition["error"]

    journey._run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="2")


def test_a_database_error_while_waiting_is_not_the_end(tmp_path, monkeypatch, caplog):
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        from app.jobs import generate

        real, failed = generate.taken_by_another, []

        async def away_for_a_while(job_id):
            if worker.refused and len(failed) < 6:
                failed.append(worker.refused)
                raise ConnectionError("mongo.internal is away")
            return await real(job_id)

        monkeypatch.setattr(generate, "taken_by_another", away_for_a_while)
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book, section_ids=["s1"])
        await _until(lambda: len(failed) == 6)
        assert set(failed) == {1}  # it does not ask for a place while it cannot see whether the run was stopped
        worker.full_for = set()
        await asyncio.wait_for(task, 10)
        assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "complete"

    with caplog.at_level("WARNING"):
        journey._run(tmp_path, monkeypatch, scenario)
    said = [r.getMessage() for r in caplog.records if "ConnectionError" in r.getMessage()]
    assert said and not any("mongo.internal" in text for text in said)


def test_stop_is_seen_after_a_database_error_while_waiting(tmp_path, monkeypatch):
    _quick(monkeypatch, pause=60)

    async def scenario(api, worker, book):
        from app.jobs import generate

        real, failed = generate.taken_by_another, []

        async def fails_once(job_id):
            if not failed:
                failed.append(1)
                raise ConnectionError("away")
            return await real(job_id)

        monkeypatch.setattr(generate, "taken_by_another", fails_once)
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book, section_ids=["s1"])
        await _until(lambda: failed)
        await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 3)
        assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "cancelled"

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_pending_page_at_the_limit_is_asked_for_once_more(tmp_path, monkeypatch):
    """A run that ended by an error of ours leaves the page pending with its last try counted. A page still "drawing" is one
    whose runner died: it may be what ended the runner, so its tries stay as counted."""
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        from app.documents import EditionPage

        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book)
        await _until(lambda: worker.refused >= 3)
        await api.post(f"/editions/{edition_id}/cancel")
        await asyncio.wait_for(task, 5)
        worker.full_for = set()
        for number, status in ((1, "pending"), (2, "drawing")):
            row = {"edition_id": edition_id, "page_number": number}
            await EditionPage.get_motor_collection().update_one(row, {"$set": {"status": status, "attempts": 2}})
        before = len(worker.calls)
        edition = await _resume_and_run(api, edition_id)
        assert sorted(c["page"] for c in worker.calls[before:]) == [1, 3]
        assert [p["status"] for p in edition["pages"]] == ["accepted", "failed", "accepted"]
        assert [p.attempts for p in await _pages(edition_id)] == [2, 2, 1]

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_dropped_call_counts_as_sent(tmp_path, monkeypatch):
    """Page 1's call went out and no answer came; before it asks again, the provider refuses page 2."""
    from app.jobs import generate

    _quick(monkeypatch)
    monkeypatch.setattr(generate, "WORKER_RETRY_DELAYS", [1.0] * 4)

    async def scenario(api, worker, book):
        worker.drop_once, worker.limit_on = {1}, {2}
        edition_id, task = await _start(api, book, section_ids=["s1", "s2"])
        await asyncio.wait_for(task, 10)
        assert sorted(c["page"] for c in worker.calls if c["goal_type"] == "MANGA_PAGE") == [1, 2]
        # page 1's try may have been paid for; the refused one of page 2 was not
        assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 1), ("pending", 0)]

    journey._run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("status", ["accepted", "pending", "failed"])
def test_a_page_that_is_not_being_drawn_is_not_given_back(tmp_path, monkeypatch, status):
    async def scenario(api, worker, book):
        from app.documents import EditionPage, GenerationJob
        from app.jobs.generate import _give_back
        from app.jobs.runner import JobContext

        page = EditionPage(edition_id="e1", page_number=1, section_id="s1", status="drawing", attempts=2)
        await page.insert()
        await EditionPage.get_motor_collection().update_one({"_id": page.id}, {"$set": {"status": status}})
        await _give_back(JobContext(GenerationJob(kind="generate", book_id="b1")), page, sent=False, limit=2)
        now = await EditionPage.get(page.id)
        assert (now.status, now.attempts) == (status, 2)

    journey._run(tmp_path, monkeypatch, scenario)


def test_the_understanding_waits_for_a_place_too(tmp_path, monkeypatch):
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        worker.full_for = {"BOOK_UNDERSTANDING"}
        edition_id, task = await _start(api, book)
        await _until(lambda: worker.refused >= 8)
        worker.full_for = set()
        await asyncio.wait_for(task, 10)
        assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "complete"
        assert [c["run_id"] for c in worker.calls if c["goal_type"] == "BOOK_UNDERSTANDING"] == [f"{edition_id}-understanding-a1"]

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_page_that_waits_sends_nothing_after_the_provider_refused_another(tmp_path, monkeypatch):
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        worker.full_for = {"MANGA_PAGE"}
        edition_id, task = await _start(api, book, section_ids=["s1", "s2"])
        await _until(lambda: worker.refused >= 2)
        worker.places, worker.limit_on, worker.full_for = 1, {1, 2}, set()
        await asyncio.wait_for(task, 10)
        assert len([c for c in worker.calls if c["goal_type"] == "MANGA_PAGE"]) == 1
        assert (await _job(edition_id)).message == "Stopped: the model provider refused the request"
        assert [(p.status, p.attempts) for p in await _pages(edition_id)] == [("pending", 0)] * 2

    journey._run(tmp_path, monkeypatch, scenario)


def test_only_our_workers_own_429_is_a_full_worker(tmp_path, monkeypatch):
    from app import worker_client
    from app.settings import get_settings

    app = journey.FastAPI()

    @app.post("/internal/v2/runs")
    async def runs(request: Request):
        body = await request.json()
        return JSONResponse({"error": {"code": body["run_id"]}}, status_code=429)

    port = journey._free_port()
    server = journey._serve(app, port)
    monkeypatch.setenv("AGENT_WORKER_URL", f"http://127.0.0.1:{port}")
    monkeypatch.setenv("AGENT_WORKER_TOKEN", journey.TOKEN)
    get_settings.cache_clear()

    async def ask(code: str):
        with pytest.raises(worker_client.WorkerUnavailable) as caught:
            await worker_client.run_goal("MANGA_PAGE", code, {}, model="m", thinking="low")
        return caught.value

    try:
        assert isinstance(asyncio.run(ask("AT_CAPACITY")), worker_client.WorkerBusy)
        assert not isinstance(asyncio.run(ask("rate_limit_error")), worker_client.WorkerBusy)
    finally:
        server.should_exit = True
        get_settings.cache_clear()


NOT_FOUND = {"message": "Route POST:/internal/v2/runs not found", "error": "Not Found", "statusCode": 404}
CLOSING = {"error": "Service Unavailable", "message": "Service Unavailable", "statusCode": 503}


def _fastify(status: int, code: str) -> tuple:
    return status, {"statusCode": status, "code": code, "error": "Bad Request", "message": "no"}


@pytest.mark.parametrize(
    "status, body, proven",
    [
        # as the real worker answers: apps/agent-worker/test/server.test.ts holds it to these
        (401, {"error": {"code": "UNAUTHORIZED", "message": "service token required"}}, True),
        (400, {"error": {"code": "BAD_REQUEST", "message": "run_id and a known goal_type are required"}}, True),
        (*_fastify(400, "FST_ERR_CTP_INVALID_JSON_BODY"), True),
        (*_fastify(413, "FST_ERR_CTP_BODY_TOO_LARGE"), True),
        (*_fastify(415, "FST_ERR_CTP_INVALID_MEDIA_TYPE"), True),
        (404, NOT_FOUND, True),
        (503, CLOSING, True),
        # the same numbers from somebody else, or with another word, prove nothing
        (401, {"error": {"code": "authentication_error"}}, False),
        (401, "<html>", False),
        (400, {"error": {"code": "invalid_request_error"}}, False),
        (400, {"error": "UNAUTHORIZED"}, False),
        (*_fastify(400, "FST_ERR_VALIDATION"), False),
        (404, {"error": {"code": "NOT_FOUND", "message": "unknown run"}}, False),
        (404, "not here", False),
        (429, {"error": {"code": "rate_limit_error"}}, False),
        (500, {"error": {"code": "BAD_REQUEST"}}, False),
        (*_fastify(500, "FST_ERR_CTP_BODY_TOO_LARGE"), False),
        (502, {}, False),
        (503, {**CLOSING, "message": "the upstream is away"}, False),
        (503, ["no"], False),
        (504, "", False),
    ],
)
def test_only_an_answer_that_proves_it_says_that_no_run_started(monkeypatch, status, body, proven):
    """Everything else may have been paid for."""
    from app import worker_client
    from app.settings import get_settings

    class Client:
        def __init__(self, **_):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        async def post(self, *_, **__):
            return httpx.Response(status, json=body) if not isinstance(body, str) else httpx.Response(status, text=body)

    monkeypatch.setattr(worker_client.httpx, "AsyncClient", Client)
    monkeypatch.setenv("AGENT_WORKER_TOKEN", journey.TOKEN)
    get_settings.cache_clear()
    try:
        with pytest.raises(worker_client.WorkerUnavailable) as caught:
            asyncio.run(worker_client.run_goal("MANGA_PAGE", "r1", {}, model="m", thinking="low"))
    finally:
        get_settings.cache_clear()
    assert isinstance(caught.value, worker_client.WorkerNotSent) is proven
    assert not isinstance(caught.value, worker_client.WorkerBusy)
    word = f"agent worker busy ({status})" if status in (429, 502, 503) else f"agent worker HTTP {status}: "
    assert str(caught.value).startswith(word)  # the site owner reads what he read before


# --- the last try of a page ---


@pytest.mark.parametrize("how", ["stop while the call is out", "stop while it waits for a place", "the worker stays full", "the lease is lost"])
def test_a_second_try_without_an_answer_is_not_the_last_word(tmp_path, monkeypatch, how):
    _quick(monkeypatch, limit=0.3 if how == "the worker stays full" else 30)

    async def scenario(api, worker, book):
        from motor.motor_asyncio import AsyncIOMotorCollection

        real = AsyncIOMotorCollection.find_one_and_update
        # the first try of page 1 fails for good; the second is the one that gets no answer
        worker.fail_pages.add(1)
        if how in ("stop while the call is out", "the lease is lost"):
            worker.hold = {(1, 2)}
        else:
            original = worker.runs

            async def full_after_the_first_try(request: Request):
                body = await request.json()
                if body["run_id"].endswith("-page1-a2"):
                    worker.refused += 1
                    return JSONResponse({"error": {"code": "AT_CAPACITY"}}, status_code=429)
                return await original(request)

            worker.app.router.routes = [r for r in worker.app.router.routes if getattr(r, "path", "") != "/internal/v2/runs"]
            worker.app.post("/internal/v2/runs")(full_after_the_first_try)
        edition_id, task = await _start(api, book, section_ids=["s1"])
        if how == "stop while the call is out":
            await _until(worker.held.is_set)
            await api.post(f"/editions/{edition_id}/cancel")
        elif how == "stop while it waits for a place":
            await _until(lambda: worker.refused >= 1)
            await api.post(f"/editions/{edition_id}/cancel")
        elif how == "the lease is lost":
            await _until(worker.held.is_set)

            async def no_heartbeat(self, query, update, *args, **kwargs):
                if set(update.get("$set", {})) == {"lease_expires_at"}:
                    raise ConnectionError("the database is away")
                return await real(self, query, update, *args, **kwargs)

            monkeypatch.setattr(AsyncIOMotorCollection, "find_one_and_update", no_heartbeat)
        await asyncio.wait_for(task, 10)

        [page] = await _pages(edition_id)
        assert (page.status, page.attempts) == ("pending", 1)
        worker.fail_pages.clear()
        worker.full_for = set()
        worker.app.router.routes = [r for r in worker.app.router.routes if getattr(r, "path", "") != "/internal/v2/runs"]
        worker.app.post("/internal/v2/runs")(worker.runs)
        before = len(worker.calls)
        if how == "the lease is lost":
            from app.jobs.runner import execute

            monkeypatch.setattr(AsyncIOMotorCollection, "find_one_and_update", real)
            # nothing was written for the job or the edition: it is taken up again as it is
            assert (await _job(edition_id)).status == "running"
            assert (await api.get(f"/editions/{edition_id}")).json()["status"] == "drawing"
            await asyncio.sleep(1.1)
            await execute(await claim_next())
            edition = (await api.get(f"/editions/{edition_id}")).json()
        else:
            edition = await _resume_and_run(api, edition_id)
        assert edition["status"] == "complete"
        assert [c["page"] for c in worker.calls[before:]] == [1]

    journey._run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="1")


# --- the heartbeat of a job ---


def _heartbeat_writes(monkeypatch, fail) -> None:
    """Make the writes that extend a lease fail while ``fail()`` says so."""
    from motor.motor_asyncio import AsyncIOMotorCollection

    real = AsyncIOMotorCollection.find_one_and_update

    async def write(self, query, update, *args, **kwargs):
        if set(update.get("$set", {})) == {"lease_expires_at"} and fail():
            raise ConnectionError("one failed write")
        return await real(self, query, update, *args, **kwargs)

    monkeypatch.setattr(AsyncIOMotorCollection, "find_one_and_update", write)


@pytest.mark.parametrize("fails", [2, 1000])
def test_a_heartbeat_that_fails_never_puts_a_job_to_work_twice(tmp_path, monkeypatch, fails):
    _quick(monkeypatch)

    async def scenario(api, worker, book):
        from app.documents import GenerationJob
        from app.jobs import generate, runner

        at_work: list = []
        most = 0
        now = 0
        ends: list = []

        async def work(ctx):
            nonlocal most, now
            now += 1
            most = max(most, now)
            at_work.append(ctx.job.id)
            try:
                for _ in range(250):  # 2.5 s: longer than the lease of 1 s
                    ctx.check_cancel()
                    await asyncio.sleep(0.01)
                return "succeeded", "Done"
            except BaseException as error:
                ends.append(type(error).__name__)
                raise
            finally:
                now -= 1

        monkeypatch.setattr(generate, "run_generate_job", work)
        left = [fails]

        def fail() -> bool:
            left[0] -= 1
            return left[0] >= 0

        _heartbeat_writes(monkeypatch, fail)
        edition_id = (await api.post(f"/books/{book['id']}/editions")).json()["edition"]["id"]
        running: dict = {}
        for _ in range(400):
            await runner.fill_slots(running)
            job = await GenerationJob.find_one(GenerationJob.edition_id == edition_id)
            if job.status == "succeeded" or ends:
                break
            await asyncio.sleep(0.01)
        assert most == 1
        if fails == 2:
            assert job.status == "succeeded" and len(at_work) == 1 and not ends
        else:
            assert ends == ["JobCancelled"]
            await asyncio.gather(*running)  # it ends without an error
            job = await GenerationJob.find_one(GenerationJob.edition_id == edition_id)
            # lost to this runner: no end is written, and it is taken up again
            assert (job.status, job.finished_at) == ("running", None)
            assert (await api.get(f"/editions/{edition_id}")).json()["status"] != "cancelled"
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)

    journey._run(tmp_path, monkeypatch, scenario, JOB_LEASE_SECONDS="1")


def test_a_runner_never_claims_a_job_it_still_works_on(tmp_path, monkeypatch):
    async def scenario(api, worker, book):
        from app.documents import GenerationJob, utcnow
        from app.jobs import generate
        from app.jobs.runner import claim_job, execute

        end = asyncio.Event()

        async def work(ctx):
            await end.wait()
            return "succeeded", "Done"

        monkeypatch.setattr(generate, "run_generate_job", work)
        await api.post(f"/books/{book['id']}/editions")
        job = await claim_job("owner")
        task = asyncio.create_task(execute(job))
        await asyncio.sleep(0.05)
        await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": {"lease_expires_at": utcnow().replace(year=2000)}})
        assert await claim_job("owner") is None
        end.set()
        await task

    journey._run(tmp_path, monkeypatch, scenario)


def test_a_database_error_in_the_claim_does_not_end_the_runner(tmp_path, monkeypatch, caplog):
    async def scenario(api, worker, book):
        from app.documents import GenerationJob
        from app.jobs import generate, runner

        go_on, ended = asyncio.Event(), []

        async def work(ctx):
            await go_on.wait()
            ended.append(ctx.job.book_id)
            return "succeeded", "Done"

        real, errors = runner.claim_job, []

        async def claim_job(lane):
            if lane == "owner" and errors != ["over"] and await GenerationJob.find(GenerationJob.status == "running").count():
                errors.append(lane)
                raise ConnectionError("mongo.internal is away")
            return await real(lane)

        monkeypatch.setattr(generate, "run_generate_job", work)
        monkeypatch.setattr(runner, "claim_job", claim_job)
        monkeypatch.setattr(runner, "CLAIM_AGAIN_SECONDS", 0.02, raising=False)
        await api.post(f"/books/{book['id']}/editions")
        loop = asyncio.create_task(runner.run_forever())
        try:
            await _until(lambda: len(errors) >= 3 or loop.done())
            assert not loop.done(), loop.exception()
            go_on.set()  # the run at work was not touched
            await _until(lambda: ended)
            errors[:] = ["over"]
            for _ in range(500):
                job = await GenerationJob.find_one(GenerationJob.kind == "generate")
                if job.status == "succeeded":
                    break
                await asyncio.sleep(0.01)
            assert job.status == "succeeded"
        finally:
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)

    with caplog.at_level("WARNING"):
        journey._run(tmp_path, monkeypatch, scenario, JOB_POLL_SECONDS="0.02")
    said = [r.getMessage() for r in caplog.records if "ConnectionError" in r.getMessage()]
    assert said and not any("mongo.internal" in text for text in said)
