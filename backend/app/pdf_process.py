"""A PDF is opened in a process of its own.

Anybody may have made the PDF, and PyMuPDF keeps Python's interpreter lock while it works. In the API one page made to
be heavy would stop every request for as long as it takes; in the runner it would stop the heartbeat; and it could take
the server's memory. So PyMuPDF works in one child process (``app/pdf_child.py``) with a time and a memory limit. A child
that goes over one is killed, and the next call gets a new one. PyMuPDF and Python do not give all memory back, so a
child that has used much of it is replaced as well: no PDF pays for the ones before it.

One thread talks to the child, one call after the other, and waits with the interpreter lock free. The child starts with
the first call. It ends with this process.

The pictures beside shared links (``app/cards.py``) are drawn from what members made, too. They have a child, a line and limits
of their own (``CARDS``), so that neither kind of work waits for the other. What is said here of a PDF is said of a card as well,
the names of the errors included.

This is a limit and no sandbox. The child runs as the same user and may read and write what this process may, and this
process unpickles what the child answers: a PDF that can take PyMuPDF over can take the service over.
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
from dataclasses import dataclass
from multiprocessing.connection import Pipe
from typing import Any, Callable, Iterator, Optional, TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

PAGE_LIMIT_S = 8  # for one page, or for counting the pages
READ_LIMIT_S = 120  # for reading the whole PDF
MEMORY_LIMIT_MB = 1500  # of address space
# A child that has ever held more is replaced after its answer. This counts resident memory. The address space is that
# and what was reserved and never used, mostly program code (PyMuPDF's: 39 MB). So the next PDF has more than half of
# the limit.
RETIRE_ABOVE_MB = 500
MAX_ANSWER_MB = 64
MAX_WAITING = 40
START_LIMIT_S = 10


@dataclass(frozen=True)
class Limits:
    """What one kind of work may take."""

    name: str  # of its process, in the log
    memory_mb: int
    retire_above_mb: int
    answer_mb: int
    waiting: int


# A child of the cards is replaced early: the library that draws them ends the process when it finds no memory, so there is no
# second try, and the page would be blamed for what the ones before it have used. A real page takes a new child to 257 MB at most
# (measured with the 18 of the sample).
CARDS = Limits(name="card", memory_mb=600, retire_above_mb=150, answer_mb=8, waiting=10)


def _of_pdfs() -> Limits:
    """The constants above."""
    return Limits("PDF", MEMORY_LIMIT_MB, RETIRE_ABOVE_MB, MAX_ANSWER_MB, MAX_WAITING)


# All the child gets of the environment: where programs, Python's own library and temporary files are, and the locale.
# No key, no database address, no owner's address.
_ENVIRONMENT = ("PATH", "LD_LIBRARY_PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE")


class PdfTooHeavy(Exception):
    """The PDF took more than its time or its memory, what came out of it is too large, or the process died of it."""


class PdfTooSlow(PdfTooHeavy):
    """More than its time, by the clock: a server that has much to do makes every PDF slow."""


class _OutOfMemory(PdfTooHeavy):
    pass


class PdfProcessDied(PdfTooHeavy):
    """The process ended by itself or by another's hand (the kernel, when the memory of the server is short), and by no
    limit of ours: perhaps for this PDF, perhaps not."""


class PdfProcessKilled(PdfProcessDied):
    """By another's hand for sure: a process that crashes does not end like this."""


class PdfBusy(Exception):
    """Not now: as many calls as may wait are waiting already, or this process is being stopped."""


class PdfProcessDown(RuntimeError):
    """The child could not be started. The fault is the server's, never the PDF's."""


async def in_pdf_process(function: Callable[..., T], *args: Any, limit_s: float) -> T:
    """``function(*args)`` in the PDF process, when its turn comes. ``limit_s`` counts from there, not from now, and until
    the whole answer is here.

    The function is found by its name, so it belongs to a module, and that module should load little: no web app, no
    database, no settings. A caller that is cancelled takes its call along: out of the line if it still waits, and with
    the child if it runs."""
    return await _LINE.do(function, args, limit_s)


