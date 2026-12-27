"""What the screens are told about free pages, the line of the free lane, and why a free run stopped: each as a guest,
the writer (the member whose book it is), another member and the site owner. The book had a first page before, so that the
others see it during every run. A view reads and writes nothing.

The fake worker of test_free_run.py: no model is called. Needs a MongoDB at $TEST_MONGODB_URL; skipped if none is
reachable.
"""

from __future__ import annotations

import json
from datetime import datetime, time, timedelta, timezone
from types import SimpleNamespace

import pytest

import test_generate_journey as journey
from helpers import api_client, claim_next, make_user, sign_in
from test_busy import _job, _quick
from test_free_run import (
    NOT_NOW, NOT_NOW_NO_PAGES, OUR_FAULT, OUR_FAULT_NO_PAGES, PAGE, PLAN, READING, Worker, _edition, _others_spend, _press, _set_used,
    _work,
)  # fmt: skip
from test_ownership import DRAWN

pytestmark = journey.pytestmark

PROVIDER_WORDS = ("MiniMax", "Token Plan", "credits", "invalid api key", "Overloaded", "provider_error")
# The fields of a receipt that a member gets. A new one is hidden until it is put on the list.
TOLD = {
    "goal_type", "run_id", "state", "thinking", "thinking_sent", "skill", "tokens", "cost_usd", "latency_ms", "turns",
    "submits", "tool_calls", "text_fallback_used", "truncated_turns", "nudges", "at", "artifact", "page_number",
}


def _run(tmp_path, monkeypatch, scenario, **env):
    """``scenario(who, worker, book_id, user)``: ``who`` has a client each for the guest, the writer, another member and
    the site owner. The book is the writer's, parsed and public."""
    from app.jobs import generate

    _quick(monkeypatch)
    monkeypatch.setattr(journey, "FakeWorker", Worker)
    monkeypatch.setattr(generate, "CANCEL_TRACE_WAIT_SECONDS", 0.2)

    async def main(owner_api, worker, _book):
        from app.feed import enter_feed
        from app.jobs.runner import execute
        from app.main import app

        user = await make_user("member", google_sub="sub-reader")
        other = await make_user("member", email="writer@example.test", handle="writer", name="Sample Writer")
        pdf = tmp_path / "theirs.pdf"
        journey._make_three_chapter_pdf(pdf)
        async with api_client(app, token=await sign_in(user)) as writer:
            async with api_client(app, token=await sign_in(other)) as another, api_client(app) as guest:
                up = (await writer.post("/upload", files={"file": ("theirs.pdf", pdf.read_bytes(), "application/pdf")})).json()
                await execute(await claim_next())
                await enter_feed(up["book"]["id"], "0" * 24, DRAWN)
                who = SimpleNamespace(guest=guest, writer=writer, other=another, owner=owner_api)
                await scenario(who, worker, up["book"]["id"], user)

    journey._run(tmp_path, monkeypatch, main, **{"MAKING": "open", **env})


async def _get(api, path, **params):
    answer = await api.get(path, params=params or None)
    assert answer.status_code == 200, f"{path}: {answer.status_code} {answer.text}"
    return answer.json()


def _tomorrow() -> str:
    today = datetime.now(timezone.utc).date()
    return datetime.combine(today + timedelta(days=1), time(), timezone.utc).isoformat()


def _making(monkeypatch, value: str) -> None:
    """As a restart with another setting."""
    from app.settings import get_settings

    monkeypatch.setenv("MAKING", value)
    get_settings.cache_clear()


async def _money_and_starts() -> list:
    from app.documents import FreeStart, SpendDay

    return [await model.get_motor_collection().find({}).to_list(None) for model in (FreeStart, SpendDay)]


# --- who am I ---


