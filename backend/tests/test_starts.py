"""One door for every paid start (app/starts.py): the book, the person and the money are claimed together or not at all.

The presses "at once" of these tests really overlap: a gate holds every one of them at the same step until all are there.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest

from helpers import api_client, claim_next, make_user, run_scenario, sign_in
from test_ownership import _insert_book
from test_preflight import needs_mongo

OWNER = "owner@example.test"
STOPPED = "It was stopped at the same moment. Start it again if you still want it."
STILL_AT_WORK = "It was started at the same moment. Press Stop again if you still want to stop it."
NOT_WAITING = "This edition is not waiting for a plan review"
WORDS = 5794
ROUTES = ("new", "resume", "approve", "redraw")


def _run(monkeypatch, tmp_path, scenario, **env):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_starts", **{"OWNER_EMAIL": OWNER, "MAKING": "open", **env})


# --- the world of a test ---


async def _writer(**fields):
    return await make_user("member", **{"google_sub": "sub-writer", **fields})


async def _book(owner, **fields):
    from app.documents import LibraryBook

    book = await _insert_book(owner)
    await LibraryBook.get_motor_collection().update_one({"_id": book.id}, {"$set": {"word_count": WORDS, "section_count": 2, **fields}})
    return await LibraryBook.get(book.id)


async def _read_edition(book, status="failed", *, lane="free", planned=6, accepted=2, minutes_ago=5, **fields):
    """An edition whose reading and plan are done: ``accepted`` of its ``planned`` pages are drawn and its job has ended."""
    from app.documents import Edition, EditionArtifact, EditionPage, GenerationJob, utcnow

    job = GenerationJob(
        kind="generate", book_id=str(book.id), status="failed", lane=lane, started_by=book.owner_id, attempts=1
    )
    await job.insert()
    then = utcnow().replace(microsecond=0) - timedelta(minutes=minutes_ago)
    values = {"policy": {"review_plan": status == "awaiting_plan_review"}, "page_total": planned, "pages_accepted": accepted, **fields}
    edition = Edition(book_id=str(book.id), status=status, lane=lane, started_by=book.owner_id, job_id=str(job.id), updated_at=then, **values)
    await edition.insert()
    await GenerationJob.get_motor_collection().update_one({"_id": job.id}, {"$set": {"edition_id": str(edition.id)}})
    for kind, content in (("understanding", {}), ("plan", {"pages": [{"page_number": n + 1} for n in range(planned)]})):
        await EditionArtifact(edition_id=str(edition.id), kind=kind, schema_id="s", content=content, content_hash="h", receipt={}).insert()
    for n in range(planned):
        drawn = {"status": "accepted", "svg": "<svg/>", "attempts": 1} if n < accepted else {}
        await EditionPage(edition_id=str(edition.id), page_number=n + 1, section_id="s1", updated_at=then, **drawn).insert()
    return edition


async def _world(route, user=None, **fields):
    """A book and, for a route that goes on with an edition, that edition; and the address to press."""
    user = user or await _writer()
    book = await _book(user)
    if route == "new":
        return user, book, None, f"/books/{book.id}/editions"
    edition = await _read_edition(book, "awaiting_plan_review" if route == "approve" else "failed", **fields)
    last = {"resume": "resume", "approve": "approve-plan", "redraw": "pages/1/redraw"}[route]
    return user, book, edition, f"/editions/{edition.id}/{last}"


async def _rows(model, **query) -> list[dict]:
    return await model.get_motor_collection().find(query).sort("_id", 1).to_list(None)


async def _live_jobs() -> list[dict]:
    from app.documents import GenerationJob

    return await _rows(GenerationJob, status={"$in": ["queued", "running"]})


async def _day():
    from app.documents import utcnow
    from app.free_pages import committed_on, utc_day

    return round(await committed_on(utc_day(utcnow())), 6)


async def _open_holds() -> list[str]:
    from app.documents import SpendDay

    return [run for day in await _rows(SpendDay) for run, money in day["runs"].items() if money["open"]]


async def _starts_used(counter="count") -> int:
    from app.documents import FreeStart

    return sum(row[counter] for row in await _rows(FreeStart))


async def _everything() -> dict:
    """The rows a refused start must leave as they were."""
    from app.documents import Edition, EditionPage, GenerationJob

    rows = {model.__name__: await _rows(model) for model in (Edition, EditionPage, GenerationJob)}
    return {**rows, "committed": await _day(), "open": await _open_holds(), "starts": await _starts_used(), "again": await _starts_used("again")}


def _meet(monkeypatch, owner, name, count, *, before=True):
    """``count`` calls of ``owner.name`` are held until all of them are there; later calls go through."""
    real, there, all_there = getattr(owner, name), [], asyncio.Event()

    async def held(*args, **kwargs):
        answer = None if before else await real(*args, **kwargs)
        there.append(1)
        if len(there) >= count:
            all_there.set()
        await asyncio.wait_for(all_there.wait(), 20)
        return await real(*args, **kwargs) if before else answer

    monkeypatch.setattr(owner, name, held)
    return there


class _Hold:
    """One call of ``owner.name`` (the first, or the one after ``skip`` others) stops, before or after its work, until the
    test lets it go."""

    def __init__(self, monkeypatch, owner, name, *, after=False, skip=0):
        self.reached, self.go = asyncio.Event(), asyncio.Event()
        real, seen = getattr(owner, name), []

        async def held(*args, **kwargs):
            this_one = len(seen) == skip
            seen.append(1)
            answer = await real(*args, **kwargs) if after else None
            if this_one:
                self.reached.set()
                await asyncio.wait_for(self.go.wait(), 20)
            return answer if after else await real(*args, **kwargs)

        monkeypatch.setattr(owner, name, held)


async def _at(hold, press):
    """Press, and come back when the press is held."""
    task = asyncio.create_task(press)
    reached = asyncio.create_task(hold.reached.wait())
    await asyncio.wait({task, reached}, return_when=asyncio.FIRST_COMPLETED, timeout=20)
    assert hold.reached.is_set(), task.result().text if task.done() else "the step was never reached"
    return task


async def _let_time_pass(edition_id):
    """The edition was not written for over a minute."""
    from bson import ObjectId

    from app.documents import Edition, utcnow

    await Edition.get_motor_collection().update_one({"_id": ObjectId(edition_id)}, {"$set": {"updated_at": utcnow() - timedelta(minutes=2)}})


# --- many presses at once ---


@pytest.mark.parametrize("who", ["member", "owner"])
@needs_mongo
def test_ten_starts_at_once_make_one_run(monkeypatch, tmp_path, who):
    async def scenario():
        from app.documents import Edition, GenerationJob
        from app.main import app

        user = await make_user("owner") if who == "owner" else await _writer()
        _, book, _, url = await _world("new", user)
        waiting = _meet(monkeypatch, Edition, "insert", 10)
        async with api_client(app, token=await sign_in(user)) as api:
            answers = await asyncio.gather(*(api.post(url) for _ in range(10)))
        assert len(waiting) == 10  # they were all past the first look when the first one claimed the book
        assert [a.status_code for a in answers] == [200] * 10, [a.text for a in answers]
        [edition], [job] = await _rows(Edition), await _rows(GenerationJob)
        assert {a.json()["edition"]["id"] for a in answers} == {str(edition["_id"])}
        assert {a.json()["job"]["id"] for a in answers} == {str(job["_id"])} == {edition["job_id"]}
        assert sorted(a.json()["already_running"] for a in answers) == [False] + [True] * 9
        assert (edition["status"], job["status"], job["edition_id"]) == ("queued", "queued", str(edition["_id"]))
        assert (await _starts_used(), await _open_holds()) == ((0, []) if who == "owner" else (1, [str(edition["_id"])]))

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("who", ["member", "owner"])
@pytest.mark.parametrize("route", ["resume", "approve", "redraw"])
@needs_mongo
def test_ten_resumes_at_once_make_one_job(monkeypatch, tmp_path, route, who):
    async def scenario():
        from app import access
        from app.documents import Edition, EditionPage
        from app.main import app
        from app.preflight import high_cost

        user = await make_user("owner") if who == "owner" else await _writer()
        _, _, edition, url = await _world(route, user, lane="owner" if who == "owner" else "free")
        waiting = _meet(monkeypatch, access, "edition_for_write", 10, before=False)
        async with api_client(app, token=await sign_in(user)) as api:
            answers = await asyncio.gather(*(api.post(url) for _ in range(10)))
        assert len(waiting) == 10  # all ten had read the edition before the first one claimed it
        [job] = await _live_jobs()
        won = [a for a in answers if a.status_code == 200]
        assert {a.json()["job"]["id"] for a in won} == {str(job["_id"])}
        if route == "resume":
            assert len(won) == 10 and sorted(a.json()["already_running"] for a in won) == [False] + [True] * 9
        else:  # as when the second press comes later
            detail = "This edition is not waiting for a plan review" if route == "approve" else "The edition is still generating"
            assert len(won) == 1 and [a.json()["detail"] for a in answers if a.status_code == 409] == [detail] * 9
        [row] = await _rows(Edition)
        assert (row["status"], row["job_id"]) == ("queued", str(job["_id"]))
        assert bool(row["policy"].get("plan_approved")) is (route == "approve")
        assert await EditionPage.find(EditionPage.status == "accepted").count() == (1 if route == "redraw" else 2)
        # The nine that lost did not close the hold of the one that won: its money is still set aside.
        assert await _open_holds() == ([] if who == "owner" else [str(edition.id)])
        to_draw = 5 if route == "redraw" else 4
        assert await _day() == (0 if who == "owner" else round(high_cost(WORDS, to_draw, reading=False), 6))
        assert await _starts_used() == 0  # going on is not a new start
        assert await _starts_used("again") == (1 if who == "member" and route != "approve" else 0)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("first", ["resume", "new"])
@needs_mongo
def test_a_resume_beside_a_new_start_on_the_same_book_makes_one_run(monkeypatch, tmp_path, first):
    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, book, edition, resume = await _world("resume")
        new = f"/books/{book.id}/editions"
        # Both have looked and found nothing at work. One then claims the book, and is held before it has its job.
        held = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(resume if first == "resume" else new))
            other = asyncio.create_task(api.post(new if first == "resume" else resume))
            await asyncio.sleep(0.2)
            assert not other.done()  # it waits to hear what became of the first
            held.go.set()
            won, lost = await press, await other
        assert (won.status_code, lost.status_code) == (200, 200), (won.text, lost.text)
        assert (won.json()["already_running"], lost.json()["already_running"]) == (False, True)
        [job] = await _live_jobs()
        assert won.json()["job"]["id"] == lost.json()["job"]["id"] == str(job["_id"])
        assert won.json()["edition"]["id"] == lost.json()["edition"]["id"] == job["edition_id"]
        assert (job["edition_id"] == str(edition.id)) is (first == "resume")
        assert await Edition.find_all().count() == (1 if first == "resume" else 2)
        assert await _open_holds() == [job["edition_id"]]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_resume_and_a_new_start_that_claim_at_the_same_moment_make_one_run(monkeypatch, tmp_path):
    async def scenario():
        from app import starts
        from app.main import app

        user, book, _, resume = await _world("resume")
        met = _meet(monkeypatch, starts, "_check_person", 2)  # the last step before the claim
        async with api_client(app, token=await sign_in(user)) as api:
            answers = await asyncio.gather(api.post(resume), api.post(f"/books/{book.id}/editions"))
        assert len(met) >= 2 and [a.status_code for a in answers] == [200, 200], [a.text for a in answers]
        [job] = await _live_jobs()
        assert {a.json()["job"]["id"] for a in answers} == {str(job["_id"])}
        assert sorted(a.json()["already_running"] for a in answers) == [False, True]
        assert await _open_holds() == [job["edition_id"]]

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize(("route", "meanwhile"), [("resume", "another run came and ended"), ("redraw", "another run came and ended"), ("approve", "stopped")])
@needs_mongo
def test_a_press_that_read_an_older_state_starts_nothing(monkeypatch, tmp_path, route, meanwhile):
    """The page was asked before; what it asked for has been done, or stopped, since."""

    async def scenario():
        from bson import ObjectId

        from app import access
        from app.documents import Edition
        from app.main import app

        user, _, edition, url = await _world(route)
        now = {"job_id": str(ObjectId())} if meanwhile.startswith("another") else {"status": "cancelled"}
        held = _Hold(monkeypatch, access, "edition_for_write", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": now})
            before = await _everything()
            held.go.set()
            answer = await press
        assert (answer.status_code, answer.json()) == (409, {"detail": NOT_WAITING if route == "approve" else STOPPED})
        assert await _everything() == before

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_press_that_lost_to_a_refused_one_asks_for_itself(monkeypatch, tmp_path):
    async def scenario():
        from app import access, starts
        from app.main import app

        user, _, edition, url = await _world("resume")
        read = _Hold(monkeypatch, access, "edition_for_write", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            second = await _at(read, api.post(url))  # it has read the edition as it was before the first press
            real, asked = starts.hold, []

            async def no_room_for_the_first(*args):
                asked.append(args)
                return len(asked) > 1 and await real(*args)

            monkeypatch.setattr(starts, "hold", no_room_for_the_first)
            at_the_money = _Hold(monkeypatch, starts, "hold")
            first = await _at(at_the_money, api.post(url))
            read.go.set()
            await asyncio.sleep(0.2)
            assert not second.done()  # it waits to hear what becomes of the first
            at_the_money.go.set()
            refused, started = await first, await second
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "FREE_DAY_BUDGET"), refused.text
        assert (started.status_code, started.json()["already_running"]) == (200, False), started.text
        [job] = await _live_jobs()
        assert started.json()["job"]["id"] == str(job["_id"])
        assert (await _open_holds(), await _starts_used("again")) == ([str(edition.id)], 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_run_of_the_same_book_is_the_answer_not_a_refusal(monkeypatch, tmp_path):
    """Between the look at the book and the look at the person, another press on this book gets its run."""

    async def scenario():
        from app import starts
        from app.main import app

        user, _, _, url = await _world("new")
        held = _Hold(monkeypatch, starts, "_check_person")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            first = await api.post(url)
            held.go.set()
            second = await press
        assert (first.status_code, first.json()["already_running"]) == (200, False), first.text
        assert (second.status_code, second.json()["already_running"]) == (200, True), second.text
        assert first.json()["job"]["id"] == second.json()["job"]["id"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_run_that_is_gone_on_with_starts_clean(monkeypatch, tmp_path):
    """Why the last run stopped is over, and the lane is that of the person who pays for this one."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, _, edition, url = await _world("resume", lane="owner", error="it stopped", provider_stop={"code": "PROVIDER_LIMIT"})
        held = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            during = (await api.get(f"/editions/{edition.id}")).json()  # from the claim on, not from the job on
            held.go.set()
            assert (await press).status_code == 200
        assert (during["status"], during["error"], during["provider_stop"]) == ("queued", None, None)
        now = await Edition.get(edition.id)
        assert (now.lane, now.error, now.provider_stop) == ("free", None, None)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("starts_a_day", [1, 2])