async def in_card_process(function: Callable[..., T], *args: Any, limit_s: float) -> T:
    """The same in the process of the cards."""
    return await _CARD_LINE.do(function, args, limit_s)


def stop() -> None:
    """End the children now, refuse the calls that run or wait, and from now on every new one."""
    for line in (_LINE, _CARD_LINE):
        line.stop()


@contextlib.contextmanager
def stopped_with_the_service() -> Iterator[None]:
    """Around the work of the API and of the runner: the children end when the service does, and already when it is told to
    (SIGTERM). The web server lets open requests finish first, and one of them may wait for a heavy page, or be about to
    ask for one."""
    for line in (_LINE, _CARD_LINE):
        line.reopen()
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
    def __init__(self, limits: Optional[Limits] = None) -> None:
        limits = limits or _of_pdfs()
        self.killed = False
        self.used = False  # it has answered a call
        self.most_mb = 0  # the most memory it has held, as it said with its last answer
        self.pipe, its_end = Pipe()
        try:
            # Not multiprocessing's own way to start one: that runs this process's main module again (the runner), and
            # adds a second helper process.
            self.process = subprocess.Popen(
                [sys.executable, "-m", "app.pdf_child", str(its_end.fileno()), str(limits.memory_mb), str(limits.answer_mb)],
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
    """The calls that wait, the one that runs, the thread that takes them in turn, and the child. For PDFs, unless another kind
    of work is named."""

    def __init__(self, other: Optional[Limits] = None) -> None:
        self._other = other
        self._changed = threading.Condition()  # held to change any of these
        self._waiting: deque[_Call] = deque()
        self._running: Optional[_Call] = None
        self._child: Optional[_Child] = None
        self._thread: Optional[threading.Thread] = None
        self._stopping = False
        self._told_no_limit = False
        self._told_no_count = False

    @property
    def limits(self) -> Limits:
        return self._other or _of_pdfs()

    async def do(self, function: Callable[..., T], args: tuple, limit_s: float) -> T:
        call = _Call(pickle.dumps((function, args, limit_s)), limit_s)
        self.join(call)
        try:
            return await asyncio.wrap_future(call.answer)
        except asyncio.CancelledError:
            self.leave(call)
            raise

    # --- called from any thread ---

    def join(self, call: _Call) -> None:
        with self._changed:
            if len(self._waiting) >= self.limits.waiting:
                raise PdfBusy("too many calls are waiting")
            if self._thread is None:
                thread = threading.Thread(target=self._work, name=f"{self.limits.name.lower()}-process", daemon=True)
                thread.start()
                self._thread = thread
            self._waiting.append(call)
            if self._stopping:  # looked at last: the signal that stops the service may come in the middle of this
                self._refuse_waiting()
            self._changed.notify()

    def leave(self, call: _Call) -> None:
        with self._changed:
            if call in self._waiting:
                self._waiting.remove(call)
            elif call is self._running:
                self._end_running("its caller went away")

    def reopen(self) -> None:
        with self._changed:
            self._stopping = False

    def stop(self) -> None:
        with self._changed:
            self._stopping = True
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
        self._retire()  # after the answer: nobody waits for it, and no call can be under way to this child

    def _retire(self) -> None:
        child = self._child
        if child is None or child.most_mb <= self.limits.retire_above_mb:
            return
        logger.info("the %s process is replaced: it has used %d MB", self.limits.name, child.most_mb)
        child.kill()
        child.close()
        with self._changed:
            self._child = None

    def _do(self, call: _Call) -> Any:
        """A call that finds no memory in a child that worked for others is tried once more in a fresh one: they may have
        used it up. Both tries have the time of one call together, so it does not hold up the line for longer."""
        child = self._child if self._child is not None and self._child.usable() else self._new_child(call)
        fresh = not child.used
        begun = time.monotonic()
        try:
            return self._try(child, call, call.limit_s)
        except _OutOfMemory:
            left = call.limit_s - (time.monotonic() - begun)
            if fresh or left <= 0:
                raise
        return self._try(self._new_child(call), call, left)

    def _try(self, child: _Child, call: _Call, limit_s: float) -> Any:
        begun = time.monotonic()
        kind = value = most_mb = None
        with self._time_limit(child, limit_s) as over_time, contextlib.suppress(EOFError, OSError):
            child.pipe.send_bytes(call.work)
            kind, value = pickle.loads(child.pipe.recv_bytes(self.limits.answer_mb * 1024 * 1024))
            most_mb = pickle.loads(child.pipe.recv_bytes(1024))
            child.used, child.most_mb = True, most_mb
        if kind in ("done", "error") and most_mb is None:
            child.kill()  # it has answered and is ending: while it does, it still looks usable to the next call
        if most_mb == 0 and not self._told_no_count:
            self._told_no_count = True
            logger.warning(
                "the memory of the %s process cannot be counted: it is not replaced when it has used a lot", self.limits.name
            )
        if kind == "done":
            return value
        if kind == "error":
            raise value
        why, error = None, PdfTooHeavy  # the child is gone, nobody here knows why
        if kind == "no memory":
            why, error = f"over its memory limit of {self.limits.memory_mb} MB", _OutOfMemory
        elif over_time():
            error = PdfTooSlow
            why = f"over its time limit of {call.limit_s:g} s"
        elif kind == "too large" or not child.pipe.readable:  # the pipe reads no more after a too large answer
            why = f"its answer is over {self.limits.answer_mb} MB"
        if why is not None:
            child.kill()
        raise self._lost(child, call, why, time.monotonic() - begun, error)

    def _new_child(self, call: _Call) -> _Child:
        if self._child is not None:
            self._child.close()
        try:
            child = _Child(self._other) if self._other else _Child()
        except OSError as error:
            logger.error("the %s process could not be started: %s", self.limits.name, error)
            raise PdfProcessDown(f"The {self.limits.name} process did not start.") from error
        with self._changed:
            self._child = child
            if call.ended:  # meanwhile, when there was no child to end
                child.kill()
        begun = time.monotonic()
        limited = None
        with self._time_limit(child, START_LIMIT_S), contextlib.suppress(EOFError, OSError):
            limited = pickle.loads(child.pipe.recv_bytes(1024))
        if limited is None:
            lost = self._lost(child, call, "it did not start", time.monotonic() - begun)
            raise lost if isinstance(lost, PdfBusy) else PdfProcessDown(f"The {self.limits.name} process did not start.")
        if not limited and not self._told_no_limit:
            self._told_no_limit = True
            logger.warning("this system does not limit the memory of the %s process", self.limits.name)
        return child

    @contextlib.contextmanager
    def _time_limit(self, child: _Child, seconds: float) -> Iterator[Callable[[], bool]]:
        """Ends the child when the work inside takes longer, or breaks off with an error; what waits for the child sees
        its pipe close. Gives a function that says whether the time was over."""
        state = "in time"

        def end() -> None:
            nonlocal state
            with self._changed:
                if state == "in time":
                    state = "over"
                    child.kill()

        timer = threading.Timer(seconds, end)
        timer.daemon = True
        try:
            timer.start()
            yield lambda: state == "over"
        except BaseException:
            child.kill()  # it stopped in the middle of a message: the next call would get the rest of this one
            raise
        finally:
            timer.cancel()
            with self._changed:  # a timer that goes off this moment must not end the child in its next call
                if state == "in time":
                    state = "done"

    def _lost(
        self, child: _Child, call: _Call, why: Optional[str], seconds: float, error: type[PdfTooHeavy] = PdfTooHeavy
    ) -> Exception:
        """The child is gone or was killed. Takes it off the list, and answers what its caller is told: ``error``, when
        there is a ``why``."""
        status = child.close()
        with self._changed:
            self._child = None
            if call.ended is None and status == -signal.SIGTERM:
                # Only a service that is being stopped sends that, to all its processes: this one is next.
                call.ended = "the service stops"
                self._refuse_waiting()
        said = call.ended or why or f"it died (exit status {status})"
        logger.warning("the %s process was ended after %.1f s: %s", self.limits.name, seconds, said)
        if call.ended:
            return PdfBusy(said)
        if why:
            return error(said)
        return PdfProcessKilled(said) if status == -signal.SIGKILL and not child.killed else PdfProcessDied(said)


_LINE = _Line()
_CARD_LINE = _Line(CARDS)
