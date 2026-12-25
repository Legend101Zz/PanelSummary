"""Who gets what from every route of the app (v0.4 step 2, task 11).

Five viewers (a guest, another member, the member who made the manga, the site owner, and a guest who sends the secret
link of the book) meet four books (a public one, a
private one, a public one that the site owner hid, and a public one whose first page was never drawn; all the writer's),
each with one finished edition of two pages and its jobs, once with MAKING=owner and once with MAKING=open. The table
below is written out by hand, one row per route, so a route added without a row fails `test_every_route_has_a_row`.

Nothing here reaches a model: no key is set, and the paid starts only queue jobs in the test database. The worker
of the receipts route is a fake that counts its calls.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from helpers import api_client, make_user, run_scenario, sign_in
from test_access_coverage import SIGN_IN_PREFIXES
from test_ownership import _file, _insert_book, _pdf
from test_preflight import needs_mongo

OWNER = "owner@example.test"

# (method, path, rule). The rule says what each viewer gets, see `_expected`:
# A hidden book answers as a private one, whatever its visibility says, and so does one whose first page was never drawn:
# this is not said again below.
#   open    anyone, whatever the book
#   read    a public book to everyone; a private book to the writer and the site owner only (404 for the others)
#   linked  like read, and a private book also to who sends its secret link: these five routes and no other. Not a hidden
#           book, nor one whose first page was never drawn
#   the link  what the link itself opens: 404 to everyone who sends none, whatever the book
#   the preview  a public book to everyone; the others to nobody, not to the writer either: a robot asks, and sends nothing
#   the card  the secret address of a preview: to everyone while the secret link opens the book, whatever they send
#   source  like read, but also 404 on a public book for those who may not edit it (the source, the receipts, the preflight)
#   write   a guest 401 on a public book, a member 403; both 404 on a private book; the writer and the site owner are let in
#   paid    starts or restarts a job that calls the model: like write for a guest and a member; the writer is let in
#           only with MAKING=open (else 403); the site owner is 403 on the writer's book in both modes
#   upload  no book: a guest 401; a member and the writer 403, let in with MAKING=open; the site owner is let in
#   install no book: a guest 401, a member and the writer 404 (the site owner installs the sample), the site owner is let in
#   own     the person who has the book and nobody else: the writer is let in; a guest 401 and a member 403 on a public
#           book, both 404 on a private one; the site owner is 403 on the writer's book
#   save    a guest 401; the writer 409, it is their own; a public book for everybody else; 404 on a private one, also for
#           the site owner, who can read it
#   signed in  whatever the book: a guest 401, everybody else 200
#   site owner  whatever the book: the site owner is let in, everybody else 404 (test_reports.py: as a path that has no route)
# The row that removes the book is the last one: a removed book answers no other row.
ROWS = [
    ("GET", "/health", "open"),
    ("GET", "/status", "open"),
    ("GET", "/samples", "open"),
    ("GET", "/samples/{sample_id}/preview", "open"),
    ("GET", "/samples/{sample_id}/pdf/page/{page_num}", "open"),
    ("POST", "/samples/{sample_id}", "install"),
    ("POST", "/upload", "upload"),
    ("GET", "/feed", "open"),
    ("GET", "/books", "open"),
    ("GET", "/books?scope=saved", "signed in"),
    ("GET", "/books/{book_id}", "linked"),
    ("GET", "/books/{book_id}/preflight", "source"),
    ("GET", "/books/{book_id}/pdf/info", "source"),
    ("GET", "/books/{book_id}/pdf/page/{page_num}", "source"),
    ("GET", "/books/{book_id}/parts", "read"),
    ("GET", "/books/{book_id}/editions", "linked"),
    ("GET", "/editions/{edition_id}", "linked"),
    ("GET", "/editions/{edition_id}/pages/{page_number}", "linked"),
    ("GET", "/jobs/{job_id}", "read"),
    ("GET", "/editions/{edition_id}/receipts", "source"),
    ("POST", "/books/{book_id}/editions", "paid"),
    ("POST", "/editions/{edition_id}/resume", "paid"),
    ("POST", "/editions/{edition_id}/approve-plan", "paid"),
    ("POST", "/editions/{edition_id}/pages/{page_number}/redraw", "paid"),
    ("POST", "/editions/{edition_id}/cancel", "write"),
    ("POST", "/books/{book_id}/save", "save"),
    ("POST", "/books/{book_id}/save?away", "signed in"),
    ("POST", "/books/{book_id}/report", "linked"),
    ("GET", "/links/me", "the link"),
    ("GET", "/cards/m/{book_id}.png", "the preview"),
    ("GET", "/cards/m/{book_id}/{page}.png", "the preview"),
    ("GET", "/cards/s/{share_card}.png", "the card"),
    ("POST", "/books/{book_id}/link", "own"),
    ("GET", "/reports", "site owner"),
    ("POST", "/reports/{book_id}/close", "site owner"),  # after the report
    ("POST", "/books/{book_id}/hidden", "site owner"),
    ("POST", "/books/{book_id}/visibility", "write"),  # "private": the site owner may make a member's book private
    ("POST", "/books/{book_id}/visibility?public", "own"),  # "public"
    ("POST", "/books/{book_id}/remove", "own"),
]

BODIES = {
    "/books/{book_id}/save": {"json": {"saved": True}},
    "/books/{book_id}/save?away": {"json": {"saved": False}},
    "/books/{book_id}/report": {"json": {"reason": "other", "note": "a note"}},
    "/books/{book_id}/link": {"json": {"on": True}},
    "/reports/{book_id}/close": {"json": {"last_at": "2026-12-20T00:00:00Z"}},
    "/books/{book_id}/hidden": {"json": {"hidden": True}},
    "/books/{book_id}/visibility": {"json": {"visibility": "private"}},
    "/books/{book_id}/visibility?public": {"json": {"visibility": "public"}},
}
VIEWERS = ["guest", "member", "writer", "owner", "linked"]  # linked: a guest who sends the secret link of the book
MAKING = ["owner", "open"]
THEN = datetime(2026, 12, 20, tzinfo=timezone.utc)
BOOKS = {  # how the book is stored
    "public": {"visibility": "public", "feed_at": THEN},
    "private": {"visibility": "private", "feed_at": THEN},
    "hidden": {"visibility": "public", "feed_at": THEN, "hidden_at": THEN},
    "undrawn": {"visibility": "public", "feed_at": None},
}
CLOSED = ("private", "hidden", "undrawn")  # to everyone but its writer and the site owner


def _link(kind: str) -> str:
    """The secret link of the book of this kind."""
    return kind.ljust(43, "_")


def _expected(rule: str, viewer: str, book: str, making: str):
    """The status a viewer must get, or "in" for "let in": any answer that is not 401, 403, 404 or a crash."""
    if rule == "open":
        return 200
    if rule in ("linked", "the link") and viewer == "linked":
        return 404 if book in ("hidden", "undrawn") else 200
    if rule == "the link":
        return 404
    if rule == "the preview":
        return 404 if book in CLOSED else 200
    if rule == "the card":
        return 404 if book in ("hidden", "undrawn") else 200
    rule = "read" if rule == "linked" else rule
    viewer = "guest" if viewer == "linked" else viewer
    member_starts = "in" if making == "open" else 403
    if rule == "upload":
        return {"guest": 401, "member": member_starts, "writer": member_starts, "owner": "in"}[viewer]
    if rule == "install":
        return {"guest": 401, "member": 404, "writer": 404, "owner": "in"}[viewer]
    if rule == "signed in":
        return 401 if viewer == "guest" else 200
    if rule == "site owner":
        return "in" if viewer == "owner" else 404
    if rule == "save":
        return {"guest": 401, "writer": 409}.get(viewer, 404 if book in CLOSED else 200)
    if rule == "own":
        if viewer == "writer":
            return "in"
        if viewer == "owner":
            return 403
        return 404 if book in CLOSED else {"guest": 401, "member": 403}[viewer]
    if viewer in ("writer", "owner"):
        if rule in ("read", "source"):
            return 200
        if rule == "write":
            return "in"
        return member_starts if viewer == "writer" else 403
    if book in CLOSED:
        return 404
    if rule == "read":
        return 200
    if rule == "source":
        return 404
    return {"guest": 401, "member": 403}[viewer]


def _routes_of(app) -> set[tuple[str, str]]:
    from fastapi.routing import APIRoute

    return {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute) and not route.path.startswith(SIGN_IN_PREFIXES)
        for method in route.methods
    }


def test_every_route_has_a_row():
    """The sign-in routes under /auth and /api/auth are covered by test_auth_api.py."""
    from app.main import app

    rows = [(method, path) for method, path, _ in ROWS]
    assert len(rows) == len(set(rows)), "a route has two rows"
    # what follows a "?" is the query, or names the body, of a second row: who may ask that differs
    assert {(method, path.split("?")[0]) for method, path in rows} == _routes_of(app), "the table and the app's routes differ"


def test_every_row_has_a_rule_and_a_body_for_a_route_that_takes_one():
    assert {rule for *_, rule in ROWS} <= {"open", "read", "linked", "the link", "the preview", "the card", "source", "write", "paid", "upload", "install", "own", "save", "signed in", "site owner"}
    assert set(BODIES) <= {path for _, path, _ in ROWS}


async def _make_edition(book, first: str = "accepted") -> dict:
    """One finished edition of two pages, with a parse job and a generate job that carry events, an error and spend.
    ``first``: how its first page ended."""
    from app.documents import Edition, EditionPage, GenerationJob, JobEvent, Totals

    book_id = str(book.id)
    parse = GenerationJob(kind="parse", book_id=book_id, status="succeeded", stage="done")
    await parse.insert()
    edition = Edition(
        book_id=book_id,
        status="complete" if first == "accepted" else "completed_with_failures",
        page_total=2,
        pages_accepted=2 if first == "accepted" else 1,
        totals=Totals(calls=4, cost_usd=0.5),
        policy={"harness": "secret-harness"},
    )
    await edition.insert()
    job = GenerationJob(
        kind="generate",
        book_id=book_id,
        edition_id=str(edition.id),
        status="succeeded",
        stage="done",
        events=[JobEvent(stage="drawing", message="page one")],
    )
    await job.insert()
    edition.job_id = str(job.id)
    await edition.save()
    for number, status in ((1, first), (2, "accepted")):
        art = {"svg": '<svg xmlns="http://www.w3.org/2000/svg"/>', "svg_hash": "of-this-svg"} if status == "accepted" else {}
        await EditionPage(edition_id=str(edition.id), page_number=number, section_id="s1", status=status, **art).insert()
    await book.set({"feed_edition_id": str(edition.id)})
    return {"edition_id": str(edition.id), "job_id": str(job.id), "book_id": book_id, "share_card": book.share_card}


class _CountingWorker:
    """Stands in for the agent worker's egress call: never leaves the process, and counts its calls."""

    def __init__(self):
        self.calls = 0

    async def egress(self):
        self.calls += 1
        return {"requests": 0}


