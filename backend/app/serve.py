"""Starts the API: ``python -m app.serve --host 127.0.0.1 --port 8000``.

It is uvicorn with things that its command line can't be told, or that would be forgotten there: the limits for sockets
(app/relay_socket.py), more time for the answer to a ping, one process whatever the environment says (uvicorn's Server starts no
second one), since the open tabs are in its memory, and a word to the calls that wait when the API stops.
"""

from __future__ import annotations

import argparse
import socket
import sys
from typing import Any, Optional

import uvicorn

from app import relay_socket
from app.relay import tabs

NOT_STARTED = 3  # what uvicorn's own command ends with then
# For the answer to a ping, which waits behind the bodies in all buffers on the way: 4 MB of them (nginx may hold that much) take
# 40 seconds at 100 KB a second, and uvicorn's 20 seconds cut living tabs off. A laptop that sleeps is noticed after about 90.
PING_TIMEOUT = 60


class ApiServer(uvicorn.Server):
    async def shutdown(self, sockets: Optional[list[socket.socket]] = None) -> None:
        tabs.stop()  # uvicorn waits for open requests, and a call that waits for a tab would hold it up
        await super().shutdown(sockets)


def serve(app: str = "app.main:app", ws_ping_timeout: float = PING_TIMEOUT, **settings: Any) -> None:
    server = ApiServer(uvicorn.Config(app, ws_ping_timeout=ws_ping_timeout, **settings, ws=relay_socket.RelaySocket))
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
