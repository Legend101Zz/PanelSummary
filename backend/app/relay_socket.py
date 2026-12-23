"""The WebSocket protocol of the API's server, with limits that hold for every socket: also for one that is being refused.

uvicorn's own takes messages of 16 MB, packed ones too, and any number of tiny frames. Ten sockets of a stranger filled 4.5 GB
with the first, and with the second the one process answered nobody any more. An app can't set such limits: they belong to the
server that runs it. ``python -m app.serve`` starts the API with this class. An API that is started in another way goes on
running, with own keys closed (app/main.py).
"""

from __future__ import annotations

import asyncio
from typing import Any, Optional

from uvicorn.protocols.websockets.websockets_impl import WebSocketProtocol
from websockets.exceptions import ProtocolError
from websockets.legacy.framing import Frame

LONGEST_MESSAGE = 2**20  # bytes; app/relay.py takes a little less, and says so with a code
WAITING_MESSAGES = 4  # that the app has not read yet: behind them nothing more is read from the connection
SMALL_FRAMES, WITHIN_SECONDS = 100, 20  # a browser sends one pong in 20 seconds, and hardly ever a tiny piece of a message
TINY = 1000  # bytes

in_force = False
"""Whether the server of this process uses the class below, and is the only one: set by app/serve.py."""


class RelaySocket(WebSocketProtocol):
    def __init__(self, *args: Any, **more: Any) -> None:
        super().__init__(*args, **more)
        self.max_size, self.max_queue = LONGEST_MESSAGE, WAITING_MESSAGES
        self.available_extensions = []  # nothing is packed: a small message could unpack to a large one, and packing 2 MB takes 80 ms
        self._drain_turn = asyncio.Lock()
        self._small_frames, self._counted_since = 0, 0.0

    async def drain(self) -> None:
        """One at a time. The library's own allows a single waiter: a ping that fell on a body that was still being sent ended
        with an error, and with it all later pings, so that nobody noticed a laptop that had gone to sleep."""
        async with self._drain_turn:
            await super().drain()

    async def read_frame(self, max_size: Optional[int]) -> Frame:
        """Pings, pongs and tiny pieces of a message never reach the app, and thousands of them fit into one packet."""
        frame = await super().read_frame(max_size)
        in_pieces = not frame.fin or frame.opcode == 0
        if frame.opcode >= 8 or (in_pieces and len(frame.data) < TINY):
            now = self.loop.time()
            if now - self._counted_since > WITHIN_SECONDS:
                self._small_frames, self._counted_since = 0, now
            self._small_frames += 1
            if self._small_frames > SMALL_FRAMES:
                raise ProtocolError("too many small frames")  # the library closes the socket with 1002
        return frame
