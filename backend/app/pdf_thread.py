"""PyMuPDF in the API process: one thread, one call at a time.

PyMuPDF must not run in two threads at once, and a page drawn on the event loop stops every other request. So
every use of it in the API goes to the one thread here and waits its turn: that thread is the lock. It is its own
thread, so that requests waiting for it never fill the pool that other blocking work uses.

PyMuPDF keeps Python's interpreter lock while it works, so others get their turn between calls, not during one.
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, TypeVar

T = TypeVar("T")

_ONE = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pymupdf")


async def in_pdf_thread(function: Callable[..., T], *args) -> T:
    return await asyncio.get_running_loop().run_in_executor(_ONE, function, *args)
