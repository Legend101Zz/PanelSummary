# The proof that a user's own key stays out

A person can later draw with their own MiniMax key. That key must never reach our servers, logs, database or
traces. This folder tests that. It starts the real API, job runner and worker with a fake provider and draws one
manga. It records what the API receives, what the runner and the worker say to each other, and what the three write,
and searches all of that for the key. What it cannot find is in a list below.

Today there are no runs with a user's key. So the proof now shows two things: the servers work as before (mode
`direct`), and the search finds a key that is put where a real fault would put it (`--plant`).

## Run it

You need `mongod` on your PATH, the backend's Python environment in `backend/.venv` and `pnpm install`. No key, no
`.env` file and no running stack.

```sh
node --test scripts/own-key-proof/scan.test.mjs        # the search itself
node scripts/own-key-proof/run.mjs                     # one manga with the site's key: PASS, exit 0
node scripts/own-key-proof/run.mjs --plant all         # four faults, each must be found: PASS, exit 0
node scripts/own-key-proof/run.mjs --plant log         # one fault: FAIL, exit 1, and the report names the place
node scripts/own-key-proof/run.mjs --mode own-key      # FAIL, exit 1: own-key runs do not exist yet
```

One run takes 20 to 35 seconds on a quiet machine and several times that on a busy one. The last line is `PASS` or `FAIL`.

| Option | What it does |
|---|---|
| `--mongo-url mongodb://127.0.0.1:27017` | Uses a MongoDB that runs already (CI does this), with a database of its own that it drops at the end |
| `--python FILE` | Another Python than `backend/.venv/bin/python` |
| `--keep` | Keeps the folder of the run, to look at it. Remove it yourself |

## What a run does

1. It makes a folder in the temporary folder, two false keys (the site's and the user's) and one harmless random word.
2. It starts MongoDB, the worker, the API and the job runner on free ports. They get a clean environment: nothing
   comes from your shell except the folder of `node`, the temporary folder and `LD_LIBRARY_PATH`. They start in an
   empty folder, so they find no `.env` file.
3. It signs a test person in, uploads the book of `happy-prince-two-tales`, and asks for the manga. The fake provider
   answers with the saved answers of that book, in MiniMax's stream form.
4. It stops the servers, writes each collection as JSON, and searches every place below.
5. It stops what it started, by process number, and removes its folder. This also happens after Ctrl-C, an error, a
   time limit of 240 seconds, or `kill -9`. Only after `kill -9` with `--mongo-url`, the run's database stays
   (its name starts with `ps_own_key_proof_`).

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
| database: log | MongoDB's log (not with `--mongo-url`) |
| names of files, opened or left | Each path that Python was given to open, move or link, or to make a folder, and each path that `node:fs` was given. Also when the file is gone at the end. And the path of everything in the run's folder |
| every other file they wrote | All other files that are in the run's folder at the end: the stored PDF, temporary files, the guards' notes. Not MongoDB's own files |
| OUTSIDE: all the provider received | Not our side. The key of the run must be here, or the proof did not see a real run |

The user's key must be in none of them. The site's key must be in two only: the worker's environment and the
provider. In mode `own-key` the provider must have the user's key instead.

Each place on our side must also show that the search can see it. A run fails when a place has no file or nothing in
it, when a collection that a manga fills has no row, or when the harmless word is not found. Each place but the
collections must also have a certain text that shows that it is the real thing, such as `%PDF-` in what the API received.

A server that ends before it is asked to makes the run fail too.

## The guards

`local-only.mjs` (Node) and `sitecustomize.py` (Python) load before the programs.

**What they refuse.** Each connection, name lookup and datagram that Python or Node makes to another machine, and
Python's lines for the system's log. On this machine the worker can reach only the fake provider, and the API and the
runner only MongoDB and the recorder in front of the worker. The worker also runs with Node's own permission system:
its JavaScript can write only in the run's folder.

**What they note.** Each thing that they refuse, each call of `node:fs` that Node's permission system refuses (and
the few others that write a file, such as a heap snapshot), and each file that Python makes or writes outside the run's
folder. Also what they cannot see into: another program or process, a thread of Node, and native code that is not
Python's or Node's own. A note makes the run fail, unless it is in the list `KNOWN` in `report.mjs`, with its exact name
and the reason. The report prints the ones that it met.

So a thread or another program is noted, but not held back. With such a fault something can leave this machine before
the run fails. The keys in it are false ones.

Each guard tests itself first. If it does not see one of its tests, the program does not start. Each PDF process has a
guard with notes of its own.

The worker's code has the provider's address in it, and no setting for it. So `local-only.mjs` sends requests for
`https://api.minimax.io` to the fake provider. The product code has no switch for this proof.

The agent library has a file for stored logins, with a fixed name in `/tmp`. `local-only.mjs` puts that file into the
run's folder. So it does not matter whether a worker has made it before, and a login that is stored in it is found.

MongoDB has no guard. The one that a run starts listens only on this machine.

## The four plants

| `--plant` | The fault | Found in |
|---|---|---|
| `request` | The browser sends the key to the API in a header | API: all it received |
| `log` | The key is in an address that the worker logs | worker: log |
| `database` | The key is in the error text of a manga | database: editions |
| `trace` | The provider repeats the key in an error, and the worker keeps the error | worker: outcome of every run, and each place that the error goes to |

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
- A request that is so broken that the web server refuses it before the API sees it.
- MongoDB's log, with `--mongo-url`.
- What is not started here: the browser, the Next.js server, nginx and its logs, backups, the real provider.
- A way through the code that this one manga does not use. Most errors are such a way.
- What a server would do later than the end of the run, for example with a timer that is longer than the run.

## When own-key runs exist

Mode `own-key` must then draw the manga with the user's key, and change what is expected: the user's key at the fake
provider, the site's key only in the worker's environment. The tab's part must run outside the three servers, and must
send its requests to the fake provider. CI must then run this mode too.
