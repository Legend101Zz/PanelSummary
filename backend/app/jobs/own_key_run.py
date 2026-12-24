"""A run on a person's own model key while it is at work. The key is in their browser and nowhere else: the worker gets a
ticket in its place and sends each call through the relay (``app/relay.py``) to the open tab, which asks the provider.

- Every call goes out with a ticket that was made for it at that moment (``relay``), or not at all: there is no way from
  here to a call on the site's key. The ticket is given to the worker and not kept or logged.
- Before each call the person must still be there, and may still draw with their own key (``before_call``).
- A call goes out when the worker has a place for it (``Places``): two people's manga get them in turn.
- The other end is a stranger's browser, and each number and text of an answer can be invented. ``checked`` takes only
  usage that can be, counts the cost from it, and turns down a plan that is too long for its book and an answer that is
  too big. That is a failed try of the page or the stage, like any other.
- What the provider said is not kept: a stop has a code (``OWN_KEY_STOPS``) and words of ours.

The run uses no free page and none of the day's budget. What it costs is that person's (``Edition.own_key_cost_usd``) and is
"at least": a call that broke off may have cost more than was seen of it.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from typing import Any, Optional
from weakref import WeakKeyDictionary

import bson
from bson import ObjectId
from bson.errors import BSONError

from app import relay
from app.access import can_use_own_key
from app.documents import Edition, EditionArtifact, EditionPage, GenerationJob, User, utcnow
from app.free_pages import THEY_STAY
from app.jobs.runner import JobCancelled, ProviderStop
from app.pairs import COUNTED_AT, PAIRS, Pair, usd
from app.preflight import own_key_most_pages, own_key_plan_pages
from app.settings import get_settings
from app.worker_client import WorkerOutcome

# Why such a run stops: what its person reads when no page is drawn yet, and when one is. The worker has tried again by
# itself where that can help, so each of them ends the run at once, and none uses up a try of a page.
OWN_KEY_STOPS: dict[str, tuple[str, str]] = {
    "OWN_KEY_AWAY": ("Paused while you were away.",) * 2,
    "OWN_KEY_WRONG": ("{provider} said your key is wrong.", "{provider} said your key is wrong. {stay}"),
    "OWN_KEY_NO_CREDIT": ("Your {provider} account has no credit left. Add credit at {provider}, then keep drawing.",) * 2,
    "OWN_KEY_LIMIT": ("Your {provider} key reached its limit. Try again later.", "Your {provider} key reached its limit. {stay} Try again later."),
    "OWN_KEY_UNAVAILABLE": ("{provider} did not answer.", "{provider} did not answer. {stay}"),
    # own keys were closed, the pair is no longer in the list, or the worker cannot do such runs
    "OWN_KEY_CLOSED": (
        "PanelSummary stopped drawing with your own key. Try again later.",
        "PanelSummary stopped drawing with your own key. {stay} Try again later.",
    ),
}  # fmt: skip

# Two runs of this lane are at work at once (``app/lanes.py``), and by default the worker has four places for their calls:
# more pages of one would only wait. With fewer places they are shared in turn (``Places``).
PAGES_AT_ONCE = 2

# An answer that cannot be used. The worker finds some and says this of them, and ``checked`` finds others.
UNUSABLE = "OWN_KEY_BAD_ANSWER"
# What a stop says, with the one after two such answers to the same question: the person has paid for both.
_SAID = OWN_KEY_STOPS | {UNUSABLE: ("The answers from {provider} could not be used. Try again later.",) * 2}
_NOT_USABLE = "The answer could not be used."
_TOO_MANY_PAGES = "The plan has more pages than this book can have."
# A request that was turned down, by the provider for what is in the book perhaps, or on the way there: nobody knows whose
# fault it is, so none is named.
REFUSED = "OWN_KEY_BAD_REQUEST"
NOT_TAKEN = "The model did not take this request."

# About twice the longest real answers as they are stored: 84,898, 30,768 and 560,708 bytes.
_MOST_BYTES = {"BOOK_UNDERSTANDING": 170_000, "ADAPTATION_PLAN": 62_000, "MANGA_PAGE": 1_200_000}
_MOST_LEVELS = 30  # one thing in another; the deepest real answer has 10, and the database takes no more than about 180
_CAP_OF = {"BOOK_UNDERSTANDING": "understanding", "ADAPTATION_PLAN": "plan", "MANGA_PAGE": "page"}
_KINDS = ("input", "output", "cache_read", "cache_write")
_MOST_TOKENS = 20_000_000  # of one kind in one goal; the most that a real one used of all kinds was 1.2 million
_MOST_TOOL_CALLS = 40  # a goal has at most 20 turns


def _number(value: Any, most: int) -> Optional[int]:
    """A count that can be: a whole number from 0 to ``most``. None: it was invented."""
    return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= most else None


def _text(value: Any, most: int) -> Optional[str]:
    """One line of what may be a long text. Also one that the database can hold."""
    return " ".join(value[:most].encode("utf-8", "replace").decode("utf-8").split()) if isinstance(value, str) else None


def _too_deep(value: Any) -> bool:
    level = [[value]]
    for _ in range(_MOST_LEVELS + 1):
        level = [inner for outer in level for inner in (outer.values() if isinstance(outer, dict) else outer) if isinstance(inner, (dict, list))]
        if not level:
            return False
    return True


def _too_big(value: Any, most: int) -> bool:
    """Whether this may not be stored: it is longer than ``most``, or the database cannot hold it at all."""
    if _too_deep(value):
        return True
    try:
        return len(bson.encode({"answer": value})) > most
    except (BSONError, OverflowError, UnicodeError, RecursionError):
        return True


async def from_a_browser(*, of: Optional[str] = None, after: Optional[str] = None) -> bool:
    """Whether a request for this manga would hold something that a person's own browser has answered: notes, a plan or a
    page of the edition ``of``, or the notes of the part that it comes ``after``. Such a request never goes out on the
    site's key for a member: whoever writes the answers writes what the site would pay for. A call that failed on an own
    key has left nothing.

    The notes of the part before count as the browser's unless their receipt says that the site paid: also when they are
    gone, or name no lane."""
    notes = EditionArtifact.get_motor_collection()
    if after is not None:
        before = await notes.find_one({"edition_id": after, "kind": "understanding"}, {"receipt.lane": 1})
        if ((before or {}).get("receipt") or {}).get("lane") not in ("free", "owner"):
            return True
    if of is None:
        return False
    if await notes.find_one({"edition_id": of, "receipt.lane": "own_key"}, {"_id": 1}):
        return True
    page = {"edition_id": of, "receipts": {"$elemMatch": {"lane": "own_key", "state": "SUCCEEDED"}}}
    return await EditionPage.get_motor_collection().find_one(page, {"_id": 1}) is not None


class Places:
    """The places that the worker has for calls on a person's own key (RELAY_MAX_CONCURRENCY). A call takes one here before
    it goes out: the worker, which can only say that it is full, would give its places to whoever asks at the right moment.

    A place that comes back goes to the person who has the least at work, of two alike to the one who does not give it back,
    then to the one who asked first. So nobody waits for more than the other's call that is at work, however many calls the
    other has waiting."""

    def __init__(self, places: int):
        self.free = places
        self.at_work: Counter[str] = Counter()
        self.waiting: list[tuple[str, asyncio.Future[None]]] = []

    def ask(self, who: str) -> asyncio.Future[None]:
        """Done when the place is there. Whatever happens then, it ends with ``give_back``."""
        turn = asyncio.get_running_loop().create_future()
        self.waiting.append((who, turn))
        if self.free:
            self.free -= 1
            self._next(None)
        return turn

    def give_back(self, who: str, turn: asyncio.Future[None]) -> None:
        """The place of a call that is over, or the wish of one that does not wait any longer."""
        if not turn.done():
            self.waiting.remove((who, turn))
            return
        self.at_work -= Counter([who])
        if self.waiting:
            self._next(who)
        else:
            self.free += 1

    def _next(self, giver: Optional[str]) -> None:
        who, turn = one = min(self.waiting, key=lambda waits: (self.at_work[waits[0]], waits[0] == giver))
        self.waiting.remove(one)
        self.at_work[who] += 1
        turn.set_result(None)


_places: WeakKeyDictionary[asyncio.AbstractEventLoop, Places] = WeakKeyDictionary()  # the runner has one loop


def places() -> Places:
    loop = asyncio.get_running_loop()
    if loop not in _places:
        _places[loop] = Places(get_settings().relay_max_concurrency)
    return _places[loop]


class OwnKeyRun:
    def __init__(self, job: GenerationJob, pair: Pair, words: int, sections: int):
        self.user_id, self.edition_id = str(job.started_by), str(job.edition_id)
        self.pair = pair
        self.words, self.sections = words, sections

    @classmethod
    async def of(cls, job: GenerationJob, edition: Edition, units: list[dict[str, Any]], sections: int) -> Optional["OwnKeyRun"]:
        """None for a job of another lane. ``units`` are the parts of the text that the run reads, from ``sections``."""
        if job.lane != "own_key":
            return None
        pair = PAIRS.get(edition.pair or "")
        if pair is None:
            raise _stop("OWN_KEY_CLOSED", "", None, None, drawn=edition.pages_accepted > 0)
        run = cls(job, pair, sum(len(unit["text"].split()) for unit in units), sections)
        await run._person()
        return run

    async def _person(self) -> User:
        user = await User.get(self.user_id) if ObjectId.is_valid(self.user_id) else None
        if user is None:  # the account was deleted
            raise JobCancelled()
        return user

    async def before_call(self, stage: str, page: Optional[int] = None) -> None:
        """Raises ``ProviderStop`` when nothing may be sent."""
        if not can_use_own_key(await self._person()):
            raise self.stop("OWN_KEY_CLOSED", stage, page)

    def relay(self) -> dict[str, str]:
        """What a call needs to go to the person's tab. Made anew for each: a ticket is good for 40 minutes."""
        return {"pair": self.pair.id, "ticket": relay.make_ticket(self.user_id, self.edition_id, self.pair.id, utcnow())}

    def plan_pages(self, understanding: dict[str, Any]) -> Optional[dict[str, int]]:
        """The page budget that the plan is told; None when the goal may use its own."""
        core = sum(1 for claim in understanding.get("claims", []) if claim.get("importance") == "core")
        return own_key_plan_pages(self.words, self.sections, core_claims=core)

    def stop(self, code: str, stage: str, page: Optional[int] = None, *, drawn: bool = False) -> ProviderStop:
        """``drawn``: the manga has a page already."""
        return _stop(code, self.pair.provider, stage, page, drawn=drawn)

    # --- the answers ---

    def checked(self, goal_type: str, outcome: WorkerOutcome) -> WorkerOutcome:
        """The answer with nothing in it that cannot be: what is stored and counted of a call is only this."""
        tokens, cost = self._usage(goal_type, (outcome.trace or {}).get("tokens"))
        state, result, error = outcome.state, outcome.result, self._error(outcome.error)
        if state == "SUCCEEDED" and (why := self._why_not(goal_type, result, tokens)):
            state, result, error = "FAILED", None, {"code": UNUSABLE, "message": why}
        counted = {"tokens": tokens or _usage_of(0, 0, 0, 0), "cost_usd": cost, "cost_basis": self.pair.price_source}
        return WorkerOutcome(state, result, error, _trace(outcome.trace or {}) | counted)

    def _usage(self, goal_type: str, told: Any) -> tuple[Optional[dict[str, int]], float]:
        """The tokens of a call and what they cost; none of either when they cannot be."""
        if told is None:  # the worker came to no call
            return _usage_of(0, 0, 0, 0), 0.0
        counts = [_number(told.get(kind, 0), _MOST_TOKENS) for kind in _KINDS] if isinstance(told, dict) else [None]
        if None in counts:
            return None, 0.0
        tokens = _usage_of(*counts)
        # The worker ends a goal at its cap, and counts at its own prices; the last call before that can go over it.
        if usd(tokens, COUNTED_AT) > 2 * self.pair.stage_caps_usd[_CAP_OF[goal_type]]:
            return None, 0.0
        return tokens, self.pair.cost(tokens)

    def _why_not(self, goal_type: str, result: Any, tokens: Optional[dict[str, int]]) -> Optional[str]:
        """Why an answer is not taken. None: it is."""
        if tokens is None or _too_big(result, _MOST_BYTES[goal_type]):
            return _NOT_USABLE
        if goal_type == "ADAPTATION_PLAN" and isinstance(result, dict):
            pages = (result.get("plan") or {}).get("pages") or []
            if len(pages) > own_key_most_pages(self.words, self.sections):
                return _TOO_MANY_PAGES
        return None

    def _error(self, error: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        """A code, and words of ours. The worker sends none of the provider's: here nothing depends on that."""
        if error is None:
            return None
        code = _text(error.get("code"), 60)
        if code and code.startswith("PROVIDER_"):  # that is what it says of the site's own account
            code = "OWN_KEY_UNAVAILABLE"
        if code in OWN_KEY_STOPS:
            return {"code": code, "message": _words(code, self.pair.provider, drawn=False)}
        if code == UNUSABLE:
            return {"code": code, "message": _NOT_USABLE}
        if code == REFUSED:
            return {"code": code, "message": NOT_TAKEN}
        if code in ("NO_SUBMISSION", "LIMIT"):  # about the model's work on the book
            return {"code": code, "message": _text(error.get("message"), 300) or "failed"}
        return {"code": code, "message": "Something went wrong on our side."}


def _words(code: str, provider: str, *, drawn: bool) -> str:
    return _SAID[code][drawn].format(provider=provider, stay=THEY_STAY.strip())


def _stop(code: str, provider: str, stage: Optional[str], page: Optional[int], *, drawn: bool) -> ProviderStop:
    detail = {"code": code, "at": utcnow().isoformat(), "stage": stage, "page": page, "resets_at": None, "lane": "own_key"}
    return ProviderStop(code, _words(code, provider, drawn=drawn), detail)


def _usage_of(*counts: int) -> dict[str, int]:
    return dict(zip(_KINDS, counts, strict=True)) | {"total": sum(counts)}


def _trace(told: dict[str, Any]) -> dict[str, Any]:
    """What the worker measured, with an end to every text and number: names of tools and the last words of the model are
    what the browser sent. What the provider said when it refused is left out."""
    short = ("provider", "model", "thinking", "thinking_sent", "stop_reason")
    counted = ("turns", "submits", "truncated_turns", "nudges")
    skill = told.get("skill")
    calls = [call for call in told.get("tool_calls") or [] if isinstance(call, dict)]
    return {
        **{key: _text(told.get(key), 200) for key in short},
        **{key: _number(told.get(key), 1000) for key in counted},
        "latency_ms": _number(told.get("latency_ms"), 24 * 3600 * 1000),
        "text_fallback_used": told.get("text_fallback_used") is True,
        "skill": {key: _text(skill.get(key), 100) for key in ("name", "version", "hash")} if isinstance(skill, dict) else None,
        "tool_calls": [
            {"name": _text(call.get("name"), 60), "ok": call.get("ok") is True, "ms": _number(call.get("ms"), 3600 * 1000), "note": _text(call.get("note"), 300)}
            for call in calls[:_MOST_TOOL_CALLS]
        ],
        "last_output_excerpt": _text(told.get("last_output_excerpt"), 2000),
    }
