"""Every route asks the access module who is asking (v0.4 step 2, task 11). Static: no database, no network."""

from __future__ import annotations

import inspect
import re
from pathlib import Path

from fastapi.routing import APIRoute

ACCESS_CALLS = (
    "book_for_read(",
    "book_for_write(",
    "edition_for_read(",
    "edition_for_write(",
    "job_for_read(",
    "books_for(",
    "require_maker(",
    "require_user(",
    "require_site_owner(",
)

# Open to everyone and the same for everyone: they read no book and no person. The sign-in routes (under /auth
# and /api/auth) check who is asking themselves, and test_auth_api.py covers them.
OPEN_ROUTES = {
    "/health",
    "/status",
    "/samples",
    "/samples/{sample_id}/preview",
    "/samples/{sample_id}/pdf/page/{page_num}",
}
SIGN_IN_PREFIXES = ("/auth", "/api/auth")

API = Path(__file__).resolve().parents[1] / "app" / "api"


def test_every_handler_calls_the_access_module():
    from app.main import app

    missing = []
    for route in app.routes:
        if not isinstance(route, APIRoute) or route.path in OPEN_ROUTES or route.path.startswith(SIGN_IN_PREFIXES):
            continue
        if not any(call in inspect.getsource(route.endpoint) for call in ACCESS_CALLS):
            missing.append(f"{sorted(route.methods)} {route.path}")
    assert not missing, f"these routes never ask the access module who is asking: {missing}"


def test_the_open_routes_are_real_routes():
    """A path in the allow-list that no route has would hide a typo, and a route later added under that path."""
    from app.main import app

    paths = {route.path for route in app.routes if isinstance(route, APIRoute)}
    assert OPEN_ROUTES <= paths


def test_no_route_file_loads_a_book_or_edition_by_id_itself():
    """Loading goes through the access loaders, which answer 404 for what the person may not read."""
    pattern = re.compile(r"\b(LibraryBook|Edition|GenerationJob)\.get\(")
    hits = [
        f"{path.name}:{number}: {line.strip()}"
        for path in sorted(API.glob("*.py"))
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if pattern.search(line)
    ]
    assert not hits, hits
