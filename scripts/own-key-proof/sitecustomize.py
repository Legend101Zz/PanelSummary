"""Python loads this file by its name before any program, when this folder is on PYTHONPATH: the API, the job runner and
their PDF processes run as they are and are guarded all the same.

1. Nothing leaves this machine through Python's own network, or through uvloop's. A connection, a name lookup or a
   datagram to anywhere else raises, and so does the system's log. On this machine only the ports in PROOF_MAY_REACH
   ("27017,8123") are open.
2. What this file refuses or cannot see into is noted in PROOF_GUARD_LOG, one line of JSON each: a refused connection,
   another process, native code that is not Python's own, and a file that is made or written outside PROOF_FOLDER, where
   nobody would search it. report.mjs says which notes are known; any other fails the run. Every path that Python opens or
   makes goes into a second file (names-*.txt), so a name is searched too when its file is gone.
3. With PROOF_DB_COMMANDS, every command that this process sends to the database is written there: so also a row that is
   changed or deleted before the end is searched.

A PDF process gets none of these names from the API or the runner, only their folder for temporary files: the guard finds
the folder of the run by that. It has files of its own, with its process number, and no port is open.
"""

import json
import os
import socket
import sys

sys.dont_write_bytecode = True  # Python's own files beside the code are not ours to leave behind
LOCAL = {"127.0.0.1", "localhost", "::1"}
_ports = {int(port) for port in os.environ.get("PROOF_MAY_REACH", "").split(",") if port}
_folder = os.path.realpath(os.environ.get("PROOF_FOLDER") or os.path.dirname(os.environ["TMPDIR"]))
_guard_log = os.environ.get("PROOF_GUARD_LOG") or os.path.join(_folder, f"guard-child-{os.getpid()}.json")
_word = os.environ.get("PROOF_WORD")
_tested = None  # while the guard tests itself: the notes of the test
_seen: set[str] = set()


def _to_append(file: str) -> int:
    return os.open(file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)


_log = _to_append(_guard_log)
_names = _to_append(os.path.join(_folder, os.path.basename(_guard_log).replace("guard-", "names-").replace(".json", ".txt")))


class Refused(PermissionError):
    pass


def write_line(**line) -> None:
    os.write(_log, (json.dumps(line) + "\n").encode())


def note(kind: str, what: str, **more) -> None:
    if _tested is None:
        write_line(note=f"{kind}: {what}", **more)
    else:
        _tested.append(kind)


def _caller() -> str:
    """Who asked for native code: the first function that is not of this file, of ctypes or of Python's import."""
    frame = sys._getframe(1)
    while frame.f_back and (frame.f_code.co_filename == __file__ or "/ctypes/" in frame.f_code.co_filename or "<frozen importlib" in frame.f_code.co_filename):
        frame = frame.f_back
    return f"{frame.f_code.co_name} ({frame.f_code.co_filename}:{frame.f_lineno})"


def refuse(what: str) -> None:
    note("refused", what)
    if _tested is None:
        print(f"own-key proof: REFUSED {what}", file=sys.stderr, flush=True)
    raise Refused(f"own-key proof: {what} is not allowed here")


def only_local(host, port=None) -> None:
    name = host.decode() if isinstance(host, bytes) else host
    if (name is not None and name not in LOCAL) or (port is not None and int(port) not in _ports):
        refuse(f"a connection to {name}:{port}")


# ---------------------------------------------------------------- files

MAKES = {"os.mkdir": 1, "os.rename": 2, "os.link": 2, "os.symlink": 2, "sqlite3.connect": 1}  # event: how many paths
WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND


def _name(path) -> str:
    name = os.fsdecode(path)
    if name not in _seen:
        _seen.add(name)
        os.write(_names, os.fsencode(name) + b"\n")
    return name


def _made(name: str) -> None:
    path = name if name.startswith("file:") else os.path.realpath(name)  # "file:": sqlite3 takes an address too
    if name not in (os.devnull, ":memory:") and not f"{path}{os.sep}".startswith(_folder + os.sep):
        note("outside", path)


def _watch_files(event: str, args: tuple) -> None:
    if event == "open":
        if isinstance(args[0], (str, bytes)):  # else the number of an open file
            name = _name(args[0])
            if args[2] & WRITES:
                _made(name)
    elif event == "socket.bind":
        if isinstance(args[1], (str, bytes)):
            _made(_name(args[1]))
    else:
        for path in args[: MAKES[event]]:
            name = _name(path)
        _made(name)  # the last one is the new one
        if any(folder != -1 for folder in args[2:]):
            note("outside", f"{name}, somewhere in an open folder")


_os_open = os.open


def _open_in_folder(path, flags, mode=0o777, *, dir_fd=None):
    if dir_fd is not None and flags & WRITES:  # the event does not say the folder
        note("outside", f"{os.fsdecode(path)}, somewhere in an open folder")
    return _os_open(path, flags, mode, dir_fd=dir_fd)


os.open = _open_in_folder

# ---------------------------------------------------------------- processes

STARTS = ("os.system", "os.exec", "os.posix_spawn", "os.fork", "os.forkpty", "cpython.PyInterpreterState_New")


def _words(command) -> str:
    parts = [command] if isinstance(command, (str, bytes, os.PathLike)) else command
    return " ".join(os.fsdecode(part) for part in parts)