async def _send(api, method: str, path: str, ids: dict):
    url = path.format(page_number=1, page_num=1, page=1, sample_id="andersen", **ids)
    if path == "/upload":
        return await api.post(url, files=_file(_pdf("an upload")))
    return await api.request(method, url, **BODIES.get(path, {}))


@needs_mongo
@pytest.mark.parametrize("book_kind", BOOKS)
@pytest.mark.parametrize("viewer", VIEWERS)
@pytest.mark.parametrize("making", MAKING)
def test_who_gets_what_from_every_route(monkeypatch, tmp_path, making, viewer, book_kind):
    from app import worker_client

    worker = _CountingWorker()
    monkeypatch.setattr(worker_client, "egress", worker.egress)

    async def scenario():
        from app.documents import GenerationJob
        from app.main import app

        site_owner = await make_user("owner")
        writer = await make_user("member", name="Sample Writer", email="writer@example.test", handle="writer")
        books = {kind: await _insert_book(writer, with_pdf=True, share_link=_link(kind), share_card=f"the-card-of-{kind}", **stored) for kind, stored in BOOKS.items()}
        ids = await _make_edition(books[book_kind], "failed" if book_kind == "undrawn" else "accepted")
        who = {"guest": None, "member": await make_user("member"), "writer": writer, "owner": site_owner, "linked": None}[viewer]
        assert await GenerationJob.find(GenerationJob.status == "queued").count() == 0

        async def runs_started():
            return await GenerationJob.find(GenerationJob.kind == "generate", GenerationJob.status != "succeeded").to_list()

        wrong = []
        started = None
        async with api_client(app, token=await sign_in(who) if who is not None else None) as api:
            if viewer == "linked":
                api.headers["X-Share-Link"] = _link(book_kind)
            for method, path, rule in ROWS:
                if path.endswith("/remove"):
                    started = await runs_started()  # read before: a removed book takes its jobs with it
                want = _expected(rule, viewer, book_kind, making)
                got = (await _send(api, method, path, ids)).status_code
                ok = got not in (401, 403, 404) and got < 500 if want == "in" else got == want
                if not ok:
                    wrong.append(f"{method} {path} as {viewer} on a {book_kind} book: wanted {want}, got {got}")
        assert not wrong, "\n".join(wrong)

        # Nobody but the writer, when making is open, starts a run here, and theirs is never in the owner's lane.
        # Only the site owner reaches the worker.
        # (An upload queues a job that reads the PDF, and the sample install copies finished ones: neither calls a model.)
        assert bool(started) is (viewer == "writer" and making == "open")
        assert {job.lane for job in started} <= {"free"}
        assert worker.calls == (1 if viewer == "owner" else 0)

    run_scenario(
        monkeypatch,
        tmp_path,
        scenario,
        prefix="ps_matrix",
        OWNER_EMAIL=OWNER,
        MAKING=making,
        AGENT_WORKER_URL="http://127.0.0.1:9",  # nothing listens here; /status finds the worker unreachable
    )
