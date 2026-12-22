"""What runs in the process PDFs are opened in. ``app/pdf_process.py`` starts it and talks to it.

It knows nothing of the app: no web app, no database, no settings, and no secret in its environment. It takes one
call after the other from the pipe, and ends when the pipe closes.
"""

from __future__ import annotations

import contextlib
import pickle
import signal
import sys
import traceback
from multiprocessing.connection import Connection

NO_MEMORY = pickle.dumps(("no memory", None))  # made beforehand: there may be no room for it later


def main(pipe_number: int, memory_limit_mb: int) -> None:
    pipe = Connection(pipe_number)
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # Ctrl-C in a terminal reaches the parent too, which ends this process
    _end_with_the_parent()
    pipe.send_bytes(pickle.dumps(_limit_memory(memory_limit_mb)))
    with contextlib.suppress(EOFError, OSError):  # the parent closed the pipe, or is gone
        while True:
            pipe.send_bytes(_answer(pipe.recv_bytes()))


def _end_with_the_parent() -> None:
    """The closed pipe ends an idle child. One in the middle of a page cannot look at it: on Linux the kernel ends it
    when its parent ends, elsewhere the timer of the call does (see ``_answer``)."""
    if sys.platform == "linux":
        with contextlib.suppress(Exception):
            import ctypes

            ctypes.CDLL(None).prctl(1, signal.SIGKILL)  # 1 is PR_SET_PDEATHSIG


def _limit_memory(megabytes: int) -> bool:
    """Whether the system took the limit; macOS refuses it."""
    import resource

    try:
        resource.setrlimit(resource.RLIMIT_AS, (megabytes * 1024 * 1024,) * 2)
    except (ValueError, OSError):
        return False
    return True


def _answer(work: bytes) -> bytes:
    try:
        function, args, limit_s = pickle.loads(work)
        # The parent ends a call that is over its time. This timer is for a parent that is not there any more: its
        # signal ends the process in the middle of any work.
        signal.setitimer(signal.ITIMER_REAL, limit_s + 1)
        try:
            return pickle.dumps(("done", function(*args)))
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
    except MemoryError:
        return NO_MEMORY
    except Exception as error:  # noqa: BLE001 - every error is the caller's
        if "alloc (" in str(error) and "failed" in str(error):  # PyMuPDF's way to say it: "malloc (123 bytes) failed"
            return NO_MEMORY
        return _error(error)


def _error(error: Exception) -> bytes:
    """Python's own errors and the app's keep their type. Any other (PyMuPDF's) goes by its name: the parent would have
    to load PyMuPDF to know it."""
    where = "In the PDF process:\n" + "".join(traceback.format_exception(error))
    module = type(error).__module__
    if module == "builtins" or module.startswith("app."):
        with contextlib.suppress(Exception):
            error.add_note(where)
            answer = pickle.dumps(("error", error))
            pickle.loads(answer)  # some errors can be sent but not read
            return answer
    named = RuntimeError(f"{type(error).__name__}: {error}")
    named.add_note(where)
    return pickle.dumps(("error", named))


if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]))