def _watch_subprocess() -> None:
    """subprocess, asyncio and multiprocessing all start a program with this function. The last one raises no event."""
    import _posixsubprocess

    original = _posixsubprocess.fork_exec

    def fork_exec(args, programs, *more):
        pid = original(args, programs, *more)
        note("process", _words([programs[0], *args[1:]]), pid=pid)
        return pid

    _posixsubprocess.fork_exec = fork_exec


def _guard_uvloop() -> None:
    """uvicorn's event loop connects and starts programs in native code, which raises no event: it is asked here."""
    import uvloop

    def asks_first(name: str, ask) -> None:
        original = getattr(uvloop.Loop, name)

        async def asked(self, *args, **more):
            ask(*args, **more)
            return await original(self, *args, **more)

        setattr(uvloop.Loop, name, asked)

    def socket_address(_sock, address) -> None:
        if not isinstance(address, tuple):
            refuse(f"the socket file {address!r}")
        only_local(*address[:2])

    asks_first("create_connection", lambda _factory, host=None, port=None, **_: host and only_local(host, port))
    asks_first("getaddrinfo", lambda host, _port=None, **_: host and only_local(host))
    asks_first("getnameinfo", lambda address, _flags=0: only_local(address[0]))
    asks_first("sock_connect", socket_address)
    asks_first("create_datagram_endpoint", lambda *_, **__: refuse("a datagram"))
    asks_first("create_unix_connection", lambda *_, **__: refuse("a socket file"))
    asks_first("subprocess_exec", lambda _factory, program, *args, **_: note("process", _words([program, *args])))
    asks_first("subprocess_shell", lambda _factory, command, **_: note("process", _words(command)))


# ---------------------------------------------------------------- all events


def _watch(event: str, args: tuple) -> None:
    if event == "open" or event in MAKES or event == "socket.bind":
        _watch_files(event, args)
    elif event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
        address = args[1]
        if isinstance(address, tuple):
            only_local(address[0], address[1])
        elif address is not None:
            refuse(f"the socket file {address!r}")
    elif event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
        only_local(args[0])
    elif event == "socket.getnameinfo":
        only_local(args[0][0])
    elif event in STARTS:
        note("process", f"{event} {_words(args[0]) if args else ''}".strip())
    elif event == "ctypes.dlopen":
        note("native code", str(args[0]), **{"from": _caller()})
    elif event.startswith("ctypes.dlsym"):  # a function of such a library, by whatever way
        note("C function", str(args[1]), **{"from": _caller()})
    elif event == "import" and args[1] and "/lib-dynload/" not in args[1]:  # a module in native code, not one of Python's own
        note("native code", args[1])
    elif event == "syslog.syslog":
        refuse("the system's log")


# ---------------------------------------------------------------- the database


def _record_database_commands(file: str) -> None:
    from bson import json_util
    from pymongo import monitoring

    out = _to_append(file)

    class Recorder(monitoring.CommandListener):
        def started(self, event) -> None:
            line = json_util.dumps({"command": event.command_name, "sent": event.command}, ensure_ascii=False)
            os.write(out, line.encode() + b"\n")  # one write of one line: threads do not mix theirs

        def succeeded(self, event) -> None:
            pass

        def failed(self, event) -> None:
            pass

    os.write(out, (json.dumps({"own-key proof": _word}) + "\n").encode())
    monitoring.register(Recorder())


# ---------------------------------------------------------------- the guard tests itself


class must_note:
    """Around something that the guard must note, whatever else comes of it. If it does not, the program ends."""

    def __init__(self, what: str):
        self.what = what

    def __enter__(self) -> None:
        global _tested
        _tested = []

    def __exit__(self, _type, error, _trace) -> bool:
        global _tested
        seen, _tested = _tested, None
        if not seen:
            sys.exit(f"own-key proof: the guard did not see a {self.what}")
        return isinstance(error, Exception)


def _test() -> None:
    """The addresses belong to nobody (RFC 5737 and RFC 2606), and the programs and files do not exist."""
    import subprocess
    import syslog

    with must_note("connection"):
        socket.create_connection(("192.0.2.1", 443), timeout=1)
    with must_note("lookup"):
        socket.getaddrinfo("example.invalid", 443)
    with must_note("datagram"):
        socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b"x", ("192.0.2.1", 53))
    with must_note("line for the system's log"):
        syslog.syslog("x")
    with must_note("process"):
        subprocess.Popen(["/nonexistent/program"])
    with must_note("process of another kind"):
        os.posix_spawn("/nonexistent/program", ["program"], {})
    with must_note("file that is moved out"):
        os.rename("/nonexistent/file", "/nonexistent/other")
    with must_note("file in an open folder"):
        os.open("nonexistent/file", os.O_WRONLY, dir_fd=_log)
    write_line(guard="tested itself")


sys.addaudithook(_watch)
_watch_subprocess()
_test()
if "PROOF_DB_COMMANDS" in os.environ:  # the API and the runner
    _guard_uvloop()
    _record_database_commands(os.environ["PROOF_DB_COMMANDS"])
if _word:
    # A file with the known word in its name, gone at once: the search must find the word in the names.
    _file = os.path.join(_folder, "tmp", f"{_word}-name-{os.getpid()}")
    os.close(os.open(_file, os.O_WRONLY | os.O_CREAT))
    os.remove(_file)
    print(f"own-key proof: the guard is in place ({_word})", flush=True)
