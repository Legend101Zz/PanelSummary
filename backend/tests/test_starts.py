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
STILL_AT_WORK = "The plan was approved at the same moment. Stop the edition again."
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
    """One call of ``owner.name`` stops, before or after its work, until the test lets it go."""

    def __init__(self, monkeypatch, owner, name, *, after=False):
        self.reached, self.go = asyncio.Event(), asyncio.Event()
        real, seen = getattr(owner, name), []

        async def held(*args, **kwargs):
            first = not seen
            seen.append(1)
            answer = await real(*args, **kwargs) if after else None
            if first:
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
                "message": "You went on with a free manga 5 times today. Try again tomorrow.",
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
    ("route", "breaks_at"), [("new", "take_start")] + [(route, step) for route in ROUTES for step in ("hold", "insert", "answer of insert")]
)
@needs_mongo
def test_a_start_that_crashes_gives_everything_back(monkeypatch, tmp_path, route, breaks_at):
    async def scenario():
        from app import starts
        from app.documents import GenerationJob
        from app.main import app

        user, _, _, url = await _world(route)
        before = await _everything()
        owner, name = (starts, breaks_at) if breaks_at in ("take_start", "hold") else (GenerationJob, "insert")
        real = getattr(owner, name)

        async def breaks(*args, **kwargs):
            if breaks_at == "answer of insert":  # the row is there, and the connection breaks before we hear of it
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
        small = await _book(user, word_count=1000, section_count=1)
        assert await held_by(f"/books/{small.id}/editions") == money(1000, 5)  # it would not have ten pages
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
        from app.documents import Edition, GenerationJob, utcnow
        from app.main import app

        user, book, edition, _ = await _world("resume")
        written = utcnow() - timedelta(minutes=age)
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "queued", "updated_at": written}})
        job = GenerationJob(
            kind="generate", book_id=str(book.id), edition_id=str(edition.id), status=job_status, lane="free", started_by=str(user.id)
        )
        await job.insert()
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


@needs_mongo
def test_a_stop_that_meets_a_deletion_leaves_no_job(monkeypatch, tmp_path):
    """Stop takes the id of a job that never came with a job of its own. The book goes at that moment."""

    async def scenario():
        from bson import ObjectId

        from app import starts
        from app.deletion import let_go
        from app.documents import Edition, GenerationJob
        from app.main import app

        user, book, edition, _ = await _world("resume")
        await Edition.get_motor_collection().update_one({"_id": edition.id}, {"$set": {"status": "queued", "job_id": str(ObjectId())}})
        real = starts.stop_jobs
        seen = []

        async def let_go_before(which):
            seen.append(await GenerationJob.find(GenerationJob.edition_id == str(edition.id)).count())
            if len(seen) == 2:
                jobs = await _rows(GenerationJob)
                await let_go(book)
                await GenerationJob.get_motor_collection().insert_many(jobs)  # as when Stop's own came right after
            return await real(which)

        monkeypatch.setattr(starts, "stop_jobs", let_go_before)
        async with api_client(app, token=await sign_in(user)) as api:
            answer = await api.post(f"/editions/{edition.id}/cancel")
        assert seen == [1, 2]
        assert (answer.status_code, answer.json()["status"]) == (200, "cancelled"), answer.text  # kept, and not at work
        assert [row["status"] for row in await _rows(GenerationJob)] == ["failed"]  # the old one that the test put back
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
