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
