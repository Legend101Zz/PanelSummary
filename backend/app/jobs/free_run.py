"""A free run while it is at work: a member's manga on the site's own key (the limits themselves are in
``app/free_pages.py``).

The drawing job asks here in four places only:

- before every call to the worker (``before_call``): nothing is sent once the day's budget is used up, or when there is
  no page left to read a book for;
- after every call: what its receipt says it cost (``after_call``), or the dear end of what such a call costs when no
  answer came (``no_answer``): it may have been paid for;
- after every accepted page (``page_accepted``);
- when it is taken up again after its runner died: the calls that were at work then (``count_cut_off``).

While pages are drawn, each one takes a ticket first (``Tickets``), so that no more are paid for than are left.

A job of another lane has no ``FreeRun``: nothing is checked, counted or cut for the owner.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Any, Optional

from bson import ObjectId

from app.documents import MEMBER_LANES, BookSource, Edition, EditionArtifact, EditionPage, GenerationJob, User, utcnow
from app.free_pages import count_page, pages_left, refusal, settle, spend, spent_on, utc_day
from app.jobs.own_key_run import from_a_browser
from app.jobs.runner import JobCancelled, JobContext, ProviderStop, taken_by_another
from app.preflight import free_plan_pages, high_cost
from app.scope import resolve_scope, scope_of
from app.settings import get_settings

FREE_STOPS = ("FREE_PAGES_OUT", "FREE_DAY_CAP")
"""Why a free run stops in the middle. ``Edition.provider_stop`` holds ``{code, at, stage, page, resets_at}``."""


def words_of(source: BookSource, scope: Optional[dict[str, Any]]) -> int:
    """The words that the run reads, by the count that its person was told and its money was held for."""
    return resolve_scope(source.sections, source.units, source.page_count, **scope_of(scope)).words


class FreeRun:
    def __init__(self, job: GenerationJob, user: User, words: int, part_before: Optional[str]):
        self.edition_id, self.part_before = str(job.edition_id), part_before
        self.user = user  # as loaded when the run began: after a deletion only its Google id leads to the count
        self.words = words

    @classmethod
    async def of(cls, job: GenerationJob, words: int, part_before: Optional[str] = None) -> Optional["FreeRun"]:
        """None for a job of another lane. ``words``: ``words_of`` the text that the run reads."""
        if job.lane != "free":
            return None
        user = await User.get(job.started_by) if ObjectId.is_valid(job.started_by or "") else None
        if user is None:  # the account was deleted: nobody's pages could be counted
            raise JobCancelled()
        return cls(job, user, words, part_before)

    # --- pages ---

    async def left(self) -> int:
        """How many pages the person has left now."""
        user = await User.get(self.user.id)
        if user is None:
            raise JobCancelled()
        return pages_left(user)

    async def plan_pages(self, understanding: dict[str, Any], sections: int) -> dict[str, int]:
        """The page budget that the plan is told."""
        core = sum(1 for claim in understanding.get("claims", []) if claim.get("importance") == "core")
        return free_plan_pages(self.words, sections, await self.left(), core_claims=core)

    async def page_accepted(self) -> None:
        """The page is stored. A runner that dies before this line has given a page away: one too few is counted, never
        one too many. That is no way to draw for nothing: nobody but us can end the runner, it is a matter of
        milliseconds, and the page's call is in the day's budget by then."""
        await count_page(self.user)

    # --- money ---

    async def before_call(self, stage: str, page: Optional[int] = None) -> None:
        """Raises ``ProviderStop`` when nothing may be sent. The day is read each time: other calls are on their way,
        and a run can go on into the next day. A page to draw (``page``) has a ticket, so only the day is asked.

        A manga with an answer from the person's own browser is refused at the start. A runner that had lost such a run can
        have written one after that: what this call holds was read before now, so it is seen here."""
        if await from_a_browser(of=self.edition_id, after=self.part_before):
            raise RuntimeError("the call would hold an answer to the person's own key")
        if page is None and not await self.left():
            raise self.stop("FREE_PAGES_OUT", stage)
        if await spent_on(utc_day(utcnow())) >= get_settings().free_daily_usd:
            raise self.stop("FREE_DAY_CAP", stage, page)

    async def after_call(self, receipt: dict[str, Any]) -> None:
        """An answer without a cost (the worker refused the input, or fell over) counts as nothing."""
        await spend(self.edition_id, float(receipt.get("cost_usd") or 0.0), utcnow())

    async def no_answer(self, page: Optional[int] = None) -> str:
        """Count a call that went out and got no answer, and say so for the job's events. When it is asked for again, the
        worker may still have its answer: then the cost of that receipt is counted on top of this estimate. That is
        accepted: the day can be counted too high by it, never too low."""
        return await _count_without_answer(self.edition_id, self.words, page)

    def stop(self, code: str, stage: str, page: Optional[int] = None) -> ProviderStop:
        now = utcnow()
        why = refusal("FREE_DAY_BUDGET" if code == "FREE_DAY_CAP" else "FREE_PAGES_OUT", now)
        resets_at = why.resets_at.isoformat() if why.resets_at else None
        return ProviderStop(code, why.message, {"code": code, "at": now.isoformat(), "stage": stage, "page": page, "resets_at": resets_at})


async def _count_without_answer(edition_id: str, words: int, page: Optional[int]) -> str:
    dear = high_cost(words, 0) if page is None else high_cost(words, 1, reading=False)
    await spend(edition_id, dear, utcnow())
    return f"No answer came to a call. It counts as ${dear:.2f} today, which is an estimate."


async def count_cut_off(ctx: JobContext) -> None:
    """The runner of this free run died, as at every deploy, and the job is taken up again. The calls that were at work
    then got no answer: up to four pages, or the reading or the plan. They are counted as ``FreeRun.no_answer`` counts.

    Before anything else is done with the job, a Stop too: what was at work can be seen only until the pages are put
    back and the status of the edition is written again. A page that waited to be sent looks the same and is counted."""
    job = ctx.job
    if job.lane != "free" or not ObjectId.is_valid(job.edition_id or ""):
        return
    edition = await Edition.get(job.edition_id)
    if edition is None:
        return
    of_it = {"edition_id": job.edition_id}
    drawn = EditionPage.get_motor_collection().find({**of_it, "status": "drawing"}, {"page_number": 1}).sort("page_number", 1)
    for page in await drawn.to_list(None):
        await ctx.event("drawing", await _count_without_answer(job.edition_id, 0, page["page_number"]))
    stage = {"understanding": "understanding", "planning": "plan"}.get(edition.status)
    if stage is None or await EditionArtifact.get_motor_collection().count_documents({**of_it, "kind": stage}, limit=1):
        return
    source = await BookSource.find_one(BookSource.book_id == edition.book_id)
    if source is not None:
        await ctx.event(stage, await _count_without_answer(job.edition_id, words_of(source, edition.scope), None))


@dataclass
class Ticket:
    used: bool = False


class Tickets:
    """The pages that a run may still draw. A page takes a ticket before its first call and keeps it through its tries.
    When it was not accepted, the ticket goes to the next page that waits, in the order in which they asked."""

    def __init__(self, left: int):
        self._left, self._out = left, 0
        self._changed = asyncio.Condition()

    async def take(self) -> Optional[Ticket]:
        """Waits while a page that is being drawn may still give its ticket back. None: they are used up."""
        async with self._changed:
            await self._changed.wait_for(lambda: self._left > 0 or self._out == 0)
            if self._left <= 0:
                return None
            self._left -= 1
            self._out += 1
            return Ticket()

    async def give_back(self, ticket: Ticket) -> None:
        """The page is done with. A ticket that was used is gone."""
        async with self._changed:
            self._out -= 1
            self._left += 0 if ticket.used else 1
            self._changed.notify_all()


async def settle_run(job: GenerationJob) -> bool:
    """Give back what a free run held and did not spend. For every end of a run, BEFORE its edition leaves its "at work"
    status: from then on somebody may go on with it, and ``settle`` would close the new hold (``app/starts.py``).

    False for a job that another runner has taken since: the run goes on there with this same hold, so its status may
    not be written here either. A run on a person's own key holds nothing, and is asked only that. The owner's is always
    answered True."""
    if job.lane not in MEMBER_LANES or not job.edition_id:
        return True
    if await taken_by_another(job.id):
        return False
    if job.lane == "free":
        await settle(job.edition_id)
    return True
