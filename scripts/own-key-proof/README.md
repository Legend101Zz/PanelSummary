# The proof that a person's own key stays out

A person can draw a manga with their own MiniMax key. The key stays in their browser: the open tab asks MiniMax and
hands the answers to our server. The key must never reach our servers, logs, database or traces. This folder tests that.
It starts the real API, job runner and worker with a fake provider and draws one manga. It records what the API
receives, what the runner and the worker say to each other, and what the three write, and searches all of that for the
key. What it cannot find is in a list below.

There are two modes. In `own-key` the manga is drawn on a person's own key. In `direct` it is drawn on the site's key,
and no person's key is used at all: that run shows what the other one is compared with.

## Run it

You need `mongod` on your PATH, the backend's Python environment in `backend/.venv`, `pnpm install`, and Node 22.18 or
newer. No key, no `.env` file and no running stack.

```sh
node --test scripts/own-key-proof/scan.test.mjs                      # the search itself
node scripts/own-key-proof/run.mjs --mode both                       # a manga in each mode, and the two compared
node scripts/own-key-proof/run.mjs --mode own-key --story all        # four mangas on which something goes wrong
node scripts/own-key-proof/run.mjs --mode own-key --plant all        # six faults, each must be found
node scripts/own-key-proof/run.mjs --plant all                       # four faults in mode direct, each must be found
node scripts/own-key-proof/run.mjs --mode own-key --plant ticket     # one fault: FAIL, exit 1, and the report names the place
```

The last line is `PASS` (exit 0) or `FAIL` (exit 1). On a Mac with much other work, one run took from half a minute to
four minutes, `--mode both` and `--story all` three to nine minutes each, and `--plant all` one to four.

| Option | What it does |
|---|---|
| `--mode direct`, `own-key` or `both` | Whose key the manga is drawn on. Without it: `direct` |
| `--story NAME` | What goes wrong on the way, see below. `--provider-echoes` is the same as `--story echoes` |
| `--plant NAME` | A fault that the proof must find, see below |
| `--mongo-url mongodb://127.0.0.1:27017` | Uses a MongoDB that runs already (CI does this), with a database of its own that it drops at the end |
| `--python FILE` | Another Python than `backend/.venv/bin/python` |
| `--keep` | Keeps the folder of the run, to look at it. Remove it yourself |

`all` and `both` start two runs at a time.

`stack.mjs` starts and ends the servers. `scripts/look/own-key-check.mjs` uses it too: there a manga is drawn in a real browser,
with the site's own pages, and the same places are searched.

## What a run does

1. It makes a folder in the temporary folder, two false keys (the site's and the user's) and one harmless random word.
2. It starts MongoDB, the worker, the API and the job runner on free ports. They get a clean environment: nothing
   comes from your shell except the folder of `node`, the temporary folder and `LD_LIBRARY_PATH`. They start in an
   empty folder, so they find no `.env` file.
3. It signs a test person in, uploads the book of `happy-prince-two-tales`, and asks for the manga. The fake provider
   answers with the saved answers of that book, in MiniMax's stream form. In mode `own-key` the person has the site
   open in a tab.
4. It stops the servers, writes each collection as JSON, and searches every place below.
5. It stops what it started, by process number, and removes its folder. This also happens after Ctrl-C, an error, a
   time limit of 900 seconds, or `kill -9`. Only after `kill -9` with `--mongo-url`, the run's database stays
   (its name starts with `ps_own_key_proof_`).

## The tab

`tab.mjs` is the person's browser: a process of its own that runs the site's own file `frontend/lib/ownKey/relayTab.ts`.
The person's key is told to it on its input, and is in no argument and no environment. It is not our side, so what it
prints goes into no file, and it has no folder to write in. Two things are not as in a browser. The tab adds the cookie
and the origin to the socket itself, which a browser does. And its `fetch` is wrapped, because the one of Node can forget
that a call was stopped, and a browser's does not.

The tab has a guard as well (see below). It has no file for notes, so it prints what it refuses, and each line that the tab prints
as an error makes the run fail.