def test_auth_me_says_what_is_left_of_the_free_pages(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        full = {"limit": 10, "used": 0, "left": 10, "goes_on_left": 5, "resets_at": _tomorrow()}
        assert (await _get(who.writer, "/auth/me"))["free"] == full
        assert (await _get(who.other, "/auth/me"))["free"] == full
        assert (await _get(who.guest, "/auth/me"))["free"] is None
        assert (await _get(who.owner, "/auth/me"))["free"] is None
        assert await _money_and_starts() == [[], []]  # asking takes nothing

        worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        edition_id = await _press(who.writer, book_id)
        await _work()
        assert (await who.writer.post(f"/editions/{edition_id}/resume")).status_code == 200
        free = (await _get(who.writer, "/auth/me"))["free"]
        assert (free["used"], free["left"], free["goes_on_left"]) == (1, 9, 4)
        assert (await _get(who.other, "/auth/me"))["free"] == full

        await _set_used(user, 12)  # more than the limit, as after the limit was lowered
        free = (await _get(who.writer, "/auth/me"))["free"]
        assert (free["used"], free["left"]) == (10, 0)

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


# --- before Generate ---


def test_preflight_says_whether_a_free_run_can_start(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import GenerationJob

        path = f"/books/{book_id}/preflight"
        estimate = await _get(who.writer, path)
        most = 8  # of a text with 3 chapters; the estimate next to it says what is likely
        assert estimate["estimated_manga_pages"]["high"] < most
        yes = {"pages": most, "can_start": True, "code": None, "message": None, "resets_at": None}
        assert estimate["free"] == yes
        assert (await _get(who.writer, path, section_ids="s1"))["free"]["can_start"] is True
        assert (await _get(who.owner, path))["free"] is None
        for api in (who.guest, who.other):
            assert (await api.get(path)).status_code == 404
        assert await _money_and_starts() == [[], []]

        async def refused(code, message, *, pages=most, resets_at=None):
            """What is shown, and that the press says the same."""
            free = (await _get(who.writer, path))["free"]
            assert free == {"pages": pages, "can_start": False, "code": code, "message": message, "resets_at": resets_at}
            press = await who.writer.post(f"/books/{book_id}/editions", json={})
            assert press.status_code == 409, press.text
            assert press.json()["detail"] == {"code": code, "message": message, "resets_at": resets_at}

        await _set_used(user, 8)
        assert (await _get(who.writer, path))["free"] == {**yes, "pages": 2}
        await _set_used(user, 10)
        await refused("FREE_PAGES_OUT", "You used your 10 free pages.", pages=0)
        await _set_used(user, 0)

        busy = GenerationJob(kind="generate", book_id="b" * 24, edition_id="e" * 24, lane="free", started_by=str(user.id))
        await busy.insert()
        await refused("ONE_RUN", "You already have a manga being drawn. Wait until it is done, or stop it.")
        await busy.delete()

        await _others_spend(9.999)
        await refused("FREE_DAY_BUDGET", "Free pages are used up for today.", resets_at=_tomorrow())
        _making(monkeypatch, "owner")
        assert (await _get(who.writer, path))["free"] is None  # who cannot make is told nothing of free pages
        _making(monkeypatch, "open")

    _run(tmp_path, monkeypatch, scenario)


def test_preflight_says_that_today_s_start_is_used(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        edition_id = await _press(who.writer, book_id)
        assert (await who.writer.post(f"/editions/{edition_id}/cancel")).status_code == 200
        before = await _money_and_starts()
        free = (await _get(who.writer, f"/books/{book_id}/preflight"))["free"]
        message = "You can start one free manga a day, and you started one today."
        assert (free["can_start"], free["code"], free["message"], free["resets_at"]) == (False, "FREE_RUN_TODAY", message, _tomorrow())
        assert await _money_and_starts() == before

    _run(tmp_path, monkeypatch, scenario)


# --- the lane and the line ---


def test_an_edition_says_its_lane_to_those_who_may_edit_it(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        edition_id = await _press(who.writer, book_id)
        for api, lane in ((who.writer, "free"), (who.owner, "free"), (who.other, None), (who.guest, None)):
            assert (await _get(api, f"/editions/{edition_id}"))["lane"] == lane
            assert [e["lane"] for e in await _get(api, f"/books/{book_id}/editions")] == [lane]

    _run(tmp_path, monkeypatch, scenario)


def test_an_edition_says_how_many_are_ahead_and_whether_free_drawing_is_closed(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import GenerationJob, utcnow

        edition_id = await _press(who.writer, book_id)
        path = f"/editions/{edition_id}"

        async def queue(expected):
            for api in (who.writer, who.owner):
                assert (await _get(api, path))["queue"] == expected
            for api in (who.other, who.guest):
                assert (await _get(api, path))["queue"] is None

        async def lease(seconds):
            fields = {"status": "running", "lease_owner": "gone:1", "lease_expires_at": utcnow() + timedelta(seconds=seconds)}
            await GenerationJob.get_motor_collection().update_one({"edition_id": edition_id}, {"$set": fields})

        await queue({"ahead": 0, "closed": False})
        owners = GenerationJob(kind="generate", book_id="b" * 24, edition_id="e" * 24, lane="owner", started_by="o" * 24)
        await owners.insert()
        await queue({"ahead": 1, "closed": False})
        _making(monkeypatch, "owner")
        await queue({"ahead": 1, "closed": True})

        await lease(60)  # at work, as far as anybody can tell
        await queue(None)
        await lease(-60)
        await queue({"ahead": 1, "closed": True})
        _making(monkeypatch, "open")
        await queue({"ahead": 1, "closed": False})  # nobody draws it until a runner takes it up
        await owners.delete()
        await queue({"ahead": 0, "closed": False})
        await lease(60)
        await queue(None)

        await GenerationJob.get_motor_collection().update_one({"edition_id": edition_id}, {"$set": {"status": "cancelled"}})
        await queue(None)

    _run(tmp_path, monkeypatch, scenario)


def test_the_owner_s_queued_run_is_never_closed(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        pdf = tmp_path / "own.pdf"
        journey._make_three_chapter_pdf(pdf)
        up = (await who.owner.post("/upload", files={"file": ("own.pdf", pdf.read_bytes(), "application/pdf")})).json()
        await _work()
        edition_id = await _press(who.owner, up["book"]["id"])
        _making(monkeypatch, "owner")
        view = await _get(who.owner, f"/editions/{edition_id}")
        assert (view["lane"], view["queue"]) == ("owner", {"ahead": 0, "closed": False})

    _run(tmp_path, monkeypatch, scenario)


# --- why a free run stopped ---


def _walk(value, path=()):
    """Every string of a JSON answer, but for the two places that name the model on purpose."""
    if isinstance(value, dict):
        for key, inner in value.items():
            if key == "policy" or (path[-1:] == ("estimated_cost_usd",) and key in ("basis", "basis_short")):
                continue
            yield from _walk(inner, (*path, key))
    elif isinstance(value, list):
        for inner in value:
            yield from _walk(inner, path)
    elif isinstance(value, str):
        yield path, value


async def _every_answer(api, book_id, edition_id) -> dict:
    """What every GET route of the app answers this person about this run. A new route is asked without being listed."""
    from fastapi.routing import APIRoute

    from app.main import app

    job_id = (await _edition(edition_id)).job_id
    known = {"book_id": book_id, "edition_id": edition_id, "job_id": job_id, "sample_id": "happy-prince", "page_num": "1"}
    known |= {"page": "1", "share_card": "none"}
    templates = [route.path for route in app.routes if isinstance(route, APIRoute) and "GET" in route.methods]
    assert {"/editions/{edition_id}", "/editions/{edition_id}/receipts", "/books", "/jobs/{job_id}"} <= set(templates)
    paths = ["/books?scope=public"]
    for template in templates:
        numbers = (1, 2) if "{page_number}" in template else (None,)
        paths.extend(template.format(**known, page_number=number) for number in numbers)
    answers = {}
    for path in paths:
        answer = await api.get(path)
        assert answer.status_code < 500 or answer.status_code == 503, f"{path}: {answer.status_code}"
        is_json = answer.headers.get("content-type", "").startswith("application/json")
        answers[path] = answer.json() if is_json else None
    return answers


def _found(answers: dict) -> list:
    return [(path, where, text) for path, body in answers.items() for where, text in _walk(body) for word in PROVIDER_WORDS if word.lower() in text.lower()]


@pytest.mark.parametrize("code", ["PROVIDER_LIMIT", "PROVIDER_AUTH", "PROVIDER_UNAVAILABLE"])
@pytest.mark.parametrize("call, stage", [((READING, None), "understanding"), ((PLAN, None), "plan"), ((PAGE, 2), "drawing")])
def test_no_answer_to_a_member_holds_the_provider_s_words(tmp_path, monkeypatch, code, call, stage):
    async def scenario(who, worker, book_id, user):
        worker.refuses = {call: (code, 9)}
        edition_id = await _press(who.writer, book_id)
        await _work()
        assert (await _edition(edition_id)).provider_stop["code"] == code

        for api in (who.guest, who.writer, who.other):
            answers = await _every_answer(api, book_id, edition_id)
            assert _found(answers) == []

        answers = await _every_answer(who.writer, book_id, edition_id)
        view = answers[f"/editions/{edition_id}"]
        stored = (await _edition(edition_id)).provider_stop
        page = 2 if stage == "drawing" else None
        assert view["provider_stop"] == {"code": "FREE_NOT_WORKING", "at": stored["at"], "stage": stage, "page": page, "resets_at": None}
        said = NOT_NOW if stage == "drawing" else NOT_NOW_NO_PAGES
        assert (view["error"], view["failed_stage"], view["job"]["error"]) == (said, stage, said)
        assert answers["/books"][0]["latest_edition"]["provider_stop"] == {"code": "FREE_NOT_WORKING"}
        calls = answers[f"/editions/{edition_id}/receipts"]["calls"]
        assert calls
        assert all(set(receipt) <= TOLD and "cost_usd" in receipt for receipt in calls)

        for api in (who.guest, who.other):
            seen = await _get(api, f"/editions/{edition_id}")
            assert (seen["provider_stop"], seen["error"], seen["failed_stage"]) == (None, None, None)
            assert (await api.get(f"/editions/{edition_id}/receipts")).status_code == 404

        # the site owner reads everything, as before
        full = await _get(who.owner, f"/editions/{edition_id}")
        assert full["provider_stop"] == stored and full["failed_stage"] == stage
        receipts = (await _get(who.owner, f"/editions/{edition_id}/receipts"))["calls"]
        refused = next(call for call in receipts if call["state"] == "FAILED")
        assert refused["provider_error"]["code"] == code and refused["error"]["provider_message"]
        assert refused["provider"] == "minimax" and {"model", "cost_basis"} <= set(refused)
        shelf = await _get(who.owner, "/books", scope="public")
        assert shelf[0]["latest_edition"]["provider_stop"] == {"code": code}

        # the answers of the presses: Stop, a Generate and a Resume that find the run at work, and a refused Resume
        stopped = await who.writer.post(f"/editions/{edition_id}/cancel")
        assert stopped.status_code == 200 and _found({"cancel": stopped.json()}) == []
        assert (await who.owner.post(f"/editions/{edition_id}/cancel")).json()["provider_stop"] == stored
        await _rewrite(edition_id, edition={"status": "queued", "updated_at": _now()}, job={"status": "queued"})
        for path in (f"/books/{book_id}/editions", f"/editions/{edition_id}/resume"):
            answer = await who.writer.post(path, json={})
            assert answer.status_code == 200 and answer.json()["already_running"], answer.text
            assert _found({path: answer.json()}) == []
        await _rewrite(edition_id, edition={"status": "failed"}, job={"status": "failed"})
        await _set_used(user, 10)
        refused = await who.writer.post(f"/editions/{edition_id}/resume")
        assert refused.status_code == 409 and _found({"resume": refused.json()}) == []

    _run(tmp_path, monkeypatch, scenario)


def test_a_stop_for_pages_or_the_day_keeps_its_code(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        worker.prices = {(PAGE, 1): 10.0}
        edition_id = await _press(who.writer, book_id)
        await _work()
        stop = (await _get(who.writer, f"/editions/{edition_id}"))["provider_stop"]
        assert set(stop) == {"code", "at", "stage", "page", "resets_at"}
        assert (stop["code"], stop["stage"], stop["page"], stop["resets_at"]) == ("FREE_DAY_CAP", "drawing", 2, _tomorrow())
        assert (await _get(who.writer, "/books"))[0]["latest_edition"]["provider_stop"] == {"code": "FREE_DAY_CAP"}

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


@pytest.mark.parametrize("call, stage", [((READING, None), "understanding"), ((PLAN, None), "plan")])
def test_a_member_reads_one_plain_sentence_and_the_stage(tmp_path, monkeypatch, call, stage):
    async def scenario(who, worker, book_id, user):
        worker.fails = {call: 2}
        edition_id = await _press(who.writer, book_id)
        await _work()
        job = await _job(edition_id)
        for api in (who.writer, who.owner):
            view = await _get(api, f"/editions/{edition_id}")
            assert (view["error"], view["job"]["error"], view["failed_stage"]) == (OUR_FAULT_NO_PAGES, OUR_FAULT_NO_PAGES, stage)
            assert (await _get(api, f"/jobs/{job.id}"))["error"] == OUR_FAULT_NO_PAGES
        assert [e["error"] for e in await _get(who.writer, f"/books/{book_id}/editions")] == [OUR_FAULT_NO_PAGES]
        for api in (who.guest, who.other):
            seen = await _get(api, f"/editions/{edition_id}")
            assert (seen["error"], seen["job"]["error"], seen["failed_stage"]) == (None, None, None)

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("drawn", [0, 1])
def test_a_crash_while_drawing_names_its_stage_and_a_run_that_did_not_fail_names_none(tmp_path, monkeypatch, drawn):
    async def scenario(who, worker, book_id, user):
        from app.jobs import generate

        real, said = generate._store_page_once, OUR_FAULT if drawn else OUR_FAULT_NO_PAGES

        async def broken(page):
            if page.page_number > drawn:
                raise KeyError("render")
            return await real(page)

        monkeypatch.setattr(generate, "_store_page_once", broken)
        edition_id = await _press(who.writer, book_id)
        assert (await _get(who.writer, f"/editions/{edition_id}"))["failed_stage"] is None
        await _work()
        view = await _get(who.writer, f"/editions/{edition_id}")
        assert (view["status"], view["error"], view["failed_stage"]) == ("failed", said, "drawing")
        assert (view["job"]["error"], view["pages_accepted"]) == (said, drawn)

    _run(tmp_path, monkeypatch, scenario)


def _now():
    return datetime.now(timezone.utc)


async def _rewrite(edition_id, *, edition=None, job=None) -> None:
    """Write fields of the stored rows of a run, as an older version or a crash would have left them."""
    from bson import ObjectId

    from app.documents import Edition, GenerationJob

    if edition:
        await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": edition})
    if job:
        await GenerationJob.get_motor_collection().update_many({"edition_id": edition_id}, {"$set": job})


@pytest.mark.parametrize(
    "stored, told",
    [
        ("RuntimeError: plan failed after 2 attempts: the page count is off", "plan failed after 2 attempts: the page count is off"),
        ("RuntimeError: understanding failed after 2 attempts: x", "understanding failed after 2 attempts: x"),
        ("RuntimeError: the parsed source is missing", None),
        ("RuntimeError: Event loop is closed", None),
        ("ServerSelectionTimeoutError: db.internal:27017: connection refused", None),
        ("WorkerNotSent: AGENT_WORKER_TOKEN is not configured for the backend", None),
        ("JSONDecodeError: Expecting value: line 1 column 1 (char 0)", None),
        ("KeyError: 'render'", None),
        ("TimeoutError: ", None),
        ("", None),
        (NOT_NOW, NOT_NOW),
    ],
)
@pytest.mark.parametrize("drawn", [0, 2])
def test_a_member_never_reads_crash_text(tmp_path, monkeypatch, stored, told, drawn):
    async def scenario(who, worker, book_id, user):
        told_ = (OUR_FAULT if drawn else OUR_FAULT_NO_PAGES) if told is None else told
        edition_id = await _press(who.writer, book_id)
        failed = {"status": "failed", "error": stored}
        await _rewrite(edition_id, edition={**failed, "pages_accepted": drawn}, job={**failed, "done": drawn})
        view = await _get(who.writer, f"/editions/{edition_id}")
        assert (view["error"], view["job"]["error"]) == (told_, told_)
        view = await _get(who.owner, f"/editions/{edition_id}")
        assert (view["error"], view["job"]["error"]) == (stored, stored)

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("lane", [None, "owner"])
def test_a_member_reads_nothing_of_the_provider_in_an_old_run(tmp_path, monkeypatch, lane):
    async def scenario(who, worker, book_id, user):
        from app.documents import EditionPage

        worker.refuses = {(PAGE, 2): ("PROVIDER_AUTH", 9)}
        edition_id = await _press(who.writer, book_id)
        await _work()
        words = "MiniMax did not accept the key or the plan: invalid api key."
        events = [{"at": _now(), "stage": "drawing", "message": words}]
        await _rewrite(edition_id, edition={"lane": lane, "error": words}, job={"lane": lane, "error": words, "message": words, "events": events})
        failed = {"status": "failed", "error": {"code": "X", "message": words}}
        await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": failed})

        answers = await _every_answer(who.writer, book_id, edition_id)
        stopped = await who.writer.post(f"/editions/{edition_id}/cancel")
        assert _found(answers | {"cancel": stopped.json()}) == []
        view = answers[f"/editions/{edition_id}"]
        assert view["provider_stop"]["code"] == "FREE_NOT_WORKING" and view["error"] == view["job"]["error"] == OUR_FAULT
        assert all(set(receipt) <= TOLD for receipt in answers[f"/editions/{edition_id}/receipts"]["calls"])
        assert (await _get(who.owner, f"/editions/{edition_id}"))["error"] == words

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_a_reading_that_crashed_says_nothing_of_pages(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import GenerationJob

        job = await GenerationJob.find_one(GenerationJob.kind == "parse", GenerationJob.book_id == book_id)
        # ``done`` of a reading counts the pages of the PDF
        crashed = {"status": "failed", "error": "KeyError: 'text'", "done": 3, "total": 3}
        await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": crashed})
        assert (await _get(who.writer, f"/jobs/{job.id}"))["error"] == OUR_FAULT_NO_PAGES
        assert (await _get(who.owner, f"/jobs/{job.id}"))["error"] == "KeyError: 'text'"

    _run(tmp_path, monkeypatch, scenario)


def test_a_receipt_field_that_nobody_allowed_is_hidden(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        edition_id = await _press(who.writer, book_id)
        await _work()
        receipt = {"goal_type": PAGE, "state": "FAILED", "stop_reason": "provider_error", "something_new": "x"}
        await _rewrite(edition_id, edition={"stage_failures": [receipt]})
        calls = (await _get(who.writer, f"/editions/{edition_id}/receipts"))["calls"]
        assert {"goal_type": PAGE, "state": "FAILED"} in calls and all(set(call) <= TOLD for call in calls)
        calls = (await _get(who.owner, f"/editions/{edition_id}/receipts"))["calls"]
        assert receipt in calls

    _run(tmp_path, monkeypatch, scenario)


def test_the_site_owner_reads_the_stored_words_after_a_press(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        pdf = tmp_path / "own.pdf"
        journey._make_three_chapter_pdf(pdf)
        up = (await who.owner.post("/upload", files={"file": ("own.pdf", pdf.read_bytes(), "application/pdf")})).json()
        await _work()
        generate = f"/books/{up['book']['id']}/editions"
        answer = (await who.owner.post(generate, json={})).json()
        edition_id = answer["edition"]["id"]
        assert answer["job"]["message"] and answer["job"] == (await _get(who.owner, f"/editions/{edition_id}"))["job"]
        stored = "KeyError: 'render'"
        await _rewrite(edition_id, edition={"error": stored}, job={"error": stored})
        for press in (f"/editions/{edition_id}/resume", generate):
            answer = (await who.owner.post(press, json={})).json()
            assert (answer["edition"]["error"], answer["job"]["error"], answer["already_running"]) == (stored, stored, True)

    _run(tmp_path, monkeypatch, scenario)


def test_a_job_taken_while_it_is_counted_does_not_count_itself(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.lanes import queue_ahead

        edition_id = await _press(who.writer, book_id)
        read = await _job(edition_id)
        await _rewrite(edition_id, job={"status": "running"})  # a runner claims it between the read and the count
        assert await queue_ahead(read) == 0

    _run(tmp_path, monkeypatch, scenario)


# --- what a press would be answered ---


def test_preflight_and_the_press_agree_at_the_edges(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import FreeStart, GenerationJob
        from app.preflight import high_cost

        path = f"/books/{book_id}/preflight"
        estimate = await _get(who.writer, path)
        usd = high_cost(estimate["source_words"], estimate["free"]["pages"])

        edition_id = await _press(who.writer, book_id)  # today's start is used
        assert (await who.writer.post(f"/editions/{edition_id}/cancel")).status_code == 200
        busy = GenerationJob(kind="generate", book_id="b" * 24, edition_id="e" * 24, lane="free", started_by=str(user.id))
        await busy.insert()
        assert (await _get(who.writer, path))["free"]["code"] == "ONE_RUN"
        press = await who.writer.post(f"/books/{book_id}/editions", json={})
        assert press.json()["detail"]["code"] == "ONE_RUN"
        await busy.delete()
        await FreeStart.get_motor_collection().delete_many({})

        others = round(10.0 - round(usd, 6), 6)
        await _others_spend(round(others + 0.01, 6))
        assert (await _get(who.writer, path))["free"]["code"] == "FREE_DAY_BUDGET"
        press = await who.writer.post(f"/books/{book_id}/editions", json={})
        assert press.json()["detail"]["code"] == "FREE_DAY_BUDGET"
        await _day(others)
        assert (await _get(who.writer, path))["free"]["can_start"] is True
        await _press(who.writer, book_id)

    _run(tmp_path, monkeypatch, scenario)


YES = {"can_start": True, "code": None, "message": None, "resets_at": None}


async def _day(others: float) -> None:
    """What other free runs spent today, set anew."""
    from app.documents import SpendDay

    mine = {f"runs.{'a' * 24}": {"estimate": 0.0, "spent": round(others, 6), "open": False}}
    await SpendDay.get_motor_collection().update_one({"_id": _now().date().isoformat()}, {"$set": mine}, upsert=True)


async def _spent_by(edition_id) -> float:
    from app.documents import SpendDay

    row = await SpendDay.get_motor_collection().find_one({"_id": _now().date().isoformat()})
    return row["runs"][edition_id]["spent"]


async def _rows() -> list:
    from app.documents import Edition, EditionPage, FreeStart, GenerationJob, SpendDay

    models = (Edition, EditionPage, FreeStart, GenerationJob, SpendDay)
    return [await model.get_motor_collection().find({}).to_list(None) for model in models]


def test_go_on_says_what_resume_would_be_answered(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app import starts
        from app.documents import FreeStart, GenerationJob, LibraryBook

        worker.refuses = {(PAGE, 2): ("PROVIDER_LIMIT", 1)}
        edition_id = await _press(who.writer, book_id)
        path = f"/editions/{edition_id}"
        assert (await _get(who.writer, path))["go_on"] is None  # at work
        await _work()

        async def says(expected):
            before = await _rows()
            assert (await _get(who.writer, path))["go_on"] == expected
            assert (await _get(who.writer, "/books"))[0]["latest_edition"]["go_on"] == expected
            assert await _rows() == before  # asking writes nothing

        async def refused(code, message, resets_at=None):
            await says({"can_start": False, "code": code, "message": message, "resets_at": resets_at})
            press = await who.writer.post(f"{path}/resume")
            assert press.status_code == 409, press.text
            assert press.json()["detail"] == {"code": code, "message": message, "resets_at": resets_at}

        await says(YES)
        for api in (who.owner, who.other, who.guest):
            assert (await _get(api, path))["go_on"] is None
        assert (await _get(who.owner, "/books", scope="public"))[0]["latest_edition"]["go_on"] is None

        await _set_used(user, 10)
        await refused("FREE_PAGES_OUT", "You used your 10 free pages.")
        await _set_used(user, 1)

        busy = GenerationJob(kind="generate", book_id="b" * 24, edition_id="e" * 24, lane="free", started_by=str(user.id))
        await busy.insert()
        await refused("ONE_RUN", "You already have a manga being drawn. Wait until it is done, or stop it.")
        await busy.delete()

        await FreeStart.get_motor_collection().update_many({}, {"$set": {"again": 5}})
        await refused("FREE_AGAIN_TODAY", "You continued a free manga 5 times today. Try again tomorrow.", _tomorrow())
        await FreeStart.get_motor_collection().update_many({}, {"$set": {"again": 0}})

        book = await LibraryBook.find_one({})
        usd = await starts.cost_of_the_rest(await _edition(edition_id), book, 9)
        fits = round(10.0 - round(usd, 6) - await _spent_by(edition_id), 6)
        await _day(fits + 0.01)
        await refused("FREE_DAY_BUDGET", "Free pages are used up for today.", _tomorrow())

        _making(monkeypatch, "owner")
        await says({"can_start": False, "code": None, "message": None, "resets_at": None})
        _making(monkeypatch, "open")

        await _day(fits)
        await says(YES)
        assert (await who.writer.post(f"{path}/resume")).status_code == 200

    _run(tmp_path, monkeypatch, scenario, PAGE_CONCURRENCY="1")


def test_go_on_counts_what_the_runs_at_work_may_still_spend(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app import starts
        from app.documents import LibraryBook, SpendDay

        edition_id = await _press(who.writer, book_id)
        await _work()
        await _rewrite(edition_id, edition={"status": "failed"})
        await _drop_page(edition_id, 3)
        path, day = f"/editions/{edition_id}", SpendDay.get_motor_collection()

        async def another_run(estimate):
            """It is at work: it has spent a cent, and its hold is for so much."""
            at_work = {f"runs.{'b' * 24}": {"estimate": round(estimate, 6), "spent": 0.01, "open": True}}
            await day.update_one({"_id": _now().date().isoformat()}, {"$set": at_work}, upsert=True)

        usd = await starts.cost_of_the_rest(await _edition(edition_id), await LibraryBook.find_one({}), 7)
        assert usd > 0
        fits = round(10.0 - round(usd, 6) - await _spent_by(edition_id), 6)
        await another_run(fits + 0.01)
        assert (await _get(who.writer, path))["go_on"]["code"] == "FREE_DAY_BUDGET"
        assert (await _get(who.writer, "/books"))[0]["latest_edition"]["go_on"]["code"] == "FREE_DAY_BUDGET"
        press = await who.writer.post(f"{path}/resume")
        assert press.status_code == 409 and press.json()["detail"]["code"] == "FREE_DAY_BUDGET", press.text
        await another_run(fits)
        assert (await _get(who.writer, path))["go_on"] == YES
        assert (await who.writer.post(f"{path}/resume")).status_code == 200

    _run(tmp_path, monkeypatch, scenario)


async def _drop_page(edition_id, number) -> None:
    """One page of a manga that was drawn is missing after all."""
    from app.documents import EditionPage

    missing = {"status": "pending", "svg": None, "attempts": 0}
    await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": number}, {"$set": missing})


@pytest.mark.parametrize("status", ["complete", "completed_with_failures"])
def test_go_on_of_a_manga_with_every_page_is_about_one_page_drawn_again(tmp_path, monkeypatch, status):
    """The second has every page too: something of the book is in none of them."""

    async def scenario(who, worker, book_id, user):
        from app.documents import LibraryBook
        from app.preflight import high_cost

        edition_id = await _press(who.writer, book_id)
        await _work()
        path = f"/editions/{edition_id}"
        view = await _get(who.writer, path)
        assert (view["status"], view["pages_accepted"], view["page_total"]) == ("complete", 3, 3)
        await _rewrite(edition_id, edition={"status": status})
        assert (await _get(who.writer, path))["go_on"] == YES
        on_the_shelf = (await _get(who.writer, "/books"))[0]["latest_edition"]["go_on"]
        assert on_the_shelf == (None if status == "complete" else YES)  # the card of a complete one has no such press

        book = await LibraryBook.find_one({})
        fits = round(10.0 - round(high_cost(book.word_count, 1, reading=False), 6) - await _spent_by(edition_id), 6)
        await _day(fits + 0.01)
        assert (await _get(who.writer, path))["go_on"]["code"] == "FREE_DAY_BUDGET"
        press = await who.writer.post(f"{path}/pages/1/redraw")
        assert press.json()["detail"]["code"] == "FREE_DAY_BUDGET", press.text
        await _day(fits)
        assert (await _get(who.writer, path))["go_on"] == YES
        assert (await who.writer.post(f"{path}/pages/1/redraw")).status_code == 200

    _run(tmp_path, monkeypatch, scenario)


def test_an_approval_is_not_one_of_the_times_a_day(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import FreeStart

        edition_id = await _press(who.writer, book_id, review_plan=True)
        await _work()
        await FreeStart.get_motor_collection().update_many({}, {"$set": {"again": 5}})
        assert (await _get(who.writer, f"/editions/{edition_id}"))["go_on"] == YES
        assert (await who.writer.post(f"/editions/{edition_id}/approve-plan")).status_code == 200

    _run(tmp_path, monkeypatch, scenario)


def test_a_shelf_with_nothing_stopped_reads_no_more_than_before(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.documents import Edition, LibraryBook

        for n in range(50):
            book = LibraryBook(title=f"Book {n}", pdf_hash=f"h{n}", pdf_path="x", status="parsed", owner_id=str(user.id))
            await book.insert()
            await Edition(book_id=str(book.id), status="complete", lane="free", started_by=str(user.id)).insert()
        db = LibraryBook.get_motor_collection().database
        await db.command("profile", 2)
        shelf = await _get(who.writer, "/books")
        await db.command("profile", 0)
        assert len(shelf) == 51
        seen = {row["ns"].split(".", 1)[1] for row in await db["system.profile"].find({}).to_list(None)}
        assert {"library_books", "editions"} <= seen
        assert seen <= {"library_books", "editions", "users", "sessions", "system.profile"}, seen

    _run(tmp_path, monkeypatch, scenario)
