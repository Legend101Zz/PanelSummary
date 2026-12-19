"""The Origin check and the CORS settings (v0.4 step 2, task 2).

Database tests need a MongoDB at $TEST_MONGODB_URL, use a throwaway database and are skipped if none is
reachable. The docs tests need no database.
"""

from __future__ import annotations

import asyncio
import importlib
import uuid

import pytest

from helpers import ORIGIN, api_client
from test_preflight import _env, needs_mongo

REFUSAL = "This request did not come from the PanelSummary site."
PDF = b"%PDF-1.4\n1 0 obj\n<< >>\nendobj\ntrailer\n<< >>\n%%EOF\n"


def _run(monkeypatch, tmp_path, scenario, **env):
    db_name = f"ps_origin_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, **env)
    from app import db as db_module
    from app.settings import get_settings

    async def wrapper():
        from app.db import init_db
        from app.main import app

        client_db = await init_db()
        try:
            await scenario(app, tmp_path / "storage" / "pdfs")
        finally:
            await client_db.drop_database(db_name)

    try:
        asyncio.run(wrapper())
    finally:
        get_settings.cache_clear()
        db_module._client = None


async def _nothing_written(pdf_dir):
    from app.documents import GenerationJob, LibraryBook

    assert await LibraryBook.find_all().count() == 0
    assert await GenerationJob.find_all().count() == 0
    assert not pdf_dir.exists() or not any(pdf_dir.iterdir())


@needs_mongo
def test_a_write_without_origin_is_refused(monkeypatch, tmp_path):
    async def scenario(app, pdf_dir):
        async with api_client(app, origin=None) as api:
            refused = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
        assert refused.status_code == 403 and refused.json() == {"detail": REFUSAL}
        await _nothing_written(pdf_dir)
        async with api_client(app) as api:  # the same request from our site goes through
            ok = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
        assert ok.status_code == 200 and ok.json()["book"]["title"] == "book"

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_a_write_from_another_site_is_refused(monkeypatch, tmp_path):
    async def scenario(app, pdf_dir):
        async with api_client(app, origin="https://example.test") as api:
            refused = await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})
            assert refused.status_code == 403 and refused.json() == {"detail": REFUSAL}
            assert (await api.post("/books/xyz/editions")).status_code == 403  # every route, not only upload
        await _nothing_written(pdf_dir)

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_origin_is_read_from_the_settings_at_request_time(monkeypatch, tmp_path):
    async def scenario(app, pdf_dir):
        monkeypatch.setenv("CORS_ORIGINS", "https://example.test")
        from app.settings import get_settings

        get_settings.cache_clear()
        async with api_client(app, origin="https://example.test") as api:
            assert (await api.post("/upload", files={"file": ("book.pdf", PDF, "application/pdf")})).status_code == 200
        async with api_client(app) as api:  # the default origin is no longer listed
            assert (await api.post("/upload", files={"file": ("other.pdf", PDF + b"x", "application/pdf")})).status_code == 403

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_reads_need_no_origin(monkeypatch, tmp_path):
    async def scenario(app, pdf_dir):
        async with api_client(app, origin=None) as api:
            assert (await api.get("/books")).status_code == 200
            assert (await api.get("/health")).status_code == 200

    _run(monkeypatch, tmp_path, scenario)


@needs_mongo
def test_the_preflight_request_passes(monkeypatch, tmp_path):
    async def scenario(app, pdf_dir):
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
def reload_main():
    """Rebuild ``app.main`` under the current environment; put the default app back afterwards."""
    import app.main
    from app.settings import get_settings

    def reload():
        get_settings.cache_clear()
        return importlib.reload(app.main)

    yield reload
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
