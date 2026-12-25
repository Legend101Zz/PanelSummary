"""The day's budget for free runs, the one start a day and the count of free pages.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
import random
from datetime import timedelta
from decimal import Decimal
from typing import get_args

import pytest

from app.documents import utcnow
from helpers import make_user, run_scenario
from test_person_from_google import person
from test_preflight import needs_mongo

# Noon of today, not a fixed date: the database removes the starts of a past day while a test runs.
NOW = utcnow().replace(hour=12, minute=0, second=0, microsecond=0)
DAY = NOW.date().isoformat()
MIDNIGHT = NOW.replace(hour=0) + timedelta(days=1)
NEXT_DAY = MIDNIGHT.date().isoformat()


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_free", OWNER_EMAIL="owner@example.test", **env)


async def _rows(model) -> list[dict]:
    return await model.get_motor_collection().find().to_list(None)


async def _start(user, now=NOW, take="take_start") -> str:
    """"ok", or the code of the refusal."""
    from app import free_pages

    try:
        await getattr(free_pages, take)(user, now)
    except free_pages.Refusal as refusal:
        return refusal.code
    return "ok"


async def _again(user, now=NOW) -> str:
    return await _start(user, now, "take_again")


# --- the day's money ---


@needs_mongo
def test_twenty_holds_at_once_never_pass_the_cap(monkeypatch, tmp_path):
    """On five days: only the first holds of a day meet while its row is made, and one such meeting can go well by chance."""

    async def scenario():
        from app.free_pages import committed_on, hold

        for now in (NOW + timedelta(days=ahead) for ahead in range(5)):
            held = await asyncio.gather(*(hold(f"e{n}", 0.60, now) for n in range(20)))
            assert held.count(True) == 16 and held.count(False) == 4
            assert await committed_on(now.date().isoformat()) == 9.6

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_hold_becomes_the_real_cost(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, hold, settle, spend, spent_on

        assert await committed_on(DAY) == 0 and await spent_on(DAY) == 0  # a day with no row
        assert await hold("e1", 0.60, NOW)
        assert await spend("e1", 0.10, NOW) == 0.10
        assert await spend("e1", 0.15, NOW) == 0.25
        assert await committed_on(DAY) == 0.60 and await spent_on(DAY) == 0.25
        await settle("e1")
        assert await committed_on(DAY) == 0.25 and await spent_on(DAY) == 0.25
        await settle("e1")  # again, and for a run that never held anything
        await settle("e2")
        assert await committed_on(DAY) == 0.25

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_spending_more_than_the_hold_counts(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, hold, settle, spend

        assert await hold("e1", 0.60, NOW)
        await spend("e1", 0.80, NOW)
        assert await committed_on(DAY) == 0.80
        assert not await hold("e2", 0.30, NOW)  # beside the 0.60 it would fit
        assert await hold("e2", 0.20, NOW)
        await settle("e1")
        assert not await hold("e3", 0.01, NOW)  # what was spent stays when the run is over

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="1")


@needs_mongo
def test_a_run_over_midnight(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, hold, settle, spend, spent_on

        assert await hold("e1", 0.60, MIDNIGHT - timedelta(minutes=10))
        assert await spend("e1", 0.2, MIDNIGHT - timedelta(minutes=2)) == 0.2
        assert await spend("e1", 0.3, MIDNIGHT + timedelta(minutes=5)) == 0.3
        assert (await spent_on(DAY), await spent_on(NEXT_DAY)) == (0.2, 0.3)
        assert (await committed_on(DAY), await committed_on(NEXT_DAY)) == (0.6, 0.3)
        assert await hold("e1", 0.1, MIDNIGHT + timedelta(minutes=6))  # resumed: open in both rows
        await settle("e1")
        assert (await committed_on(DAY), await committed_on(NEXT_DAY)) == (0.2, 0.3)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_run_that_starts_again_keeps_what_it_spent(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import SpendDay
        from app.free_pages import hold, settle, spend

        async def run():
            return (await SpendDay.get(DAY)).runs["e1"].model_dump()

        assert await hold("e1", 0.60, NOW)
        assert await hold("e1", 0.60, NOW)  # its own hold is not in its way
        await spend("e1", 0.70, NOW)
        await settle("e1")
        assert await run() == {"estimate": 0.6, "spent": 0.7, "open": False}
        assert not await hold("e1", 0.31, NOW)
        assert await run() == {"estimate": 0.6, "spent": 0.7, "open": False}  # a refused hold writes nothing
        assert await hold("e1", 0.30, NOW)
        assert await run() == {"estimate": 1.0, "spent": 0.7, "open": True}

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="1")


@needs_mongo
def test_the_edge_of_the_budget_is_exact(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, hold

        assert 0.1 + 0.1 + 0.1 > 0.3  # as plain floats the third would not fit
        for run in ("e1", "e2", "e3"):
            assert await hold(run, 0.1, NOW)
        assert await committed_on(DAY) == 0.3
        assert not await hold("e4", 0.000001, NOW)

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="0.3")


@needs_mongo
def test_a_day_of_calls_adds_up(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, spend, spent_on

        numbers = random.Random(3)
        costs = [round(numbers.uniform(0.01, 0.1), 6) for _ in range(400)]
        totals = []
        for at in range(0, len(costs), 4):  # four pages at once
            totals += await asyncio.gather(*(spend(f"e{(at + n) % 9}", costs[at + n], NOW) for n in range(4)))
        exact = float(sum(Decimal(str(cost)) for cost in costs))
        assert await spent_on(DAY) == await committed_on(DAY) == max(totals) == exact
        assert len(set(totals)) == 400  # each call was told the total with itself in it

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_zero_budget_closes_the_lane(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import committed_on, hold

        assert not await hold("e1", 0.01, NOW)
        assert not await hold("e1", 0.0, NOW)
        assert await committed_on(DAY) == 0

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="0")


@needs_mongo
@pytest.mark.parametrize("usd", [float("nan"), float("inf"), -0.01])
def test_what_is_not_an_amount_never_reaches_the_day(monkeypatch, tmp_path, usd):
    """One NaN in the sum would make every later comparison with the budget false."""

    async def scenario():
        from app.documents import SpendDay
        from app.free_pages import hold, spend

        for call in (hold, spend):
            with pytest.raises(ValueError):
                await call("e1", usd, NOW)
        assert await _rows(SpendDay) == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_day_holds_money_and_edition_ids_only(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import FreeStart, SpendDay
        from app.free_pages import hold, spend

        await hold("e1", 0.6, NOW)
        await spend("e2", 0.1, NOW)  # not held today
        assert await _rows(SpendDay) == [
            {"_id": DAY, "runs": {"e1": {"estimate": 0.6, "spent": 0, "open": True}, "e2": {"spent": 0.1}}}
        ]
        assert (await SpendDay.get(DAY)).runs["e2"].model_dump() == {"estimate": 0.0, "spent": 0.1, "open": False}

        async def expiring(model):
            indexes = await model.get_motor_collection().index_information()
            return {tuple(one["key"]): one["expireAfterSeconds"] for one in indexes.values() if "expireAfterSeconds" in one}

        assert await expiring(FreeStart) == {(("expires_at", 1),): 0}
        assert await expiring(SpendDay) == {}

    _run(monkeypatch, tmp_path, scenario)


# --- one start a day ---


@needs_mongo
def test_one_start_a_day(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import Refusal, give_start_back, take_start

        me = await make_user("member", google_sub="sub-reader")
        assert sorted(await asyncio.gather(_start(me), _start(me))) == ["FREE_RUN_TODAY", "ok"]
        with pytest.raises(Refusal) as refused:
            await take_start(me, NOW)
        assert refused.value.resets_at == MIDNIGHT
        other = await make_user("member", google_sub="sub-writer", email="writer@example.test", handle="writer")
        assert await _start(other) == "ok"

        await give_start_back(me, DAY)
        await give_start_back(me, DAY)  # twice gives back one
        assert await _start(me) == "ok" and await _start(me) == "FREE_RUN_TODAY"
        await give_start_back(me, NEXT_DAY)  # a day with no start: nothing is made
        assert await _start(me, MIDNIGHT - timedelta(seconds=1)) == "FREE_RUN_TODAY"
        assert await _start(me, MIDNIGHT) == "ok"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_more_starts_a_day_when_the_setting_says_so(monkeypatch, tmp_path):
    async def scenario():
        me = await make_user("member", google_sub="sub-reader")
        assert (await asyncio.gather(*(_start(me) for _ in range(8)))).count("ok") == 3

    _run(monkeypatch, tmp_path, scenario, FREE_RUNS_PER_DAY="3")


@needs_mongo
def test_going_on_five_times_a_day(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import Refusal, give_again_back, take_again

        me = await make_user("member", google_sub="sub-reader")
        asked = await asyncio.gather(*(_again(me) for _ in range(8)))
        assert sorted(asked) == ["FREE_AGAIN_TODAY"] * 3 + ["ok"] * 5
        with pytest.raises(Refusal) as refused:
            await take_again(me, NOW)
        assert refused.value.resets_at == MIDNIGHT
        assert await _start(me) == "ok" and await _start(me) == "FREE_RUN_TODAY"  # the two are counted apart

        await give_again_back(me, DAY)
        assert await _again(me) == "ok" and await _again(me) == "FREE_AGAIN_TODAY"
        assert await _again(me, MIDNIGHT - timedelta(seconds=1)) == "FREE_AGAIN_TODAY"
        assert await _again(me, MIDNIGHT) == "ok"
        for _ in range(3):
            await give_again_back(me, NEXT_DAY)  # never below none
        assert [await _again(me, MIDNIGHT) for _ in range(6)] == ["ok"] * 5 + ["FREE_AGAIN_TODAY"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_new_account_of_the_same_google_id_gets_no_second_start(monkeypatch, tmp_path):
    async def scenario():
        from app.accounts import google_id_code
        from app.deletion import delete_account
        from app.documents import FreeStart, User

        first = (await person()).user
        assert await _start(first) == "ok"
        assert [await _again(first) for _ in range(5)] == ["ok"] * 5
        await delete_account(first)
        again = (await person()).user
        assert again.id != first.id and await _start(again) == "FREE_RUN_TODAY" and await _again(again) == "FREE_AGAIN_TODAY"

        # the code, the day, the two counts and when it goes: no email, name, handle, Google id or user id
        [row] = await _rows(FreeStart)
        assert row == {
            "_id": f"{google_id_code('sub-reader')}:{DAY}", "count": 1, "again": 5,
            "expires_at": NOW.replace(hour=0) + timedelta(days=2),
        }  # fmt: skip
        for private in (first.email, first.name, first.handle, "sub-reader", str(first.id), str(again.id)):
            assert private not in str(row)

        # a person with no Google id is counted by their own id
        local = await make_user("member", email="writer@example.test", handle="writer")
        assert await _start(local) == "ok" and await _start(local) == "FREE_RUN_TODAY"
        assert await User.find_all().count() == 2

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


@needs_mongo
def test_the_site_owner_uses_up_no_start(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import FreeStart
        from app.free_pages import give_again_back, give_start_back

        owner = await make_user("owner")
        assert [await _start(owner) for _ in range(3)] == ["ok"] * 3
        assert [await _again(owner) for _ in range(6)] == ["ok"] * 6
        await give_start_back(owner, DAY)
        await give_again_back(owner, DAY)
        assert await _rows(FreeStart) == []

    _run(monkeypatch, tmp_path, scenario)


# --- the pages ---


@needs_mongo
def test_pages_left_is_never_negative(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import pages_left

        me = await make_user("member")
        for used, left in ((0, 10), (9, 1), (10, 0), (13, 0)):
            me.free_pages_used = used
            assert pages_left(me) == left

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_pages_accepted_at_once_all_count(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import FreePagesRecord, User
        from app.free_pages import count_page

        me = await make_user("member", google_sub="sub-reader")
        local = await make_user("member", email="writer@example.test", handle="writer")  # no Google id
        await User.get_motor_collection().update_one({"_id": me.id}, {"$set": {"handle": "changed"}})
        await asyncio.gather(*(count_page(me) for _ in range(4)), count_page(local))
        row = await User.get(me.id)
        assert (row.free_pages_used, row.handle) == (4, "changed")  # the stale object wrote nothing else
        assert (await User.get(local.id)).free_pages_used == 1
        assert await _rows(FreePagesRecord) == []

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_counted_while_the_account_is_deleted_is_not_lost(monkeypatch, tmp_path):
    async def scenario():
        from app import deletion
        from app.accounts import google_id_code
        from app.documents import FreePagesRecord, User
        from app.free_pages import count_page

        me = await make_user("member", google_sub="sub-reader", free_pages_used=3)
        record, users = deletion._record_free_pages, User.get_motor_collection()
        delete, moments = users.find_one_and_delete, []

        async def record_then_a_page(*args):
            await record(*args)
            if "recorded" not in moments:
                moments.append("recorded")
                await count_page(me)

        async def delete_then_a_page(*args, **kwargs):
            row = await delete(*args, **kwargs)
            if row is not None:
                moments.append("deleted")
                await count_page(me)
            return row

        monkeypatch.setattr(deletion, "_record_free_pages", record_then_a_page)
        monkeypatch.setattr(users, "find_one_and_delete", delete_then_a_page)
        await deletion.delete_account(me)
        assert moments == ["recorded", "deleted"]
        assert await _rows(FreePagesRecord) == [{"_id": google_id_code("sub-reader"), "pages_used": 5}]
        assert await User.find_all().count() == 0

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_page_counted_after_the_account_is_gone(monkeypatch, tmp_path):
    async def scenario():
        from app.accounts import google_id_code
        from app.deletion import delete_account
        from app.documents import FreePagesRecord, User
        from app.free_pages import count_page

        first = (await person()).user
        await delete_account(first)  # it had used none, so there is no record yet
        await asyncio.gather(*(count_page(first) for _ in range(4)))
        assert await _rows(FreePagesRecord) == [{"_id": google_id_code("sub-reader"), "pages_used": 4}]
        assert await User.find_all().count() == 0

        again = (await person()).user
        assert again.free_pages_used == 4
        await count_page(first)  # a call of the first account that ends only now
        assert (await User.get(again.id)).free_pages_used == 5
        await delete_account(again)
        assert await _rows(FreePagesRecord) == [{"_id": google_id_code("sub-reader"), "pages_used": 5}]

        local = await make_user("member", email="writer@example.test", handle="writer")  # no Google id: nothing to come back to
        await delete_account(local)
        await count_page(local)
        assert await User.find_all().count() == 0 and len(await _rows(FreePagesRecord)) == 1

    _run(monkeypatch, tmp_path, scenario, SIGNUP_MODE="open")


# --- the words, the days and the estimate ---


@needs_mongo
def test_the_words_of_each_refusal(monkeypatch, tmp_path):
    async def scenario():
        from app.free_pages import RefusalCode, refusal

        said = {code: refusal(code, NOW) for code in get_args(RefusalCode)}
        assert {code: (one.code, one.message, one.resets_at) for code, one in said.items()} == {
            "FREE_PAGES_OUT": ("FREE_PAGES_OUT", "You used your 12 free pages.", None),
            "FREE_RUN_TODAY": (
                "FREE_RUN_TODAY", "You can start one free manga a day, and you started one today.", MIDNIGHT,
            ),
            "FREE_AGAIN_TODAY": (
                "FREE_AGAIN_TODAY", "You continued a free manga 7 times today. Try again tomorrow.", MIDNIGHT,
            ),
            "FREE_DAY_BUDGET": ("FREE_DAY_BUDGET", "Free pages are used up for today.", MIDNIGHT),
            "ONE_RUN": ("ONE_RUN", "You already have a manga being drawn. Wait until it is done, or stop it.", None),
            "OWN_KEY_TODAY": ("OWN_KEY_TODAY", "You started drawing with your own key 10 times today. Try again tomorrow.", MIDNIGHT),
        }  # fmt: skip

    _run(monkeypatch, tmp_path, scenario, FREE_PAGES_PER_ACCOUNT="12", FREE_GOES_ON_PER_DAY="7")


def test_the_day_is_the_utc_day():
    from datetime import datetime, timezone

    from app.free_pages import next_reset, utc_day

    india = timezone(timedelta(hours=5, minutes=30))
    early = datetime(2027, 1, 1, 5, 29, tzinfo=india)  # 23:59 UTC of the day before
    assert utc_day(early) == "2026-12-31" and next_reset(early) == datetime(2027, 1, 1, tzinfo=timezone.utc)
    midnight = datetime(2027, 1, 1)  # as the database answers it
    assert utc_day(midnight) == "2027-01-01" and next_reset(midnight) == datetime(2027, 1, 2, tzinfo=timezone.utc)


def test_the_limits_of_a_new_installation():
    from app.settings import Settings

    settings = Settings(_env_file=None)
    assert (settings.free_pages_per_account, settings.free_runs_per_day, settings.free_daily_usd) == (10, 1, 10.0)
    assert settings.free_goes_on_per_day == 5


def test_high_cost_equals_the_estimate():
    from app.preflight import COST_HIGH_FACTOR, COST_PER_KWORD, estimate, high_cost

    for words, sections, high in ((3000, 2, 0.62), (5794, 2, 1.13), (9419, 3, 1.85), (16159, 5, 3.19)):
        est = estimate(words, sections)
        assert est["estimated_cost_usd"]["high"] == high  # the number from before there was a high_cost
        assert round(high_cost(words, est["estimated_manga_pages"]["high"]), 2) == high
    reading = COST_PER_KWORD * 5.794 * COST_HIGH_FACTOR
    assert high_cost(5794, 4, reading=False) == pytest.approx(high_cost(5794, 4) - reading)
    assert high_cost(5794, 10) == pytest.approx(0.558, abs=0.001)