It is not the whole site: the field for the key and the browser's own storage have tests in `frontend/`.

## The stories

| `--story` | What goes wrong | How it must end |
|---|---|---|
| `echoes` | The provider sends the key back in 19 ways: in headers, errors, the model's words, whole and in pieces, in base64 and hex, in ids and names, and in a tool's arguments, also escaped twice and with frames between the pieces that our worker drops | One stop, "MiniMax did not answer." After "Keep drawing" the pages go on |
| `refusals` | The provider refuses calls with 401, 402 and 429, and says the key each time | Four stops, each with its own words |
| `away` | The tab is closed in the middle of a page | "Paused while you were away." After "Keep drawing" the manga is complete |
| `stop` | The person presses Stop in the middle of a page, and the runner is held, as if it were dead | The server alone refuses the next call with 404, the call at the provider ends, and later the manga is cancelled |

The key must be nowhere on our side in each. Also: no page that is ready is asked for again, the person never reads that
something went wrong on our side, and no call comes to the provider after Stop. `echoes` and `refusals` end early, with Stop.

## The same manga in both modes

`--mode both` compares what the two runs left. All must be the same: the questions to the provider, letter by letter,
the pages, the tokens and every other field of the manga in the database. Only the ids, the times and the fields that say
whose key it was may differ, and the costs: the site counts its own at MiniMax-M3's prices, and a person's at the price of the
model (`backend/app/pairs.py`). So each cost must be that of its tokens at its own price, to 0.00001 dollars. On the site's
key a goal may also have one turn more: the agent library can begin one when the answer is accepted already, and the worker
cuts it off.
Both draw one page at a time. With more, a page may or may not be told of the page before it.

## The places

| Place | What it is |
|---|---|
| API: all it received | Each request and socket message: address, headers, body. Also a body that the API refuses, and a message that it does not read |
| runner: asked the worker | What the API and the runner send to the worker, as it is on the wire. A small recorder stands between them (`wire.mjs`) |
| worker: answered the runner | The other direction |
| API, runner, worker: log | All that the server prints |
| API, runner: sent to the database | Each database command. So a row that is changed or removed later is searched too |
| worker: outcome of every run | What the worker keeps of a run, its trace too |
| receipts, as exported | The answer of `/editions/{id}/receipts` |
| database: each collection | Every row at the end, as JSON |
| its environment | The command and the environment that the server was started with |
| goals: environment and output | The same of the process of each goal on a person's own key, and what it printed. Only in mode `own-key` |
| database: log | MongoDB's log (not with `--mongo-url`) |
| names of files, opened or left | Each path that Python was given to open, move or link, or to make a folder, and each path that `node:fs` was given. Also when the file is gone at the end. And the path of everything in the run's folder |
| every other file they wrote | All other files that are in the run's folder at the end: the stored PDF, temporary files, the guards' notes. Not MongoDB's own files |
| OUTSIDE: all the provider received | Not our side. The key of the run must be here, or the proof did not see a real run |

The person's key ("user's key" in the report) must be in none of them. The site's key must be in two only: the worker's
environment and the provider. In mode `own-key` the provider must have the person's key instead, and never the site's.

In that mode the runner gives the worker a ticket, which opens the way to the person's tab for a while. A ticket is no key,
but it is a secret too. It may only be where the runner gives it to the worker, and where the worker shows it to the API.
The search looks for its signature, in pieces of 16 characters or more.

Each place on our side must also show that the search can see it. A run fails when a place has no file or nothing in
it, when a collection that a manga fills has no row, or when the harmless word is not found. Each place but the
collections must also have a certain text that shows that it is the real thing, such as `%PDF-` in what the API received.

A server that ends before it is asked to makes the run fail too.

## The guards

`local-only.mjs` (Node) and `sitecustomize.py` (Python) load before the programs.

**What they refuse.** Each connection, name lookup and datagram that Python or Node makes to another machine, and
Python's lines for the system's log. On this machine the worker can reach only the fake provider, and the API and the
runner only MongoDB and the recorder in front of the worker. The worker also runs with Node's own permission system: its
JavaScript can write only in the run's folder (and in Linux's own `/proc/self/oom_score_adj`, where a goal's process says
that it is the first to end when the memory is full).

