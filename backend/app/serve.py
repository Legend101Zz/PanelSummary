"""Starts the API: ``python -m app.serve --host 127.0.0.1 --port 8000``.

It is uvicorn with things that its command line can't be told, or that would be forgotten there: the limits for sockets
(app/relay_socket.py), more time for the answer to a ping, one process whatever the environment says (uvicorn's Server starts no
second one), since the open tabs are in its memory, a word to the calls that wait when the API stops, and a log without the
addresses that are secret.
"""

from __future__ import annotations

import argparse
import logging
import re
import socket
import sys
from typing import Any, Optional
from urllib.parse import quote, unquote

import uvicorn

from app import relay_socket
from app.relay import tabs

NOT_STARTED = 3  # what uvicorn's own command ends with then
# For the answer to a ping, which waits behind the bodies in all buffers on the way: 4 MB of them (nginx may hold that much) take
# 40 seconds at 100 KB a second, and uvicorn's 20 seconds cut living tabs off. A laptop that sleeps is noticed after about 90.
PING_TIMEOUT = 60

# What may be told of an address with "cards" in it: that it is under /cards/s/, or that it is one of a public picture.
_TOLD = re.compile(r"cards(/+s(?=/)|/+m/+[0-9a-f]{24}(/+[0-9]{1,5})?\.png(?=\?|$))?", re.IGNORECASE)
_NAME_ADDRESSES = ("uvicorn.access", "uvicorn.error")  # a line for each request, and one for each socket; app/main.py stops the trace


def without_the_secret(address: str) -> str:
    """The address as the log may hold it. What stands under ``/cards/s/`` (app/api/cards.py) opens the preview picture of a private
    manga to who reads it there. A form of it that no route knows is no better: somebody wrote it by hand, with the same secret. So
    all is hidden after "cards" but what is told above. It is looked for without the code that letters can be written in (%73)."""
    plain = unquote(unquote(unquote(address)))
    told = _TOLD.search(plain)
    if told is None or told.end() == len(plain):
        return address
    rest = plain[told.end()]
    return f"{quote(plain[: told.end()], safe='/?=&')}{rest if rest in '/?' else '/'}(hidden)"


def _for_the_log(said: str) -> str:
    try:
        return without_the_secret(said)
    except Exception:  # noqa: BLE001 — uvicorn would not catch it: the request would get no answer, and the log no line
        return "(hidden)"


def _hide_the_secret(record: logging.LogRecord) -> bool:
    """uvicorn puts every address into its line as an argument. The text itself is left: it can be an error that names our cards.py."""
    if isinstance(record.args, tuple):
        record.args = tuple(_for_the_log(one) if isinstance(one, str) else one for one in record.args)
    return True


class ApiServer(uvicorn.Server):
    async def shutdown(self, sockets: Optional[list[socket.socket]] = None) -> None:
        tabs.stop()  # uvicorn waits for open requests, and a call that waits for a tab would hold it up
        await super().shutdown(sockets)


def serve(app: str = "app.main:app", ws_ping_timeout: float = PING_TIMEOUT, **settings: Any) -> None:
    server = ApiServer(uvicorn.Config(app, ws_ping_timeout=ws_ping_timeout, **settings, ws=relay_socket.RelaySocket))
    for name in _NAME_ADDRESSES:
        logging.getLogger(name).addFilter(_hide_the_secret)
    relay_socket.in_force = True
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    if not server.started:
        sys.exit(NOT_STARTED)


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m app.serve", description="Starts the API of PanelSummary.")
    parser.add_argument("app", nargs="?", default="app.main:app", help="another app around this one, for a test")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--log-level", default="info")
    serve(**vars(parser.parse_args()))


if __name__ == "__main__":
    main()
