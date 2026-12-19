# The look scripts

These scripts open the running app in a real Chrome and check how it looks and behaves. They are for the
"Weekly Shonen" look, light and dark. They run against a fixture stack: a local copy of the app with a made-up
database. No script here draws a page or calls a model.

## The safety rule

Every script that opens the app sets a rule on the browser before any page opens. The rule aborts every
request that is not a GET or a HEAD, to any host, and counts it. So no request that writes ever reaches the
server. There are two exceptions to read about, and both are on purpose:

- `upload-check.mjs --upload` lets the upload POST through, and nothing else. It uploads twice: the PDF as it
  is, and a copy with a few bytes added. An upload is free: the book is parsed on this computer and no model
  is called. Before it uploads anything it reads `GET /books` and refuses to go on (one line, exit 1) unless
  the API lists only the fixture's three books and the books this script uploaded on earlier runs (it keeps
  their ids in `.dev/look-upload-ids.json`), with Civil Disobedience among them. Without `--upload`, the script answers that POST itself in some states
  (the answer comes from the script, not from the server), and aborts every other request that writes.
- `edge-check.mjs` presses "Resume drawing" on purpose, to test the shelf's press guard. The browser aborts
  that request, so it never reaches the API. The run expects exactly the attempts its cases list, and it
  fails on any other.

For every other script the count must say `0` (or "none attempted"). `compare-shots.mjs` opens no app, only
two folders of pictures, so it prints no request count. `errors-check.mjs` also lists, as "info", the aborted
POSTs of Next's own dev error overlay, which the crash page opens in `next dev`. A few scripts reseed the
fixture database with the seed script (`edge-check.mjs`, and `book-check.mjs` with `--arrive` or
`--transition`). That is not a browser request. Some scripts change or answer GET responses, never a request
that writes: `reader-check.mjs` (to make a long manga), `edge-check.mjs`, `errors-check.mjs` and
`upload-check.mjs`.

No other script presses a paid button. The paid buttons are: "Generate manga", "Draw the pages", "Resume
drawing", "Try again" (on the book page), "Retry failed pages", "Continue with the next section" and "Draw
page N again". Pressing "Sources" in the reader, picking a volume up on the shelf and "Draw only part of the
book" are free. Never copy `edge-check.mjs` as a template for a new check.

## Start the fixture stack

Run these from the repository root. Port 3100 (web), 8000 (API), 8788 (agent worker) and 27018 (MongoDB) must
be free. Never use port 3000.

```zsh
PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh
```

Seed one state. Each run wipes the fixture database and writes one state. Set `SEED_BOOKS_DIR` to the folder
that holds the three fixture PDFs: `happy-prince-and-other-tales.pdf`, `civil-disobedience.pdf` and
`happy-prince-two-tales.pdf`.

```zsh
export SEED_BOOKS_DIR=<the folder with the three PDFs>
apps/agent-worker/node_modules/.bin/tsx frontend/scripts/seed-fixture.ts --storage "$PWD/storage" --state done
```

The states, for the Happy Prince book:

- `drawing`: a run is going, pages 1 to 6 are drawn.
- `drawing-start`: a run has just started, no page is drawn yet.
- `review`: the plan waits for the reader to review it.
- `done`: the run ended with two pages missing (the partial book).
- `complete`: every page is drawn.
- `cancelled`: the reader stopped the run.
- `provider-stop`: the model service stopped the run (a used-up plan).
- `failed`: the run failed with an error.
- `empty`: no books at all.

`--with-unreadable` adds a third book that cannot be read. In every state but `empty`, the Civil Disobedience
book is there, with no edition (the "before drawing" book).

`shots.mjs --fixture` needs the book to be finished: `done` (the partial book, which has the "Retry failed pages" check) or
`complete`. With any other state (`cancelled`, `drawing`, `provider-stop`, `failed`, `review`, `drawing-start` or `empty`) it prints a
FAIL line that says to seed `done` or `complete`. It also FAILs when the API cannot be read, or a book id is
not in the list, instead of skipping the checks, and it prints how many hook checks ran.

Stop the stack when you are done, and check the ports are free:

