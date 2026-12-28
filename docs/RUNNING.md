# Run your own copy

How to run PanelSummary on your own computer, and what a server of your own needs. The [README](../README.md) has the short version.

## Requirements

- macOS or Linux.
- Node 22.19 or newer, and pnpm 10.15.1 (`corepack enable` gives you the pinned pnpm).
- Python 3.12 and `uv`. Use 3.12 exactly. See step 2 below.
- `mongod` (for example `brew install mongodb-community`), unless you set
  `PANELSUMMARY_MONGODB_URL`.
- To draw your own books: a MiniMax API key (Anthropic-compatible endpoint). `start.sh` looks for
  it in this order: `$MINIMAX_API_KEY`, then `backend/.env` (`MINIMAX_API_KEY=`), then the macOS
  Keychain item `minimax_api_key`. It passes the key only to the agent worker and never prints it.
  `start.sh` stops with an error if it finds no key.
- No key is needed to read the built-in sample or to run the replay worker. See
  [Try it without a MiniMax key](#try-it-without-a-minimax-key).

## Install and run

```sh
git clone https://github.com/Legend101Zz/PanelSummary
cd PanelSummary
git checkout v0.4.0                                         # the v0.4 release

# 1. Install the workspace and the frontend (start.sh does this too if you skip it)
pnpm install --frozen-lockfile
(cd frontend && npm ci)

# 2. Make the backend environment with Python 3.12
(cd backend && uv venv -p 3.12 && uv pip install -r requirements.txt)

# 3. Start, verify, stop
./start.sh     # starts everything, prints the URL
./check.sh     # status of worker, API, runner, frontend
./stop.sh      # stops only what start.sh started
```

Step 2 is not optional. If `backend/.venv` does not exist, `start.sh` runs a plain `uv venv`.
`uv` then picks the newest Python on your machine. With Python 3.14 the install of
`pydantic-core` fails to build. If a failed `start.sh` left a `backend/.venv` behind, remove it
(`rm -rf backend/.venv`) and do step 2. A later `start.sh` would skip the install because the
directory exists.

After `start.sh` prints the URL, open it, and sign in: only a signed-in person can add a book and draw. The next chapter has two ways, one of them without Google.

Open the app on `localhost`, not `127.0.0.1`: the sign-in cookie
belongs to the host name you use, and the local stack is set up for `localhost`. On a new database the feed says
"No manga here yet.". Also run `curl http://localhost:8000/health`. It must answer `{"status":"ok", ...}`.

The API documents (`/docs`) are only served when the server runs with `API_DOCS=true`. `start.sh` sets
it for this local stack and for nothing else. A server that does not set it answers 404 there, and the
default is off.

| Service | Where |
|---|---|
| Frontend (the app and the reader) | http://localhost:3100 |
| API | http://localhost:8000 (docs at `/docs` on this local stack only) |
| Agent worker (MiniMax harness) | 127.0.0.1:8788 (token-protected, loopback only) |
| Job runner | `python -m app.runner` (no port) |
| MongoDB | 127.0.0.1:27018, data in `.dev/mongo` |

## Sign in on your own computer

### Without Google: the sample owner

This is the quick way for a copy that only you use. Start the stack with the sample owner's address, make a session for that person, and give it to your browser:

```sh
OWNER_EMAIL=owner@example.test ./start.sh

cd backend
COOKIE_SECURE=false DEV_SESSIONS=1 MONGODB_URL=mongodb://127.0.0.1:27018 DB_NAME=panelsummary \
  .venv/bin/python -m app.dev_session owner --out ../.dev/owner-session.json    # or: member, writer
cd ..

# prints one line for the browser's console
node -e 'const s = JSON.parse(require("fs").readFileSync(".dev/owner-session.json")); console.log(`document.cookie="${s.cookie}=${s.token}; path=/"`)'
```

Open `http://localhost:3100`, open the developer tools, paste the printed line into the console and load the page again. (Chrome may ask you to type `allow pasting` first.) You are "Sample Owner", the owner of this copy.
The printed line is as good as a password for this copy: do not share it.

- `COOKIE_SECURE=false` belongs to the command, as `start.sh` sets it for the API. Without it the cookie gets the name of an `https` site, and you stay a guest.
- `MONGODB_URL` and `DB_NAME` must be those of the API. A session in another database makes you a guest.
- The command refuses unless `DEV_SESSIONS=1` is set and the database is one plain address on this machine. It writes the token to a private file (mode 600).
- The session is the owner of the site only when the API runs with `OWNER_EMAIL=owner@example.test`.

The fixture seed and the look scripts use the same three sample people; see [`scripts/look/README.md`](../scripts/look/README.md).

### With Google

Make an OAuth client ("Web application") in the Google Cloud console, with the redirect address `http://localhost:8000/api/auth/google/callback`. Then start the
stack with your values:

```sh
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... OWNER_EMAIL=<your Google address> ./start.sh
```

## Change the ports

Another program can use these ports. Set these variables to move the stack. Use the same values
for `./check.sh`, because it reads the same variables. `./stop.sh` needs none: it stops the
processes by the pid files in `.dev/pids`.

```sh
export PANELSUMMARY_WEB_PORT=3240 PANELSUMMARY_API_PORT=8140 \
       PANELSUMMARY_WORKER_PORT=8804 PANELSUMMARY_MONGO_PORT=27036
./start.sh
```

You can also set `PANELSUMMARY_DB_NAME` to use a different database name. Open the app at
`http://localhost:` and the web port. Never use port 3000. `start.sh` refuses it as the web port.
Do not stop or probe the process on it.

## Database

The stack uses its own local MongoDB. To use another database, set `PANELSUMMARY_MONGODB_URL`
(and optionally `PANELSUMMARY_DB_NAME`) before `./start.sh`. Never use the Atlas URL that can
be in `backend/.env`. Logs are in `.dev/logs/`.

Generation policy lives in `backend/app/settings.py` (environment-overridable, for example
`PAGE_MODEL`, `PAGE_THINKING`, `PAGE_VISION`, `PAGE_CONCURRENCY`, `PLAN_REVIEW_DEFAULT`) and is
recorded on every edition. See D13 in `docs/decisions.md` for the current values and the reasons.

## Settings of the sign-in

Since step 2 of v0.4, people sign in with Google and every book has an owner. Unless `MAKING` is `open`, only the
owner of the site can upload and draw; anyone can read the public manga, signed in or not. They stand in the feed
(`/feed`) once their first page is drawn; until then only their maker and the owner of the site see them. The API reads these
settings (from its environment or `backend/.env`; never put a value in the repository):

| Setting | What it is |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google app. Without both, sign-in is off and everyone is a guest. |
| `GOOGLE_REDIRECT_URI` | The public address of the sign-in callback, as the Google app lists it. |
| `WEB_ORIGIN` | The address of the web app. People are sent back here after Google. |
| `CORS_ORIGINS` | The exact web origins the API accepts writes from. |
| `OWNER_EMAIL` | The one Google address that signs in as the owner of the site. It must be exactly the address Google reports. |
| `SIGNUP_MODE` | `owner` (the default: only the owner may sign up) or `open` (anyone). |
| `MAKING` | `owner` (the default: only the owner of the site adds books and draws) or `open` (every signed-in person adds books and draws; members' runs are drawn one at a time, after the owner's, and each member has 10 free pages, which the key of the site pays). The API and the job runner both read it, and both need the same value. |
| `COOKIE_SECURE` | The session cookie is `Secure` unless this is `false`. Only a local stack on plain http turns it off. |
| `API_DOCS` | `true` serves `/docs`. Off by default. |

`./start.sh` takes the Google values and `OWNER_EMAIL` from the environment (or the macOS Keychain items it
names in its header), starts with `SIGNUP_MODE=open`, `MAKING=open`, `COOKIE_SECURE=false` and `API_DOCS=true` (`MAKING=owner ./start.sh`
gives you the closed site), and says in one line whether sign-in is set up. It never prints a value. Without Google values the stack still starts, with sign-in off.

## Move a library from v0.3 to v0.4

Three short steps, in this order. Make a copy of the database first.

### 1. Give the books an owner

A library from before step 2 has books with no owner. Deploy the new code, then give those books to the owner
and drop the old one-book-per-PDF index:

```sh
cd backend
.venv/bin/python -m app.migrate step2            # a dry run: it prints the counts and writes nothing
.venv/bin/python -m app.migrate step2 --apply    # writes; running it again changes nothing
```

Run it with the same settings file the service uses (`MONGODB_URL`, `DB_NAME` and `OWNER_EMAIL` decide
everything). The steps for a live site, each with a check and an undo, are in
[`docs/v0.4/STEP2-GO-LIVE.md`](v0.4/STEP2-GO-LIVE.md).

### 2. Give the finished manga their place in the feed

Step 3 shows people only the manga that stand in the feed. Give the finished ones their place before the new code runs, in the
same way:

```sh
.venv/bin/python -m app.migrate step3            # a dry run: it prints five counts, and the first two must be 0
.venv/bin/python -m app.migrate step3 --apply    # writes; running it again changes nothing
```

With one of the first two counts above 0 the new code does not start. What to do then, and the steps for a live site, are in
[`docs/v0.4/STEP3-GO-LIVE.md`](v0.4/STEP3-GO-LIVE.md). A local library needs no more than the two commands: the job runner looks for
missing places at each start, too.

### 3. Look at the names

Books that an earlier release read may show a title or an author that only the PDF's hidden data has (the user of a computer, the name of
a file), or a section that has the name of a file. This finds them, and puts them right:

