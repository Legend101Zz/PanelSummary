"""A PDF is opened in a process of its own.

Anybody may have made the PDF, and PyMuPDF keeps Python's interpreter lock while it works. In the API one page made to
be heavy would stop every request for as long as it takes; in the runner it would stop the heartbeat; and it could take
the server's memory. So PyMuPDF works in one child process (``app/pdf_child.py``) with a time and a memory limit. A child
that goes over one is killed, and the next call gets a new one.

One thread talks to the child, one call after the other, and waits with the interpreter lock free. The child starts with
the first call. It ends with this process.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import pickle
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from concurrent.futures import Future
from multiprocessing.connection import Pipe
from typing import Any, Callable, Iterator, Optional, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

PAGE_LIMIT_S = 15  # for one page, or for counting the pages
READ_LIMIT_S = 120  # for reading the whole PDF
MEMORY_LIMIT_MB = 1500
MAX_WAITING = 40
START_LIMIT_S = 10

# All the child gets of the environment: where programs, Python's own library and temporary files are, and the locale.
# No key, no database address, no owner's address.
_ENVIRONMENT = ("PATH", "LD_LIBRARY_PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE")


class PdfTooHeavy(Exception):
    """The PDF took more than its time or its memory, or the process died of it."""


class PdfBusy(Exception):
    """Not now: ``MAX_WAITING`` calls are waiting already, or this process is being stopped."""


class PdfProcessDown(RuntimeError):
    """The child could not be started. The fault is the server's, never the PDF's."""


async def in_pdf_process(function: Callable[..., T], *args: Any, limit_s: float) -> T:
    """``function(*args)`` in the PDF process, when its turn comes. ``limit_s`` counts from there, not from now.

    The function is found by its name, so it belongs to a module, and that module should load little: no web app, no
    database, no settings. A caller that is cancelled takes its call along: out of the line if it still waits, and with
    the child if it runs."""
    call = _Call(pickle.dumps((function, args, limit_s)), limit_s)
    _LINE.join(call)
    try:
        return await asyncio.wrap_future(call.answer)
    except asyncio.CancelledError:
        _LINE.leave(call)
        raise


def stop() -> None:
    """End the child now, and refuse the calls that run or wait."""
    _LINE.stop()


@contextlib.contextmanager
def stopped_with_the_service() -> Iterator[None]:
    """Around the work of the API and of the runner: the child ends when the service does, and already when it is told to
    (SIGTERM). The web server lets open requests finish first, and one of them may wait for a heavy page."""
    before = signal.getsignal(signal.SIGTERM)

    def stop_first(signum: int, frame: Any) -> None:
        stop()
        if callable(before):
            before(signum, frame)
        else:
            signal.signal(signum, before)
            signal.raise_signal(signum)

    main_thread = threading.current_thread() is threading.main_thread()  # signals are its business only
    if main_thread:
        signal.signal(signal.SIGTERM, stop_first)
    try:
        yield
    finally:
        if main_thread:
            signal.signal(signal.SIGTERM, before)
        stop()


class _Call:
    def __init__(self, work: bytes, limit_s: float):
        self.work, self.limit_s = work, limit_s
        self.answer: Future = Future()
        self.ended: Optional[str] = None  # why it was ended from here, whatever its PDF is like


class _Child:
    def __init__(self) -> None:
        self.killed = False
        self.pipe, its_end = Pipe()
        try:
            # Not multiprocessing's own way to start one: that runs this process's main module again (the runner), and
            # adds a second helper process.
            self.process = subprocess.Popen(
                [sys.executable, "-m", "app.pdf_child", str(its_end.fileno()), str(MEMORY_LIMIT_MB)],
                pass_fds=[its_end.fileno()],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,  # PyMuPDF prints what it finds wrong with a PDF
                env={name: os.environ[name] for name in _ENVIRONMENT if name in os.environ}
                | {"PYTHONPATH": os.pathsep.join(sys.path)},
            )
        finally:
            its_end.close()

    def usable(self) -> bool:
        return not self.killed and self.process.poll() is None

    def kill(self) -> None:
        self.killed = True
        self.process.kill()

    def close(self) -> int:
        """See it end (its pipe is closed, or it was killed). Answers its exit status."""
        try:
            self.process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            self.kill()
        self.pipe.close()
        return self.process.wait()


class _Line:
    """The calls that wait, the one that runs, the thread that takes them in turn, and the child."""

    def __init__(self) -> None:
        self._changed = threading.Condition()  # held to change any of these
        self._waiting: deque[_Call] = deque()
        self._running: Optional[_Call] = None
        self._child: Optional[_Child] = None
        self._thread: Optional[threading.Thread] = None
        self._told_no_limit = False

    # --- called from any thread ---

    def join(self, call: _Call) -> None:
        with self._changed:
            if len(self._waiting) >= MAX_WAITING:
                raise PdfBusy("too many calls are waiting")
            if self._thread is None:
                thread = threading.Thread(target=self._work, name="pdf-process", daemon=True)
                thread.start()
                self._thread = thread
            self._waiting.append(call)
            self._changed.notify()

    def leave(self, call: _Call) -> None:
        with self._changed:
            if call in self._waiting:
                self._waiting.remove(call)
            elif call is self._running:
                self._end_running("its caller went away")

    def stop(self) -> None:
        with self._changed:
            self._refuse_waiting()
            self._end_running("the service stops")
            child = self._child
            if child is not None:
                child.kill()
        if child is not None:
            with contextlib.suppress(subprocess.TimeoutExpired):
                child.process.wait(timeout=1)

    def _end_running(self, why: str) -> None:
        if self._running is not None:
            self._running.ended = why
            if self._child is not None:
                self._child.kill()

    def _refuse_waiting(self) -> None:
        while self._waiting:
            call = self._waiting.popleft()
            if call.answer.set_running_or_notify_cancel():
                call.answer.set_exception(PdfBusy("the service stops"))

    # --- the thread ---

    def _work(self) -> None:
        while True:
            self._take_one()

    def _take_one(self) -> None:
        with self._changed:
            self._changed.wait_for(lambda: self._waiting)
            call = self._running = self._waiting.popleft()
        result: Any = None
        error: Optional[BaseException] = None
        wanted = call.answer.set_running_or_notify_cancel()
        if wanted:
            try:
                result = self._do(call)
            except BaseException as raised:  # noqa: BLE001 - it is the caller's, and this thread must go on
                error = raised
        with self._changed:
            self._running = None  # first: from here on nobody ends the child for this call
        if error is not None:
            call.answer.set_exception(error)
        elif wanted:
            call.answer.set_result(result)

    def _do(self, call: _Call) -> Any:
        child = self._child if self._child is not None and self._child.usable() else self._new_child(call)
        begun = time.monotonic()
        answer, why = None, None
        try:
            child.pipe.send_bytes(call.work)
            if child.pipe.poll(call.limit_s):
                answer = child.pipe.recv_bytes()
            else:
                why = f"over its time limit of {call.limit_s:g} s"
        except (EOFError, OSError):
            pass  # the child is gone
        if answer is not None:
            kind, value = pickle.loads(answer)
            if kind == "done":
                return value
            if kind == "error":
                raise value
            why = f"over its memory limit of {MEMORY_LIMIT_MB} MB"
        if why is not None:
            child.kill()
        raise self._lost(child, call, why, time.monotonic() - begun)

    def _new_child(self, call: _Call) -> _Child:
        if self._child is not None:
            self._child.close()
        try:
            child = _Child()
        except OSError as error:
            logger.error("the PDF process could not be started: %s", error)
            raise PdfProcessDown("The PDF process did not start.") from error
        with self._changed:
            self._child = child
            if call.ended:  # meanwhile, when there was no child to end
                child.kill()
        begun = time.monotonic()
        limited = None
        try:
            if child.pipe.poll(START_LIMIT_S):
                limited = pickle.loads(child.pipe.recv_bytes())
            else:
                child.kill()
        except (EOFError, OSError):
            pass  # it is gone already
        if limited is None:
            lost = self._lost(child, call, "it did not start", time.monotonic() - begun)
            raise lost if isinstance(lost, PdfBusy) else PdfProcessDown("The PDF process did not start.")
        if not limited and not self._told_no_limit:
            self._told_no_limit = True
            logger.warning("this system does not limit the memory of the PDF process")
        return child

    def _lost(self, child: _Child, call: _Call, why: Optional[str], seconds: float) -> Exception:
        """The child is gone or was killed. Takes it off the list, and answers what its caller is told."""
        status = child.close()
        with self._changed:
            self._child = None
            if call.ended is None and status == -signal.SIGTERM:
                # Only a service that is being stopped sends that, to all its processes: this one is next.
                call.ended = "the service stops"
                self._refuse_waiting()
        why = call.ended or why or f"it died (exit status {status})"
        logger.warning("the PDF process was ended after %.1f s: %s", seconds, why)
        return PdfBusy(why) if call.ended else PdfTooHeavy(why)


_LINE = _Line()
