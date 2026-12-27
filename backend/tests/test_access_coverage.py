"""Every route asks the access module who is asking (v0.4 step 2, task 11). Static: no database, no network."""

from __future__ import annotations

import inspect
import re
from pathlib import Path

from fastapi.routing import APIRoute, APIWebSocketRoute

ACCESS_CALLS = (
    "book_for_read(",
    "book_for_write(",
    "book_for_link(",
    "book_for_card(",
    "edition_for_read(",
    "edition_for_write(",
    "job_for_read(",
    "books_for(",
    "require_maker(",
    "require_user(",
    "require_site_owner(",
    "only_the_site_owner(",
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
# Open to everyone, and it reads books, but the same ones whoever asks: it asks the database for what everybody may read
# and gives nobody more (test_feed.py asks as a guest, a member, the maker and the site owner).
SAME_BOOKS_FOR_EVERYONE = {"/feed"}
# With the slash: a future route such as /authors is not a sign-in route and must not be hidden.
SIGN_IN_PREFIXES = ("/auth/", "/api/auth/")

API = Path(__file__).resolve().parents[1] / "app" / "api"


def test_every_handler_calls_the_access_module():
    from app.main import app

    missing = []
    for route in app.routes:
        if not isinstance(route, APIRoute) or route.path in OPEN_ROUTES | SAME_BOOKS_FOR_EVERYONE or route.path.startswith(SIGN_IN_PREFIXES):
            continue
        if not any(call in inspect.getsource(route.endpoint) for call in ACCESS_CALLS):
            missing.append(f"{sorted(route.methods)} {route.path}")
    assert not missing, f"these routes never ask the access module who is asking: {missing}"


def test_the_one_socket_asks_who_is_there():
    """The middleware sees HTTP only, so a socket has to check the Origin and the session itself. A new one needs a look too."""
    from app import relay
    from app.main import app

    sockets = {route.path: route.endpoint for route in app.routes if isinstance(route, APIWebSocketRoute)}
    assert list(sockets) == ["/relay"]
    source = inspect.getsource(sockets["/relay"])
    assert 'ws.headers.get("origin") not in get_settings().cors_origins_list' in source and "relay.standing(token)" in source
    standing = inspect.getsource(relay.standing)
    assert "session_user(" in standing and "can_use_own_key(" in standing


def test_the_worker_s_way_in_is_no_route():
    """It is answered in front of the Origin check and the body limit (app/api/relay.py). A route under this address would
    be answered there too: with a 404."""
    from app.main import app

    assert not [route.path for route in app.routes if getattr(route, "path", "").startswith("/internal")]


def test_the_open_routes_are_real_routes():
    """A path in the allow-list that no route has would hide a typo, and a route later added under that path."""
    from app.main import app

    paths = {route.path for route in app.routes if isinstance(route, APIRoute)}
    assert OPEN_ROUTES | SAME_BOOKS_FOR_EVERYONE <= paths


_LOAD_BY_ID = re.compile(
    r"\b(?:LibraryBook|Edition|GenerationJob)\.get\("
    r"|\b(?:LibraryBook|Edition|GenerationJob)\.find_one\(\s*(?:LibraryBook|Edition|GenerationJob)\.id\b"
)

# The loads by id that route files may make themselves: each one reloads something an access loader (or the handler
# above it) has already let this person see, to show it as it is now. Written out in full, so a new load that
# nothing checked is a new line here, seen in review. (file, the line as written) -> why it is safe.
ALLOWED_RELOADS = {
    ("editions.py", "fresh = await Edition.find_one(Edition.id == edition.id)"): "the edition of a checked id, after a raw update",
    ("editions.py", "job = await GenerationJob.find_one(GenerationJob.id == ObjectId(job_id))"): "_job_of: the id of a checked edition's job",
    ("library.py", "existing = await LibraryBook.get(existing.id)"): "upload: the uploader's own book, read again after its job ended",
    ("library.py", "row = await LibraryBook.get(existing.id)"): "upload: the uploader's own book, when another send wrote it first",
}


def _loads_by_id(files: dict[str, str]) -> list[str]:
    """The lines of these route files (name -> source) that load a book, edition or job by id and are not allowed."""
    return [
        f"{name}:{number}: {line.strip()}"
        for name, source in sorted(files.items())
        for number, line in enumerate(source.splitlines(), 1)
        if _LOAD_BY_ID.search(line) and (name, line.strip()) not in ALLOWED_RELOADS
    ]


def _route_files() -> dict[str, str]:
    return {path.name: path.read_text(encoding="utf-8") for path in sorted(API.glob("*.py"))}


def test_no_route_file_loads_a_book_or_edition_by_id_itself():
    """Loading goes through the access loaders, which answer 404 for what the person may not read."""
    hits = _loads_by_id(_route_files())
    assert not hits, hits


def test_every_allowed_reload_is_still_there():
    """A line that was changed or removed must not stay in the allow-list, ready to excuse a new one."""
    present = {(name, line.strip()) for name, source in _route_files().items() for line in source.splitlines()}
    assert set(ALLOWED_RELOADS) <= present


def test_the_scan_sees_every_way_of_loading_by_id():
    sneaky = {
        "x.py": (
            "a = await LibraryBook.get(book_id)\n"
            "b = await Edition.find_one(Edition.id == ObjectId(edition_id))\n"
            "c = await GenerationJob.find_one( GenerationJob.id == oid)\n"
            "d = await LibraryBook.find_one(LibraryBook.id == x)\n"
            "e = await Edition.find_one(Edition.book_id == x)\n"  # not a load by the id of the edition: not this check's business
        )
    }
    assert [hit.split(":")[1].strip() for hit in _loads_by_id(sneaky)] == ["1", "2", "3", "4"]


def test_the_sign_in_prefixes_do_not_hide_a_route_that_only_starts_like_them():
    assert "/auth/me".startswith(SIGN_IN_PREFIXES) and "/api/auth/google/start".startswith(SIGN_IN_PREFIXES)
    assert not any(path.startswith(SIGN_IN_PREFIXES) for path in ("/authors", "/api/authors", "/auth", "/books/auth/x"))
