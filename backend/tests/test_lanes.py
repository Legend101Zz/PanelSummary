"""The lanes of the job runner (v0.4 step 3b, task 1): each lane has its own slots, the owner goes first and a free
run waits for the owner and for open making.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta

from helpers import run_scenario
from test_preflight import needs_mongo


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_lanes", **{"MAKING": "open", **env})


async def _add(lane, *, minutes_ago: float = 0, **fields):
    """A generate job of a lane (``None``: from before lanes), or with ``kind="parse"`` a reading."""
    from app.documents import GenerationJob, utcnow

    values = {"kind": "generate", "book_id": "0" * 24, "lane": lane, "created_at": utcnow() - timedelta(minutes=minutes_ago), **fields}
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
