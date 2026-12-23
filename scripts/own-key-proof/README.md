# The proof that a user's own key stays out

A person can later draw with their own MiniMax key. That key must never reach our servers, logs, database or
traces. This folder tests that. It starts the real API, job runner and worker with a fake provider, draws one
manga, records all that our side receives and writes, and searches it for the key.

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

One run takes about 25 seconds. The last line is `PASS` or `FAIL`.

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
| API: all it received | Each request and socket message: address, headers, body. Also a body that the API refuses |
| API, runner, worker: log | All that the server prints |
| API, runner: sent to the database | Each database command. So a row that is changed or removed later is searched too |
| worker: outcome of every run | What the worker keeps of a run, its trace too |
| receipts, as exported | The answer of `/editions/{id}/receipts` |
| database: each collection | Every row at the end, as JSON |
| its environment | The command and the environment that the server was started with |
| database: log | MongoDB's log (not with `--mongo-url`) |
| every other file they wrote | All other files in the run's folder: the stored PDF, temporary files, the guards' notes |
| OUTSIDE: all the provider received | Not our side. The key of the run must be here, or the proof did not see a real run |

The user's key must be in none of them. The site's key must be in two only: the worker's environment and the
provider. In mode `own-key` the provider must have the user's key instead.

Each place must also show that the search can see it. A run fails when a file is missing or empty, when a collection
that a manga fills has no row, when the harmless word is not found, or when a text is missing that only the real work
of the server writes.

## Nothing leaves this machine

`local-only.mjs` (Node) and `sitecustomize.py` (Python) load before the programs. They refuse each connection, name
lookup and datagram that does not go to this machine. On this machine each server can reach only the ports that it
needs. A refused try makes the run fail. Each guard first tests itself; if a test gets through, the server does not
start. The Python guard also notes a file that is written outside the run's folder, and the run fails. The worker
runs with Node's own permission system, which refuses such a file.

The worker's code has the provider's address in it, and no setting for it. So `local-only.mjs` sends requests for
`https://api.minimax.io` to the fake provider. The product code has no switch for this proof.

MongoDB has no guard. It listens only on this machine.

## The four plants

| `--plant` | The fault | Found in |
|---|---|---|
| `request` | The browser sends the key to the API in a header | API: all it received |
| `log` | The key is in an address that the worker logs | worker: log |
| `database` | The key is in the error text of a manga | database: editions |
| `trace` | The provider repeats the key in an error, and the worker keeps the error | worker: outcome of every run, and each place that the error goes to |

## What the search finds

The key as it is, reversed, in base64 and base64url at each offset, in hex, as byte numbers, percent-encoded and
JSON-escaped. Also the last 8 characters, and each piece of 8 or more characters that follow each other in the key, in
each of these forms. So a key that is cut over two log lines or two stream frames is found when one part has 8
characters or more.

## What it cannot find

- A key in pieces that are all shorter than 8 characters.
- A key that is compressed, encrypted or hashed, or that has its letters changed (for example, all capitals).
- An encoding that is not in the list above.
- A key that is only in memory, or in a file in the run's folder that is removed before the end. (Database commands
  are recorded, so a removed row is found.)
- What native code writes to a file or sends without Python or Node seeing it. The guards sit in Python and Node.
- A request that is so broken that the web server refuses it before the API sees it.
- What is not started here: the browser, the Next.js server, nginx and its logs, backups, the real provider.
- A way through the code that this one manga does not use.

## When own-key runs exist

Mode `own-key` must then draw the manga with the user's key, and change what is expected: the user's key at the fake
provider, the site's key only in the worker's environment. The tab's part must run outside the three servers, and must
send its requests to the fake provider. CI must then run this mode too.