@needs_mongo
def test_one_free_run_per_person_over_two_books(monkeypatch, tmp_path, starts_a_day):
    """With one start a day the second is stopped by the start, with two by the index on the jobs. One answer for both."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user = await _writer()
        books = [await _book(user), await _book(user)]
        met = _meet(monkeypatch, starts, "take_start" if starts_a_day == 1 else "hold", 2)
        async with api_client(app, token=await sign_in(user)) as api:
            answers = await asyncio.gather(*(api.post(f"/books/{book.id}/editions") for book in books))
        assert len(met) == 2
        won, lost = sorted(answers, key=lambda a: a.status_code)
        assert (won.status_code, lost.status_code) == (200, 409)
        assert lost.json() == {
            "detail": {
                "code": "ONE_RUN",
                "message": "You already have a manga being drawn. Wait until it is done, or stop it.",
                "resets_at": None,
            }
        }
        [edition], [job] = await _rows(Edition), await _live_jobs()
        assert str(edition["_id"]) == job["edition_id"] == won.json()["edition"]["id"]
        assert (await _starts_used(), await _open_holds()) == (1, [job["edition_id"]])

    _run(monkeypatch, tmp_path, scenario, FREE_RUNS_PER_DAY=str(starts_a_day))


@needs_mongo
def test_a_budget_for_one_run_starts_one_and_the_other_keeps_their_start(monkeypatch, tmp_path):
    async def scenario():
        from app import starts
        from app.documents import Edition, FreeStart
        from app.main import app

        people = [await _writer(), await make_user("member", email="writer@example.test", handle="writer", google_sub="sub-2")]
        books = [await _book(person) for person in people]
        met = _meet(monkeypatch, starts, "hold", 2)

        async def press(person, book):
            async with api_client(app, token=await sign_in(person)) as api:
                return await api.post(f"/books/{book.id}/editions")

        answers = await asyncio.gather(*(press(*pair) for pair in zip(people, books)))
        assert len(met) == 2 and sorted(a.status_code for a in answers) == [200, 409]
        [refused] = [a for a in answers if a.status_code == 409]
        assert refused.json()["detail"]["code"] == "FREE_DAY_BUDGET"
        assert await Edition.find_all().count() == 1 and len(await _live_jobs()) == 1 and len(await _open_holds()) == 1
        assert sorted(row["count"] for row in await _rows(FreeStart)) == [0, 1]

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="0.80")


# --- going on with a free manga, again and again ---


@pytest.mark.parametrize("who", ["member", "owner"])
@needs_mongo
def test_the_sixth_time_in_a_day_is_refused(monkeypatch, tmp_path, who):
    """Resume and Stop, by turns: each round can cost a call and count no page. The site owner may."""

    async def scenario():
        from app import starts
        from app.documents import utcnow
        from app.free_pages import next_reset
        from app.main import app

        user = await make_user("owner") if who == "owner" else await _writer()
        lane = "owner" if who == "owner" else "free"
        _, _, one, resume = await _world("resume", user, lane=lane)
        _, _, other, redraw = await _world("redraw", user, lane=lane)
        _, _, waiting, approve = await _world("approve", user, lane=lane)
        async with api_client(app, token=await sign_in(user)) as api:

            async def there_and_back(url, edition):
                answer = await api.post(url)
                if answer.status_code == 200:
                    assert (await api.post(f"/editions/{edition.id}/cancel")).json()["status"] == "cancelled"
                return answer

            for url, edition in [(resume, one), (redraw, other)] * 2 + [(resume, one)]:  # all of a person's books together
                assert (await there_and_back(url, edition)).status_code == 200
            before = await _everything()
            sixth = [await there_and_back(resume, one), await there_and_back(redraw, other)]
            if who == "owner":
                assert [a.status_code for a in sixth] == [200, 200] and await _starts_used("again") == 0
                return
            said = {
                "code": "FREE_AGAIN_TODAY",
                "message": "You continued a free manga 5 times today. Try again tomorrow.",
                "resets_at": next_reset(utcnow()).isoformat(),
            }
            assert [(a.status_code, a.json()["detail"]) for a in sixth] == [(409, said)] * 2
            assert await _everything() == before and before["again"] == 5

            # The first approval of a plan is not going on again: nothing was drawn yet. What comes after it is.
            assert (await there_and_back(approve, waiting)).status_code == 200
            assert (await api.post(f"/editions/{waiting.id}/resume")).json()["detail"] == said

            monkeypatch.setattr(starts, "utcnow", lambda: utcnow() + timedelta(days=1))
            assert (await there_and_back(resume, one)).status_code == 200  # the next day works

    _run(monkeypatch, tmp_path, scenario)


# --- a start that is refused, or breaks ---


async def _use_up(code, user):
    from app.documents import User, utcnow
    from app.free_pages import hold, take_again, take_start

    if code == "FREE_PAGES_OUT":
        await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"free_pages_used": 10}})
    elif code == "FREE_RUN_TODAY":
        await take_start(user, utcnow())
    elif code == "FREE_AGAIN_TODAY":
        for _ in range(5):
            await take_again(user, utcnow())
    elif code == "FREE_DAY_BUDGET":
        assert await hold("somebody-else", 9.99, utcnow())


@pytest.mark.parametrize(
    ("route", "code"),
    [(route, code) for route in ROUTES for code in ("FREE_PAGES_OUT", "FREE_DAY_BUDGET", "ONE_RUN", "ONE_RUN late")]
    + [("new", "FREE_RUN_TODAY"), ("resume", "FREE_AGAIN_TODAY"), ("redraw", "FREE_AGAIN_TODAY")],
)
@needs_mongo
def test_a_refused_start_leaves_no_trace(monkeypatch, tmp_path, route, code):
    async def scenario():
        from app import starts
        from app.documents import GenerationJob, utcnow
        from app.free_pages import next_reset, refusal
        from app.main import app

        stopped = {} if route == "new" else {"error": "it stopped", "provider_stop": {"code": "PROVIDER_LIMIT"}}
        user, _, _, url = await _world(route, **stopped)
        await _use_up(code, user)

        async def run_of_another_book():
            await GenerationJob(kind="generate", book_id="0" * 24, edition_id="1" * 24, lane="free", started_by=str(user.id)).insert()

        if code == "ONE_RUN":
            await run_of_another_book()
        elif code == "ONE_RUN late":  # it comes after every check, right before the job: only the index sees it
            real = starts.hold

            async def hold_then_another(*args):
                held = await real(*args)
                await run_of_another_book()
                before["GenerationJob"] = await _rows(GenerationJob)
                return held

            monkeypatch.setattr(starts, "hold", hold_then_another)
        before = await _everything()
        async with api_client(app, token=await sign_in(user)) as api:
            answer = await api.post(url)
        plain = code.split()[0]
        said = refusal(plain, utcnow())
        resets = next_reset(utcnow()).isoformat() if plain in ("FREE_RUN_TODAY", "FREE_AGAIN_TODAY", "FREE_DAY_BUDGET") else None
        assert answer.status_code == 409, answer.text
        assert answer.json() == {"detail": {"code": plain, "message": said.message, "resets_at": resets}}
        assert await _everything() == before

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize(
    ("route", "breaks_at"), [("new", "take_start")] + [(route, step) for route in ROUTES for step in ("hold", "answer of hold", "insert", "answer of insert")]
)
@needs_mongo
def test_a_start_that_crashes_gives_everything_back(monkeypatch, tmp_path, route, breaks_at):
    async def scenario():
        from app import starts
        from app.documents import GenerationJob
        from app.main import app

        user, _, _, url = await _world(route)
        before = await _everything()
        step = breaks_at.removeprefix("answer of ")
        owner, name = (GenerationJob, "insert") if step == "insert" else (starts, step)
        real = getattr(owner, name)

        async def breaks(*args, **kwargs):
            if breaks_at != step:  # it is written, and the connection breaks before we hear of it
                await real(*args, **kwargs)
            raise ConnectionError("the database went away")

        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(owner, name, breaks)
                with pytest.raises(ConnectionError):
                    await api.post(url)
            assert await _everything() == before
            assert (await api.post(url)).status_code == 200  # and it can be pressed again

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("route", ["approve", "redraw"])
@needs_mongo
def test_what_the_caller_wrote_is_put_back_when_the_answer_is_lost(monkeypatch, tmp_path, route):
    """The plan is approved, or the page reset, and the connection breaks before we hear of it."""

    async def scenario():
        from app.documents import Edition, EditionPage
        from app.main import app

        user, _, _, url = await _world(route)
        before = await _everything()
        collection = type(Edition.get_motor_collection())
        real, lost = collection.update_one, []

        async def the_answer_is_lost(self, which, change, *args, **kwargs):
            answer = await real(self, which, change, *args, **kwargs)
            if not lost and ("policy" in change["$set"] or self.name == EditionPage.Settings.name):
                lost.append(change)
                raise ConnectionError("the database went away")
            return answer

        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(collection, "update_one", the_answer_is_lost)
                with pytest.raises(ConnectionError):
                    await api.post(url)
            assert lost and await _everything() == before
            assert (await api.post(url)).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


class _Died(BaseException):
    """The process is gone: nothing of the request runs any more, the undoing neither."""


@pytest.mark.parametrize("then", ["stop", "resume"])
@pytest.mark.parametrize(
    ("died_at", "left"),  # what is there after it: starts of the day used, holds, jobs
    [("the claim", (0, 0, 0)), ("the start of the day", (1, 0, 0)), ("the hold", (1, 1, 0)), ("the job", (1, 1, 1))],
)
@needs_mongo
def test_what_a_process_that_died_leaves_can_be_stopped_and_resumed(monkeypatch, tmp_path, died_at, left, then):
    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, book, _, url = await _world("new")
        owner, name = {
            "the claim": (Edition, "insert"),
            "the start of the day": (starts, "take_start"),
            "the hold": (starts, "hold"),
            "the job": (GenerationJob, "insert"),
        }[died_at]
        real = getattr(owner, name)

        async def then_die(*args, **kwargs):
            await real(*args, **kwargs)
            raise _Died()

        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(owner, name, then_die)
                with pytest.raises(BaseException):
                    await api.post(url)
            [edition] = await _rows(Edition)
            assert (await _starts_used(), len(await _open_holds()), len(await _live_jobs())) == left
            monkeypatch.setattr(starts, "PATIENCE", 0.1)
            again = await api.post(url)  # nobody makes a second run of the book out of it
            assert (again.status_code, again.json()["already_running"]) == (200, True)

            await _let_time_pass(edition["_id"])
            answer = await api.post(f"/editions/{edition['_id']}/{'cancel' if then == 'stop' else 'resume'}")
            assert answer.status_code == 200, answer.text
        live, holds = await _live_jobs(), await _open_holds()
        if then == "stop":
            assert (answer.json()["status"], live, holds, await _day()) == ("cancelled", [], [], 0)
        else:
            assert answer.json()["edition"]["job_id"] == str(live[0]["_id"]) and len(live) == 1 and holds == [str(edition["_id"])]
        assert await _starts_used() == left[0]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_run_that_a_runner_has_taken_is_not_undone(monkeypatch, tmp_path):
    """The last look at the edition breaks after the runner took the job: the run goes on, with its money."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, _, _, url = await _world("new")

        async def taken_then_breaks(*_args):
            assert await claim_next() is not None
            raise ConnectionError("the database went away")

        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:
                patched.setattr(starts._Start, "_confirm", taken_then_breaks)
                with pytest.raises(ConnectionError):
                    await api.post(url)
        [edition], [job] = await _rows(Edition), await _live_jobs()
        assert (job["status"], edition["job_id"]) == ("running", str(job["_id"]))
        assert (await _open_holds(), await _starts_used()) == ([str(edition["_id"])], 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_edition_whose_job_never_came_can_be_resumed(monkeypatch, tmp_path):
    async def scenario():
        from bson import ObjectId

        from app import starts
        from app.documents import Edition, utcnow
        from app.main import app

        monkeypatch.setattr(starts, "PATIENCE", 0.2)
        user, _, edition, url = await _world("resume")
        lost = str(ObjectId())
        editions = Edition.get_motor_collection()
        await editions.update_one({"_id": edition.id}, {"$set": {"status": "queued", "job_id": lost, "updated_at": utcnow()}})
        async with api_client(app, token=await sign_in(user)) as api:
            young = await api.post(url)  # its start may still be on its way: nobody takes it over
            assert (young.status_code, young.json()["job"], young.json()["already_running"]) == (200, None, True)
            assert (await Edition.get(edition.id)).job_id == lost and await _live_jobs() == []

            await _let_time_pass(edition.id)
            old = await api.post(url)
            assert (old.status_code, old.json()["already_running"]) == (200, False), old.text
        [job] = await _live_jobs()
        assert (await Edition.get(edition.id)).job_id == str(job["_id"]) == old.json()["job"]["id"]
        assert await _open_holds() == [str(edition.id)]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_queued_run_that_waits_in_line_for_long_is_not_taken_over(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        user, _, edition, url = await _world("resume")
        async with api_client(app, token=await sign_in(user)) as api:
            first = (await api.post(url)).json()
            await _let_time_pass(edition.id)
            again = (await api.post(url)).json()
        assert again["job"]["id"] == first["job"]["id"] and again["already_running"] is True
        assert len(await _live_jobs()) == 1

    _run(monkeypatch, tmp_path, scenario)


# --- who is limited, and by how much ---


@needs_mongo
def test_the_owner_has_no_limits(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import FreeStart, SpendDay, User
        from app.main import app

        owner = await make_user("owner")
        await User.get_motor_collection().update_one({"_id": owner.id}, {"$set": {"free_pages_used": 99}})
        async with api_client(app, token=await sign_in(owner)) as api:
            for _ in range(3):
                answer = await api.post(f"/books/{(await _book(owner)).id}/editions")
                assert (answer.status_code, answer.json()["already_running"]) == (200, False), answer.text
            for route in ("resume", "approve", "redraw"):
                _, _, _, url = await _world(route, owner, lane="owner")
                assert (await api.post(url)).status_code == 200, route
        assert [job["lane"] for job in await _live_jobs()] == ["owner"] * 6
        assert await _rows(FreeStart) == [] and await _rows(SpendDay) == []

    _run(monkeypatch, tmp_path, scenario, FREE_DAILY_USD="0")


@needs_mongo
def test_the_estimate_that_is_held(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import BookSource, EditionArtifact, EditionPage, User
        from app.main import app
        from app.preflight import high_cost

        user = await _writer()

        async def held_by(url, body=None) -> float:
            async with api_client(app, token=await sign_in(user)) as api:
                answer = await api.post(url, json=body)
                assert answer.status_code == 200, answer.text
                held = await _day()
                stopped = await api.post(f"/editions/{answer.json()['edition']['id']}/cancel")
            assert stopped.json()["status"] == "cancelled" and await _day() == 0
            return held

        def money(*args, **kwargs):
            return round(high_cost(*args, **kwargs), 6)

        # A new run: the reading, and no more pages than are left.
        assert await held_by((await _world("new", user))[3]) == money(WORDS, 10)
        small = await _book(user, word_count=1000, section_count=3)
        assert await held_by(f"/books/{small.id}/editions") == money(1000, 8)  # it can have eight, and is likely to have six
        # Gone on with, the reading done: the pages that are not drawn yet; a page to draw again is one of them.
        assert await held_by((await _world("resume", user))[3]) == money(WORDS, 4, reading=False)
        assert await held_by((await _world("approve", user, accepted=0))[3]) == money(WORDS, 6, reading=False)
        assert await held_by((await _world("redraw", user))[3]) == money(WORDS, 5, reading=False)
        # Stopped before the plan was there: the reading is paid once more.
        _, _, unread, url = await _world("resume", user)
        await EditionArtifact.find(EditionArtifact.edition_id == str(unread.id)).delete()
        await EditionPage.find(EditionPage.edition_id == str(unread.id)).delete()
        assert await held_by(url) == money(WORDS, 10)
        # A part of a book: the words of that part, for a new run and for one that is gone on with.
        part = await _book(user, page_count=2)
        sections = [{"id": f"s{n}", "title": f"Part {n}", "page_start": n, "page_end": n, "unit_ids": [f"u{n}"]} for n in (1, 2)]
        units = [{"id": f"u{n}", "section_id": f"s{n}", "page_start": n, "page_end": n, "text": "x", "word_count": n * 1000} for n in (1, 2)]
        await BookSource(book_id=str(part.id), parser="test", content_hash="c", page_count=2, sections=sections, units=units).insert()
        assert await held_by(f"/books/{part.id}/editions", {"section_ids": ["s1"]}) == money(1000, 5)
        [stopped] = await _editions_of(part)
        assert await held_by(f"/editions/{stopped['_id']}/resume") == money(1000, 5)
        # Fewer pages left than there are to draw.
        await User.get_motor_collection().update_one({"_id": user.id}, {"$set": {"free_pages_used": 7}})
        assert await held_by((await _world("resume", user))[3]) == money(WORDS, 3, reading=False)

    _run(monkeypatch, tmp_path, scenario, FREE_RUNS_PER_DAY="50", FREE_GOES_ON_PER_DAY="50")


async def _editions_of(book) -> list[dict]:
    from app.documents import Edition

    return await _rows(Edition, book_id=str(book.id))


@needs_mongo
def test_the_lane_of_the_body_must_be_the_persons(monkeypatch, tmp_path):
    async def scenario():
        from app.documents import Edition
        from app.main import app

        owner, member = await make_user("owner"), await _writer()
        for user, lane, status in ((owner, "free", 422), (member, "owner", 422), (member, "own_key", 422), (member, "free", 200)):
            book = await _book(user)
            async with api_client(app, token=await sign_in(user)) as api:
                answer = await api.post(f"/books/{book.id}/editions", json={"lane": lane})
            assert answer.status_code == status, (lane, answer.text)
            if user is owner:
                assert answer.json() == {"detail": "This lane is not open to you."}
        [edition] = await _rows(Edition)
        assert edition["lane"] == "free"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_nobody_else_can_make_a_newer_part(monkeypatch, tmp_path):
    """"Only the newest part can be continued" is asked per book. That is per person too: nobody else can start a run on
    the book, so nobody finds their part out of date because of somebody else."""

    async def scenario():
        from app.documents import Edition, GenerationJob
        from app.main import app

        writer = await _writer()
        book = await _book(writer)
        part = await _read_edition(book, "complete", scope={"section_ids": ["s1"]})
        other = await make_user("member", email="writer@example.test", handle="writer", google_sub="sub-2")
        body = {"continue_from": str(part.id), "section_ids": ["s2"]}
        for stranger in (other, await make_user("owner")):
            async with api_client(app, token=await sign_in(stranger)) as api:
                for url, sent in (
                    (f"/books/{book.id}/editions", None),
                    (f"/books/{book.id}/editions", body),
                    (f"/editions/{part.id}/resume", None),
                    (f"/editions/{part.id}/pages/1/redraw", None),
                ):
                    assert (await api.post(url, json=sent)).status_code == 403, (stranger.handle, url)
        assert await Edition.find_all().count() == 1 and await GenerationJob.find_all().count() == 1

    _run(monkeypatch, tmp_path, scenario)


# --- Stop ---


@needs_mongo
def test_cancel_of_a_queued_free_run_settles_it(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        user, _, _, url = await _world("new")
        async with api_client(app, token=await sign_in(user)) as api:
            made = (await api.post(url)).json()
            assert await _day() > 0
            stopped = await api.post(f"/editions/{made['edition']['id']}/cancel")
            assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled")
            job = (await api.get(f"/jobs/{made['job']['id']}")).json()
        assert (job["status"], job["cancel_requested"], bool(job["finished_at"])) == ("cancelled", True, True)
        assert (await _day(), await _open_holds(), await _live_jobs()) == (0, [], [])
        assert await claim_next() is None
        assert await _starts_used() == 1  # it was started: a stopped run does not give the day's start back

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("held_at", ["before the money", "before the job", "at the job"])
@pytest.mark.parametrize("route", ROUTES)
@needs_mongo
def test_a_start_that_wakes_up_after_a_stop_makes_no_job(monkeypatch, tmp_path, route, held_at):
    async def scenario():
        from app import starts
        from app.documents import Edition, EditionPage, GenerationJob
        from app.main import app

        user, _, edition, url = await _world(route)
        old_jobs = await _rows(GenerationJob)
        confirm, drawn = starts._Start._confirm, []

        async def a_runner_is_quicker(start):  # a job that is there for one moment is enough to be drawn
            drawn.append(await claim_next())
            return await confirm(start)

        monkeypatch.setattr(starts._Start, "_confirm", a_runner_is_quicker)
        held = _Hold(
            monkeypatch,
            *((GenerationJob, "insert") if held_at == "at the job" else (starts, "hold")),
            after=held_at == "before the job",
        )
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            [row] = await _rows(Edition)
            assert row["status"] == "queued"
            young = await api.post(f"/editions/{row['_id']}/cancel")
            assert young.status_code == 409 and young.json() == {"detail": STILL_AT_WORK}

            await _let_time_pass(row["_id"])
            stopped = await api.post(f"/editions/{row['_id']}/cancel")
            assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
            assert await claim_next() is None

            held.go.set()
            answer = await press
        assert answer.status_code == 409, answer.text
        assert answer.json() == {"detail": NOT_WAITING if route == "approve" else STOPPED}
        assert drawn == [] and await claim_next() is None and await _rows(GenerationJob) == old_jobs
        assert (await _day(), await _open_holds(), await _starts_used()) == (0, [], 0)
        [row] = await _rows(Edition)
        assert row["status"] == "cancelled"
        if edition is not None:  # the page that was to be drawn again is as it was
            assert await EditionPage.find(EditionPage.status == "accepted").count() == 2
        async with api_client(app, token=await sign_in(user)) as api:  # and it can be gone on with
            assert (await api.post(f"/editions/{row['_id']}/resume")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("route", ROUTES)
@needs_mongo
def test_the_same_after_the_job_was_inserted(monkeypatch, tmp_path, route):
    async def scenario():
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, _, url = await _world(route)
        old_jobs = await _rows(GenerationJob)
        held = _Hold(monkeypatch, GenerationJob, "insert", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            [row] = await _rows(Edition)
            stopped = await api.post(f"/editions/{row['_id']}/cancel")  # there is a job: no minute to wait
            assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
            assert await claim_next() is None
            held.go.set()
            answer = await press
        assert (answer.status_code, answer.json()) == (409, {"detail": NOT_WAITING if route == "approve" else STOPPED})
        assert await _rows(GenerationJob) == old_jobs
        assert (await _day(), await _open_holds(), await _starts_used()) == (0, [], 0)
        assert [row["status"] for row in await _rows(Edition)] == ["cancelled"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_start_whose_run_was_taken_and_then_stopped_says_what_became_of_it(monkeypatch, tmp_path):
    """The runner had the job before the start had answered: that was a run, and its start of the day is used."""

    async def scenario():
        from app.documents import GenerationJob
        from app.jobs.runner import execute
        from app.main import app

        user, _, _, url = await _world("new")
        held = _Hold(monkeypatch, GenerationJob, "insert", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            job = await claim_next()
            stopped = await api.post(f"/editions/{job.edition_id}/cancel")
            assert (stopped.status_code, stopped.json()["status"]) == (200, "queued")  # the runner will end it
            job.cancel_requested = True
            await execute(job)
            held.go.set()
            answer = await press
        assert answer.status_code == 200, answer.text
        assert (answer.json()["edition"]["status"], answer.json()["job"]["status"]) == ("cancelled", "cancelled")
        assert await _starts_used() == 1

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("age", [0, 2])
@pytest.mark.parametrize("job_status", ["queued", "running"])
@needs_mongo
def test_stop_reaches_a_job_that_is_not_linked(monkeypatch, tmp_path, job_status, age):
    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob, utcnow
        from app.main import app

        user, book, edition, _ = await _world("resume")
        written = utcnow() - timedelta(minutes=age)
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "queued", "updated_at": written}})
        lease = {"lease_owner": "other:1", "lease_expires_at": utcnow() + timedelta(minutes=1)} if job_status == "running" else {}
        job = GenerationJob(
            kind="generate", book_id=str(book.id), edition_id=str(edition.id), status=job_status, lane="free", started_by=str(user.id), **lease
        )
        await job.insert()
        monkeypatch.setattr(starts, "PATIENCE", 0.2)
        async with api_client(app, token=await sign_in(user)) as api:
            answer = await api.post(f"/editions/{edition.id}/cancel")
        assert answer.status_code == 200, answer.text
        row = await GenerationJob.get(job.id)
        assert row.cancel_requested is True
        # A runner that has the job ends it, and the edition with it.
        ended = "cancelled" if job_status == "queued" else "running"
        assert row.status == ended
        assert (await Edition.get(edition.id)).status == ("cancelled" if job_status == "queued" else "queued")

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("the_run", ["waits for a runner", "has a runner", "has no job yet"])
@needs_mongo
def test_a_late_stop_reaches_the_run_that_resume_has_started(monkeypatch, tmp_path, the_run):
    """A second click on Stop has read an edition that had ended. Resume starts it before that Stop goes on."""

    async def scenario():
        from app import access
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, edition, url = await _world("resume")
        read = _Hold(monkeypatch, access, "edition_for_write", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            stop = await _at(read, api.post(f"/editions/{edition.id}/cancel"))
            if the_run == "has no job yet":
                at_the_job = _Hold(monkeypatch, GenerationJob, "insert")
                resume = await _at(at_the_job, api.post(url))
            else:
                assert (await api.post(url)).status_code == 200
            if the_run == "has a runner":
                await claim_next()
            read.go.set()
            stopped = await stop
            if the_run == "has no job yet":
                assert (stopped.status_code, stopped.json()) == (409, {"detail": STILL_AT_WORK})
                at_the_job.go.set()
                assert (await resume).json()["already_running"] is False
                assert len(await _live_jobs()) == 1 and await _open_holds() == [str(edition.id)]
            elif the_run == "has a runner":  # which ends the edition
                assert (stopped.status_code, stopped.json()["status"]) == (200, "queued"), stopped.text
                assert [job["cancel_requested"] for job in await _live_jobs()] == [True]
            else:
                assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
                assert (await Edition.get(edition.id)).status == "cancelled"
                assert (await _live_jobs(), await _open_holds(), await _day()) == ([], [], 0)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("the_run_before", ["writes its last line", "was left behind"])
@needs_mongo
def test_a_stop_right_after_a_resume_is_not_lost_to_the_run_before(monkeypatch, tmp_path, the_run_before):
    """The run before has ended the edition, and its job still says "running" for a moment (the owner may resume then).
    It ends the edition no second time, so Stop does that itself. A dead runner's job writes no last line at all."""

    async def scenario():
        from app.documents import Edition, GenerationJob, utcnow
        from app.main import app

        owner = await make_user("owner")
        _, _, edition, url = await _world("resume", owner, lane="owner")
        ends = utcnow() + timedelta(minutes=1 if the_run_before == "writes its last line" else -1)
        last = {"status": "running", "lease_owner": "other:1", "lease_expires_at": ends}
        jobs = GenerationJob.get_motor_collection()
        await jobs.update_many({}, {"$set": last})

        async def last_line():
            await asyncio.sleep(0.3)
            await jobs.update_one({"lease_owner": "other:1"}, {"$set": {"status": "failed", "lease_owner": None}})

        async with api_client(app, token=await sign_in(owner)) as api:
            assert (await api.post(url)).json()["already_running"] is False
            line = asyncio.create_task(last_line()) if the_run_before == "writes its last line" else None
            stopped = await asyncio.wait_for(api.post(f"/editions/{edition.id}/cancel"), 3)
        assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
        row = await Edition.get(edition.id)
        assert (row.status, (await GenerationJob.get(row.job_id)).status) == ("cancelled", "cancelled")
        if line is not None:
            await line

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_stop_that_waits_for_the_run_before_stops_what_comes_meanwhile(monkeypatch, tmp_path):
    """The Resume makes its job, and a runner takes it, while Stop waits for the last line of the run before."""

    async def scenario():
        from app import starts
        from app.documents import GenerationJob, utcnow
        from app.main import app

        owner = await make_user("owner")
        _, _, edition, url = await _world("resume", owner, lane="owner")
        jobs = GenerationJob.get_motor_collection()
        await jobs.update_many({}, {"$set": {"status": "running", "lease_owner": "other:1", "lease_expires_at": utcnow() + timedelta(minutes=1)}})
        monkeypatch.setattr(starts, "_PAUSE", 1.0)
        at_the_job = _Hold(monkeypatch, starts._Start, "_make_job")
        async with api_client(app, token=await sign_in(owner)) as api:
            resume = await _at(at_the_job, api.post(url))
            stop = asyncio.create_task(api.post(f"/editions/{edition.id}/cancel"))
            while not await jobs.count_documents({"cancel_requested": True}):  # Stop has told the run before, and waits
                await asyncio.sleep(0.01)
            at_the_job.go.set()
            started = (await resume).json()["job"]["id"]
            taken = await claim_next()
            assert (str(taken.id), taken.cancel_requested) == (started, False)
            assert (await stop).status_code == 200
        assert (await GenerationJob.get(started)).cancel_requested is True

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_second_stop_that_meets_a_later_resume_ends_the_edition_too(monkeypatch, tmp_path):
    """Two Stops close the same edition. The first is done and it is resumed before the second one ends the jobs: that
    ends the later job as well, and may not leave the edition waiting for it."""

    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, edition, url = await _world("resume")
        async with api_client(app, token=await sign_in(user)) as api:
            assert (await api.post(url)).status_code == 200
            in_the_middle = _Hold(monkeypatch, starts, "no_later_job")
            second = await _at(in_the_middle, api.post(f"/editions/{edition.id}/cancel"))
            assert (await api.post(f"/editions/{edition.id}/cancel")).json()["status"] == "cancelled"
            assert (await api.post(url)).json()["already_running"] is False
            in_the_middle.go.set()
            stopped = await second
        row = await Edition.get(edition.id)
        assert (stopped.status_code, stopped.json().get("status"), row.status) == (200, "cancelled", "cancelled"), stopped.text
        assert (await GenerationJob.get(row.job_id)).status == "cancelled"
        assert (await _live_jobs(), await _open_holds()) == ([], [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("status", ["complete", "completed_with_failures", "failed", "cancelled"])
@needs_mongo
def test_a_stop_of_an_edition_that_ended_long_ago_changes_nothing(monkeypatch, tmp_path, status):
    async def scenario():
        from app.main import app

        user = await _writer()
        edition = await _read_edition(await _book(user), status)
        before = await _everything()
        async with api_client(app, token=await sign_in(user)) as api:
            answer = await api.post(f"/editions/{edition.id}/cancel")
        assert (answer.status_code, answer.json()["status"]) == (200, status)
        assert await _everything() == before

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_runner_that_takes_the_job_while_stop_works_is_told(monkeypatch, tmp_path):
    """Stop writes twice: to the jobs that wait and to those at work. A job may go from the one to the other in between."""

    async def scenario():
        from app.documents import GenerationJob
        from app.main import app

        user, _, _, url = await _world("new")
        collection = type(GenerationJob.get_motor_collection())
        real, claimed = collection.update_many, []

        async def then_a_runner_comes(self, *args, **kwargs):
            answer = await real(self, *args, **kwargs)
            if self.name == GenerationJob.Settings.name and not claimed:
                claimed.append(await claim_next())
            return answer

        async with api_client(app, token=await sign_in(user)) as api:
            made = (await api.post(url)).json()
            monkeypatch.setattr(collection, "update_many", then_a_runner_comes)
            assert (await api.post(f"/editions/{made['edition']['id']}/cancel")).status_code == 200
        [job] = await _rows(GenerationJob)
        assert claimed and job["cancel_requested"] is True

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_stop_leaves_a_fresh_resume_alone(monkeypatch, tmp_path):
    async def scenario():
        from bson import ObjectId

        from app.api import editions
        from app.documents import Edition
        from app.main import app

        user, _, edition, url = await _world("resume")
        lost = str(ObjectId())  # an old start whose job never came
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "queued", "job_id": lost}})
        real, resumed = editions._reload, []
        async with api_client(app, token=await sign_in(user)) as api:

            async def reload_then_resume(seen):
                fresh = await real(seen)
                if not resumed:
                    resumed.append(await api.post(url))
                return fresh

            monkeypatch.setattr(editions, "_reload", reload_then_resume)
            stop = await api.post(f"/editions/{edition.id}/cancel")
        assert resumed[0].status_code == 200 and resumed[0].json()["already_running"] is False
        assert (stop.status_code, stop.json()) == (409, {"detail": STILL_AT_WORK})
        [job] = await _live_jobs()
        assert (job["status"], job["cancel_requested"], str(job["_id"])) == ("queued", False, resumed[0].json()["job"]["id"])
        row = await Edition.get(edition.id)
        assert (row.status, row.job_id) == ("queued", str(job["_id"]))
        assert await _open_holds() == [str(edition.id)]

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("runner", ["has not claimed it", "died"])
@needs_mongo
def test_ten_stops_at_once_all_say_it_is_stopped(monkeypatch, tmp_path, runner):
    async def scenario():
        from app import access
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, _, url = await _world("new")
        async with api_client(app, token=await sign_in(user)) as api:
            made = (await api.post(url)).json()
            if runner == "died":  # or a Stop did, half way: the job has ended and the edition does not know it
                await GenerationJob.get_motor_collection().update_one({"status": "queued"}, {"$set": {"status": "cancelled", "attempts": 1}})
            _meet(monkeypatch, access, "edition_for_write", 10, before=False)
            answers = await asyncio.gather(*(api.post(f"/editions/{made['edition']['id']}/cancel") for _ in range(10)))
        assert [(a.status_code, a.json().get("status")) for a in answers] == [(200, "cancelled")] * 10, [a.text for a in answers]
        [edition], [job] = await _rows(Edition), await _rows(GenerationJob)
        assert (edition["status"], job["status"], edition["job_id"]) == ("cancelled", "cancelled", str(job["_id"]))
        assert (await _day(), await _open_holds()) == (0, [])

    _run(monkeypatch, tmp_path, scenario)


async def _with_its_text(book, edition):
    """What the end of a manga is counted from: the text of the book, and a reading that found something in it."""
    from app.documents import BookSource, EditionArtifact

    claims = {"claims": [{"id": "k1", "section_id": "s1", "importance": "detail"}]}
    await EditionArtifact.get_motor_collection().update_one({"edition_id": str(edition.id), "kind": "understanding"}, {"$set": {"content": claims}})
    section = {"id": "s1", "title": "Part 1", "page_start": 1, "page_end": 1, "unit_ids": ["u1"]}
    unit = {"id": "u1", "section_id": "s1", "page_start": 1, "page_end": 1, "text": "x", "word_count": 1}
    await BookSource(book_id=str(book.id), parser="test", content_hash="c", page_count=1, sections=[section], units=[unit]).insert()


async def _page_states(edition) -> list[str]:
    from app.documents import EditionPage

    return [page["status"] for page in sorted(await _rows(EditionPage, edition_id=str(edition.id)), key=lambda page: page["page_number"])]


@pytest.mark.parametrize("page", [1, 3], ids=["a drawn page", "a failed page"])
@needs_mongo
def test_the_numbers_after_a_redraw_that_no_runner_took(monkeypatch, tmp_path, page):
    async def scenario():
        from app.documents import Edition, EditionPage
        from app.main import app

        user = await _writer()
        edition = await _read_edition(await _book(user), "completed_with_failures", planned=3, accepted=2, pages_failed=1)
        await EditionPage.get_motor_collection().update_one({"page_number": 3}, {"$set": {"status": "failed"}})
        async with api_client(app, token=await sign_in(user)) as api:
            assert (await api.post(f"/editions/{edition.id}/pages/{page}/redraw")).status_code == 200
            stopped = (await api.post(f"/editions/{edition.id}/cancel")).json()
        assert await _page_states(edition) == ["accepted", "accepted", "failed" if page == 1 else "pending"]
        assert (stopped["status"], stopped["pages_accepted"], stopped["pages_failed"]) == ("cancelled", 2, 1 if page == 1 else 0)
        row = await Edition.get(edition.id)
        assert (row.pages_accepted, row.pages_failed, await _open_holds()) == (2, 1 if page == 1 else 0, [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("missing", [False, True], ids=["every page is drawn", "a page is missing"])
@needs_mongo
def test_a_takeover_of_a_redraw_that_comes_to_nothing_shows_the_page_again(monkeypatch, tmp_path, missing):
    """The start of a redraw died before its job. Resume takes the edition over and is refused: the page comes back, and
    the edition names a job that is there."""

    async def scenario():
        from app import starts
        from app.documents import Edition, EditionPage, FreeStart, GenerationJob
        from app.main import app

        user = await _writer()
        book = await _book(user)
        planned = 3 if missing else 2
        edition = await _read_edition(book, "completed_with_failures" if missing else "complete", planned=planned, accepted=2, pages_failed=planned - 2)
        await _with_its_text(book, edition)
        if missing:
            await EditionPage.get_motor_collection().update_one({"page_number": 3}, {"$set": {"status": "failed"}})
        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:

                async def die(*args, **kwargs):
                    raise _Died()

                patched.setattr(starts._Start, "_make_job", die)
                with pytest.raises(BaseException):
                    await api.post(f"/editions/{edition.id}/pages/{planned}/redraw")
            assert (await _page_states(edition))[planned - 1] == "pending"
            await _let_time_pass(edition.id)
            await FreeStart.get_motor_collection().update_many({}, {"$set": {"again": 5}})
            answer = await api.post(f"/editions/{edition.id}/resume")
            assert (answer.status_code, answer.json()["detail"]["code"]) == (409, "FREE_AGAIN_TODAY"), answer.text
            row = await Edition.get(edition.id)
            assert await _page_states(edition) == ["accepted", "accepted", "pending"][:planned]
            assert (row.status, row.pages_accepted, row.pages_failed) == ("cancelled" if missing else "complete", 2, 0)
            named = await GenerationJob.get(row.job_id)
            assert named is not None and named.status == "cancelled"
            assert (await api.get(f"/editions/{edition.id}")).json()["job"]["id"] == row.job_id
        assert (await _live_jobs(), await _open_holds(), await _day()) == ([], [], 0)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("how", ["the plan waits again", "the edition is stopped too"])
@needs_mongo
def test_an_approval_that_meets_a_stop_says_what_became_of_the_plan(monkeypatch, tmp_path, how):
    """Stop ends the waiting job right before the last look of the approval. Then either of them puts the edition right."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, _, edition, url = await _world("approve", accepted=0)
        last_look = _Hold(monkeypatch, starts._Start, "_confirm")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(last_look, api.post(url))
            if how == "the plan waits again":
                await starts.stop_jobs(await Edition.get(edition.id))  # the first half of a Stop
            else:
                assert (await api.post(f"/editions/{edition.id}/cancel")).json()["status"] == "cancelled"
            last_look.go.set()
            answer = await press
        waits = how == "the plan waits again"
        assert (await Edition.get(edition.id)).status == ("awaiting_plan_review" if waits else "cancelled")
        assert (answer.status_code, answer.json()) == (409, {"detail": STOPPED if waits else NOT_WAITING})
        assert (await _live_jobs(), await _open_holds()) == ([], [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("goes", ["the book", "the account"])
@pytest.mark.parametrize("press", ["cancel", "resume"])
@needs_mongo
def test_a_job_id_that_is_taken_while_the_book_goes_leaves_no_job(monkeypatch, tmp_path, press, goes):
    """Stop, and a Resume that takes over, take the id of a job that never came with a job of their own. It names a person."""

    async def scenario():
        from bson import ObjectId

        from app.deletion import delete_account, let_go
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, book, edition, _ = await _world("resume")
        never_came = {"status": "queued", "job_id": str(ObjectId())}
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": never_came})
        held = _Hold(monkeypatch, GenerationJob, "insert")
        async with api_client(app, token=await sign_in(user)) as api:
            answer = await _at(held, api.post(f"/editions/{edition.id}/{press}"))
            await (let_go(book) if goes == "the book" else delete_account(user))
            held.go.set()
            answer = await answer
        if press == "cancel":
            assert (answer.status_code, answer.json()["status"]) == (200, "cancelled"), answer.text  # kept, and not at work
        else:
            assert answer.status_code == 404, answer.text
        assert await _rows(GenerationJob) == []
        assert (await _day(), await _open_holds(), await _starts_used("again")) == (0, [], 0)
        assert (await Edition.get(edition.id)).job_id is None

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_old_start_that_wakes_up_leaves_a_fresh_resume_alone(monkeypatch, tmp_path):
    """Its edition was taken over after a minute. It touches neither the job nor the money of the one that took it."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, _, _, url = await _world("new")
        held = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            [row] = await _rows(Edition)
            await _let_time_pass(row["_id"])
            fresh = await api.post(f"/editions/{row['_id']}/resume")
            assert (fresh.status_code, fresh.json()["already_running"]) == (200, False), fresh.text
            held.go.set()
            answer = await press
        assert (answer.status_code, answer.json()["already_running"]) == (200, True), answer.text
        [job] = await _live_jobs()
        assert answer.json()["job"]["id"] == fresh.json()["job"]["id"] == str(job["_id"])
        assert (await _open_holds(), await _starts_used(), await _starts_used("again")) == ([str(row["_id"])], 1, 1)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("then", ["it is drawn", "it is stopped"])
@pytest.mark.parametrize("who", ["member", "owner"])
@needs_mongo
def test_an_old_start_that_wakes_up_at_its_job_makes_none(monkeypatch, tmp_path, who, then):
    """It hung right at the insert, after its last look at the edition. Resume has taken the edition over since."""

    async def scenario():
        from app import starts
        from app.documents import GenerationJob
        from app.main import app

        user = await make_user("owner") if who == "owner" else await _writer()
        _, _, edition, url = await _world("resume", user, lane="owner" if who == "owner" else "free")
        confirm, drawn = starts._Start._confirm, []

        async def a_runner_is_quicker(start):  # a job that is there for one moment is enough to be drawn
            drawn.append(await claim_next())
            return await confirm(start)

        held = _Hold(monkeypatch, GenerationJob, "insert")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            await _let_time_pass(edition.id)
            fresh = await api.post(url)
            assert (fresh.status_code, fresh.json()["already_running"]) == (200, False), fresh.text
            if then == "it is drawn":
                await claim_next()
            else:
                assert (await api.post(f"/editions/{edition.id}/cancel")).json()["status"] == "cancelled"
            monkeypatch.setattr(starts._Start, "_confirm", a_runner_is_quicker)
            held.go.set()
            answer = await press
        assert drawn == [] and await claim_next() is None
        live, holds = await _live_jobs(), await _open_holds()
        if then == "it is drawn":  # the answer is that run
            assert (answer.status_code, answer.json()["already_running"]) == (200, True), answer.text
            assert [str(job["_id"]) for job in live] == [fresh.json()["job"]["id"]] == [answer.json()["job"]["id"]]
            assert holds == ([] if who == "owner" else [str(edition.id)])
        else:
            assert (answer.status_code, answer.json()) == (409, {"detail": STOPPED})
            assert (live, holds, await _day()) == ([], [], 0)
        assert await _starts_used("again") == (0 if who == "owner" else 1)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("its_job", ["waits", "has a runner", "has a runner that writes"])
@pytest.mark.parametrize("who", ["member", "owner"])
@needs_mongo
def test_a_takeover_that_finds_the_job_of_the_old_start(monkeypatch, tmp_path, who, its_job):
    """The slow start makes its job after Resume has looked for one and before Resume claims the edition. A job that waits
    makes room. One that a runner has is the run of this edition: Resume steps back and answers with it."""

    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        user = await make_user("owner") if who == "owner" else await _writer()
        _, _, edition, url = await _world("resume", user, lane="owner" if who == "owner" else "free")
        slow = _Hold(monkeypatch, GenerationJob, "insert")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(slow, api.post(url))
            await _let_time_pass(edition.id)
            looked = _Hold(monkeypatch, starts, "_check_person")
            resume = await _at(looked, api.post(url))
            slow.go.set()
            old = (await press).json()["job"]["id"]
            if its_job != "waits":
                assert str((await claim_next()).id) == old
            if its_job.endswith("writes"):  # and its first write comes after Resume's claim
                real = starts.no_later_job

                async def the_runner_writes(which):
                    await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "understanding"}})
                    return await real(which)

                monkeypatch.setattr(starts, "no_later_job", the_runner_writes)
            looked.go.set()
            answer = await resume
        assert answer.status_code == 200, answer.text
        [job] = await _live_jobs()
        row = await Edition.get(edition.id)
        assert answer.json()["job"]["id"] == str(job["_id"]) == row.job_id
        if its_job == "waits":
            assert answer.json()["already_running"] is False and str(job["_id"]) != old
            assert (await GenerationJob.get(old)).status == "cancelled"
        else:
            assert answer.json()["already_running"] is True and str(job["_id"]) == old
            assert row.status == ("understanding" if its_job.endswith("writes") else "queued") and not job["cancel_requested"]
        assert await _open_holds() == ([] if who == "owner" else [str(edition.id)])
        assert await _starts_used("again") == (0 if who == "owner" else 2 if its_job == "waits" else 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_new_start_that_is_stopped_half_way_leaves_a_stopped_edition(monkeypatch, tmp_path):
    """Stop ends its job right after it was made, and then looks for the edition: it may not be gone by then."""

    async def scenario():
        from app import starts
        from app.documents import Edition
        from app.main import app

        user, _, _, url = await _world("new")
        last_look = _Hold(monkeypatch, starts._Start, "_confirm")
        job_ended = _Hold(monkeypatch, starts, "stop_jobs", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(last_look, api.post(url))
            [edition] = await _rows(Edition)
            stop = await _at(job_ended, api.post(f"/editions/{edition['_id']}/cancel"))
            last_look.go.set()
            started = await press
            job_ended.go.set()
            stopped = await stop
        assert (started.status_code, started.json()) == (409, {"detail": STOPPED}), started.text
        assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
        assert (await _live_jobs(), await _open_holds(), await _day(), await _starts_used()) == ([], [], 0, 0)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_takeover_that_breaks_off_leaves_the_old_run_as_it_was(monkeypatch, tmp_path):
    """The database fails before Resume knows if a runner has the job of the slow start. One has, so the money stays."""

    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, edition, url = await _world("resume")
        slow = _Hold(monkeypatch, GenerationJob, "insert")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(slow, api.post(url))
            await _let_time_pass(edition.id)
            looked = _Hold(monkeypatch, starts, "_check_person")
            resume = await _at(looked, api.post(url))
            slow.go.set()
            old = (await press).json()["job"]["id"]
            await claim_next()

            async def fail(which):
                raise RuntimeError("the database went away")

            monkeypatch.setattr(starts, "no_later_job", fail)
            looked.go.set()
            with pytest.raises(RuntimeError, match="went away"):
                await resume
        [job] = await _live_jobs()
        row = await Edition.get(edition.id)
        assert (str(job["_id"]), job["cancel_requested"], row.job_id, row.status) == (old, False, old, "queued")
        assert (await _open_holds(), await _starts_used("again")) == ([str(edition.id)], 1)

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("wakes_up", ["before its job", "after its job"])
@needs_mongo
def test_a_refused_takeover_leaves_the_slow_start_no_run_without_money(monkeypatch, tmp_path, wakes_up):
    """Resume takes the edition over and is refused: it closes the hold, and that was the hold of the slow start."""

    async def scenario():
        from app import starts
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, _, _, url = await _world("new")
        slow = _Hold(monkeypatch, GenerationJob, "insert")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(slow, api.post(url))
            [row] = await _rows(Edition)
            await _let_time_pass(row["_id"])

            async def no_room(*args):
                return False

            monkeypatch.setattr(starts, "hold", no_room)
            resume = f"/editions/{row['_id']}/resume"
            if wakes_up == "before its job":
                refused = await api.post(resume)
                slow.go.set()
            else:  # its job comes while Resume is on its way, and it has not looked again yet
                looked = _Hold(monkeypatch, starts, "_check_person")
                refused = await _at(looked, api.post(resume))
                last_look = _Hold(monkeypatch, starts._Start, "_confirm")
                slow.go.set()
                await asyncio.wait_for(last_look.reached.wait(), 20)
                looked.go.set()
                refused = await refused
                last_look.go.set()
            answer = await press
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "FREE_DAY_BUDGET"), refused.text
        assert (answer.status_code, answer.json()) == (409, {"detail": STOPPED})
        assert (await _live_jobs(), await _open_holds(), await _day()) == ([], [], 0)
        assert (await _starts_used(), await _starts_used("again")) == (0, 0)
        assert [one["status"] for one in await _rows(Edition)] == ["cancelled"]

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_slow_start_that_is_refused_closes_no_hold_but_its_own(monkeypatch, tmp_path):
    """It hung for over a minute at the money, and was refused. While it undoes its claim, Resume is pressed again."""

    async def scenario():
        from app import starts
        from app.main import app

        user, _, edition, url = await _world("resume")
        real, asked = starts.hold, []

        async def no_room_for_the_first(*args):
            asked.append(args)
            return len(asked) > 1 and await real(*args)

        monkeypatch.setattr(starts, "hold", no_room_for_the_first)
        at_the_money, at_the_undoing = _Hold(monkeypatch, starts, "hold"), _Hold(monkeypatch, starts, "settle")
        async with api_client(app, token=await sign_in(user)) as api:
            slow = await _at(at_the_money, api.post(url))
            await _let_time_pass(edition.id)
            at_the_money.go.set()
            await asyncio.wait_for(at_the_undoing.reached.wait(), 20)
            second = asyncio.create_task(api.post(url))
            await asyncio.sleep(0.3)
            at_the_undoing.go.set()
            refused, started = await slow, await second
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "FREE_DAY_BUDGET"), refused.text
        assert (started.status_code, started.json()["already_running"]) == (200, False), started.text
        [job] = await _live_jobs()
        assert started.json()["job"]["id"] == str(job["_id"])
        assert (await _open_holds(), await _starts_used("again")) == ([str(edition.id)], 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_refused_press_closes_the_hold_that_was_left_to_it(monkeypatch, tmp_path):
    """The first press hung for over a minute at the money and was stopped. It sets the money aside after that, and leaves
    it, because Resume has the edition by then. Resume is refused before it comes to the money: nobody else closes it."""

    async def scenario():
        from app import starts
        from app.main import app

        user, _, edition, url = await _world("resume")
        at_the_money = _Hold(monkeypatch, starts, "hold")
        second_person = _Hold(monkeypatch, starts, "take_again", skip=1)
        async with api_client(app, token=await sign_in(user)) as api:
            first = await _at(at_the_money, api.post(url))
            await _let_time_pass(edition.id)
            stopped = await api.post(f"/editions/{edition.id}/cancel")
            assert (stopped.status_code, stopped.json()["status"]) == (200, "cancelled"), stopped.text
            second = await _at(second_person, api.post(url))
            at_the_money.go.set()
            for _ in range(100):
                if await _open_holds():
                    break
                await asyncio.sleep(0.02)
            await asyncio.sleep(0.3)  # the first press has undone its claim, and waits to hear what became of the second
            assert await _open_holds() == [str(edition.id)]
            await _use_up("FREE_AGAIN_TODAY", user)
            second_person.go.set()
            refused, late = await second, await first
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "FREE_AGAIN_TODAY"), refused.text
        assert (late.status_code, late.json()) == (409, {"detail": STOPPED}), late.text
        assert (await _live_jobs(), await _open_holds(), await _day()) == ([], [], 0)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_press_beside_one_that_is_refused_is_not_told_that_it_runs(monkeypatch, tmp_path):
    """A second click finds the edition claimed by the first, which then gets no money: the second one is told so too."""

    async def scenario():
        from app import starts
        from app.main import app

        user, _, _, url = await _world("resume")
        await _use_up("FREE_DAY_BUDGET", user)
        before = await _everything()
        at_the_money = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            first = await _at(at_the_money, api.post(url))
            second = asyncio.create_task(api.post(url))
            await asyncio.sleep(0.2)
            assert not second.done()
            at_the_money.go.set()
            answers = [await first, await second]
        assert [(a.status_code, a.json()["detail"]["code"]) for a in answers] == [(409, "FREE_DAY_BUDGET")] * 2, [a.text for a in answers]
        assert await _everything() == before

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("ended", ["cancelled", "complete"])
@needs_mongo
def test_a_resume_that_read_a_run_at_work_does_not_start_it_again(monkeypatch, tmp_path, ended):
    """The run ends, or is stopped, right after the page asked to go on with it: nobody asked for another one."""

    async def scenario():
        from app import access
        from app.documents import Edition, GenerationJob, utcnow
        from app.main import app

        user, _, edition, url = await _world("resume")
        editions, jobs = Edition.get_motor_collection(), GenerationJob.get_motor_collection()
        await editions.update_one({"_id": edition.id}, {"$set": {"status": "drawing", "updated_at": utcnow()}})
        await jobs.update_many({}, {"$set": {"status": "running"}})
        read = _Hold(monkeypatch, access, "edition_for_write", after=True)
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(read, api.post(url))
            await jobs.update_many({}, {"$set": {"status": "cancelled" if ended == "cancelled" else "succeeded"}})
            await editions.update_one({"_id": edition.id}, {"$set": {"status": ended}})
            before = await _everything()
            read.go.set()
            answer = await press
        assert (answer.status_code, answer.json()["edition"]["status"]) == (200, ended), answer.text
        assert await _everything() == before

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("why", ["FREE_AGAIN_TODAY", "FREE_DAY_BUDGET", "it is stopped"])
@needs_mongo
def test_a_takeover_that_comes_to_nothing_ends_the_edition(monkeypatch, tmp_path, why):
    """The start before it is dead, and its job id is taken: nothing could go on with a "queued" edition any more. The
    money that the dead start had set aside goes back too, also when Resume never got as far as the money."""

    async def scenario():
        from app import starts
        from app.documents import Edition, EditionPage
        from app.main import app

        user, _, _, url = await _world("new")
        async with api_client(app, token=await sign_in(user)) as api:
            with monkeypatch.context() as patched:

                async def die(*args, **kwargs):
                    raise _Died()

                patched.setattr(starts._Start, "_make_job", die)
                with pytest.raises(BaseException):
                    await api.post(url)
            [edition] = await _rows(Edition)
            assert await _open_holds() == [str(edition["_id"])]
            await Edition.get_motor_collection().update_one({"_id": edition["_id"]}, {"$set": {"status": "drawing"}})
            await EditionPage(edition_id=str(edition["_id"]), page_number=1, section_id="s1", status="drawing").insert()
            await _let_time_pass(edition["_id"])
            resume = f"/editions/{edition['_id']}/resume"
            if why == "it is stopped":  # right after its job, before Resume has answered
                last_look = _Hold(monkeypatch, starts._Start, "_confirm")
                press = await _at(last_look, api.post(resume))
                await starts.stop_jobs(await Edition.get(edition["_id"]))  # the first half of a Stop
                last_look.go.set()
                answer = await press
                assert answer.json() == {"detail": STOPPED}, answer.text
            else:
                if why == "FREE_AGAIN_TODAY":
                    await _use_up(why, user)
                else:

                    async def no_room(*args):
                        return False

                    monkeypatch.setattr(starts, "hold", no_room)
                answer = await api.post(resume)
                assert answer.json()["detail"]["code"] == why, answer.text
            assert answer.status_code == 409
            [now] = await _rows(Edition)
            assert (now["status"], await _live_jobs(), await _open_holds(), await _day()) == ("cancelled", [], [], 0)
            assert [page["status"] for page in await _rows(EditionPage)] == ["pending"]

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("route", ["approve", "redraw"])
@needs_mongo
def test_an_old_start_puts_nothing_back_under_the_run_that_took_over(monkeypatch, tmp_path, route):
    """The plan it approved, or the page it reset, is what the new run draws."""

    async def scenario():
        from app import starts
        from app.documents import Edition, EditionPage
        from app.main import app

        user, _, edition, url = await _world(route)
        held = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            await _let_time_pass(edition.id)
            assert (await api.post(f"/editions/{edition.id}/resume")).json()["already_running"] is False
            held.go.set()
            assert (await press).status_code == 409  # as for a second press
        assert len(await _live_jobs()) == 1
        assert bool((await Edition.get(edition.id)).policy.get("plan_approved")) is (route == "approve")
        page = await EditionPage.find_one(EditionPage.page_number == 1)
        assert page.status == ("pending" if route == "redraw" else "accepted")

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_an_old_resume_that_wakes_up_gives_its_time_back(monkeypatch, tmp_path):
    """Two presses of Resume, a minute apart, and one run came of them: it counts once."""

    async def scenario():
        from app import starts
        from app.main import app

        user, _, edition, url = await _world("resume")
        held = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            await _let_time_pass(edition.id)
            assert (await api.post(url)).json()["already_running"] is False
            assert await _starts_used("again") == 2
            held.go.set()
            assert (await press).json()["already_running"] is True
        assert (len(await _live_jobs()), await _open_holds(), await _starts_used("again")) == (1, [str(edition.id)], 1)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_start_that_wakes_up_in_time_keeps_its_edition(monkeypatch, tmp_path):
    """Resume has read the edition as abandoned. Before it can take it over, the slow start goes on."""

    async def scenario():
        from app import access, starts
        from app.documents import Edition
        from app.main import app

        user, _, _, url = await _world("new")
        slow, at_the_job = _Hold(monkeypatch, starts, "hold"), _Hold(monkeypatch, starts._Start, "_make_job")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(slow, api.post(url))
            [row] = await _rows(Edition)
            await _let_time_pass(row["_id"])
            read = _Hold(monkeypatch, access, "edition_for_write", after=True)
            resume = await _at(read, api.post(f"/editions/{row['_id']}/resume"))
            slow.go.set()
            await asyncio.wait_for(at_the_job.reached.wait(), 20)
            read.go.set()
            await asyncio.sleep(0.2)
            assert not resume.done()  # it waits for the job of the start
            at_the_job.go.set()
            started, resumed = await press, await resume
        assert (started.status_code, started.json()["already_running"]) == (200, False), started.text
        assert (resumed.status_code, resumed.json()["already_running"]) == (200, True), resumed.text
        [job] = await _live_jobs()
        assert started.json()["job"]["id"] == resumed.json()["job"]["id"] == str(job["_id"])
        assert (await _open_holds(), await _starts_used()) == ([str(row["_id"])], 1)

    _run(monkeypatch, tmp_path, scenario)


# --- a deletion in the middle ---


@pytest.mark.parametrize("goes", ["the book", "the account"])
@pytest.mark.parametrize("held_at", ["before the money", "before the job", "at the job", "after the job"])
@pytest.mark.parametrize("route", ROUTES)
@needs_mongo
def test_a_deletion_in_the_middle_of_a_start_leaves_nothing(monkeypatch, tmp_path, route, held_at, goes):
    async def scenario():
        from app import starts
        from app.deletion import delete_account, let_go
        from app.documents import Edition, GenerationJob, KeptBook
        from app.main import app

        user, book, edition, url = await _world(route)
        held = _Hold(
            monkeypatch,
            *((GenerationJob, "insert") if held_at.endswith("the job") and held_at != "before the job" else (starts, "hold")),
            after=held_at in ("before the job", "after the job"),
        )
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(held, api.post(url))
            await (let_go(book) if goes == "the book" else delete_account(user))
            held.go.set()
            answer = await press
        assert (answer.status_code, answer.json()) == (404, {"detail": "Book not found" if route == "new" else "Edition not found"})
        assert await _rows(GenerationJob) == []
        assert (await _day(), await _open_holds(), await _starts_used()) == (0, [], 0)
        rows = await _rows(Edition)
        if route == "new":
            assert rows == [] and await KeptBook.find_all().count() == 0
        else:  # it was read, so the manga is kept, cut loose: no person, no job, not at work
            assert [(row["_id"], row["status"], row["job_id"], row["started_by"]) for row in rows] == [(edition.id, "cancelled", None, None)]

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("route", ["new", "resume"])
@needs_mongo
def test_a_deletion_gives_the_money_of_a_waiting_run_back(monkeypatch, tmp_path, route):
    """No runner has the job yet, so nobody else would settle it."""

    async def scenario():
        from app.deletion import let_go
        from app.main import app

        user, book, _, url = await _world(route)
        async with api_client(app, token=await sign_in(user)) as api:
            assert (await api.post(url)).status_code == 200
        assert await _day() > 0
        await let_go(book)
        assert (await _day(), await _open_holds(), await _live_jobs()) == (0, [], [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize(
    ("press", "missing"),
    [("pages/1/redraw", False), ("pages/1/redraw", True), ("pages/3/redraw", True), ("resume", False), ("resume", True)],
)
@needs_mongo
def test_a_kept_book_keeps_the_page_that_was_to_be_drawn_again(monkeypatch, tmp_path, press, missing):
    """The book goes while its redraw waits. Who reads the kept book still finds the page. (Resume: nothing was to be
    drawn again, and the numbers are right too.)"""

    async def scenario():
        from app.deletion import let_go
        from app.documents import Edition, EditionPage
        from app.main import app

        user = await _writer()
        book = await _book(user)
        planned = 3 if missing else 2
        edition = await _read_edition(book, "failed", planned=planned, accepted=2, pages_failed=planned - 2)
        await _with_its_text(book, edition)
        if missing:
            await EditionPage.get_motor_collection().update_one({"page_number": 3}, {"$set": {"status": "failed"}})
        async with api_client(app, token=await sign_in(user)) as api:
            assert (await api.post(f"/editions/{edition.id}/{press}")).status_code == 200
        assert await let_go(book) == "kept"
        row = await Edition.get(edition.id)
        states = ["accepted", "accepted", "pending" if press == "pages/3/redraw" else "failed"][:planned]
        assert await _page_states(edition) == states
        assert (row.status, row.pages_accepted, row.pages_failed) == ("cancelled" if missing else "complete", 2, states.count("failed"))
        assert (row.job_id, row.started_by, await _open_holds(), await _live_jobs()) == (None, None, [], [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize(
    "read, breaks",
    [(False, "at the file"), *((read, at) for read in (False, True) for at in ("at the book", "in the first pass", "in the last pass"))],
)
@needs_mongo
def test_a_deletion_that_breaks_off_gives_the_money_back(monkeypatch, tmp_path, read, breaks):
    """Its first pass has deleted the waiting run, so that a repeat finds nothing to give back."""

    async def scenario():
        from motor.motor_asyncio import AsyncIOMotorCollection

        from app import deletion
        from app.documents import Edition, GenerationJob, LibraryBook
        from app.main import app

        user, book, old, _ = await _world("resume" if read else "new")
        async with api_client(app, token=await sign_in(user)) as api:
            started = await api.post(f"/books/{book.id}/editions")
            assert started.status_code == 200, started.text
        edition_id = started.json()["edition"]["id"]
        assert await _open_holds() == [edition_id]

        real, seen = {name: getattr(AsyncIOMotorCollection, name) for name in ("delete_one", "update_many", "delete_many")}, []

        def broken(name, at, model, turn):
            async def write(self, *args, **kwargs):
                if self.name == model.Settings.name:
                    seen.append(name)
                    if breaks == at and seen.count(name) == turn:
                        raise OSError("the disk")
                return await real[name](self, *args, **kwargs)

            return write

        async def no_file(*args, **kwargs):
            raise OSError("the disk")

        with monkeypatch.context() as patched:
            if breaks == "at the file":
                patched.setattr(deletion, "remove_pdf_if_unused", no_file)
            elif breaks == "at the book":
                patched.setattr(AsyncIOMotorCollection, "delete_one", broken("delete_one", breaks, LibraryBook, 1))
            elif read:  # a write that comes after the rows went
                patched.setattr(AsyncIOMotorCollection, "update_many", broken("update_many", breaks, Edition, 1 if "first" in breaks else 2))
            else:
                from app.documents import BookSource

                patched.setattr(AsyncIOMotorCollection, "delete_many", broken("delete_many", breaks, BookSource, 1 if "first" in breaks else 2))
            with pytest.raises(OSError):
                await deletion.let_go(book)
        assert await Edition.get(edition_id) is None
        assert (await _open_holds(), await _day()) == ([], 0)
        if await LibraryBook.get(book.id) is not None:
            assert await deletion.let_go(book) == ("kept" if read else "deleted")
        assert (await _open_holds(), await _day(), await _rows(GenerationJob)) == ([], 0, [])
        assert [row["_id"] for row in await _rows(Edition)] == ([old.id] if read else [])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("breaks", ["before the step", "after the step"])
@needs_mongo
def test_keeping_a_book_that_breaks_off_once_its_row_is_gone_leaves_no_hold(monkeypatch, tmp_path, breaks):
    """At each step from the row of the book to the money. Nobody can repeat it: the person has no such book any more."""

    async def scenario():
        from motor.motor_asyncio import AsyncIOMotorCollection

        from app import deletion
        from app.documents import DOCUMENTS, Edition, LibraryBook, SpendDay
        from app.main import app

        books, money = LibraryBook.get_motor_collection().name, SpendDay.get_motor_collection().name
        names = ("update_one", "update_many", "delete_one", "delete_many", "count_documents", "find_one", "distinct", "find")
        real = {name: getattr(AsyncIOMotorCollection, name) for name in names}

        async def broke_at(turn) -> bool:
            """Whether keeping the book came to this step after the row went, and broke off there. 0: the row itself went,
            and the answer got lost."""
            for model in DOCUMENTS:
                await model.get_motor_collection().delete_many({})
            user, book, edition, url = await _world("resume")
            async with api_client(app, token=await sign_in(user)) as api:
                assert (await api.post(url)).status_code == 200
            assert await _open_holds() == [str(edition.id)]
            seen = {"gone": False, "steps": 0, "over": False}

            def this_one(collection, name) -> bool:
                seen["over"] = seen["over"] or collection.name == money
                if seen["gone"] and not seen["over"]:
                    seen["steps"] += 1
                    seen["over"] = seen["steps"] == turn
                    return seen["over"]
                return False

            def step(name):
                async def write(self, *args, **kwargs):
                    mine = this_one(self, name)
                    if mine and breaks == "before the step":
                        raise OSError("the disk")
                    answer = await real[name](self, *args, **kwargs)
                    if (self.name, name) == (books, "delete_one"):
                        seen["gone"], mine = True, turn == 0
                    if mine:
                        raise OSError("the disk")
                    return answer

                def read(self, *args, **kwargs):
                    if this_one(self, name):
                        raise OSError("the disk")
                    return real[name](self, *args, **kwargs)

                return read if name == "find" else write

            with monkeypatch.context() as patched:
                for name in names:
                    patched.setattr(AsyncIOMotorCollection, name, step(name))
                try:
                    assert await deletion.let_go(book) == "kept"
                except OSError:
                    pass
            assert await LibraryBook.get(book.id) is None and await Edition.get(edition.id) is not None
            assert (await _open_holds(), await _day()) == ([], 0), f"step {turn}"
            return seen["steps"] == turn

        if breaks == "after the step":
            await broke_at(0)
        steps = 0
        while await broke_at(steps + 1):
            steps += 1
        assert steps >= 6  # the editions, and the five of ``_cut_loose``

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_deletion_that_breaks_off_leaves_a_start_its_money(monkeypatch, tmp_path):
    """The deletion broke off when it had found the edition and not yet deleted it, so the start goes on, with its hold."""

    async def scenario():
        from motor.motor_asyncio import AsyncIOMotorCollection

        from app import deletion, starts
        from app.documents import EditionPage
        from app.main import app

        user, book, _, _ = await _world("new")
        at_the_job = _Hold(monkeypatch, starts._Start, "_make_job")
        real = AsyncIOMotorCollection.delete_many
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(at_the_job, api.post(f"/books/{book.id}/editions"))

            async def breaks_at_the_pages(self, *args, **kwargs):
                if self.name == EditionPage.Settings.name:
                    raise OSError("the disk")
                return await real(self, *args, **kwargs)

            with monkeypatch.context() as patched:
                patched.setattr(AsyncIOMotorCollection, "delete_many", breaks_at_the_pages)
                with pytest.raises(OSError):
                    await deletion.let_go(book)
            assert len(await _open_holds()) == 1
            at_the_job.go.set()
            answer = await press
        assert answer.status_code == 200, answer.text
        assert (len(await _live_jobs()), await _open_holds()) == (1, [answer.json()["edition"]["id"]])

    _run(monkeypatch, tmp_path, scenario)


@pytest.mark.parametrize("goes", ["the book", "the account"])
@pytest.mark.parametrize("read", [False, True])
@pytest.mark.parametrize("its_edition", ["is listed", "comes later"])
@needs_mongo
def test_a_start_that_fits_inside_a_deletion_leaves_no_hold(monkeypatch, tmp_path, its_edition, read, goes):
    """The first pass has listed the editions of the book, and has not deleted them yet: a start gets its money and its
    job now. The run keeps its money as long as its job is there, and the deletion gives it back."""

    async def scenario():
        from app import deletion, starts
        from app.documents import Edition
        from app.main import app

        user, book, _, _ = await _world("resume" if read else "new")
        listed = _Hold(monkeypatch, deletion, "_edition_ids", after=True, skip=1)  # the first look: was the book read?
        second_pass = _Hold(monkeypatch, deletion, "_cut_loose" if read else "_delete_dependents", skip=1)
        money = _Hold(monkeypatch, starts, "hold")
        async with api_client(app, token=await sign_in(user)) as api:
            url = f"/books/{book.id}/editions"
            press = await _at(money, api.post(url)) if its_edition == "is listed" else None
            gone = await _at(listed, deletion.let_go(book) if goes == "the book" else deletion.delete_account(user))
            money.go.set()
            answer = await (press or api.post(url))
            assert answer.status_code == 200, answer.text
            listed.go.set()
            await asyncio.wait_for(second_pass.reached.wait(), 20)
            assert (len(await _live_jobs()), await _open_holds()) == (1, [answer.json()["edition"]["id"]])
            second_pass.go.set()
            await gone
        assert (await _live_jobs(), await _open_holds(), await _day()) == ([], [], 0)
        assert [row["job_id"] for row in await _rows(Edition)] == ([None] if read else [])  # the one that was read is kept

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_deletion_leaves_the_money_of_a_late_start_to_that_start(monkeypatch, tmp_path):
    """Its edition comes after the book row went. It finds that out at its last look and gives its own money back; the
    deletion does not take the money from under it before."""

    async def scenario():
        from app import deletion, starts
        from app.documents import Edition
        from app.main import app

        user, book, _, _ = await _world("resume")
        second_pass = _Hold(monkeypatch, deletion, "_cut_loose", after=True, skip=1)
        at_the_job = _Hold(monkeypatch, starts._Start, "_make_job")
        claim = _Hold(monkeypatch, starts._Start, "claim_new")
        async with api_client(app, token=await sign_in(user)) as api:
            press = await _at(claim, api.post(f"/books/{book.id}/editions"))
            gone = await _at(second_pass, deletion.let_go(book))
            claim.go.set()
            await asyncio.wait_for(at_the_job.reached.wait(), 20)
            second_pass.go.set()
            await gone
            assert len(await _open_holds()) == 1
            at_the_job.go.set()
            answer = await press
        assert answer.status_code == 404, answer.text
        assert (await _live_jobs(), await _open_holds(), await _day(), await _starts_used()) == ([], [], 0, 0)
        assert await _rows(Edition, status="queued") == []

    _run(monkeypatch, tmp_path, scenario)


# --- the indexes ---


@needs_mongo
def test_the_database_holds_the_two_rules(monkeypatch, tmp_path):
    async def scenario():
        from pymongo.errors import DuplicateKeyError

        from app.documents import Edition, GenerationJob

        for status in ("queued", "understanding", "planning", "drawing", "awaiting_plan_review"):
            await Edition.find_all().delete()
            await Edition(book_id="b", status=status).insert()
            for closed in ("complete", "completed_with_failures", "failed", "cancelled"):
                await Edition(book_id="b", status=closed).insert()
            await Edition(book_id="another").insert()
            with pytest.raises(DuplicateKeyError):
                await Edition(book_id="b", status="queued").insert()

        async def job(lane, status="queued", who="me", kind="generate"):
            await GenerationJob(kind=kind, book_id="b", lane=lane, status=status, started_by=who).insert()

        for lane in ("free", "own_key"):  # one of each at a time
            await job(lane, "running")
            await job(lane, "succeeded")
            await job(lane, who="you")
            with pytest.raises(DuplicateKeyError):
                await job(lane)
        for lane, kind in (("owner", "generate"), (None, "generate"), (None, "parse")):
            await job(lane, kind=kind)
            await job(lane, kind=kind)

        assert "one_open_edition_per_book" in await Edition.get_motor_collection().index_information()
        assert "one_run_per_person_and_lane" in await GenerationJob.get_motor_collection().index_information()

    _run(monkeypatch, tmp_path, scenario)
