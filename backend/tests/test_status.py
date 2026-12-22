"""``GET /status``: worker readiness, runner heartbeat, models, limits, and no secret (D25).

The worker is a fake app over real HTTP. No test calls a model. Needs a MongoDB at
$TEST_MONGODB_URL (skipped when none is reachable); the database is a throwaway one.
"""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from datetime import timedelta

from fastapi import FastAPI
from fastapi.responses import JSONResponse

import test_generate_journey as journey
from test_preflight import _env, needs_mongo
from helpers import api_client, make_user, sign_in

SECRET_NAME = re.compile(r"key|token|secret|password|passwd|credential|auth|url|uri|mongo", re.IGNORECASE)
ALLOWED_NAMES = {"key_set", "replay"}  # a boolean: says that a key exists, never the key


_PEOPLE = {"owner": {"email": "owner@example.test"}, "member": {"email": "reader@example.test"}}


def _worker(ready: bool | None, extra: dict | None = None) -> FastAPI:
    """A fake worker. ``ready`` None = no /readyz route at all (an old worker)."""
    app = FastAPI()
    if ready is not None:

        @app.get("/readyz")
        async def readyz():
            body = {"ready": ready, "active_runs": 0, **(extra or {})}
            return JSONResponse(body, status_code=200 if ready else 503)  # the real worker answers 503 without a key

    return app


