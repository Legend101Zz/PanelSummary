"""The lanes of the job runner: each has its own slots, so no lane takes another's.

A drawing job is in the lane of the person who started it (``access.lane_for``); one from before lanes has none and
is the owner's. Reading a PDF calls no model and has a lane of its own.
"""

from __future__ import annotations

from typing import Optional

from app.documents import GenerationJob, Lane, utcnow
from app.settings import get_settings

SLOTS: dict[str, int] = {"owner": 2, "parse": 2, "own_key": 2, "free": 1}
"""How many jobs of each lane run at once. The order is the order the lanes are claimed in. The slots are counted by
one runner process: a second runner would have its own, and two free runs could be at work."""


def lane_filter(name: str) -> dict:
    """The jobs of a lane, as a database filter."""
    if name == "parse":
        return {"kind": "parse"}
    if name == "owner":
        return {"kind": "generate", "lane": {"$in": ["owner", None]}}  # None also matches a row without the field
    return {"kind": "generate", "lane": name}


async def claimable(name: str, runner_id: Optional[str] = None) -> bool:
    """Whether a job of the lane may be claimed now. A free run waits while the owner has a run queued or running,
    while making is not open, and while another runner than ``runner_id`` holds a free run with a good lease (the
    runner before a restart). A waiting one is left as it is: nothing is written to it (``runner.claim_job`` still
    takes one that its person has stopped, to end it)."""
    if name != "free":
        return True
    if get_settings().making != "open":
        return False
    owners = {**lane_filter("owner"), "status": {"$in": ["queued", "running"]}}
    elsewhere = {**lane_filter("free"), "status": "running", "lease_expires_at": {"$gte": utcnow()}, "lease_owner": {"$ne": runner_id}}
    return not await GenerationJob.get_motor_collection().count_documents({"$or": [owners, elsewhere]}, limit=1)


async def queue_ahead(job: GenerationJob) -> Optional[int]:
    """How many jobs go before a queued one (None for a job that is not queued): those of its lane that run or were
    queued earlier, and for a free run also every run of the owner that waits or runs. For the drawing lanes: readings
    are claimed in turn by person (``runner.claim_job``), so this is not a promise for one of them."""
    if job.status != "queued":
        return None
    name = "parse" if job.kind == "parse" else job.lane or "owner"
    jobs = GenerationJob.get_motor_collection()
    before = [{"status": "running"}, {"status": "queued", "created_at": {"$lt": job.created_at}}]
    # Not the job itself: a runner may have claimed it since it was read.
    ahead = await jobs.count_documents({**lane_filter(name), "_id": {"$ne": job.id}, "$or": before})
    if name == "free":
        ahead += await jobs.count_documents({**lane_filter("owner"), "status": {"$in": ["queued", "running"]}})
    return ahead
