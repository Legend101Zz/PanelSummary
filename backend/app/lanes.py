"""The lanes of the job runner: each has its own slots, so no lane takes another's.

A drawing job is in the lane of the person who started it (``access.lane_for``); one from before lanes has none and
is the owner's. Reading a PDF calls no model and has a lane of its own.
"""

from __future__ import annotations

from typing import Literal, Optional

from app.documents import GenerationJob
from app.settings import get_settings

Lane = Literal["owner", "free", "own_key"]

SLOTS: dict[str, int] = {"owner": 2, "parse": 2, "own_key": 2, "free": 1}
"""How many jobs of each lane run at once. The order is the order the lanes are claimed in. The slots are counted by
one runner process: a second runner would have its own, and two free runs could be at work."""


def lane_filter(name: str) -> dict:
    """The jobs of a lane, as a database filter."""
    if name == "parse":
        return {"kind": "parse"}
    if name == "owner":
        return {"kind": "generate", "lane": {"$in": ["owner", None]}}  # None also matches a row without the field
    return {"lane": name}


async def claimable(name: str) -> bool:
    """Whether a job of the lane may be claimed now. A free run waits while the owner has a run queued or running,
    and while making is not open. A waiting one is left as it is: nothing is written to it (``runner.claim_job`` still
    takes one that its person has stopped, to end it)."""
    if name != "free":
        return True
    if get_settings().making != "open":
        return False
    owners = {**lane_filter("owner"), "status": {"$in": ["queued", "running"]}}
    return not await GenerationJob.get_motor_collection().count_documents(owners, limit=1)


async def queue_ahead(job: GenerationJob) -> Optional[int]:
    """How many jobs go before a queued one (None for a job that is not queued): those of its lane that run or were
    queued earlier, and for a free run also every run of the owner that waits or runs."""
    if job.status != "queued":
        return None
    name = "parse" if job.kind == "parse" else job.lane or "owner"
    jobs = GenerationJob.get_motor_collection()
    ahead = await jobs.count_documents(
        {**lane_filter(name), "$or": [{"status": "running"}, {"status": "queued", "created_at": {"$lt": job.created_at}}]}
    )
    if name == "free":
        ahead += await jobs.count_documents({**lane_filter("owner"), "status": {"$in": ["queued", "running"]}})
    return ahead