def _names(value, path=""):
    """Every key name in a JSON value."""
    if isinstance(value, dict):
        for key, inner in value.items():
            yield key
            yield from _names(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _names(inner)


async def _status(app_under_test, who="owner", **_):
    """GET /status as the site owner (the default), as a member or as a guest."""
    from app.documents import User

    token = None
    if who != "guest":
        person = _PEOPLE[who]
        user = await User.find_one(User.email == person["email"]) or await make_user(who)
        token = await sign_in(user)
    async with api_client(app_under_test, token=token) as api:
        return (await api.get("/status")).json()


def _with_stack(tmp_path, monkeypatch, worker_app, scenario, port=None, **env):
    server = None
    if worker_app is not None:
        port = journey._free_port()
        server = journey._serve(worker_app, port)
    elif port is None:
        port = journey._free_port()  # nothing listens here: the worker is down
    db_name = f"ps_status_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, worker_port=port, **{"OWNER_EMAIL": "owner@example.test", **env})

    async def main():
        from app.db import init_db
        from app.main import app

        client_db = await init_db()
        try:
            await scenario(app)
        finally:
            await client_db.drop_database(db_name)

    from app import db as db_module
    from app.settings import get_settings

    try:
        asyncio.run(main())
    finally:
        if server:
            server.should_exit = True
        get_settings.cache_clear()
        db_module._client = None


@needs_mongo
def test_worker_up_with_key(tmp_path, monkeypatch):
    async def scenario(app):
        body = await _status(app)
        assert body["worker"] == {"reachable": True, "key_set": True, "replay": False}
        assert body["api"] == "ok" and body["version"] == "0.3.0"

    _with_stack(tmp_path, monkeypatch, _worker(True), scenario)


@needs_mongo
def test_worker_up_without_key(tmp_path, monkeypatch):
    async def scenario(app):
        assert (await _status(app))["worker"] == {"reachable": True, "key_set": False, "replay": False}

    _with_stack(tmp_path, monkeypatch, _worker(False), scenario)


@needs_mongo
def test_replay_worker_is_replay_and_has_no_key_set(tmp_path, monkeypatch):
    async def scenario(app):
        body = await _status(app)
        assert body["worker"] == {"reachable": True, "key_set": False, "replay": True}
        assert not SECRET_NAME.search("replay")  # the new field name is not secret-looking
        assert set(_names(body)) >= {"replay"}

    _with_stack(tmp_path, monkeypatch, _worker(True, {"replay": True}), scenario)


@needs_mongo
def test_replay_flag_needs_a_ready_worker(tmp_path, monkeypatch):
    async def scenario(app):
        assert (await _status(app))["worker"] == {"reachable": True, "key_set": False, "replay": False}

    _with_stack(tmp_path, monkeypatch, _worker(False, {"replay": True}), scenario)


@needs_mongo
def test_worker_down(tmp_path, monkeypatch):
    async def scenario(app):
        assert (await _status(app))["worker"] == {"reachable": False, "key_set": False, "replay": False}

    _with_stack(tmp_path, monkeypatch, None, scenario)


@needs_mongo
def test_an_old_worker_without_readyz_has_no_key_set(tmp_path, monkeypatch):
    async def scenario(app):
        assert (await _status(app))["worker"] == {"reachable": True, "key_set": False, "replay": False}

    _with_stack(tmp_path, monkeypatch, _worker(None), scenario)


@needs_mongo
def test_a_slow_worker_is_cut_off_after_two_seconds(tmp_path, monkeypatch):
    app = FastAPI()

    @app.get("/readyz")
    async def readyz():
        await asyncio.sleep(5)
        return {"ready": True}

    async def scenario(api_app):
        loop = asyncio.get_running_loop()
        started = loop.time()
        body = await _status(api_app)
        assert body["worker"] == {"reachable": False, "key_set": False, "replay": False}
        assert loop.time() - started < 4.5

    _with_stack(tmp_path, monkeypatch, app, scenario)


@needs_mongo
def test_runner_heartbeat_fresh_stale_and_missing(tmp_path, monkeypatch):
    async def scenario(app):
        from app.documents import RunnerHeartbeat, utcnow
        from app.jobs.runner import beat_runner

        assert (await _status(app))["runner"] == {"running": False, "last_seen": None}  # no runner ever ran

        await beat_runner()
        await beat_runner()  # one document, updated in place
        assert await RunnerHeartbeat.find_all().count() == 1
        fresh = (await _status(app))["runner"]
        assert fresh["running"] is True and fresh["last_seen"]

        # POLL 1.5 s: 3 polls + 5 s = 9.5 s. A beat 60 s old means the runner stopped.
        await RunnerHeartbeat.get_motor_collection().update_one({"key": "runner"}, {"$set": {"at": utcnow() - timedelta(seconds=60)}})
        stale = (await _status(app))["runner"]
        assert stale["running"] is False and stale["last_seen"]
        just_inside = utcnow() - timedelta(seconds=8)
        await RunnerHeartbeat.get_motor_collection().update_one({"key": "runner"}, {"$set": {"at": just_inside}})
        assert (await _status(app))["runner"]["running"] is True

    _with_stack(tmp_path, monkeypatch, _worker(True), scenario, JOB_POLL_SECONDS="1.5")


@needs_mongo
def test_models_limits_and_plan_review_default_equal_the_settings(tmp_path, monkeypatch):
    async def scenario(app):
        from app.settings import get_settings

        s = get_settings()
        body = await _status(app)
        assert body["models"] == [
            {"step": "understanding", "model": s.understanding_model, "thinking": s.understanding_thinking},
            {"step": "plan", "model": s.plan_model, "thinking": s.plan_thinking},
            {"step": "pages", "model": s.page_model, "thinking": s.page_thinking},
        ]
        assert body["limits"] == {
            "max_pdf_size_mb": s.max_pdf_size_mb, "max_pdf_pages": s.max_pdf_pages, "max_source_words": s.max_source_words,
            "page_attempts": s.page_attempts, "page_concurrency": s.page_concurrency,
        }
        assert body["limits"]["max_pdf_pages"] == 75 and body["limits"]["max_source_words"] == 17500
        assert body["plan_review_default"] is False
        assert list(body) == ["api", "version", "runner", "worker", "models", "limits", "plan_review_default", "free_today"]

    _with_stack(tmp_path, monkeypatch, _worker(True), scenario)


@needs_mongo
def test_the_response_has_no_secret(tmp_path, monkeypatch):
    token = "tok-" + "x" * 40
    atlas = "mongodb+srv://owner:hunter2@cluster0.example.mongodb.net/prod"

    async def scenario(app):
        text = json.dumps(await _status(app))
        names = set(_names(json.loads(text)))
        suspicious = {n for n in names if SECRET_NAME.search(n) and n not in ALLOWED_NAMES}
        assert not suspicious, f"secret-looking field names in /status: {sorted(suspicious)}"
        # No secret VALUE either: not the service token, not the database URL, not what the worker's body held.
        for value in (token, "hunter2", "mongodb", "sk-live-SECRET", "MINIMAX"):
            assert value not in text
        assert "127.0.0.1" not in text  # no URL at all
        key_set = json.loads(text)["worker"]["key_set"]
        assert key_set is True and isinstance(key_set, bool)

    # The fake worker's /readyz body even carries a key. /status must not pass it on.
    _with_stack(
        tmp_path, monkeypatch, _worker(True, {"api_key": "sk-live-SECRET", "minimax_api_key": "sk-live-SECRET"}), scenario,
        AGENT_WORKER_TOKEN=token, MONGODB_URL=atlas.replace("mongodb+srv://owner:hunter2@cluster0.example.mongodb.net/prod", journey.MONGO_URL),
    )


@needs_mongo
def test_a_guest_and_a_member_get_only_what_their_screens_need(tmp_path, monkeypatch):
    async def scenario(app):
        from app.settings import get_settings

        s = get_settings()
        full = await _status(app, "owner")
        assert set(full) == {"api", "version", "runner", "worker", "models", "limits", "plan_review_default", "free_today"}
        for who in ("guest", "member"):
            body = await _status(app, who)
            # kept: that the server answers, the limits the landing and upload screens quote, the plan review default
            assert body == {"api": "ok", "reduced": True, "limits": full["limits"], "plan_review_default": False}, who
            assert body["limits"]["max_pdf_pages"] == s.max_pdf_pages
            # dropped: the version, the runner, the worker (and with it key_set and replay) and every model name
            text = json.dumps(body)
            for word in ("key_set", "replay", "runner", "worker", "models", "model", "last_seen", "version", "free_today", "spent_usd"):
                assert word not in text, (who, word)
        assert "reduced" not in full  # the site owner's body is the full one

    _with_stack(tmp_path, monkeypatch, _worker(True), scenario)


@needs_mongo
def test_the_reduced_status_does_not_ask_the_worker(tmp_path, monkeypatch):
    """Guests poll /status. The reduced answer must not ask the worker or read the runner, whatever the worker does
    (a missing worker fails fast and would hide a call, so the calls themselves are counted)."""

    async def scenario(app):
        from app.api import status as status_module

        calls = []

        async def counted_worker(settings):
            calls.append("worker")
            return {"reachable": False, "key_set": False, "replay": False}

        async def counted_runner(settings):
            calls.append("runner")
            return {"running": False, "last_seen": None}

        monkeypatch.setattr(status_module, "worker_state", counted_worker)
        monkeypatch.setattr(status_module, "runner_state", counted_runner)
        for who in ("guest", "member"):
            body = await _status(app, who)
            assert body["api"] == "ok" and "worker" not in body, who
        assert calls == [], f"the reduced status asked the inside of the server: {calls}"
        await _status(app, "owner")  # the counters do count: the full answer asks both
        assert sorted(calls) == ["runner", "worker"]

    _with_stack(tmp_path, monkeypatch, None, scenario)


@needs_mongo
def test_the_site_owner_is_told_what_free_runs_cost_today(tmp_path, monkeypatch):
    async def scenario(app):
        from app.documents import SpendDay, utcnow
        from app.free_pages import hold, settle, spend, utc_day

        now = utcnow()
        nothing = {"day": utc_day(now), "spent_usd": 0.0, "held_usd": 0.0, "cap_usd": 4.5, "runs": 0}
        assert (await _status(app))["free_today"] == nothing
        assert await SpendDay.get_motor_collection().count_documents({}) == 0  # reading makes no row

        assert await hold("a" * 24, 1.0, now)
        await spend("a" * 24, 0.25, now)  # open: 0.75 of its hold is still set aside
        assert await hold("b" * 24, 0.5, now)
        await spend("b" * 24, 0.1, now)
        await settle("b" * 24)  # over: only what it spent
        assert await hold("c" * 24, 0.5, now)
        await settle("c" * 24)  # over before any call: not a run of the day
        assert (await _status(app))["free_today"] == {**nothing, "spent_usd": 0.35, "held_usd": 0.75, "runs": 2}
        for who in ("guest", "member"):
            assert "free_today" not in await _status(app, who), who

    _with_stack(tmp_path, monkeypatch, _worker(True), scenario, FREE_DAILY_USD="4.5")