```zsh
./stop.sh
for p in 3100 8000 8788 27018; do lsof -ti:$p -sTCP:LISTEN || echo "$p free"; done
```

## Run a script

Run them from the repository root. Most read `LOOK_URL` (default `http://127.0.0.1:3100`), `LOOK_API`
(default `http://127.0.0.1:8000`) and `LOOK_OUT` (where screenshots go). Each ends with a count of failed
checks. PASS means every check held and zero writes were attempted. Any FAIL line makes the script exit with 1.

| Script | What it checks | How to run (seed this state first) |
|---|---|---|
| `shots.mjs` | A full-page picture of every screen at 390 and 1440 px, light and dark. Checks the first paint colour, sideways overflow, the test hooks (Generate manga, Retry failed pages, the file input, Sources and its drawer), at most one orange control per screen, and (at 390 by 664, with only Tab pressed) that no fixed bar covers a control that takes Tab focus. | `node scripts/look/shots.mjs --fixture --out <dir>` (state `done`, or `complete`). Other books: `--book <id>`. |
| `all-screens.mjs` | One steady screenshot of every screen (animations off), for a before and after comparison. | `node scripts/look/all-screens.mjs <dir>` (state `done`) |
| `compare-shots.mjs` | Compares two folders of pictures pixel by pixel. `--allow <part>,<part>` lets the pairs whose file name contains a part differ (printed as "allowed"). Any other difference exits with 1. | `node scripts/look/compare-shots.mjs <before> <after> [--allow book] [--diff <dir>]` |
| `book-check.mjs` | The book page in each state: the right buttons, nothing overlaps, the phone bar and tab bar, state changes under a fixed finger position. | `node scripts/look/book-check.mjs <label> <bookId> --expect <state>` (see the head of the file for `--choose`, `--arrive`, `--transition`) |
| `pickup-check.mjs` | Picking a volume up on the shelf: one dialog, focus, Tab, Esc and putting it back. | `node scripts/look/pickup-check.mjs <label> <bookId>[,<bookId>]` (state `cancelled` shows Resume drawing). `--saved[=N]` (state `complete` or `done`): the finished volume's "Read" becomes "Continue from page N" when the reader has a saved place. |
| `edge-check.mjs` | Edge cases of the picked-up volume: polls, held keys, double taps, the press guard on Resume drawing. It reseeds the fixture itself. | `node scripts/look/edge-check.mjs` |
| `upload-check.mjs` | `/upload` in every state: targets, text size, focus, the live regions. Without `--upload` nothing is uploaded. | `node scripts/look/upload-check.mjs [label]` |
| `reader-check.mjs` | The reader: bars, Sources, the Page and Panels switch, FIN, the phone touch path, and a long manga (60, 22 and 16 pages, made by rewriting GET responses): the page strip shows only when it fits. | `node scripts/look/reader-check.mjs <label> <bookId>` |
| `settings-check.mjs` | `/settings`: chapters, contents links, the theme choice, the saved choices. | `node scripts/look/settings-check.mjs [label]` |
| `errors-check.mjs` | The 404, the not-found book, the crash page and the loading views. | `node scripts/look/errors-check.mjs [label]` |

The Happy Prince book id is `1299c0bd0f84fc7722eeb820`, and its edition is `8bd807c518ebcbba9dc61bee`. The Civil
Disobedience book id is `fa51abc2f62e287bf07874c3`. They stay the same after a reseed.

## About the pictures

`shots.mjs` takes full-page pictures. On a phone, the tab bar and the book page's bottom bar are fixed, so they
show once, in the middle of a tall picture. That is how a full-page picture works. It is not a bug.

The component gallery (`/dev/components`) only exists on a dev server. It is skipped on a production build.
It shows every state of every part on one page, so it is not held to "one orange control".

## Known finding

The transition `drawing:cancelled` with `--beats` at 360 by 740 FAILS on purpose today. When the run stops, the
paid "Draw page 1 again" lands where the "Show page beats" switch was. The app fix (a press guard on the book
page's paid buttons) is waiting for the owner's decision. Do not turn the failure into an exception.
