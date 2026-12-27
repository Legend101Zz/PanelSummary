# The look scripts

These scripts open the running app in a real Chrome and check how it looks and behaves. They are for the
"Weekly Shonen" look, light and dark. They run against a fixture stack: a local copy of the app with a made-up
database. No script here draws a page or calls a model.

## The safety rule

Every script that opens the app sets a rule on the browser before any page opens. The rule aborts every
request that is not a GET or a HEAD, to any host, and counts it. So no request that writes ever reaches the
server. The exceptions to read about, all on purpose:

- `feed-check.mjs`, case `save`, presses Save on purpose. The script answers `POST /books/<id>/save` itself, and it stands in for Google: it answers
  the browser's way to `/auth/google/start` with the redirect that a sign-in ends with (in WebKit, which refuses a played redirect, with a page that goes on by itself). So nothing is saved in any database and nobody is asked at Google.
- `feed-check.mjs`, case `menu`, `reader-check.mjs` (somebody else's manga) and `settings-check.mjs` (the reports) send reports, hide a manga and
  close a report on purpose. The scripts answer `POST /books/<id>/report`, `POST /books/<id>/hidden`, `POST /reports/<id>/close` and
  `GET /reports` themselves, so no report is kept and nothing is hidden in any database.
- `upload-check.mjs --upload` lets the upload POST through, and nothing else. It uploads twice: the PDF as it
  is, and a copy with a few bytes added. An upload is free: the book is parsed on this computer and no model
  is called. Before it uploads anything it reads `GET /books` and refuses to go on (one line, exit 1) unless
  the API lists only the fixture's three books and the books this script uploaded on earlier runs (it keeps
  their ids in `.dev/look-upload-ids.json`), with Civil Disobedience among them. Without `--upload`, the script answers that POST itself in some states
  (the answer comes from the script, not from the server), and aborts every other request that writes.
- `journey-check.mjs` lets the writes of a new member's way through, and nothing else, each as often as the walk needs it: the handle
  dialog's `POST /auth/me` (once), three uploads, and two presses of Generate manga (`POST /books/<id>/editions`). **Before each press of Generate it asks
  `GET /status` as the site owner, and stops the run unless the server says that its worker replays saved answers** (`workerProblem` in `lib.mjs`:
  reachable, no key, `replay: true`): so no press can cost money. Any other write is aborted and fails the run.
- `account-check.mjs` presses the handle dialog's Close, Keep it and Save and the Account chapter's Sign out on purpose, to see
  what each does on screen. The browser aborts those requests, so none reaches the API. The run expects exactly the attempts each
  case lists (method and path), and it fails on any other. It reads the Google link's address and never follows it. One pass clicks the
  link while the phone sheet leaves (the click must do nothing); there every request to `/auth/google/**` is aborted before the click
  and counted, and one attempt fails the check. One case presses "Delete my account": the script answers `POST /auth/delete`
  itself with a 504 (the answer comes from the script), so it never reaches the API.
- `visitor-check.mjs` presses the owner's Keep private switch on purpose (both positions, on the book page), to see what it does
  when the change is refused. The browser aborts the POST (`POST /books/<id>/visibility`), so none reaches the API; the script then
  answers the next GET of the book in the browser (never a write) to show the other position. The run expects exactly those
  attempts, and no guest or member case expects any write. In the owner's removal cases it presses "Remove it" in the "Remove
  this book?" dialog, and the script answers `POST /books/<id>/remove` itself (504, 409, 200, 404), so no book is removed (the last two presses are made signed out and as another person).
- `edge-check.mjs` presses "Resume drawing" on purpose, to test the shelf's press guard. The browser aborts
  that request, so it never reaches the API. The run expects exactly the attempts its cases list, and it
  fails on any other.
- `press-check.mjs` presses every paid button of the book page on purpose, and Stop, against an API that is entirely faked in the browser (see "The press check"
  below). A request that writes is answered by the script (`route.fulfill` or `route.abort`), never continued: it never leaves the browser, and no server
  of any kind is asked. A request that no fake answers is a FAIL that names it.
