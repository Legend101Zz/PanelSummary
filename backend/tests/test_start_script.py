"""start.sh keeps secrets out of the processes that do not need them (v0.4 step 2, carry-in c).

The top of the script (up to the first line that starts a variable of its own, `ROOT=`) is run with DUMMY values in the
environment, then a child is started the way mongod and the installs are started (a plain child that inherits the
environment). It must not see any of them. The values are not real; no Keychain is read.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

START = Path(__file__).resolve().parents[2] / "start.sh"
DUMMY = {
    "MINIMAX_API_KEY": "dummy-minimax-key-from-the-caller",
    "MINIMAX_KEY": "dummy-minimax-key-already-exported",
    "GOOGLE_CLIENT_ID": "dummy-client-id",
    "GOOGLE_CLIENT_SECRET": "dummy-client-secret",
    "OWNER_EMAIL": "owner@example.test",
}

needs_zsh = pytest.mark.skipif(shutil.which("zsh") is None, reason="start.sh is a zsh script")


def _top_of_start() -> str:
    text = START.read_text(encoding="utf-8")
    return text[: text.index('\nROOT="$(cd')]


def _run(after: str) -> list[str]:
    script = _top_of_start() + "\n" + after
    done = subprocess.run(["zsh", "-c", script], capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", **DUMMY}, check=True)
    return done.stdout.splitlines()


@needs_zsh
def test_a_child_started_like_mongod_does_not_see_the_minimax_key_or_the_sign_in_values():
    # `env` is a child of the script, as `mongod` and `pnpm install` are: it gets what the script has exported
    seen = _run("env")
    names = {line.split("=", 1)[0] for line in seen if "=" in line}
    assert names.isdisjoint({"MINIMAX_API_KEY", "MINIMAX_KEY", "MINIMAX_FROM_ENV", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "OWNER_EMAIL"}), names
    assert not any("dummy-" in line for line in seen)


@needs_zsh
def test_the_script_itself_still_has_the_values_to_hand_to_the_one_process_that_gets_them():
    seen = _run('print -r -- "key=$MINIMAX_FROM_ENV"; print -r -- "id=$SIGNIN_ID"; print -r -- "owner=$SIGNIN_OWNER"')
    assert seen == ["key=" + DUMMY["MINIMAX_API_KEY"], "id=" + DUMMY["GOOGLE_CLIENT_ID"], "owner=" + DUMMY["OWNER_EMAIL"]]


def test_only_the_real_agent_worker_is_given_the_key_explicitly():
    text = START.read_text(encoding="utf-8")
    given = [line for line in text.splitlines() if 'MINIMAX_API_KEY="$MINIMAX_KEY"' in line]
    assert len(given) == 1 and given[0].lstrip().startswith("MINIMAX_API_KEY=")
    assert text.index(given[0]) > text.index("env -i PATH=")  # inside the worker's `env -i` command, not exported anywhere


def _api_env(**env: str) -> dict[str, list[str]]:
    """What start.sh puts into the lists for the backend processes: the lines from SIGNUP_MODE to the end of API_ENV."""
    text = START.read_text(encoding="utf-8")
    start = text.index('\nSIGNUP_MODE="${SIGNUP_MODE')
    end = text.index("\n# --- API + runner", start)
    script = "set -u\nMONGO_URL=m DB_NAME=d WORKER_PORT=1 AGENT_WORKER_TOKEN=t WEB_PORT=2 API_PORT=3" + text[start:end]
    script += '\nfor v in $API_ENV; do print -r -- "api $v"; done; for v in $BACKEND_ENV; do print -r -- "both $v"; done'
    done = subprocess.run(["zsh", "-c", script], capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", **env}, check=True)
    lists: dict[str, list[str]] = {"api": [], "both": []}
    for line in done.stdout.splitlines():
        name, value = line.split(" ", 1)
        lists[name].append(value)
    return lists


@needs_zsh
@pytest.mark.parametrize("given, passed", [({}, "open"), ({"MAKING": ""}, "open"), ({"MAKING": "owner"}, "owner")])
def test_making_goes_to_the_api_and_the_runner_and_is_open_unless_asked(given, passed):
    lists = _api_env(**given)
    assert f"MAKING={passed}" in lists["both"]  # the runner is started with these, and the API too
    assert not any(value.startswith("MAKING=") for value in lists["api"])


@needs_zsh
@pytest.mark.parametrize("given, passed", [({}, "off"), ({"OWN_KEY": ""}, "off"), ({"OWN_KEY": "owner"}, "owner"), ({"OWN_KEY": "open"}, "open")])
def test_own_keys_go_to_the_api_and_the_runner_and_are_off_unless_asked(given, passed):
    lists = _api_env(**given)
    assert f"OWN_KEY={passed}" in lists["both"]
    assert not any(value.startswith("OWN_KEY=") for value in lists["api"])


def test_the_real_worker_alone_is_told_the_way_to_the_relay_on_this_machine():
    text = START.read_text(encoding="utf-8")
    [line] = [line.strip() for line in text.splitlines() if "RELAY_URL=" in line]
    assert line == 'RELAY_URL="http://127.0.0.1:$API_PORT/internal/relay" \\'
    command = text[text.rindex("start_service", 0, text.index(line)) : text.index(line)]
    assert "agent-worker/src/index.ts" in command and "env -i" in command


def test_the_real_worker_gets_the_number_of_runs_on_own_keys():
    text = START.read_text(encoding="utf-8")
    start = text.index('start_service worker "agent-worker/src/index.ts"')
    command = text[start : text.index("\nfi", start)]
    same = 'RELAY_MAX_CONCURRENCY="${RELAY_MAX_CONCURRENCY:-4}"'
    assert same in command
    # and the runner the same number, which shares the places out; the replay has no such runs
    assert text.count("RELAY_MAX_CONCURRENCY=") == text.count(same) == 2


@needs_zsh
@pytest.mark.parametrize("given, passed", [({}, "4"), ({"RELAY_MAX_CONCURRENCY": ""}, "4"), ({"RELAY_MAX_CONCURRENCY": "2"}, "2")])
def test_the_runner_gets_the_number_of_runs_on_own_keys_too(given, passed):
    assert f"RELAY_MAX_CONCURRENCY={passed}" in _api_env(**given)["both"]
