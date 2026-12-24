"""Shared helpers for tests that call the API as a signed-in person."""

from __future__ import annotations

import asyncio
import functools
import uuid
from typing import Optional

import httpx

ORIGIN = "http://localhost:3100"

_SAMPLE_PEOPLE = {
    "owner": {"name": "Sample Owner", "email": "owner@example.test", "handle": "sample_owner"},
    "member": {"name": "Sample Reader", "email": "reader@example.test", "handle": "sample"},
}


def api_client(app, *, token: Optional[str] = None, origin: Optional[str] = ORIGIN) -> httpx.AsyncClient:
    """A client for the ASGI app: base ``http://api``, an ``Origin`` header unless ``origin`` is None,
    and the session cookie when a token is given, under the name the app expects with the settings in
    force when this is called (``__Host-ps_session`` with secure cookies, else ``ps_session``)."""
    from app.sessions import session_cookie_name

    headers = {"Origin": origin} if origin is not None else {}
    cookies = {session_cookie_name(): token} if token is not None else None
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://api", headers=headers, cookies=cookies)


async def make_user(role: str = "member", **fields):
    """Insert a person. The defaults are the two sample people by role; keyword fields override them."""
    from app.documents import User

    values = {**_SAMPLE_PEOPLE[role], "role": role, **fields}
    user = User(**values)
    await user.insert()
    return user


async def sign_in(user) -> str:
    """Start a session for a person; return the cookie token (only its hash is stored)."""
    from app.documents import utcnow
    from app.sessions import create_session

    return await create_session(str(user.id), utcnow())


async def owner_client(app, *, origin: Optional[str] = ORIGIN) -> httpx.AsyncClient:
    """A client signed in as the sample owner (made here). The test must run with ``OWNER_EMAIL`` set to the
    owner's address (``owner@example.test``), or the person is only a member and cannot make manga."""
    from app.access import is_site_owner

    user = await make_user("owner")
    assert is_site_owner(user), "set OWNER_EMAIL=owner@example.test for this test, or the sample owner is only a member"
    return api_client(app, token=await sign_in(user), origin=origin)


@functools.lru_cache(maxsize=None)  # the same bytes each time: a test sends "the same file" again
def untitled_pdf(word: str = "plain") -> bytes:
    """A readable PDF with no title in its data and no heading on page 1: every line is body text."""
    import fitz

    with fitz.open() as doc:
        page = doc.new_page()
        for line in range(16):
            page.insert_text((72, 72 + 14 * line), f"the {word} river went past the old mill and on to line {line}")
        return doc.tobytes()


def pdf_that_says(where: str, utf_16_hex: str, sections: int = 1) -> bytes:
    """A readable PDF whose "Title", "Author" or outline ("toc", with so many sections on its one page) is these bytes:
    PyMuPDF writes no half of a character itself."""
    import fitz

    with fitz.open(stream=untitled_pdf()) as doc:
        if where == "toc":
            doc.set_toc([[1, "x", 1]] * sections)
            places = [xref for xref in range(1, doc.xref_length()) if doc.xref_get_key(xref, "Title")[0] != "null"]
        else:
            doc[0].insert_text((72, 400), "A")  # or a title or an author "A" does not count
            doc.set_metadata({"title": "x", "author": "x"})
            places = [int(doc.xref_get_key(-1, "Info")[1].split()[0])]
        for xref in places:
            doc.xref_set_key(xref, "Title" if where == "toc" else where, f"<FEFF{utf_16_hex}>")
        return doc.tobytes()


def heavy_pdf(levels: int = 12) -> bytes:
    """A small PDF with one page made to be heavy: each level draws the level under it ten times. Seven levels take
    PyMuPDF several seconds to draw, and longer to read; twelve take days."""
    import fitz

    with fitz.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 72), "x")
        inside = f"/Font<</T {page.get_fonts()[0][0]} 0 R>>"
        content = b"BT /T 12 Tf 72 72 Td (word) Tj ET "
        for _ in range(levels):
            form = doc.get_new_xref()
            doc.update_object(form, f"<</Type/XObject/Subtype/Form/BBox[0 0 600 800]/Resources<<{inside}>>>>")
            doc.update_stream(form, content)
            inside, content = f"/XObject<</F {form} 0 R>>", b"/F Do " * 10
        doc.xref_set_key(page.xref, "Resources", f"<<{inside}>>")
        doc.update_stream(page.get_contents()[0], b"/F Do ")
        return doc.tobytes()


def run_scenario(monkeypatch, tmp_path, scenario, *, prefix: str = "ps_test", **env) -> None:
    """Run ``scenario()`` (an async function with no arguments) against a throwaway database.

    The environment is set by ``test_preflight._env`` (random database, storage under ``tmp_path``, extra
    variables as keywords), ``init_db()`` runs, and the database is dropped afterwards."""
    from app import db as db_module
    from app.settings import get_settings
    from test_preflight import _env

    db_name = f"{prefix}_{uuid.uuid4().hex[:8]}"
    _env(monkeypatch, tmp_path, db_name, **env)

    async def wrapper():
        from app.db import init_db

        client_db = await init_db()
        try:
            await scenario()
        finally:
            await client_db.drop_database(db_name)
            db_module.close_db()  # close the client, not just forget it (else: ResourceWarning, unclosed MongoClient)

    try:
        asyncio.run(wrapper())
    finally:
        get_settings.cache_clear()
        db_module.close_db()


async def claim_next():
    """The next job as the runner would take it: the lanes in their order, the oldest job of the first that has one."""
    from app.jobs.runner import claim_job
    from app.lanes import SLOTS

    for lane in SLOTS:
        job = await claim_job(lane)
        if job is not None:
            return job
    return None
