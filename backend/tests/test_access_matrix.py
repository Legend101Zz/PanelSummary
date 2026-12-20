"""Who gets what from every route of the app (v0.4 step 2, task 11).

Three viewers (a guest, another member, the site owner) meet two books (public and private, both the site
owner's), each with one finished edition of two pages and its jobs. The table below is written out by hand, one
row per route, so a route added without a row fails `test_every_route_has_a_row`.

Nothing here reaches a model: no key is set, and the paid starts of the site owner only queue jobs in the test
database. The worker of the receipts route is a fake that counts its calls.

Needs a MongoDB at $TEST_MONGODB_URL (throwaway database); skipped if none is reachable.
"""

from __future__ import annotations

import pytest

from helpers import api_client, make_user, run_scenario, sign_in
from test_access_coverage import SIGN_IN_PREFIXES
from test_ownership import _file, _insert_book, _pdf
from test_preflight import needs_mongo

OWNER = "owner@example.test"

# (method, path, rule). The rule says what each viewer gets, see `_expected`:
#   open    anyone, whatever the book
#   read    a public book to everyone; a private book to the site owner only (404 for the others)
#   source  like read, but also 404 on a public book for those who may not edit it (the source, the receipts, the preflight)
#   write   a guest 401 on a public book, a member 403; both 404 on a private book; the site owner is let in
#   upload  no book: a guest 401, a member 403, the site owner is let in
#   install no book: a guest 401, a member 404 (the site owner installs the sample), the site owner is let in
ROWS = [
    ("GET", "/health", "open"),
    ("GET", "/status", "open"),
    ("GET", "/samples", "open"),
    ("GET", "/samples/{sample_id}/preview", "open"),
    ("GET", "/samples/{sample_id}/pdf/page/{page_num}", "open"),
    ("POST", "/samples/{sample_id}", "install"),
    ("POST", "/upload", "upload"),
    ("GET", "/books", "open"),
    ("GET", "/books/{book_id}", "read"),
    ("GET", "/books/{book_id}/preflight", "source"),
    ("GET", "/books/{book_id}/pdf/info", "source"),
    ("GET", "/books/{book_id}/pdf/page/{page_num}", "source"),
    ("GET", "/books/{book_id}/parts", "read"),
    ("GET", "/books/{book_id}/editions", "read"),
    ("GET", "/editions/{edition_id}", "read"),
    ("GET", "/editions/{edition_id}/pages/{page_number}", "read"),
    ("GET", "/jobs/{job_id}", "read"),
    ("GET", "/editions/{edition_id}/receipts", "source"),
    ("POST", "/books/{book_id}/editions", "write"),
    ("POST", "/editions/{edition_id}/resume", "write"),
    ("POST", "/editions/{edition_id}/approve-plan", "write"),
    ("POST", "/editions/{edition_id}/pages/{page_number}/redraw", "write"),
    ("POST", "/editions/{edition_id}/cancel", "write"),
    ("POST", "/books/{book_id}/visibility", "write"),
]

BODIES = {"/books/{book_id}/visibility": {"json": {"visibility": "private"}}}
VIEWERS = ["guest", "member", "owner"]
BOOKS = ["public", "private"]


def _expected(rule: str, viewer: str, book: str):
    """The status a viewer must get, or "in" for "let in": any answer that is not 401, 403, 404 or a crash."""
    if rule == "open":
        return 200
    if rule == "upload":
        return {"guest": 401, "member": 403, "owner": "in"}[viewer]
    if rule == "install":
        return {"guest": 401, "member": 404, "owner": "in"}[viewer]
    if viewer == "owner":
        return 200 if rule in ("read", "source") else "in"
    if book == "private":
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
    assert set(rows) == _routes_of(app), "the table and the app's routes differ"


def test_every_row_has_a_rule_and_a_body_for_a_route_that_takes_one():
    assert {rule for *_, rule in ROWS} <= {"open", "read", "source", "write", "upload", "install"}
    assert set(BODIES) <= {path for _, path, _ in ROWS}


async def _make_edition(book) -> dict:
    """One finished edition of two pages, with a parse job and a generate job that carry events, an error and spend."""
    from app.documents import Edition, EditionPage, GenerationJob, JobEvent, Totals

    book_id = str(book.id)
    parse = GenerationJob(kind="parse", book_id=book_id, status="succeeded", stage="done")
    await parse.insert()
    edition = Edition(
        book_id=book_id,
        status="complete",
        page_total=2,
        pages_accepted=2,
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
    for number in (1, 2):
        await EditionPage(
            edition_id=str(edition.id), page_number=number, section_id="s1", status="accepted", svg="<svg/>"
        ).insert()
    return {"edition_id": str(edition.id), "job_id": str(job.id), "book_id": book_id}


class _CountingWorker:
    """Stands in for the agent worker's egress call: never leaves the process, and counts its calls."""

    def __init__(self):
        self.calls = 0

    async def egress(self):
        self.calls += 1
        return {"requests": 0}


async def _send(api, method: str, path: str, ids: dict):
    url = path.format(page_number=1, page_num=1, sample_id="andersen", **ids)
    if path == "/upload":
        return await api.post(url, files=_file(_pdf("an upload")))
    return await api.request(method, url, **BODIES.get(path, {}))


@needs_mongo
@pytest.mark.parametrize("book_kind", BOOKS)
@pytest.mark.parametrize("viewer", VIEWERS)
def test_who_gets_what_from_every_route(monkeypatch, tmp_path, viewer, book_kind):
    from app import worker_client

    worker = _CountingWorker()
    monkeypatch.setattr(worker_client, "egress", worker.egress)

    async def scenario():
        from app.documents import GenerationJob
        from app.main import app

        site_owner = await make_user("owner")
        books = {kind: await _insert_book(site_owner, kind, with_pdf=True) for kind in BOOKS}
        ids = await _make_edition(books[book_kind])
        who = {"guest": None, "member": await make_user("member"), "owner": site_owner}[viewer]
        jobs_before = await GenerationJob.find_all().count()

        wrong = []
        async with api_client(app, token=await sign_in(who) if who is not None else None) as api:
            for method, path, rule in ROWS:
                want = _expected(rule, viewer, book_kind)
                got = (await _send(api, method, path, ids)).status_code
                ok = got not in (401, 403, 404) and got < 500 if want == "in" else got == want
                if not ok:
                    wrong.append(f"{method} {path} as {viewer} on a {book_kind} book: wanted {want}, got {got}")
        assert not wrong, "\n".join(wrong)

        # Nobody but the site owner starts a run, and only the site owner reaches the worker.
        if viewer != "owner":
            assert await GenerationJob.find_all().count() == jobs_before
        assert worker.calls == (1 if viewer == "owner" else 0)

    run_scenario(
        monkeypatch,
        tmp_path,
        scenario,
        prefix="ps_matrix",
        OWNER_EMAIL=OWNER,
        AGENT_WORKER_URL="http://127.0.0.1:9",  # nothing listens here; /status finds the worker unreachable
    )
