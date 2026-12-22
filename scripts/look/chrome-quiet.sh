#!/bin/sh
# Starts Chrome with its stdout and stderr sent to /dev/null. Google's updater (started by Chrome ~19 s after launch) inherits them, and
# they are Playwright's pipes: browser.close() waits for every copy to close, which held it for minutes. `exec` keeps Playwright's pipe fds 3 and 4.
exec "${LOOK_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}" "$@" >/dev/null 2>&1
