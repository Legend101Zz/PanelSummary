"""The lanes of the job runner (v0.4 step 3b, task 1): each lane has its own slots, the owner goes first and a free
run waits for the owner and for open making.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import timedelta

import pytest

import test_generate_journey as journey
from helpers import api_client, claim_next, make_user, run_scenario, sign_in
from test_preflight import needs_mongo


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_lanes", **{"MAKING": "open", **env})


async def _add(lane, *, minutes_ago: float = 0, **fields):
    """A generate job of a lane (``None``: from before lanes), or with ``kind="parse"`` a reading."""
    from app.documents import GenerationJob, utcnow

    created = utcnow() - timedelta(minutes=minutes_ago)
    # each of another person: one person has one run at a time in the free lane and in the own-key lane
    values = {"kind": "generate", "book_id": "0" * 24, "lane": lane, "started_by": uuid.uuid4().hex, "created_at": created, **fields}
    job = GenerationJob(**values)
    await job.insert()
    return job


async def _status(job) -> str:
    from app.documents import GenerationJob

    return (await GenerationJob.get(job.id)).status


class _Runs:
    """Stands in for ``execute``: a claimed job stays at work until the test ends it, and then says it succeeded."""

    def __init__(self, monkeypatch):
        from app.jobs import runner

        self.running: dict[asyncio.Task, str] = {}
        self.started: list = []
        self._ends: dict = {}
        monkeypatch.setattr(runner, "execute", self._execute)

    async def _execute(self, job):
        from app.jobs.runner import finish

        self.started.append(job.id)
        end = self._ends.setdefault(job.id, asyncio.Event())
        await end.wait()
        await finish(job.id, "succeeded", "Done")

    async def turn(self) -> bool:
        from app.jobs.runner import fill_slots

        claimed = await fill_slots(self.running)
        await asyncio.sleep(0)  # the new tasks start
        return claimed

    async def end(self, job) -> None:
        self._ends.setdefault(job.id, asyncio.Event()).set()
        for _ in range(500):
            if await _status(job) == "succeeded":
                break
            await asyncio.sleep(0.01)
        await asyncio.sleep(0)  # the task itself is over

    async def stop(self) -> None:
        for task in self.running:
            task.cancel()
        await asyncio.gather(*self.running, return_exceptions=True)


@needs_mongo
def test_the_owners_job_is_claimed_before_an_older_free_one(monkeypatch, tmp_path):
    async def scenario():
        runs = _Runs(monkeypatch)
        free = await _add("free", minutes_ago=10)
        owners = await _add("owner", minutes_ago=1)
        assert await runs.turn() is True
        assert runs.started == [owners.id]
        assert await _status(free) == "queued"
        assert await runs.turn() is False
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_each_lane_has_its_own_slots(monkeypatch, tmp_path):
    async def scenario():
        from app.lanes import SLOTS

        assert list(SLOTS.items()) == [("owner", 2), ("parse", 2), ("own_key", 2), ("free", 1)]
        runs = _Runs(monkeypatch)
        # no owner job yet, or the free one would have to wait for it
        free = [await _add("free", minutes_ago=30 - n) for n in range(2)]
        own_key = [await _add("own_key", minutes_ago=20 - n) for n in range(3)]
        parse = [await _add(None, kind="parse", minutes_ago=10 - n) for n in range(3)]
        assert await runs.turn() is True
        assert set(runs.started) == {j.id for j in (free[0], *own_key[:2], *parse[:2])}
        # the owner's two run beside them; a job from before lanes is one of the owner's
        owners = [await _add(lane, minutes_ago=3 - n) for n, lane in enumerate(["owner", None, "owner"])]
        assert await runs.turn() is True
        assert set(runs.started) == {j.id for j in (free[0], *own_key[:2], *parse[:2], *owners[:2])}
        assert sorted(runs.running.values()) == ["free", "own_key", "own_key", "owner", "owner", "parse", "parse"]
        assert [await _status(j) for j in (free[1], own_key[2], parse[2], owners[2])] == ["queued"] * 4
        assert await runs.turn() is False
        # a slot that is given back is filled from its own lane
        await runs.end(parse[0])
        assert await runs.turn() is True
        assert runs.started[-1] == parse[2].id
        assert await _status(owners[2]) == "queued"
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_free_job_waits_for_the_owner(monkeypatch, tmp_path):
    async def scenario():
        runs = _Runs(monkeypatch)
        owners = await _add("owner")
        free = await _add("free", minutes_ago=10)
        await runs.turn()
        assert await runs.turn() is False  # the owner's job is running
        assert await _status(free) == "queued"
        await runs.end(owners)
        assert await runs.turn() is True
        assert runs.started == [owners.id, free.id]
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_free_job_waits_while_an_owner_job_is_only_queued(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import claim_job
        from app.lanes import claimable

        free = await _add("free", minutes_ago=10)
        assert await claimable("free") is True
        for lane in ("owner", None):
            owners = await _add(lane)
            assert await claimable("free") is False
            assert await claim_job("free") is None
            assert all([await claimable(name) for name in ("owner", "parse", "own_key")])
            await owners.delete()
        # a reading and an own-key run are not the owner's
        await _add(None, kind="parse")
        await _add("own_key")
        assert (await claim_job("free")).id == free.id

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_job_whose_lease_ran_out_is_claimed_again_in_its_own_lane(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import utcnow
        from app.jobs.runner import claim_job
        from app.lanes import SLOTS

        for lane, kind in (("owner", "generate"), (None, "parse"), ("own_key", "generate"), ("free", "generate")):
            name = "parse" if kind == "parse" else lane
            job = await _add(lane, kind=kind, status="running", attempts=1, lease_expires_at=utcnow() - timedelta(minutes=1))
            for other in SLOTS:
                if other != name:
                    assert await claim_job(other) is None, (name, other)
            again = await claim_job(name)
            assert again.id == job.id and again.attempts == 2
            assert await claim_job(name) is None  # its lease is good again
            await again.delete()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_no_free_job_is_claimed_while_making_is_closed(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, utcnow
        from app.settings import get_settings

        runs = _Runs(monkeypatch)
        free = await _add("free", minutes_ago=10)
        left = await _add("free", minutes_ago=20, status="running", lease_expires_at=utcnow() - timedelta(minutes=1))
        before = [(await GenerationJob.get(j.id)).model_dump() for j in (free, left)]
        assert await runs.turn() is False
        assert [(await GenerationJob.get(j.id)).model_dump() for j in (free, left)] == before  # nothing is written
        monkeypatch.setattr(get_settings(), "making", "open")
        assert await runs.turn() is True
        assert runs.started == [left.id]  # they kept their places
        await runs.end(left)
        assert await runs.turn() is True
        assert runs.started == [left.id, free.id]
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario, MAKING="owner")


@needs_mongo
def test_how_many_are_ahead_in_the_queue(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import claim_job
        from app.lanes import queue_ahead

        free = [await _add("free", minutes_ago=30 - n) for n in range(3)]
        assert [await queue_ahead(j) for j in free] == [0, 1, 2]
        # other lanes and finished jobs are not ahead
        await _add("own_key", minutes_ago=60)
        await _add(None, kind="parse", minutes_ago=60)
        await _add("owner", minutes_ago=60, status="succeeded")
        await _add("free", minutes_ago=60, status="failed")
        assert [await queue_ahead(j) for j in free] == [0, 1, 2]
        # the owner's are, queued and running, though they came later
        await _add("owner")
        running = await _add(None, status="running")
        assert [await queue_ahead(j) for j in free] == [2, 3, 4]
        assert await queue_ahead(running) is None
        # a running free job is ahead of every waiting one
        await _add("free", status="running")
        assert await queue_ahead(free[0]) == 3

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_queue_of_the_other_lanes_is_their_own(monkeypatch, tmp_path):
    async def scenario():
        from app.lanes import queue_ahead

        await _add("free", minutes_ago=60)
        for lane, kind in (("owner", "generate"), ("own_key", "generate"), (None, "parse")):
            first = await _add(lane, kind=kind, minutes_ago=2)
            second = await _add(lane, kind=kind, minutes_ago=1)
            assert [await queue_ahead(first), await queue_ahead(second)] == [0, 1], (lane, kind)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_reading_is_claimed_while_every_drawing_slot_is_taken(monkeypatch, tmp_path):
    async def scenario():
        runs = _Runs(monkeypatch)
        await _add("free")
        for _ in range(2):
            await _add("own_key")
        await runs.turn()
        for _ in range(2):
            await _add("owner")
        await runs.turn()
        assert len(runs.started) == 5
        reading = await _add(None, kind="parse")
        assert await runs.turn() is True
        assert runs.started[-1] == reading.id
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("who", ["one-person", None], ids=["one person", "nobody is named"])
def test_the_pdfs_of_one_person_do_not_hold_back_anothers(monkeypatch, tmp_path, who):
    """Two readings at once, and the next one is of a person who has none at work. Readings that name nobody count as
    one person's."""

    async def scenario():
        from app.documents import GenerationJob

        runs = _Runs(monkeypatch)
        heavy = [await _add(None, kind="parse", started_by=who, minutes_ago=60 - n) for n in range(5)]
        if who is None:  # from before the field, too
            await GenerationJob.get_motor_collection().update_many({"_id": {"$in": [heavy[0].id, heavy[3].id]}}, {"$unset": {"started_by": ""}})
        assert await runs.turn() is True
        assert runs.started == [heavy[0].id, heavy[1].id]  # nobody else waits: both places are theirs
        another = [await _add(None, kind="parse", started_by="another", minutes_ago=5 - n) for n in range(2)]
        third = await _add(None, kind="parse", started_by="a-third", minutes_ago=1)
        assert await runs.turn() is False
        await runs.end(heavy[1])
        assert await runs.turn() is True
        assert runs.started[2:] == [another[0].id]
        await runs.end(another[0])
        assert await runs.turn() is True
        assert runs.started[3:] == [another[1].id]  # they have none at work now, and waited longer than the third
        await runs.end(heavy[0])
        assert await runs.turn() is True
        assert runs.started[4:] == [heavy[2].id]  # nor has the first person, who has waited longest of all
        await runs.end(another[1])
        assert await runs.turn() is True
        assert runs.started[5:] == [third.id]
        await runs.end(third)
        assert await runs.turn() is True
        assert runs.started[6:] == [heavy[3].id]  # nobody else is left: the oldest, though one of theirs is at work
        await runs.stop()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_whose_reading_is_at_work(monkeypatch, tmp_path):
    """One that a dead runner left behind is not at work, one that this process still works on is; and only readings
    count, not a manga that is drawn."""

    async def scenario():
        from app.documents import utcnow
        from app.jobs import runner

        past, ahead = utcnow() - timedelta(minutes=1), utcnow() + timedelta(minutes=5)
        left = await _add(None, kind="parse", started_by="a", minutes_ago=50, status="running", lease_expires_at=past)
        second = await _add(None, kind="parse", started_by="a", minutes_ago=40)
        await _add("own_key", started_by="b", minutes_ago=90, status="running", lease_expires_at=ahead)
        of_b = await _add(None, kind="parse", started_by="b", minutes_ago=30)
        assert (await runner.claim_job("parse")).id == left.id  # the oldest, and nobody is at work on it
        assert (await runner.claim_job("parse")).id == of_b.id  # now a has one at work; b's drawing is no reading
        assert (await runner.claim_job("parse")).id == second.id
        assert await runner.claim_job("parse") is None

        # its lease ran out, but this process has not let go of it
        held = await _add(None, kind="parse", started_by="c", minutes_ago=20, status="running", lease_expires_at=past)
        monkeypatch.setattr(runner, "_at_work", {held.id})
        waiting = await _add(None, kind="parse", started_by="c", minutes_ago=15)
        of_d = await _add(None, kind="parse", started_by="d", minutes_ago=10)
        assert [(await runner.claim_job("parse")).id for _ in range(2)] == [of_d.id, waiting.id]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_only_readings_go_in_turn(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import utcnow
        from app.jobs.runner import claim_job

        good = utcnow() + timedelta(minutes=5)
        await _add(None, kind="parse", started_by="a", status="running", lease_expires_at=good)
        first = [await _add("owner", started_by="a", minutes_ago=10 - n) for n in range(2)]
        await _add("owner", started_by="b")
        assert [(await claim_job("owner")).id for _ in range(2)] == [job.id for job in first]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_waiting_lane_gives_out_only_a_stopped_job_that_was_left_behind(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import GenerationJob, utcnow
        from app.jobs.runner import claim_job
        from app.settings import get_settings

        past, ahead = utcnow() - timedelta(minutes=1), utcnow() + timedelta(minutes=1)
        others = [
            await _add("free", minutes_ago=50),
            await _add("free", minutes_ago=40, status="running", lease_expires_at=past),
            await _add("free", minutes_ago=30, status="running", lease_expires_at=ahead, cancel_requested=True),  # its runner is alive
        ]
        stopped = await _add("free", minutes_ago=1, status="running", lease_expires_at=past, cancel_requested=True)
        before = [(await GenerationJob.get(j.id)).model_dump() for j in others]
        assert (await claim_job("free")).id == stopped.id  # making is closed
        assert await claim_job("free") is None
        monkeypatch.setattr(get_settings(), "making", "open")
        await _add("owner")
        again = await _add("free", status="running", lease_expires_at=past, cancel_requested=True)
        assert (await claim_job("free")).id == again.id  # the owner's run is in the way
        assert await claim_job("free") is None
        assert [(await GenerationJob.get(j.id)).model_dump() for j in others] == before

    _run(monkeypatch, tmp_path, scenario, MAKING="owner")


@needs_mongo
@pytest.mark.parametrize("in_the_way", ["making is closed", "the owner draws"])
def test_stop_ends_a_free_run_that_a_dead_runner_left_behind(monkeypatch, tmp_path, in_the_way):
    """From the press of Stop to the cancelled edition, without one call to the worker."""

    async def scenario(_owner_api, worker, _book):
        from app.documents import Edition, EditionPage, GenerationJob, utcnow
        from app.jobs.runner import execute, fill_slots
        from app.main import app
        from app.settings import get_settings

        member = await make_user("member")
        pdf = tmp_path / "theirs.pdf"
        journey._make_pdf(pdf)
        async with api_client(app, token=await sign_in(member)) as api:
            up = (await api.post("/upload", files={"file": ("theirs.pdf", pdf.read_bytes(), "application/pdf")})).json()
            await execute(await claim_next())
            worker.fail_pages.add(2)
            edition_id = await journey._drive(api, up["book"]["id"])

            # As a runner that died while it drew page 2 would leave it
            job = await GenerationJob.find_one(GenerationJob.edition_id == edition_id)
            assert job.lane == "free"
            await GenerationJob.get_motor_collection().update_one(
                {"_id": job.id},
                {"$set": {"status": "running", "lease_owner": "gone:1", "lease_expires_at": utcnow() - timedelta(minutes=1), "finished_at": None}},
            )
            await Edition.get_motor_collection().update_one({"job_id": str(job.id)}, {"$set": {"status": "drawing"}})
            await EditionPage.get_motor_collection().update_one({"edition_id": edition_id, "page_number": 2}, {"$set": {"status": "drawing"}})
            if in_the_way == "making is closed":
                monkeypatch.setattr(get_settings(), "making", "owner")
            else:
                await _add("owner", status="running", lease_expires_at=utcnow() + timedelta(minutes=5))

            calls = len(worker.calls)
            running: dict = {}
            assert await fill_slots(running) is False  # nobody pressed Stop: it waits
            pressed = await api.post(f"/editions/{edition_id}/cancel")
            assert pressed.status_code == 200, pressed.text
            assert await fill_slots(running) is True
            assert list(running.values()) == ["free"]
            await asyncio.wait_for(asyncio.gather(*running), 5)  # far less than a heartbeat: the slot is free at once

            assert len(worker.calls) == calls
            assert await _status(job) == "cancelled"
            edition = (await api.get(f"/editions/{edition_id}")).json()
            assert edition["status"] == "cancelled"
            assert [p["status"] for p in edition["pages"]] == ["accepted", "pending"]

            monkeypatch.setattr(get_settings(), "making", "open")
            resumed = await api.post(f"/editions/{edition_id}/resume")
            assert resumed.status_code == 200, resumed.text
            new = await GenerationJob.find_one(GenerationJob.edition_id == edition_id, GenerationJob.status == "queued")
            assert new.id != job.id and new.lane == "free"

    journey._run(tmp_path, monkeypatch, scenario, MAKING="open")


@needs_mongo
def test_a_free_run_of_the_runner_before_is_not_overtaken(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import utcnow
        from app.jobs.runner import RUNNER_ID, claim_job

        good = utcnow() + timedelta(minutes=1)
        waiting = await _add("free", minutes_ago=10)
        before = await _add("free", status="running", lease_owner="gone:1", lease_expires_at=good)
        assert await claim_job("free") is None
        await before.delete()
        # one of this process is counted by its slots
        await _add("free", status="running", lease_owner=RUNNER_ID, lease_expires_at=good)
        assert (await claim_job("free")).id == waiting.id

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_running_row_without_a_lease_can_be_claimed(monkeypatch, tmp_path):
    async def scenario():
        from app.jobs.runner import claim_job

        for lane in ("free", "owner"):
            job = await _add(lane, status="running", lease_expires_at=None)
            assert (await claim_job(lane)).id == job.id
            await job.delete()

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_lanes_hold_drawing_jobs_and_no_other_lane_is_stored(monkeypatch, tmp_path):
    async def scenario():
        from pydantic import ValidationError

        from app.documents import Edition, GenerationJob
        from app.lanes import lane_filter

        for name in ("free", "own_key"):
            assert lane_filter(name) == {"kind": "generate", "lane": name}
        for lane in (None, "owner", "free", "own_key"):
            assert GenerationJob(kind="generate", book_id="b", lane=lane).lane == Edition(book_id="b", lane=lane).lane == lane
        for model in (lambda: GenerationJob(kind="generate", book_id="b", lane="paid"), lambda: Edition(book_id="b", lane="paid")):
            with pytest.raises(ValidationError):
                model()

    _run(monkeypatch, tmp_path, scenario)