**What they note.** Each thing that they refuse, each call of `node:fs` that Node's permission system refuses (and
the few others that write a file, such as a heap snapshot), and each file that Python makes or writes outside the run's
folder. Also what they cannot see into: another program or process, a thread of Node, and native code that is not
Python's or Node's own. A note makes the run fail, unless it is in the list `KNOWN` in `report.mjs`, with its exact name
and the reason. The report prints the ones that it met.

So another program is noted, but not held back. With such a fault something can leave this machine before the run fails. The
keys in it are false ones.

Each guard tests itself first. If it does not see one of its tests, the program does not start. Each PDF process has a
guard with notes of its own.

In mode `own-key` each goal runs in a Node process of its own, which the worker starts. The worker's guard gives that process
and its thread a guard too. The process can reach only the API, and never the provider: only the person's tab asks that. Its
command, its environment and what it prints are searched as well.

The worker's code has the provider's address in it, and no setting for it. So `local-only.mjs` sends requests for
`https://api.minimax.io` to the fake provider. The product code has no switch for this proof.

The agent library has a file for stored logins, with a fixed name in `/tmp`. `local-only.mjs` puts that file into the
run's folder. So it does not matter whether a worker has made it before, and a login that is stored in it is found.

MongoDB has no guard. The one that a run starts listens only on this machine.

## The plants

| `--plant` | The fault | Found in |
|---|---|---|
| `request` | The browser sends the key to the API in a header | API: all it received |
| `log` | The key is in an address that the worker logs | worker: log |
| `database` | The key is in the error text of a manga | database: editions |
| `trace` | The provider repeats the key and the worker keeps it. In mode `direct` in an error. In mode `own-key` in a page, with a tab that does not see it | worker: outcome of every run, and each place that it goes to |
| `ticket` (`own-key` only) | A ticket is in an address that the worker logs | worker: log |
| `site-key` (`own-key` only) | One goal of the manga is drawn on the site's key | OUTSIDE: all the provider received |

A run with a plant ends at page 6, with Stop.

## What the search finds

- The key as it is, reversed, percent-encoded, JSON-escaped and in UTF-16.
- The key in base64 and base64url, whatever stands before it.
- The key as hex, also with spaces, commas, colons, dashes, `0x`, `\x`, `%` or `\u00` between the bytes.
- The key as byte numbers with commas or spaces between them: a list, a printed `Uint8Array`, a `Buffer` in JSON.
- Each piece of 8 or more characters that follow each other in the key, in each of these forms.

So a key that is cut over two log lines or two stream frames is found when one part has 8 characters or more.

## What it cannot find

- A key in pieces that are all shorter than 8 characters. So also a key written letter by letter (`["a","b"]`), and a
  mask that shows only the last 4.
- A key that is compressed, encrypted or hashed, or that has its letters changed (for example, all capitals).
- A way of writing that is not in the list above, or two of them one over the other (base64 of base64).
- A key that is only in memory.
- The content of a file in the run's folder that is removed or written over before the end. Its name is searched.
  (Database commands are recorded, so a removed row is found.)
- What native code writes or sends by itself. The ones in use are in `KNOWN`, among them the maker of the page pictures,
  the PDF reader and some Python packages. A new one makes the run fail until somebody has looked at it.
- What happens in the thread of tsx, which makes JavaScript of the worker's TypeScript and has no guard.
- What the API answers, except the receipts.
- What a goal's process and the worker tell each other. What the worker keeps of it, the outcome of the run, is searched.
- A goal's process that lives on when the worker has ended: a run ends both together. `apps/agent-worker` has tests for that.
- A request that is so broken that the web server refuses it before the API sees it.
- MongoDB's log, with `--mongo-url`.
- What is not started here: a real browser and its storage, the Next.js server, nginx and its logs, backups, the real
  provider.
- A way through the code that these mangas do not use.
- What a server would do later than the end of the run, for example with a timer that is longer than the run.
