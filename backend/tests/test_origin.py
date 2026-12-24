"""The Origin check and the CORS settings (v0.4 step 2, task 2).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable. The docs tests need no database.
"""

from __future__ import annotations

import asyncio
import importlib

import pytest

from helpers import ORIGIN, api_client, owner_client, run_scenario
from test_preflight import needs_mongo

REFUSAL = "This request did not come from the PanelSummary site."
PDF = b"%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n"


def _pdf_dir(tmp_path):
    return tmp_path / "storage" / "pdfs"


async def _nothing_written(pdf_dir):
    from app.documents import GenerationJob, LibraryBook

    assert await LibraryBook.find_all().count() == 0
    assert await GenerationJob.find_all().count() == 0
    assert not pdf_dir.exists() or not any(pdf_dir.iterdir())


def _run(monkeypatch, tmp_path, scenario):
    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_origin", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_a_write_without_origin_is_refused(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app, origin=None) as api:
            refused = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
        assert refused.status_code == 403 and refused.json() == {"detail": REFUSAL}
        await _nothing_written(_pdf_dir(tmp_path))
        async with await owner_client(app) as api:  # the same request from our site, signed in, goes through
            ok = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
        assert ok.status_code == 200 and ok.json()["book"]["title"] == "book"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_write_from_another_site_is_refused(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app, origin="https://example.test") as api:
            refused = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
            assert refused.status_code == 403 and refused.json() == {"detail": REFUSAL}
            assert (await api.post("/books/xyz/editions")).status_code == 403  # every route, not only upload
        await _nothing_written(_pdf_dir(tmp_path))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "BREW"])
@pytest.mark.parametrize("origin", [None, "null", "http://localhost:3100.example.test", "http://localhost:3100/", "HTTP://LOCALHOST:3100"])
def test_every_write_method_needs_a_listed_origin(monkeypatch, tmp_path, method, origin):
    async def scenario():
        from app.main import app

        async with api_client(app, origin=origin) as api:
            # a known path with files, and an unknown path: the check comes before routing and before 404/405
            refused = await api.request(method, "/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
            assert refused.status_code == 403 and refused.json() == {"detail": REFUSAL}
            assert (await api.request(method, "/no-such-route")).status_code == 403
        await _nothing_written(_pdf_dir(tmp_path))

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_worker_sends_no_origin_and_only_its_one_address_takes_that(monkeypatch, tmp_path):
    """With a good ticket a call for the relay gets past the check (here to the size limit behind it). Nothing else does."""

    async def scenario():
        from bson import ObjectId

        from app import relay
        from app.documents import GenerationJob, utcnow
        from app.main import app

        user, edition = str(ObjectId()), str(ObjectId())
        await GenerationJob(kind="generate", book_id=str(ObjectId()), edition_id=edition, lane="own_key", started_by=user, status="running").insert()
        ticket = {"x-api-key": relay.make_ticket(user, edition, "minimax-flash", utcnow())}
        too_large = b"x" * (relay.MAX_BODY + 1)
        async with api_client(app, origin=None) as worker:
            assert (await worker.post("/internal/relay/v1/messages", content=too_large, headers=ticket)).status_code == 413
            assert (await worker.post("/internal/relay/v1/messages", content=too_large)).status_code == 404
            for path in ("/upload", "/relay", "/auth/signout", "/api/internal/relay/v1/messages", "//internal/relay/v1/messages"):
                refused = await worker.post(path, headers=ticket)
                assert (refused.status_code, refused.json()) == (403, {"detail": REFUSAL}), path

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_origin", OWN_KEY="open", AGENT_WORKER_TOKEN="t" * 40)


@needs_mongo
def test_origin_is_read_from_the_settings_at_request_time(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        monkeypatch.setenv("CORS_ORIGINS", "https://example.test")
        from app.settings import get_settings

        get_settings.cache_clear()
        async with await owner_client(app, origin="https://example.test") as api:
            assert (await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})).status_code == 200
        async with api_client(app) as api:  # the default origin is no longer listed
            assert (await api.post("/upload", files={"file": ("other.pdf", PDF + b"x", "application/pdf")})).status_code == 403

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_reads_need_no_origin(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app, origin=None) as api:
            assert (await api.get("/books")).status_code == 200
            assert (await api.get("/health")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_preflight_request_passes(monkeypatch, tmp_path):
    async def scenario():
        from app.main import app

        async with api_client(app, origin=None) as api:
            response = await api.options(
                "/upload",
                headers={"Origin": ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"},
            )
        assert response.status_code == 200
        assert response.headers["access-control-allow-credentials"] == "true"
        assert response.headers["access-control-allow-origin"] == ORIGIN

    _run(monkeypatch, tmp_path, scenario)


@pytest.fixture
def reload_main(monkeypatch):
    """Rebuild ``app.main`` under the current environment. At the end the environment and the settings
    cache are put back first, and only then is the default app built again, so no later test sees it."""
    import app.main
    from app.settings import get_settings

    def reload():
        get_settings.cache_clear()
        return importlib.reload(app.main)

    yield reload
    monkeypatch.undo()
    get_settings.cache_clear()
    importlib.reload(app.main)


def _paths(module):
    async def fetch():
        async with api_client(module.app, origin=None) as api:
            return [(await api.get(path)).status_code for path in ("/docs", "/redoc", "/openapi.json")]

    return asyncio.run(fetch())


def test_docs_are_off_by_default(monkeypatch, reload_main):
    monkeypatch.delenv("API_DOCS", raising=False)
    assert _paths(reload_main()) == [404, 404, 404]


def test_docs_can_be_switched_on(monkeypatch, reload_main):
    monkeypatch.setenv("API_DOCS", "true")
    assert _paths(reload_main()) == [200, 200, 200]


def test_the_docs_test_leaves_the_default_app_behind():
    """Runs after the docs-on test (file order): the module-level app and the settings are back to default."""
    import app.main
    from app.settings import get_settings

    assert get_settings().api_docs is False
    assert app.main.app.docs_url is None and app.main.app.openapi_url is None


def test_a_star_in_the_cors_origins_stops_the_app(monkeypatch, reload_main):
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3100, *")
    with pytest.raises(RuntimeError) as caught:
        reload_main()
    assert str(caught.value) == "CORS_ORIGINS must list exact origins, not *."