- `book-check.mjs` presses the book page's paid buttons on purpose, to test their press guard, in three
  modes: `--guard` (with or without `--scroll`), `--line` and the proof part of `--transition`. Before the first press it reads
  `GET /books` and stops (exit 1) unless the API lists only the fixture's books, and the page sends a probe
  POST that the rule must abort (it stops otherwise). Every press is aborted by the rule like any other write.
  The cases:
  - `--guard <seed state> --expect <state>`: for each paid button of the state, at 1440 by 900 light and 390 by
    844 dark: (a) it says `data-paid="ready"` and stays so for 6 seconds across the page's polls, with no
    press; (b) one real mouse press while ready: exactly ONE attempt, to the button's own endpoint, and a second
    press while it is busy adds none; (c) a real press soon after the button's first appearance (a button that arrives with the page is timed from the page's first draw: the page's first answer, the editions GET, is held until the script is waiting for the button, then released) (inside the 400 ms guard, with 100 ms to spare: the clock includes the script's own wait, so it is bounded by the guard, not by a fixed 100 ms): NO
    attempt, and the "Press again" line; a second real press 450 ms later: exactly ONE attempt; (d) a bare
    `element.click()` from the page: NO attempt, and the line (with the line shown it checks the layout: the
    button and the phone bar keep their boxes, the line is 16 px, not orange, on no control), then a second bare
    click, as a screen reader presses: exactly ONE attempt; (e) Enter held down, then Space held down, on the
    focused button: exactly ONE attempt each; focus by Tab is no press; then, as a slow screen reader user, 6.3
    seconds after that refusal the line has gone and the next bare click is taken: exactly ONE attempt (the guard
    remembers the refusal); (f) a bare click is refused, then the button moves (in the page a layout shift, the
    top of `<main>` 48 px taller; in the phone bar the screen 56 px taller): a bare click 1 second after the move
    gives NO attempt and the line (a remembered refusal does not vouch for a button that moved since); the line, still up
    from the first refusal, is said again (the button's status region gets it as new text); the next bare click, 450 ms
    later, exactly ONE attempt. It reseeds after every press. `--steady`
    runs (a) only, for 10 seconds, and allows a turned-off button (the reading book's Generate manga, whose page
    polls every 2 seconds). `--cost` puts 140 "Draw this page again" buttons on the page (by rewriting a GET),
    reports what one frame of the guard costs, and checks that its loop stops while the tab is hidden and when no
    paid button is left.
  - `--guard ... --scroll`: a scroll is not a move. For each paid button, the page scrolls by the mouse wheel,
    and within 100 ms of its last scrolled frame one real press: exactly ONE attempt, and `data-paid` never left
    "ready". That covers a button in the page's flow, the phone bar (fixed) and, with `--long-chooser`, the
    chooser's stuck column (sticky; the book GET gets 24 more sections so the column sticks). In review on a phone
    it also makes the screen 56 px taller, as a phone's address bar does when it goes away: the bar moves on the
    screen, a move, so a press right after is refused and the next one is taken. With `--long-chooser` it also
    reports whether the frame where the stuck column lets go restarted the clock.
  - `--line` (with the plain checks): one bare click on every enabled paid button (the guard always refuses a
    first bare click), then the line checks of (d), at every size and theme. A line pushes down what is below
    it, as any line of text would: a paid button below another button's line moves (its clock starts again),
    and the run says so as "info".
  - `--slide` (with `--choose`, the plain checks; no presses): the chooser's slide starts from where the block is. A section is
    ticked, "How the estimate is made" is opened (it moves what is under it with no render of the page), a second section is
    ticked, and the block under the estimate box (it holds Generate manga) and the page under the hero are read every frame: each
    goes one way, never past its end place, never by more than 70 % of its way in one frame (a block that moves more than a
    screen must already be at its end place in the first frame); either one not moving at all fails (nothing was tested). Every
    size, light and dark. Without `--choose`, or with `--reduced`, it stops with one line and checks nothing. Run:
    `node scripts/look/book-check.mjs slide-choose $C --expect choose --choose --slide`.
  - `--transition`: where a paid control of the new state takes another control's pixels on a phone, a real
    tap there right after the change. It must be refused: NO attempt.

  The run expects exactly the attempts its cases list, and it fails on any other. The taken presses are:
  the press of (b), the second press of (c), the second bare click of (d), Enter and Space in (e), the late bare
  click of (e), the last bare click of (f), the press after each scroll of `--scroll` and the press after the
  address bar's move there. `--line` and the proof part of `--transition` expect none.

For every other script, and `book-check.mjs` without those modes, the count must say `0` (or "none attempted"). `compare-shots.mjs` opens no app, only
two folders of pictures, so it prints no request count. `errors-check.mjs` also lists, as "info", the aborted
POSTs of Next's own dev error overlay, which the crash page opens in `next dev`. A few scripts reseed the
fixture database with the seed script (`edge-check.mjs`, and `book-check.mjs` with `--arrive`, `--transition` or
`--guard`). That is not a browser request. Some scripts change or answer GET responses, never a request
that writes: `reader-check.mjs` (to make a long manga), `edge-check.mjs`, `errors-check.mjs`,
`upload-check.mjs`, and `book-check.mjs` with `--cost` (140 drawn pages), `--continue` (a next section, which
the fixture cannot reach by itself), `--long-chooser` (24 more sections in the book GET), `--no-limits` (the
preflight and server status GETs answer 503, so the chooser has no live total) or `--member <state>` (a member's answers laid over the
fixture's: free pages, a run in line, a run that stopped for them).

No other script presses a paid button (`press-check.mjs` does, against fakes: it is the one that tests what the page SAYS after a press). The paid buttons are: "Generate manga", "Draw the pages", "Resume
drawing", "Try again" (on the book page), "Retry failed pages", "Continue with the next section" and "Draw
page N again". Pressing "Sources" in the reader, picking a volume up on the shelf and "Draw only part of the
book" are free. Never copy `edge-check.mjs` or the guard modes of `book-check.mjs` as a template for a new
check.

On the book page every paid button is behind a press guard (`frontend/components/ui/PaidButton.tsx`): it takes a
press only when the press began on it 400 ms after it appeared or moved. A script that presses one on purpose
waits for `data-paid="ready"` on the button first.

## Signed in as the owner

The session cookie belongs to the host `localhost`, so the scripts open the app at `http://localhost:3100` and the
API at `http://localhost:8000` (not `127.0.0.1`). Every script that opens the app signs the browser in as the fixture's
owner (`signInAs(context, "owner")` from `session.mjs`) right after it sets the abort rule and before its first page, so
the screens show what the owner sees (the shelf, Settings with its Privacy and Account chapters, the rail foot with the
owner's name). The seed writes the session tokens to `.dev/fixture-sessions.json` (never printed); seed first, or the
script stops with one line that says so. `account-check.mjs` and `visitor-check.mjs` are the ones that also look as a guest and as the member. `kit.mjs` holds what the two
share (the measuring of a screen, the dialog checks, and `readStack` / `stackProblem`, which read who the stack knows and the visitor books).

**A visitor gets the first-visit film over the feed**, and it would lie over whatever a check looks for there. So every check that opens the feed for somebody
who is not signed in, by its address, by `/` or by a link, calls `hasSeenIntro(context)` from `kit.mjs` before its first page: a browser that has been here
before. These are `feed-check`, `shift-check`, `csp-check`, `share-check` and `account-check`; the others never come to the feed as a visitor. Only
`intro-check.mjs` does without: its browsers have never been here.

## Start the fixture stack

Run these from the repository root. Port 3100 (web), 8000 (API), 8788 (agent worker) and 27018 (MongoDB) must
be free. Never use port 3000.

```zsh
PANELSUMMARY_DB_NAME=ps_frontend_fixture PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales \
  GOOGLE_CLIENT_ID=test-client GOOGLE_CLIENT_SECRET=test-secret OWNER_EMAIL=owner@example.test MAKING=owner ./start.sh
```

The Google values are test values: they only make the sign-in link appear (nothing here ever reaches Google), and the stack starts
with sign-up open to everyone, which is what `account-check.mjs` expects.

`MAKING=owner` closes the making of manga for members. `account-check.mjs`, `answers-check.mjs`, `visitor-check.mjs` and `shelf-check.mjs` read what
people see while it is closed (`account-check.mjs` stops with one line on any other stack; `shelf-check.mjs` waits 30 s for each page of the member, whose
first row is "Made by you" on an open stack). Two things need `MAKING=open`, which is what `./start.sh` takes
when nothing is said: `journey-check.mjs`, and the rows of `shift-check.mjs` in which a member can make manga (on a closed stack it leaves those
rows out and says so). For them, stop the stack and start it again with `MAKING=open`.

Seed one state. Each run wipes the fixture database's books and writes one state. The three sample people and their sessions stay (the same
tokens in `.dev/fixture-sessions.json`), so a browser that is signed in stays signed in while a script reseeds; any other user or session is removed. Set `SEED_BOOKS_DIR` to the folder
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
- `feed`: `done`, and beside Happy Prince eleven more public manga by four people, each with another saved page as its first: a feed to scroll through.
  Sample Reader made two of them and saved three others; one has one page only. Sample Writer also has a private manga and one that the site owner hid.
  For looking by hand: `book-check` and `edge-check` press and reseed only where they know every book, so they refuse to run on it. Seed `done` first.

And five states of a member with free pages, for Sample Writer (the other books are there too, as in the state in brackets). For each of them the
stack must run with `MAKING=open`, or the pages say that making is closed:

- `free-ready` (`done`): a book of the writer that is not drawn yet, with 10 of 10 free pages left.
- `free-queued` (`drawing`): the writer's manga waits in line behind the site owner's, which is being drawn.
- `free-out` (`complete`): the writer has a finished manga, 0 of 10 free pages left, and another book that is not drawn: OUT OF INK.
- `free-out-mid` (`done`): the writer's manga stopped in the middle, because the free pages ran out.
- `free-day` (`done`): the free pages of the day are used up for everybody.

`--new-writer` makes Sample Writer a person who is here for the first time: the next page they open shows the handle dialog.

`--with-visitor-books` adds the two books `visitor-check.mjs` needs, each a copy of the Happy Prince run with its own source, jobs, edition
and pages (so it shows the same state as the Happy Prince book): **Private Fixture Tales**, a private book that has an edition and a job
(its book, edition, job and reader addresses must be the "not here" screens for a guest and a member), and **Stopped Fixture Tales**, a
public book whose run was stopped by the model service (a failed edition with a `provider_stop`, pages 1 to 6 drawn, 7 and 8 never tried).
Their PDFs are the Happy Prince file with a few bytes added, so each has its own hash (one book per PDF and person). Without the flag the
seed is what it was: the three books, so every other look script sees what it always saw. Seed with the flag for `visitor-check.mjs` only
(with `--with-saves`, below), and seed again without it for the other scripts (`upload-check.mjs --upload`, for one, counts the fixture's books).

`--with-saves` lets each of the three people save every public manga of the others that has its first page: the shelf's second row, "Saved from the
feed". In `done` only Sample Owner has made something, so Sample Reader and Sample Writer have saved Happy Prince (and Stopped Fixture Tales with
the visitor books) and the owner's second row is empty; in `free-out` the owner has saved the writer's manga too. `shelf-check.mjs`,
`visitor-check.mjs` and `pickup-check.mjs --as member` need it.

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

Run them from the repository root. Most read `LOOK_URL` (default `http://localhost:3100`), `LOOK_API`
(default `http://localhost:8000`) and `LOOK_OUT` (where screenshots go). Each ends with a count of failed
checks. PASS means every check held and zero writes were attempted. Any FAIL line makes the script exit with 1.
A console error that fails a check is printed whole (up to 2,000 characters, with a note of how many more were not shown), on its own
indented lines under the FAIL line, so a hydration error keeps the name of the attribute that differs (`errorBlock` in `kit.mjs`).

| Script | What it checks | How to run (seed this state first) |
|---|---|---|
| `shots.mjs` | A full-page picture of every screen at 390 and 1440 px, light and dark. Checks the first paint colour, sideways overflow, the test hooks (Generate manga, Retry failed pages, the file input, Sources and its drawer), at most one orange control per screen, and (at 390 by 664, with only Tab pressed) that no fixed bar covers a control that takes Tab focus. | `node scripts/look/shots.mjs --fixture --out <dir>` (state `done`, or `complete`). Other books: `--book <id>`. |
| `all-screens.mjs` | One steady screenshot of every screen (animations off), for a before and after comparison. | `node scripts/look/all-screens.mjs <dir>` (state `done`) |
| `compare-shots.mjs` | Compares two folders of pictures pixel by pixel. `--allow <part>,<part>` lets the pairs whose file name contains a part differ (printed as "allowed"). Any other difference exits with 1. | `node scripts/look/compare-shots.mjs <before> <after> [--allow book] [--diff <dir>]` |
| `book-check.mjs` | The book page in each state: the right buttons, nothing overlaps, the estimate's words stay inside its frame (in the chooser too, with a section chosen, under `--line`), the phone bar and tab bar, state changes under a fixed finger position, and the press guard of the paid buttons. | `node scripts/look/book-check.mjs <label> <bookId> --expect <state>` (see the head of the file for `--choose`, `--arrive`, `--transition`, `--line`, `--slide`, `--guard`) |
| `pickup-check.mjs` | Picking a volume up on the shelf: one dialog, focus, Tab, Esc and putting it back. | `node scripts/look/pickup-check.mjs <label> <bookId>[,<bookId>]` (state `cancelled` shows Resume drawing). `--saved[=N]` (state `complete` or `done`): the finished volume's "Read" becomes "Continue from page N" when the reader has a saved place. `--as member` (state `done --with-saves`): the same on a manga saved from the feed, with "Remove from my shelf" as its last action. With `FEATURES.share` on, Share comes before it. |
| `edge-check.mjs` | Edge cases of the picked-up volume: polls, held keys, double taps, the press guard on Resume drawing. It reseeds the fixture itself. | `node scripts/look/edge-check.mjs` |
| `upload-check.mjs` | `/upload` in every state: targets, text size, focus, the live regions. Without `--upload` nothing is uploaded. | `node scripts/look/upload-check.mjs [label]` |
| `reader-check.mjs` | The reader: bars, Sources, the Page and Panels switch, FIN, the phone touch path, and a long manga (60, 22 and 16 pages, made by rewriting GET responses): the page strip shows only when it fits. On somebody else's manga: the menu in the top bar, by key, a report, the menu at FIN, and where the focus goes when the manga is taken away meanwhile. | `node scripts/look/reader-check.mjs <label> <bookId>` |
| `feed-check.mjs` | The feed at `/feed`, with a list made up in the browser and the page drawings of the seeded book. Sizes 1440x900, 1366x650, 1100x800, 390x844 and 360x640, light and dark: every control inside the box, at least 44 px, clear of the others and of the tab bar. Fifty manga to the end, by finger and by key: one feed answer and at most two pages at the start, at most three slots with a drawing, no manga twice. The finger (also a hard flick and a slow drag at an exact speed), the wheel and the drag: the card that can be used, its name and the address must be the ones of the slot on the screen, also after the phone was turned and turned back and when the height changes under a finger. Low windows; the page after a very long manga; layout shift with slow answers; every state and its way on; the address, Read and Back; Tab and focus; the motion, and none with reduced motion. Save: the word, "SAVED!" and a refusal in every size and theme, fast presses, and the guest's way through a sign-in (it worked, it failed, it was closed, Back, a reload in the middle, another manga on the screen, somebody else signed in meanwhile), the end of a session, on the card and on FIN; `after=1`. Menu: the three dots and the report's dialog in every size and theme and with doubled text, by key, where the focus goes, one report for one press, each answer that a report can get, and none within 12 s. | `node scripts/look/feed-check.mjs [--only <case>,<case>] [--browser webkit]` (state `done`; the cases: sizes, low, light, hand, turn, long, still, states, place, reach, motion, server, save, menu; in WebKit, by hand: sizes, low, turn without the finger, long, states, place, reach, motion, save, menu) |
| `intro-check.mjs` | The first-visit film over the feed, in a browser that has never been here: who gets it and where, its times, taps and keys, a tab in the background, late and lost files, reduced motion, six windows by day and by night, doubled text, "Watch the intro" in Settings, and once over the feed of the real server. See "The first-visit film" below. | `node scripts/look/intro-check.mjs [--browser chrome\|webkit] [--only <part>,<part>] [--out <dir>] [--built]` (state `done` for the part `stack`, no state for the others) |
| `account-check.mjs` | The account screens, as a guest, the owner and a member, at 1440 and 390 px, light and dark: the rail foot and tab bar, the sign-in dialog and sheet, Settings (Account, Privacy), the handle dialog, the two sign-in notices, and the Back button after a notice (a full load of `?signin=closed` or `?signin=failed`, a client move, then Back shows the shelf, or the reader, at its clean address; run it again at every Next.js upgrade). No sideways scroll, targets, text sizes, focus inside a dialog and back, the Google link points at the API's `/auth/google/start`, and exactly the writes each case expects were attempted (all aborted). It never clicks "Continue with Google" while the dialog is live (one pass clicks it while the phone sheet leaves, with `/auth/google/**` aborted and counted). | `node scripts/look/account-check.mjs [--out <dir>]` (state `done` or `complete`; the stack as started with sign-up open) |
| `answers-check.mjs` | What a screen says when the server's answer is lost, late, a 5xx or not the one it hoped for. `delete`: Delete account answered 401 or done. `switch`: Keep private and "New manga are public" after a lost answer or a 504 (the server is asked again and the switch shows its answer; nothing moves, but "We could not tell whether this was saved..." may add one line under Keep private). `account`: the name and the handle in the same way. `remove`: the Remove dialog opened twice after another account signed in, and when `/auth/me` had failed. `gone`: a book removed in another tab, on its page and on `/upload`. `upload`: a lost answer, a 500, a 503, the two 429s, a 403 and a 401, on `/upload` and `/welcome` (a refusal that is not about the PDF asks for no other one). `offline`: `/auth/me` keeps failing, on the shelf and in Settings. `members`: the site owner on a member's book, with "Stop drawing" while it waits or is drawn, and what stands in its place after the Stop (announced, with the focus). `making`: making is open, by a member's or a guest's answers laid over the fixture's (its stack runs with `MAKING=owner`): the guest's Make button and sign-in, `/upload` before a PDF is chosen (with free pages and without), Settings, Model and key, the shelf and the reader with a manga in line, stopped (also until when the day's free pages are used up), refused, and with no clear answer; and making closed, for a member and a guest. At 390 px light and 1440 px dark. The script answers every write itself, or drops it. | `node scripts/look/answers-check.mjs [--only delete,switch,account,remove,gone,upload,offline,members,making] [--out <dir>]` (state `done`) |
| `visitor-check.mjs` | What a person who did not make a book sees. As a guest and as a member (Sample Reader), at 1440 and 390 px, light and dark: the shelf (a guest's "Public manga" stand, a member's "Saved from the feed"; a public book with no page drawn yet stands on neither, and its address is the "not here" screen), the finished and the stopped volume picked up, a public book page and the stopped book's page, the reader (a drawn page with the Sources drawer open, the stopped book's pages, FIN), a private book's address (the book page, the reader and the source viewer are the same "not here" screen as an address that is not there, and say nothing of the book) and `/upload`. It fails on any of these texts, in any letter case: Generate manga, Draw the pages, Resume drawing, Retry failed pages, Draw this page again, Continue with the next section, PDF page, MiniMax, "plan ran out", "Drawing stopped with an error.", "Check that the backend is running", MINIMAX_API_KEY, ./start.sh; and on a file input, a Keep private switch or a paid button. At the network, the private book's book, edition, page, PDF and job addresses answer 404 for both (200 for the owner). As the owner: the book page with Keep private in both positions, the private book's own page, the picked-up finished volume. The shelf's spine titles are whole or end in "…" and no "Room for more" shows (`shelfChecks` in `kit.mjs`, also run by `shots.mjs`), and the maker's @handle on a picked-up cover is one line. Same size, overflow and focus checks as `account-check.mjs`. | `node scripts/look/visitor-check.mjs [--out <dir>]` (seed `done` or `complete`, `--with-saves` and **with `--with-visitor-books`**; the stack as started with sign-up open) |
| `shelf-check.mjs` | The shelf at `/shelf`, as a guest, a member and the owner, light and dark, at twelve widths from 360 to 1920, in Chrome and in WebKit: the lamp and the plate do not overlap, the wall fills the window (at most 48 px of plain background under the stand from 821 px up), the key hints end inside the window from 1281 px up, the spine titles and "Room for more" hold, and (Chrome, dark) the light under the bulb is at least 3 times (2.5 on a phone) the far wall. From the night lamp on it also checks the lamp button (see "The shelf check"). | `node scripts/look/shelf-check.mjs [--browser chrome\|webkit] [--who guest,member,owner] [--theme light,dark] [--widths ...] [--measure] [--cpu <n>] [--out <dir>]` (state `done --with-saves`, a stack with `MAKING=owner`) |
| `settings-check.mjs` | `/settings`: chapters, contents links, the theme choice (also each choice followed by client moves: no page error, the browser-bar colour right in a light and a dark browser), the saved choices. The site owner's reports, with a list made up by the script: nothing moves when it comes, the number of open ones, notes of strangers as text, hiding asks once, what was done is in view and has the focus, a double press closes one report, and a newer report is not closed unread. The contents, then another page, then Back: the chapter is there again; and a press in the contents asks no server anything. And all of `model-key-check.mjs`. | `node scripts/look/settings-check.mjs [label]` |
| `model-key-check.mjs` | Settings, "Model and key", with a model key of the person's own: every state at 390 and 1440 px, light and dark; signing out, deleting the account, a second tab, going away during a test, somebody else signed in meanwhile (the key that was typed is gone and the page says why), and a key that is still there while its person may not use one (own keys or making closed: what is so, and the way to remove it, also when another tab does it). The key is made up. The script answers for MiniMax and for our API, and Chrome finds no address but localhost. After each state every request to our own addresses, cookies, storage, the page and the console are searched for the key (0 places). | `LOOK_URL=<web> LOOK_API=<its NEXT_PUBLIC_API_URL> node scripts/look/model-key-check.mjs [--only wrong,tabs] [--out <dir>]` (only the web server; no API, no seed) |
| `own-key-check.mjs` | A manga on a person's own key, in a real Chrome, from Settings to the last page. It needs **no running stack**: it starts the servers of `scripts/own-key-proof` and a web server on ports of their own, with a made-up provider, and ends them. No request leaves the machine. `run`: start, the shelf, the reader, a reload in the middle of a call, the closed tab (paused within 15 seconds), Keep drawing. `tabs`: the newest of two tabs is closed; a browser without the key; the site owner's choice. `stops`: each refusal of the provider. `background`: more than 20 minutes behind another tab, so it takes half an hour. Each part ends with a search for the key in all that our side and the browser got, said and wrote. `--out` keeps a sheet of pictures for each state. | `node scripts/look/own-key-check.mjs [--only run\|tabs\|stops\|background] [--out folder]` |
| `errors-check.mjs` | The 404 (read once the app knows who this is: its button is the person's), the not-found book, the crash page and the loading views (no control in a skeleton; the loading shelf's one control is the night lamp, which must be the same element, focus kept, once the shelf has loaded). | `node scripts/look/errors-check.mjs [label]` |
| `shift-check.mjs` | How far a page jumps while it loads (layout shift): for every page, person (guest, member, owner; with making open also Sample Writer in the free pages' states), width (390 and 1440; `--w` takes any whole width from 320 to 2000, for example to read the book page's `.top` at 1000) and API speed (fast, and every API GET held 800 ms), and for every state of the book page (finished, partial, stopped, private, not drawn, drawing). A row fails above 0.1. A book-page row also fails when the empty space between the bottom of the last visible child of the hero's `.top` and the bottom of `.top` is more than 24 px (the page keeps its own height, no floor), and, in the not-drawn state, when "Generate manga" moves more than 8 px after it was first drawn (the estimate card holds its own height; the row prints how far it moved). A row where either of its two loads finds no `.top` (or, for the owner's not-drawn book, no Generate manga) fails, and an empty box does not count as content. The skeletons are checked as well: the request that ends a skeleton is held, the skeleton is read, then the request goes through and the settled page is read in the same load, and the two must be within 24 px. `book:skeleton <who> <w>` (always at 390, 1000 and 1440): the hero's `.top` against the finished book's. `shelf:skeleton` (`/auth/me` held; always at 390 and 1440): how far under the top of `<main>` the first plank is. `upload:skeleton` (`/auth/me` held; always at 390 and 1440): the height of `<main>`. `book:skeleton-not-drawn` is printed as `info`, not judged: one skeleton stands for every book before it has answered, and the not-drawn book's top is not the finished one's (for the owner it is about 200 px taller: the estimate card and Generate manga). Its safety part comes first: as a guest with a remembered maker view and `/auth/me` held for 3 s, no file input, no visible link to `/upload` and none of the words "Make your own manga", "Generate manga" or "Keep private". | `SEED_BOOKS_DIR=<the folder with the three PDFs> node scripts/look/shift-check.mjs [--who ...] [--w ...] [--delay ...] [--pages ...] [--states ...] [--max 0.1] [--jobs 4] [--json <file>] [--no-reseed]` (it seeds the states itself and ends with `done`; see "Layout shift") |
| `journey-check.mjs` | A new member's whole way, on the real server and the replay worker, at 390 and 1440 px: the handle, the shelf, a PDF, the estimate, in line behind the site owner's manga, page 1 while the rest is drawn, 10 pages, 0 of 10 left, another PDF, OUT OF INK. Every answer is the server's. Light and dark pictures of each step, and one sheet for each size. It seeds by itself. | `node scripts/look/journey-check.mjs [--w 390,1440] [--out <dir>]` (a stack with `MAKING=open`) |

The Happy Prince book id is `1299c0bd0f84fc7722eeb820`, and its edition is `8bd807c518ebcbba9dc61bee`. The Civil
Disobedience book id is `fa51abc2f62e287bf07874c3`. They stay the same after a reseed.

## The shelf check

`shelf-check.mjs` opens `/shelf` for each person, theme and width (844 px high up to 820 px wide, else 900) on a stack seeded `done --with-saves`, and checks the
lamp, the plate, the light, the wall under the stand and the key hints. It is part of the run-set (`run-set.mjs` runs it in Chrome with
`--require-lamp`; the WebKit run is by hand). On the shelf as it stood before the night lamp work it failed on the lamp over the plate, the
light ratio and the empty band under the stand (438 px in a 900 px window); each of those is now a rule that holds. A check that finds
nothing to measure (no stand, no lamp, no key column, an empty crop) fails; so does a kind of check that ran zero times in the whole run.

Whatever `--widths` says, it also checks that the shelves stand in the middle of the free wall (1920, 1440, 1300, 1100 and 821 px wide, for
a guest, a member, the owner and the owner's first-run page with and without a key; where there is no free wall they must start at the top), that
a lifted spine's tag stays clear of the lamp (a guest and a member at 1440 by 900 and 1440 by 1100, one book and six, hover and focus), and that
nothing moves: from the loading view (sized by what this browser saw last, `frontend/lib/view.ts`) to the shelf, and when the second row,
"Saved from the feed", answers after the first one, with volumes, with none or with an error.

- `--browser chrome` (default) or `webkit`. WebKit is a browser download, not a package. Put it in a folder on the SSD, once, from the repository root:
  `PLAYWRIGHT_BROWSERS_PATH="<browsers dir on the SSD>" node node_modules/playwright-core/cli.js install webkit` (it makes `webkit-2203`). Then run with
  the same `PLAYWRIGHT_BROWSERS_PATH`; without it the script stops with one line.
- The shelf must hold the books the seed gives the person (1 for a guest, 1 saved for a member, 2 for the owner; the Add a book slot is not a
  book) and at least one spine title on screen; a shelf with none is a FAIL. From 821 px up a page that scrolls is a FAIL (the band under the
  stand cannot be measured), but the owner's up to 1280 px, where the title column stands above two rows. The key-hint column must end at least 24 px inside the page's width (Chrome shows 66).
- The light is Chrome, dark only, scale 1. It is cut from one screenshot (the volumes and the plate are hidden for it, so a spine is never
  read as wall) and compared in linear light: an 80 x 30 crop under the bulb over a 30 x 30 crop at the far end of the stand, at the same
  height. Because that hides what a person sees, the check also prints, at every width, how much of the crop under the bulb the books and
  the plate cover in the real layout; from 821 px up more than half covered is a FAIL (up to 820 px, where the books stand under the lamp
  by design, it is only printed).
- `--scale <n>` is the device scale factor (Safari at 75 % zoom on a 2x screen is 1.5), `--height <px>` one window height for every width,
  `--scrollbar <px>` a classic scroll bar of that width (Chrome and WebKit both draw one for the style the script adds, so the page is
  narrower than the window). `--require-lamp` makes the lamp part a FAIL when the lamp in the stand is not a `button[data-lamp]`; run-set
  passes it.
- The lamp checks (Chrome) run once a `button[data-lamp]` is on the shelf; until then they print one line and are skipped (a FAIL with
  `--require-lamp`). They press the lamp, so they use the same abort rule as every look script: no write leaves the browser. After the
  click the script waits (up to 2 s) for the new theme, the new name and `data-theme-switch="reveal"` together, then presses Enter twice
  and reads the page after each press: the theme, the name and the reveal must still be the first switch's. The page's animations run at a
  tenth of their speed (CDP) from before the click to the end of those reads, so a slow Mac does not turn the 500 ms reveal into a false
  FAIL (the 600 ms rule reads each animation's `endTime`, which the rate does not change). A press that still lands after the reveal is
  over keeps of that try only its info lines (its FAIL lines are kept as info lines), and the case runs once more in a fresh context; when the slowdown cannot be set the case runs at full speed and says so in an info line; "could not test" twice is a FAIL. A theme that changed,
  or a reveal cleared by a press, is a FAIL at once. A MutationObserver on `<html>`, set before the click, must count exactly one change of
  `data-theme` after the reveal and 1.2 s more. `--cpu <n>` slows the CPU of that case n times; it must pass with 6 (that is not part of the run-set: it was run once by hand with `--cpu 6`).
- Three more cases per person at the first width: a held Enter (the first press, then repeats every 33 ms for 1.5 s, with and without reduced
  motion; the case counts the repeat keydowns in the page and fails when there were fewer than 10) must change `data-theme` exactly once;
  with two pages of one context (two tabs), a click on the lamp in A changes `data-theme`, the lamp's name and the browser-bar meta in B once
  and at once (no reveal), B's next click goes back to the first theme, and A follows it; and with A on a book page (no lamp there), a click
  on the lamp in B changes A's `data-theme` and its first theme-color meta once and at once, and after A's client move to `/shelf` the theme,
  that meta and A's lamp's name are the new theme (at once and 1 s later).
- `--measure` prints, for each page, the boxes of the lamp, the plate, the stand and the key column, the light ratio, and the computed
  widths of `main`, its head and the key column with its grid tracks. `--out` is where the pictures go (the 250 ms picture of each switch,
  and a picture of any page whose light check failed).

## Layout shift

`shift-check.mjs` measures how much a page moves while it loads: the browser's layout-shift score (the sum of the shifts that no click or
key caused, from the page's first paint to `2500 + 2 x delay` ms after the network went idle). Google calls 0.1 "needs work" and 0.25 "poor";
the check fails a row above `--max` (0.1). It runs on the dev server, so at the start of each seed group it loads every page path once for
every person (a warm-up, not measured, so the dev server's compile time stays out of the number; the warm-ups run side by side). Each row
then measures two loads, each in a new context with nothing cached, and keeps the worse. The measured loads store the person's own view in `localStorage["ps-view"]` (`maker` for the owner, and
for a member while making is open; else `member` or `guest`), as the app remembers it from the last visit, with what the
shelf and a book page were then (`ps-view-shelf`, `ps-view-book`). `--delay` holds every API GET that long (`0` is a fast API, `800`
a slow one). `--json <file>` keeps every row with its value, the three largest moving parts (selector and how far each moved) and, on a
book row, the height of the hero's `.top`.

The book page has six states, and they come from three seeds that the script runs itself: `done --with-visitor-books --with-saves` (partial, not
drawn, private, stopped, and every page that needs no state), `complete` (finished) and `drawing`. `SEED_BOOKS_DIR` must be set (or pass
`--no-reseed`, which measures what is seeded now: only the rows of that first seed, with one `skipped ...` line for every
row it does not measure). It ends by seeding plain `done`. On a stack with `MAKING=open` it also seeds the five `free-` states and measures the
book page of Sample Writer in each (20 more rows, and the skeleton of their own finished book), and the shelf of the owner and the writer with volumes on both rows (`shelf:both`); on a stack with `MAKING=owner` it prints one `skipped ...` line for each of those rows.
The script gives the seed a clean environment: `SEED_BOOKS_DIR`, `SEED_MONGODB_URL` (only when it is set), `PATH`, `HOME`, `TMPDIR` (only
when it is set) and `_ZO_DOCTOR`. It never passes `SEED_DB_NAME` (the seed's own name for the database stays), and the stack's own
`PANELSUMMARY_*`, `DB_NAME` and `MONGODB_URL` have no business in it. However the run ends (a failed seed, an interrupt with SIGINT or SIGTERM), it seeds plain `done` last. The 800 ms rows are the real test: with a fast API the answer may land before the first paint, so a row at 0 ms can pass today and still jump on another run. `--jobs N` (1 to 8, default 4) measures up to N rows at the same time, each in its own browser contexts (at most N pages open at once).
The rows still print, and go into `--json`, in the order of `--jobs 1`, and each is measured exactly as with `--jobs 1`: the same two loads,
the same settle time, the same limits. Seeding, the safety part and the skeleton rows never overlap a reseed: the next seed starts when
every row of the group is done. If this Mac is so busy that a row only fails with `--jobs 4`, run it with `--jobs 1`: a fast check that
flickers is worse than a slow one. A full run is 144 measured rows of two loads each; run it in the background.

Each seed has a limit of 90 s. When it is not done by then, it is killed (with everything it started) and tried once more, with a printed
line that says so (`seed (<label>) failed: <reason>; trying once more`); a second failure fails the run with both reasons. The seed's own
helper steps have limits too (60 s a step, and the database client waits at most 15 s to find the server and 45 s for a reply), so a stuck
step ends with an error that names it. `book-check.mjs` and `edge-check.mjs` seed the same way (`seed-run.mjs`).

The safety part (first) asks that the remembered view only sizes empty space: as a guest with `ps-view` = `maker` stored and `/auth/me`
held unanswered for 3 s, `/welcome`, `/upload`, `/shelf`, `/feed`, `/settings` and a book page show no file input, no visible link to `/upload`
and none of the words "Make your own manga", "Generate manga" or "Keep private". Every request that writes is aborted and counted, as in
every look script; the run ends with `writes attempted: N (all aborted)` and `R rows, F failed`, and exits 1 when `F` is above 0.

## Run the whole set: `run-set.mjs`

```zsh
export SEED_BOOKS_DIR=<the folder with the three PDFs>
node scripts/look/run-set.mjs [--only shots,reader,...] [--jobs 2] [--out <dir>]
node scripts/look/run-set.mjs --only list
```

It runs the gate's checks by name, each with the command line the gate was run with: `shift` (`shift-check.mjs --pages book`, the book page in
its six states), `shift-pages` (`shift-check.mjs --pages shelf,welcome,reader,upload,settings,404`, every other page), the twelve
press-guard runs (`guard-before`, `guard-choose`, `guard-review`, `guard-stopped`, `guard-partial`, `guard-failed`, `guard-continue`,
`guard-reading`, `guard-cost`, `scroll-review`, `scroll-choose`), `edge`, `shots`, `bc-partial`, `bc-before`, `bc-choose`, `bc-member-<state>` (eight: a member's page with free pages), `line-choose`,
`line-nolimits`, `slide-choose`, `pickup`, `pickup-saved`, `upload`, `reader`, `account`, `answers`, `settings`, `errors`, `visitor`, `shelf`, `feed`, `intro` and `press`. (`line-choose` is the twelfth guard run. `upload-send` is
`upload-check.mjs --upload`, which lets the upload through; it runs only when named with `--only`, and needs `LOOK_PDF`. `journey` is
`journey-check.mjs`; it too runs only when named, and needs a stack with `MAKING=open`. `shelf` is
`shelf-check.mjs --require-lamp` in Chrome.) They run in that order. In `--only`, `book` stands for
every check that runs `book-check.mjs` (the guard and scroll runs, the `bc-*` and `line-*` checks and `slide-choose`), also mixed with other names.

- **What runs together.** A check that reseeds (`shift`, `shift-pages`, the guard runs, `edge`, `journey`), lets a write through (`upload-send`, `journey`), reads the page frame
  by frame (`slide-choose`: it can fail falsely when frames are lost on a busy machine), measures swipes (`feed`) or time (`intro`) or opens the file chooser (`upload`: beside other checks its
  Enter on "Choose a PDF" did not open the chooser, in both full runs of PR B, and it passed alone each time) always runs alone: nothing else runs
  while it does. `--only list` prints "(alone)" after each of them.
  The run seeds the state a check needs (`done`, `done` with saves for `shelf` and `pickup-saved`, or with the visitor books too for `visitor`) before it starts, and never while another
  check runs. A check that only reads the database, in the same seed state, may run beside others, up to `--jobs` (default 2).
  `press` needs no database state at all (it fakes every API answer): it is marked `seed: "none"`, no seed is made for it, it runs beside
  any check that is not alone, and `--only press` needs no `SEED_BOOKS_DIR`. It needs only the web server of `LOOK_URL`.
  Each check opens its own browser, so `--jobs 2` is two browsers at once (and `--jobs 3` three).
  A read-only check can fail when it runs beside others on a busy Mac: on this one, in runs of twelve reading checks with other work going on
  (the other stack's checks too), `--jobs 2` and `--jobs 3` each gave one to three such failures (a hydration warning in `shots`, a browser that
  closed under `reader`, a reset API connection and a 404 page read before the person was known in `errors`), and every one passed when
  run again alone. That is what the rerun rule below is for: such a run still ends `pass`, with the reruns listed, their time spent, and the
  `rerun-passes` line (see below) naming each one.
  **Use `--jobs 1` (one check at a time) when the Mac is busy with other work, for example when the other stack is running its own
  checks on the same Mac.**
- **The result of each check.** Each has a time limit (12 to 60 minutes); a check still running then is killed and is a FAIL. Its output goes to
  `<out>/<name>.txt` and is read for its result line. A check that printed no result line, or ran zero checks, or exited with another code
  than 0, is a FAIL. The summary has one line for each check: name, result, number of checks passed and failed, seconds.
- **A failure beside others.** A check that fails while others were running is run once more, alone. Its summary line says both results, and
  the summary lists such reruns. It counts as a FAIL only if it fails alone too. Directly before the last line the run always prints one
  line, `rerun-passes: none` or for example `rerun-passes: shots, errors`, and under each name that check's first FAIL line (cut at 300
  characters). **A check that is named there is a finding to look into before a merge, not noise:** it failed under load and passed alone,
  so something in it, or in the page it reads, depends on timing. The same check named in two runs in a row counts as a fault of the page
  or of the check, to be fixed.
- **The end.** The run always ends on the plain `done` seed (also after a signal; a check that is stopped is asked to end first, and the seeds
  it started are ended with it, so no seed is left running when the last one starts; the database counts as being on `done` after `shift` or `shift-pages` only
  when that check passed), and its last line is `RUN-SET END pass` or
  `RUN-SET END fail`. The exit code is 1 on any FAIL. Each check keeps its own abort rule for requests that write, so nothing here writes
  through the app.

## The first-visit film: `intro-check.mjs`

Opens the feed in browsers that have never been here, and watches frame by frame what is to be seen: the feed, the paper over it, or one of the five scenes. It
answers for the API itself, with the page art of `backend/samples`, so any web server of this worktree will do. Only the part `stack` asks the server, and that one
must run with `MAKING=open`: while a visitor could not make a manga there is no film (the part `gate` plays that too). It
measures time, so it runs alone; the whole of it takes about nine minutes.

```zsh
node scripts/look/intro-check.mjs                                      # against the fixture stack (MAKING=open), seeded with `done`
PLAYWRIGHT_BROWSERS_PATH=<folder> node scripts/look/intro-check.mjs --browser webkit
cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build && npx next start -p 3150        # nothing listens on 8150
node scripts/look/intro-check.mjs --built                              # the same without `stack`, and with `wire`
```

- `--built` is for a production build: only there are the bytes of the film (`wire`, at most 170 kB, in Chrome) and the policy of the site the true ones. A
  development server is refused.
- `--only strip` is no check: it takes pictures of the film while it moves, for a person to look at. Every run leaves the finished scenes in all six windows
  and the scenes with doubled text in `--out`.
- **Whoever steers a browser counts as somebody who has pressed something** (`navigator.userActivation`), each time the page is asked something, and such a
  visitor gets no film. So the check gives the page a word of its own for it, but for two cases that ask nothing until the film has been decided on.
- **A tab of a steered browser can't be put in the background**: neither another tab nor a small window makes it `hidden`. The check plays that too. A real one,
  on a phone, is for a person to try.
- **For 400 ms after the film a click reaches nothing** (`frontend/components/intro/holdPresses.ts`): it was meant for the film. A script is quick enough for that. So wait half a
  second after the end before the next click; a key goes through at once.
- **`jump`, `sees` and `comesTo` answer whether they got there**, and stop nothing. A row that goes on without looking at the answer can pass on an empty page: use it.
- **The film's style is no file.** It is written in `frontend/components/intro/film.module.css`, and `node scripts/intro/make-style.mjs` makes text of it, which
  is in the film's script (`filmStyle.ts`): run that after every change of the CSS (a unit test says so). A CSS file that comes later can be late or lost alone:
  Next does not wait for it, and React holds the whole page until it is there, longer than the 4 s after which the film is given up. Should the film ever have
  one again (an `import` of a `.module.css` that the page under it does not have), the rows about its style in `play`, `late`, `settings` and `wire` go red.

Run it after every change to the film, the feed's page, the dialogs or `lib/me.tsx`, and after every update of Next.

## The policy check: `csp-check.mjs`

Opens every page of a **production build** and checks its Content Security Policy (`frontend/lib/csp.ts`, sent by `frontend/middleware.ts`). It needs only the
web server: it answers for the API itself, with the page art of `backend/samples`, and for MiniMax, so nothing is sent there. A development server is
refused, because its policy allows `eval`. It is not in `run-set.mjs`, which runs against the development server. CI runs `--only headers,strangers` on every
pull request (the job `frontend`); the rest is yours to run.

```zsh
cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build && npx next start -p 3150        # nothing listens on 8150
LOOK_URL=http://localhost:3150 LOOK_API=http://localhost:8150 node scripts/look/csp-check.mjs [--only headers,pages,moves,strangers,ways-out]
```

`LOOK_API` must be exactly the `NEXT_PUBLIC_API_URL` of the build. Run it a second time with a build for `/api`: there the API has the page's own address, as
on the live site. Run it after every change to the policy, the middleware, `next.config.ts` or the root layout, and after every update of Next.

- `headers`: a page has its two policies in one header and a new nonce that stands on all its scripts, a file of the site the one that runs nothing. `/` is
  no page: it answers 307 to the feed, or with a session cookie to the shelf, with no body and nothing of the cookie.
- `pages`, `moves`: every page and the moves between them, light and dark, wide and phone, with no violation; React started; `fetch` is the browser's own
  and no script wraps it; no service worker; no other host is asked. In the feed a page is turned and a manga saved, and in Settings a made-up model key is
  tested: it goes to the pair's address, once, and nowhere else.
- `strangers`: what a hole in a page would let in (a script tag, an `onerror`, a frame, a form, ...) is blocked. Each case is shown twice: without the policy
  it must work, else the check proves nothing. The list `OPEN` in the script names what this policy lets through, and the check fails when that changes.
  A call to the pair's own address at MiniMax gets through, one to any other address there does not.
- `ways-out`: the pair's address and the API's socket are allowed. Its `info` line names the ways that stay open to a script that already runs: leaving the
  page, going to an address that answers 204 and fetching one ahead by speculation rules (both show nothing on the page), and WebRTC.

## The shared pages: `share-check.mjs`

Opens `/m/{book}`, `/m/{book}/{page}` and `/s/{link}` of a **production build** and checks what a chat app, a stranger and a log get to see of them. It starts
the web server itself (3150) and answers for the API itself (8150), so both ports must be free and nothing else is needed. It does not test who may read what:
that is the API's to say (`backend/tests/test_links.py`, `test_access_matrix.py`), and here the API is a stand-in. Not in `run-set.mjs`, which runs
against the development server.

```zsh
cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build
node scripts/look/share-check.mjs [--only tags,alike,pages,lost,headers,who,secret,off,still,address,menu,shots]
```

- `tags`, `alike`, `pages`, `lost`, `headers` ask without a browser: the tags stand in the head for each robot, a private manga answers like one that does not
  exist to the byte, a strange page number is page 1, an API that does not answer gives plain tags within 2 seconds, and what goes with `/s/`. All of them also
  with the part of the manga in the address (`?part=`), and `alike` with 18 kinds of parts that do not count.
- `who`, `secret`, `off`, `still`, `address` are in Chrome: what a guest, a member and the maker get to see with each kind of link; a secret link is in no
  address, header, storage or console line but the API's own header, whichever way a guest or the maker leaves, also from the crash page; it is turned off while
  it is read, or an answer about it is late or lost; nothing moves when it is decided who is looking; the address follows the page and keeps the part, and Back
  opens it. `shots` takes the pictures.
- `menu` is the share menu, in Chrome: who has a Share button; that its code comes with the first hover, focus or press; the link, the four addresses (read, never
  opened) and the picture, which all name the part on the screen (while that has no first page: the one in the feed), also a slow or missing picture; copying; the line beside Keep private while nobody knows of a link; the secret link that is made and turned off, with answers that are lost, refused or very late; a manga that
  becomes private or public, and a link that ends, while the menu is open; keys, wheel and finger over the menu; and ten sizes with a long title and doubled text. It follows `FEATURES.share` of the site it stands beside: with it off, it checks that
  there is no Share button anywhere.

Run `csp-check.mjs` before or after it, not beside it: that one needs a port 8150 where nobody answers.

Run it after every change to these pages, the reader, the middleware, `next.config.ts` or a link in the frame of the site, and after every update of Next: what
its router tells the server with a request can change.

## The press check: `press-check.mjs`

Presses every paid button of the book page and gets no answer, a refusal or a late answer, and checks that the page never says something false
about money: never that a drawing "did not start" or that nothing was spent unless the server refused the press, never a "Stopping" on a run nobody
stopped, never a second paid request. **It needs only the web server.** No API, no database, no seed, no model: every answer of the API is
faked in the browser, one fake world for each case (the book, its editions, its parts, the estimates), so a case can count what the page asked
for. A write is never continued; a request that no fake answers is a FAIL that names it; every case starts from a fresh browser context.

```zsh
cd frontend && NEXT_PUBLIC_API_URL=http://localhost:3139 npx next dev -p 3130        # any web server of this worktree; nothing listens on 3139
LOOK_URL=http://localhost:3130 LOOK_API=http://localhost:3139 node scripts/look/press-check.mjs [--only press,stop,...] [--widths 390,1440] [--out <dir>] [--jobs 3] [--shots <dir>]
```

`LOOK_API` is the origin the page asks (the `NEXT_PUBLIC_API_URL` the web server was started with; default `http://localhost:8000`, so it also runs
against the fixture stack's web server, where it still never reaches the API). `--only` takes case names; `--only press:generate/no-answer` runs
only the cases of `press` whose label has that text. `--widths` default 390 and 1440 (the phone cases run at 390 only). `--jobs` is how many cases run at
once (default 3, 1 to 8). Pictures of the cases that failed go to `<out>/press/`. It ends, like the others, with `PASSED|FAILED: N ok, M failed.`, and zero checks is a FAIL.

The cases, each with its promises (a case prints one `ok` / `FAIL` line for each):

- `press`: Generate, Continue, Resume drawing, Retry failed pages, Draw the pages and Draw this page again, each with eight answers (Continue six, Generate and
  Resume nine: see below). The page is in the state that has the button (Retry also has Continue and the redraw buttons on it, so there are other
  paid buttons to hold). **The answers**: *no answer* (abort); a *500*; *accepted with a reload that fails* (200 with the edition, and the edition cannot
  be read); the **lost answers**: *no-answer-run-made* (the fake makes the run, then aborts the answer: the run is shown and START_NONE is never on the
  screen, at any moment) and *no-answer-run-made-read-down* (the run was made and cannot be read for 4 s: Generate and Continue find it in the list and
  cannot load it, so START_LOADING; the four that read their own edition cannot tell, so START_UNSURE, and a look that is not answered is no look; every
  paid button held; then the run, never START_NONE); and **the page's 409 path** (the fake's 409 is not what the server always says, see
  `already-running` below, it is the path the page has for a 409): *409* (a run is going and the read finds it: the run is shown and no refusal),
  *409-nothing* (the read finds nothing: the refusal stands and the page shows what it read) and *409-read-down* (the read does not answer: START_UNSURE,
  no refusal, and two empty looks later START_NONE); Continue's 409 is a newer part (see `second-tab`) so it has neither of the last two. And the answers of
  the server itself (`backend/app/api/editions.py`): *already-running*, for Generate with a run going (200, `already_running: true`) and Resume of an
  edition that is running (200 with that edition): the run is shown, no refusal, one request.
  Promises: one paid request at most, whatever is pressed while it is out (the button again, every other paid button), **and the request stays out for 10 s
  of the page's time with every paid button off and nothing more sent**; every paid button off while the request is out and while the check lasts; after
  no answer or a 500 the words are START_UNSURE (and the phone bar's START_BAR_UNSURE), before the second look nothing changes, after it the check ends
  with START_NONE (START_BAR_NONE) and every button is on; a run that turns up later is shown and the words go; accepted and not loaded says
  START_LOADING, keeps asking, and the run shows once it loads.
  **At every moment** (not only where the script looks): a watcher in the page from its first paint (a MutationObserver put in before the page's own
  script, which sends every change of the text, and of `title`, `aria-label`, `aria-description` and `alt`) records every time the screen says one of the
  false words, and the case FAILs on any of them unless the case is a refusal of the server; in the cases where the run was made it also records every
  time START_NONE or START_BAR_NONE is on the screen, and FAILs on any.
- `once`: a double click, Enter held down and Space pressed twice at once on each paid button send exactly one request. (A held Space clicks once, on key
  up, in the browser, so holding it down proves nothing: only the held Enter tests a held key. The second Space press is the one that could send twice.)
- `refusal`: a 422 with a reason: the server's sentence is on the page, no check starts, **no read of the run is made** (no read of an edition and no read of
  the list, from the press to the refusal on the screen), the buttons are on again and a second press goes out; and the words of that refusal for each of the
  six buttons are matched by the script's false-words expression, so a refusal that is reworded FAILs (the sentences are read from the source, below).
- `stop`: Stop refused (the server's sentence), with no answer (STOP_UNSURE, Stop back), accepted with a reload that fails ("Stopping", no error; from the
  plan review the state comes from the answer), accepted late (held 9 s); then the next run: a Stop that met Approve half way and a Stop answered while another
  tab started the run again leave no "Stopping" on a run nobody stopped (the wave's item 18, both ways); and a Stop that failed leaves no old message once
  Retry, Resume, Draw this page again, Continue or Draw the pages starts the next run (`stop then ...`).
- `free`: a member's page with free pages, the line and OUT OF INK! (step 3b). `free state/<state>` opens each state (before, the last page, a private book, one a day,
  another manga at work, making closed, choosing, out of pages, the day's budget, in line, a run whose runner died, cut when making closed, the stops in the middle, partial, the
  plan, finished) and checks its words (written out in the script), the paid buttons that are there, the number of orange controls (none in OUT OF INK!), and that there is no price
  and no word of our MiniMax account. `free refused/<button>-<reason>` presses a button the page offers and refuses it with that code: the answer of the press is on the page and
  read out, the button is gone, the edition is read again and the estimate only after Generate, and the answer stands while the forecast says something else. `free line-moves`: only the words
  of the line change. `free day-ends`: the reason ends with the day, without a reload. `free code-unknown/*`: a code of a later server
  never breaks the page: it shows the server's sentence. `free late-answer`: the answer about section 1 comes after section 2 was chosen. `free nobody-knows-who`: `/auth/me` and the estimate
  fail, and a refused press still shows its reason; `/slow-estimate`: Generate does not flash up. `free held-place`: the held place is as tall as the button. `free estimate-never-answers`.
  `free old-tab*`: the numbers and the reasons are asked again when the person comes back to the tab, once in a few seconds. `free closed-is-quiet*`: nothing is asked while making is closed
  and nobody comes back. `free continue-checks`: Continue says what it waits for. `free book-of-another`: no question about the free pages of a reader. `free site-owner`: none of it. With `--shots <dir>` every state is
  a picture, light and dark, named `<state>-<width>-<theme>.png`.
- `editions`: the editions request fails (abort, a 500) or never answers: no Generate is offered and Try again is, Try again while the server is still down
  changes nothing, and Try again with the server back shows the page (or the manga, with no Generate when the book has one). When it never answers there
  is no paid button at any tick, and the page gives up 15 s (`EDITIONS_STALL_MS`, read from `pageState.ts`) after it armed its wait, not before and at
  most one tick later. The script reads when the page armed it (a wrapper of `setTimeout` put in after the fake clock): the page arms it when it first draws
  the book, which with the clock held happens 2 to 4 s of the page's time after the pause, because the page commits the book only as the fake clock
  runs (that is why the message used to come later than 15 s after the book's answer). A real clock does not have this.
- `second-tab`: a newer part exists, Continue is answered 409: the newer part is shown with NEWER_PART_SHOWN, nothing is sent twice; if the newer part
  or the editions cannot be read the server's own sentence stands, and it is in the false-words expression.
- `phone`: 390 px, scrolled to the bottom: the bar says why its paid button is off (a check's START_BAR line for Generate and for Draw the pages, its
  START_BAR_NONE for 6 s, "No section chosen" and "N words over the limit." for a Generate that is off for its own reason).
- `estimate`: after Continue the result of the new part is compared with the estimate of that part, not of the part before.
- `late-read`: an older read of the edition that arrives after a newer one does not take the page back (Stop, then Resume, then the old answer; a poll
  asked for before Stop that answers after it).
- `reader`: the reader's "Retry failed pages" (page 3 of an edition could not be drawn; the fake page route answers as the edition says), with no answer,
  a 500, a 409 with the run found, accepted with a reload that fails, a refusal (422) and a double click. The same promises as the book page's six
  buttons: one paid request at most; Retry off while the request is out and while the reader does not know, with the note (`#start-note`) that the button points
  at; START_UNSURE then START_NONE after two looks (Retry back on); START_LOADING while the run is loaded again every 2 s; a run that turns up is shown
  and the words go; a refusal shows the server's own sentence and Retry is on again; never "did not start" or "nothing was spent" unless the
  server refused, and never a raw error ("Could not start again. ...", or the page's offline sentence `OFFLINE_MESSAGE`, read from `lib/api.ts`) on the page; the refusal makes no read of the run (asserted).
  And the reader's press guard (`reader stray-tap/retry` and `reader stray-tap/resume`): a tap in the right third of page 2 turns to page 3
  (could not be drawn, or never drawn in a stopped edition) 280 ms later, and its button is pressed at once: nothing is sent, the line of the
  book page's guard (`PAID_AGAIN`, read from `lib/words.ts`) is under it, and it keeps the reader's own classes and stays on; once it has been
  still for 400 ms (`data-paid="ready"`) one press sends one request, to the resume endpoint.

**The false words** are not written in the script: it reads the page's own refusal sentences from the files that hold them (`actionErrorText` in
`bookLogic.ts`: "Generate did not start.", "Drawing could not be started.", the redraw sentence, "Drawing could not be resumed." and "Nothing was started and
nothing was spent."; the titles in `EstimateCard.tsx` and `Parts.tsx`), adds the short phrases that a rewording would keep, and stops the run with one
line if a source no longer has them. The fake editions list has only the fields of `GET /books/{id}/editions` (no `pages`, no `job`).

**The words** come from `frontend/lib/words.ts`, read by name when the script starts (`START_UNSURE`, `START_NONE`, `START_LOADING`, `STOP_UNSURE`,
`NEWER_PART_SHOWN`, the `START_BAR_*` lines): a constant it cannot find stops the run with one line, so a rename fails loudly, and a change of the words
changes no line of the script.

**The clock.** The page is loaded on the real clock; then Playwright's fake clock (`page.clock`) is paused and the script moves it. So the 400 ms of the
press guard, the looks every 5 s, the loads every 2 s and the 15 s the editions may take cost milliseconds, and every case lasts a few seconds. The
real clock is used only for the load and for the few milliseconds the script waits for an answer to be drawn: no case needs it for a wait of the
page. (A case that needs real time would be one that watches an animation or a transition; none does.) The whole script, 390 and 1440, takes about
6 minutes at the default `--jobs 3` on this Mac (2,513 checks). The page's own timing (how long after an answer a look is made) is the page's; the fake clock does not change what the
page does, only how long the script waits. The press guard itself (a press 400 ms after a move) is tested by `book-check.mjs --guard`; here a button is pressed
only when it says `data-paid="ready"`.

**Not covered** (known, left as they are): the script's own short waits for an answer to be drawn use the real clock, so beside another heavy check (the
run-set runs it with one) they take longer, not shorter; a 408 is not faked (the page treats it as no answer, as a proxy's); the run watch that the page starts
when it finds an edition it cannot load (`lookForRun`, START_FOUND) is driven only through the cases above; a press made the instant a button appears is covered
only by `book-check.mjs --guard`; Stop's own 409 (it was started at the same moment, `editions.py` `cancel`) is not faked.

## A second stack

Two stacks can run on one Mac, each from its own worktree. The second one uses ports 3110 (web), 8010 (API), 8798 (agent worker) and 27019
(MongoDB), and its own `.dev/` (so its own sessions file):

```zsh
PANELSUMMARY_WEB_PORT=3110 PANELSUMMARY_API_PORT=8010 PANELSUMMARY_WORKER_PORT=8798 PANELSUMMARY_MONGO_PORT=27019 \
  PANELSUMMARY_DB_NAME=ps_frontend_fixture PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales \
  GOOGLE_CLIENT_ID=test-client GOOGLE_CLIENT_SECRET=test-secret OWNER_EMAIL=owner@example.test MAKING=owner ./start.sh
export LOOK_URL=http://localhost:3110 LOOK_API=http://localhost:8010 SEED_MONGODB_URL=mongodb://127.0.0.1:27019
```

The seed writes the database named by `SEED_MONGODB_URL` (default `mongodb://127.0.0.1:27018`, the first stack). Every script that seeds hands
`SEED_MONGODB_URL` on to the seed. The seed accepts exactly two targets for `ps_frontend_fixture`: `mongodb://127.0.0.1:27018` and
`mongodb://127.0.0.1:27019` (and a private `launch_t5*` database on another local port); anything else is refused before it connects.
**Seeding without `SEED_MONGODB_URL` writes the first stack's data.** So when `LOOK_API` is not `http://localhost:8000` and `SEED_MONGODB_URL`
is not set, a script that would seed (`shift-check.mjs` without `--no-reseed`, `book-check.mjs` with `--arrive`, `--transition` or `--guard`,
`edge-check.mjs`, `journey-check.mjs`, `run-set.mjs`) stops with one line, before any database is touched. It stops the same way when `LOOK_API` is one stack's
and `SEED_MONGODB_URL` the other's (for example a `SEED_MONGODB_URL` left set in the shell of the first stack): the seed would write under
the other stack. Stop the second stack with its own `./stop.sh`, and check
that 3110, 8010, 8798 and 27019 are free.

## How Chrome is launched

Every look script starts Chrome through `launchChrome()` in `kit.mjs`, which runs `scripts/look/chrome-quiet.sh` (headless, no `channel`).
The script sends Chrome's stdout and stderr to /dev/null. Without it, Google's updater (which Chrome starts about 19 s after launch)
inherits Playwright's pipes, and `browser.close()` waits until the updater lets go of them: with two Chromes started in the same second
that took 5 to 10 minutes. `LOOK_CHROME` overrides the Chrome path (the default is the one in /Applications).
`node scripts/look/quiet-launch-check.mjs` proves it (two browsers, closes under 10 s); `--plain` shows the old launch.

## About the pictures

`shots.mjs` takes full-page pictures. On a phone, the tab bar and the book page's bottom bar are fixed, so they
show once, in the middle of a tall picture. That is how a full-page picture works. It is not a bug.

The component gallery (`/dev/components`) only exists on a dev server. It is skipped on a production build.
It shows every state of every part on one page, so it is not held to "one orange control".

## The press guard runs

Seed nothing first: `--guard` reseeds. `SEED_BOOKS_DIR` must be set.

```zsh
H=1299c0bd0f84fc7722eeb820; C=fa51abc2f62e287bf07874c3
node scripts/look/book-check.mjs guard-before $C --guard done --expect before
node scripts/look/book-check.mjs guard-choose $C --guard done --expect choose --choose
node scripts/look/book-check.mjs guard-review $H --guard review --expect review
node scripts/look/book-check.mjs guard-stopped $H --guard cancelled --expect stopped
node scripts/look/book-check.mjs guard-partial $H --guard done --expect partial --beats
node scripts/look/book-check.mjs guard-failed $H --guard failed --expect run-failed
node scripts/look/book-check.mjs guard-continue $H --guard complete --expect finished --continue
node scripts/look/book-check.mjs guard-reading bdb96b664a9ad530bf66e4fb --guard done --expect reading --with-reading --steady
node scripts/look/book-check.mjs guard-cost $H --guard complete --expect finished --beats --cost
node scripts/look/book-check.mjs scroll-review $H --guard review --expect review --scroll
node scripts/look/book-check.mjs scroll-choose $C --guard done --expect choose --choose --scroll --long-chooser
```

The transition `drawing:cancelled` with `--beats` puts the paid "Draw page 1 again" where the "Show page beats"
switch was at 360 by 740. It passes because the guard refuses a tap there right after the change (the proof
part of `--transition`). Reseed `done` when you are finished.
