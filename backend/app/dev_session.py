"""A signed-in session for local testing: ``python -m app.dev_session owner|member|writer --out <file>``.

It makes (or finds) one of three sample people (the site owner and two members) and starts a session for
them, then writes the cookie token to a private file. It exists so a test browser or script can be signed in without Google. The owner
session counts as the site owner only on a server whose OWNER_EMAIL is the sample owner's address.

The file is JSON: ``role`` (which sample person: owner, member or writer), ``token``, ``handle``, and
``cookie``, the name of the session cookie this server expects (``ps_session`` on local http, ``__Host-ps_session`` when COOKIE_SECURE is on), so no script
has to guess it.

It refuses unless ALL of these hold: the switch ``DEV_SESSIONS=1`` is set; the database address is
``mongodb://`` with exactly one plain host, ``127.0.0.1`` or ``localhost`` (a port is fine); the address has
no user name or password; and it has no options (nothing after a ``?``). The check runs before any
database connection is made, and the token is never printed.

What the check cannot see: a tunnel that makes a local port lead to another machine, and running the tool
on a server whose own database listens locally without a password. Use it on a developer's machine, with
a database you can lose.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
from pathlib import Path
from typing import Literal, Mapping, Optional

from app.accounts import free_handle
from app.db import close_db, init_db
from app.documents import User, utcnow
from app.sessions import create_session, session_cookie_name, session_user
from app.settings import get_settings

Person = Literal["owner", "member", "writer"]  # "writer" is a second member: one who has manga of their own

SAMPLE_PEOPLE: dict[str, dict[str, str]] = {
    "owner": {"name": "Sample Owner", "email": "owner@example.test", "handle": "sample_owner"},
    "member": {"name": "Sample Reader", "email": "reader@example.test", "handle": "sample"},
    "writer": {"name": "Sample Writer", "email": "writer@example.test", "handle": "writer"},
}

_SCHEME = "mongodb://"
_LOCAL_HOST = re.compile(r"(127\.0\.0\.1|localhost)(:[0-9]{1,5})?")


class DevSessionRefused(Exception):
    """The tool will not run here. The message is one plain sentence for the person at the terminal."""


def check_allowed(mongodb_url: str, environ: Mapping[str, str]) -> None:
    """Raise ``DevSessionRefused`` unless this is clearly a local test setup.

    All of these must hold: the switch DEV_SESSIONS is exactly "1"; the address starts with
    ``mongodb://`` (not ``mongodb+srv``); there is no "?" anywhere (options such as replicaSet let the
    driver follow other hosts); the part before the first "/" is exactly one host, 127.0.0.1 or localhost,
    with an optional port. That one pattern also refuses a user name or password (any "@"), a list of
    hosts (a ","), and anything odd such as "#" before the path."""
    if environ.get("DEV_SESSIONS") != "1":
        raise DevSessionRefused("Test sessions are off: set DEV_SESSIONS=1 to turn them on.")
    if not mongodb_url.startswith(_SCHEME):
        raise DevSessionRefused("Test sessions need a plain mongodb:// database address.")
    if "?" in mongodb_url:
        raise DevSessionRefused("Test sessions do not accept database options: remove everything from the ? on.")
    authority = mongodb_url[len(_SCHEME) :].split("/", 1)[0]
    if not _LOCAL_HOST.fullmatch(authority):
        raise DevSessionRefused(
            "Test sessions only run against one database on this machine (127.0.0.1 or localhost), with no user name or password."
        )


async def make_dev_session(who: Person) -> str:
    """Make sure this sample person exists, welcomed and with their role; start a session for
    them and return the cookie token. A person who already has the sample email keeps their own name and
    handle."""
    sample = SAMPLE_PEOPLE[who]
    role = "owner" if who == "owner" else "member"
    handle = await free_handle(sample["handle"])
    await User.get_motor_collection().update_one(
        {"email": sample["email"]},
        {
            "$set": {"role": role, "welcomed": True},
            "$setOnInsert": {
                "google_sub": None,
                "name": sample["name"],
                "picture_url": None,
                "handle": handle,
                "handle_changed_at": None,
                "default_visibility": "public",
                "free_pages_used": 0,
                "upload_day": None,
                "uploads_that_day": 0,
                "save_mark": None,
                "hidden_pdfs": [],
                "created_at": utcnow(),
            },
        },
        upsert=True,
    )
    user = await User.find_one(User.email == sample["email"])
    if user is None:  # pragma: no cover - the upsert just made it
        raise RuntimeError("The sample person was not found.")
    return await create_session(str(user.id), utcnow())


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.chmod(path, 0o600)  # a file that already existed keeps its old mode otherwise
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            fd = -1
            handle.write(text)
    finally:
        if fd != -1:
            os.close(fd)


async def _run(who: Person, out: Path) -> str:
    await init_db()
    try:
        token = await make_dev_session(who)
        user = await session_user(token, utcnow())
        if user is None:  # pragma: no cover - the session was just made
            raise RuntimeError("The new session was not found.")
        _write_private(out, json.dumps({"role": who, "token": token, "handle": user.handle, "cookie": session_cookie_name()}) + "\n")
        return user.handle
    finally:
        close_db()


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.dev_session", description="Start a local test session.")
    parser.add_argument("role", choices=list(SAMPLE_PEOPLE))
    parser.add_argument("--out", required=True, type=Path, help="the file that receives the token (mode 600)")
    args = parser.parse_args(argv)
    try:
        check_allowed(get_settings().mongodb_url, os.environ)  # before any database connection
    except DevSessionRefused as refusal:
        print(str(refusal), file=sys.stderr)
        return 2
    handle = asyncio.run(_run(args.role, args.out))
    print(f"Signed in the {args.role} @{handle}: the token is in {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
