"""What the screens are told about free pages, the line of the free lane, and why a free run stopped: each as a guest,
the writer (the member whose book it is), another member and the site owner. A view reads and writes nothing.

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
from test_free_run import OUR_FAULT, PAGE, PLAN, READING, Worker, _edition, _others_spend, _press, _set_used, _work

pytestmark = journey.pytestmark

NOT_NOW = "PanelSummary could not draw right now. The pages drawn so far stay. Try again later."
PROVIDER_WORDS = ("MiniMax", "Token Plan", "credits", "invalid api key")


def _run(tmp_path, monkeypatch, scenario, **env):
    """``scenario(who, worker, book_id, user)``: ``who`` has a client each for the guest, the writer, another member and
    the site owner. The book is the writer's, parsed and public."""
    from app.jobs import generate

    _quick(monkeypatch)
    monkeypatch.setattr(journey, "FakeWorker", Worker)
    monkeypatch.setattr(generate, "CANCEL_TRACE_WAIT_SECONDS", 0.2)

    async def main(owner_api, worker, _book):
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
        high = estimate["estimated_manga_pages"]["high"]
        yes = {"pages": high, "can_start": True, "code": None, "message": None, "resets_at": None}
        assert estimate["free"] == yes
        assert (await _get(who.writer, path, section_ids="s1"))["free"]["can_start"] is True
        assert (await _get(who.owner, path))["free"] is None
        for api in (who.guest, who.other):
            assert (await api.get(path)).status_code == 404
        assert await _money_and_starts() == [[], []]

        async def refused(code, message, *, pages=high, resets_at=None):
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
        await queue({"ahead": 0, "closed": True})
        _making(monkeypatch, "open")
        await queue(None)  # the next runner takes it up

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
    """Every GET that says something about this run, for this person. What they may not see is a 404 and is left out."""
    job_id = (await _edition(edition_id)).job_id
    paths = [
        "/auth/me",
        "/status",
        "/books",
        "/books?scope=public",
        f"/books/{book_id}",
        f"/books/{book_id}/preflight",
        f"/books/{book_id}/parts",
        f"/books/{book_id}/editions",
        f"/editions/{edition_id}",
        f"/editions/{edition_id}/pages/1",
        f"/editions/{edition_id}/pages/2",
        f"/editions/{edition_id}/receipts",
        f"/jobs/{job_id}",
    ]
    answers = {}
    for path in paths:
        answer = await api.get(path)
        assert answer.status_code in (200, 404), f"{path}: {answer.status_code}"
        answers[path] = answer.json()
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
        assert (view["error"], view["failed_stage"], view["job"]["error"]) == (NOT_NOW, stage, NOT_NOW)
        assert answers["/books"][0]["latest_edition"]["provider_stop"] == {"code": "FREE_NOT_WORKING"}
        calls = answers[f"/editions/{edition_id}/receipts"]["calls"]
        assert calls
        hidden = {"provider_error", "error", "last_output_excerpt", "cost_basis", "provider", "model"}
        assert all(not hidden & set(receipt) and "cost_usd" in receipt for receipt in calls)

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
            assert (view["error"], view["job"]["error"], view["failed_stage"]) == (OUR_FAULT, OUR_FAULT, stage)
            assert (await _get(api, f"/jobs/{job.id}"))["error"] == OUR_FAULT
        assert [e["error"] for e in await _get(who.writer, f"/books/{book_id}/editions")] == [OUR_FAULT]
        for api in (who.guest, who.other):
            seen = await _get(api, f"/editions/{edition_id}")
            assert (seen["error"], seen["job"]["error"], seen["failed_stage"]) == (None, None, None)

    _run(tmp_path, monkeypatch, scenario)


@pytest.mark.parametrize("stored, told", [("RuntimeError: it broke", "it broke"), (OUR_FAULT, OUR_FAULT), (None, None)])
def test_an_older_error_is_told_without_its_class_name(stored, told):
    """Runs from before free pages have the class in it. The site owner reads all of it."""
    from app.api.editions import _told_error

    assert (_told_error(stored, site_owner=False), _told_error(stored, site_owner=True)) == (told, stored)


def test_a_crash_while_drawing_names_its_stage_and_a_run_that_did_not_fail_names_none(tmp_path, monkeypatch):
    async def scenario(who, worker, book_id, user):
        from app.jobs import generate

        async def broken(*args, **kwargs):
            raise KeyError("render")

        monkeypatch.setattr(generate, "_store_free_page", broken)
        edition_id = await _press(who.writer, book_id)
        assert (await _get(who.writer, f"/editions/{edition_id}"))["failed_stage"] is None
        await _work()
        view = await _get(who.writer, f"/editions/{edition_id}")
        assert (view["status"], view["error"], view["failed_stage"]) == ("failed", OUR_FAULT, "drawing")

    _run(tmp_path, monkeypatch, scenario)