```sh
.venv/bin/python -m app.migrate names                        # a dry run: it reads each PDF again and prints counts, and the ids of the books
.venv/bin/python -m app.migrate names --apply --skip <id>    # writes, but not to this book; running it again changes nothing
```

It can take a good name away, when the cover is a picture. So keep the old names first, read them, and skip the books whose names are right:
step 9, item 4 of [`STEP3-GO-LIVE.md`](v0.4/STEP3-GO-LIVE.md) has the commands for that, and for the way back.

## Share links on a live site

The web server of the app writes the title and the picture of a shared page into its head, for the chat apps. It reads two settings of its own for
that: `API_INTERNAL_URL` (where it reaches the API) and `WEB_ORIGIN` (the address of the site). Without them the links work, but a chat may
show no title and no picture. A secret link must also stay out of the logs of the proxy and of MongoDB: the steps are in
[`docs/v0.4/STEP4-GO-LIVE.md`](v0.4/STEP4-GO-LIVE.md). There is nothing to migrate.

## Try it without a MiniMax key

The replay worker answers like the real worker, but it plays back a saved run. The whole journey
(upload, parse, Generate, the run card, the reader) runs through the real backend and the real
screens. No model is called and nothing is spent. `start.sh` does not look for a key.

```sh
OWNER_EMAIL=owner@example.test \
  PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales ./start.sh
./check.sh      # says that the worker is the REPLAY worker
```

Then [sign in](#sign-in-on-your-own-computer), choose **Add a book** and upload the PDF that matches the package:
`scripts/acceptance/books/happy-prince-two-tales.pdf`. Press **Generate manga**. The run ends in
about one minute (65 seconds in the last check) with 22 pages. Use another PDF and the run fails with `REPLAY_BOOK_MISMATCH`.
The package `scripts/fixtures/replays/andersen-18` replays the Andersen run, but its PDF is not in
the repository. The built-in sample needs no replay: it is stored data.

A replay shows today's checks and today's renderer on a saved run. It says nothing about model
quality, speed or cost. Every receipt says provider `replay`. Options (delays, failing pages, a
MiniMax stop) are in [`docs/v0.2/F1-replay-worker.md`](v0.2/F1-replay-worker.md). Stop the stack
with `./stop.sh`.

In replay mode the first-run status line and Settings say "Replay worker: no MiniMax key is used; pages come from a saved run." instead of "MiniMax key set".
