"""Each person's own turns in the line of the PDF process (``app/pdf_process.py``), so that nobody can fill it alone.

The line is one for everybody, first come, first served. A person has ``IN_THE_LINE`` calls in it at a time; their other
requests wait here until one of those is done, so whoever asks meanwhile is ahead of them. This is in the memory of the
one API process, and holds only people who have a request open.
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import AsyncIterator, Optional

from fastapi import Request

from app.documents import User
from app.pdf_process import PdfBusy

IN_THE_LINE = 2
OUTSIDE = 20


class _Person:
    def __init__(self) -> None:
        self.requests = 0  # that have a turn or wait for one
        self.turns = asyncio.Semaphore(IN_THE_LINE)


_PEOPLE: dict[str, _Person] = {}


@contextlib.asynccontextmanager
async def own_turn(user: Optional[User], request: Request) -> AsyncIterator[None]:
    """Around a call in the PDF process: waits until it is this request's turn among those of the same person. Everybody
    who asks without an account is one person. ``PdfBusy`` when too many wait already."""
    who = str(user.id) if user is not None else ""
    person = _PEOPLE.setdefault(who, _Person())
    if person.requests >= IN_THE_LINE + OUTSIDE:
        raise PdfBusy("this person has too many requests open")
    person.requests += 1
    try:
        async with person.turns:
            # The web server goes on with the request of a browser that went away. Then nobody waits for the page.
            if await request.is_disconnected():
                raise PdfBusy("the browser went away")
            yield
    finally:
        person.requests -= 1
        if not person.requests:
            del _PEOPLE[who]
