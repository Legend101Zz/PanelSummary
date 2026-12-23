"""Python loads this file by its name before any program, when this folder is on PYTHONPATH: the API, the job runner and
their PDF processes run as they are and are guarded all the same.

1. Nothing leaves this machine. A connection, a name lookup or a datagram to anywhere else raises. On this machine only
   the ports in PROOF_MAY_REACH ("27017,8123") are open.
2. A file that is opened for writing outside PROOF_FOLDER is noted: nobody would search it.
3. With PROOF_DB_COMMANDS, every command that this process sends to the database is written there: so also a row that is
   changed or deleted before the end is searched.

PROOF_GUARD_LOG gets one line for the guard's test of itself and one for everything it refused or noted afterwards. A PDF
process gets none of these names from the API or the runner, only their folder for temporary files: the guard finds the
folder of the run by that, and no port is open.
"""

import json
import os
import socket
import sys

sys.dont_write_bytecode = True  # Python's own files beside the code are not ours to leave behind
LOCAL = {"127.0.0.1", "localhost", "::1"}
_ports = {int(port) for port in os.environ.get("PROOF_MAY_REACH", "").split(",") if port}
_folder = os.path.realpath(os.environ.get("PROOF_FOLDER") or os.path.dirname(os.environ["TMPDIR"]))
_guard_log = os.environ.get("PROOF_GUARD_LOG") or os.path.join(_folder, "guard-pdf.json")
_log = os.open(_guard_log, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
testing = False


class Refused(PermissionError):
    pass


def note(**line) -> None:
    os.write(_log, (json.dumps(line) + "\n").encode())


def refuse(what: str) -> None:
    if not testing:
        note(refused=what)
        print(f"own-key proof: REFUSED {what}", file=sys.stderr, flush=True)
    raise Refused(f"own-key proof: {what} is not allowed here")


def only_local(host, port=None) -> None:
    name = host.decode() if isinstance(host, bytes) else host
    if (name is not None and name not in LOCAL) or (port is not None and int(port) not in _ports):
        refuse(f"a connection to {name}:{port}")


def _watch(event: str, args: tuple) -> None:
    if event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
        address = args[1]
        if isinstance(address, tuple):
            only_local(address[0], address[1])
        elif address is not None:
            refuse(f"the socket file {address!r}")
    elif event in ("socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr"):
        only_local(args[0])
    elif event == "open" and isinstance(args[2], int) and args[2] & (os.O_WRONLY | os.O_RDWR):
        if isinstance(args[0], (str, bytes)):
            path = os.path.realpath(os.fsdecode(args[0]))
            if path != os.devnull and not path.startswith(_folder + os.sep):
                note(wrote_outside=path)


def _record_database_commands(file: str) -> None:
    from bson import json_util
    from pymongo import monitoring

    out = os.open(file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)

    class Recorder(monitoring.CommandListener):
        def started(self, event) -> None:
            line = json_util.dumps({"command": event.command_name, "sent": event.command}, ensure_ascii=False)
            os.write(out, line.encode() + b"\n")  # one write of one line: threads do not mix theirs

        def succeeded(self, event) -> None:
            pass

        def failed(self, event) -> None:
            pass

    os.write(out, (json.dumps({"own-key proof": os.environ.get("PROOF_WORD")}) + "\n").encode())
    monitoring.register(Recorder())


def test_guard() -> None:
    """Each of these must be refused, or nothing starts. The addresses belong to nobody (RFC 5737 and RFC 2606)."""
    global testing
    testing = True
    tests = {
        "connection": lambda: socket.create_connection(("192.0.2.1", 443), timeout=1),
        "lookup": lambda: socket.getaddrinfo("example.invalid", 443),
        "datagram": lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b"x", ("192.0.2.1", 53)),
    }
    for name, attempt in tests.items():
        try:
            attempt()
        except Refused:
            continue
        except OSError:
            pass
        sys.exit(f"own-key proof: the guard let a {name} through")
    testing = False
    note(guard="tested itself", refused=len(tests))


sys.addaudithook(_watch)
test_guard()
if "PROOF_DB_COMMANDS" in os.environ:
    _record_database_commands(os.environ["PROOF_DB_COMMANDS"])
if "PROOF_WORD" in os.environ:
    print(f"own-key proof: nothing leaves this machine from here ({os.environ['PROOF_WORD']})", flush=True)
