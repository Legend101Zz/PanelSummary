# v0.4 Step 3d: Your Own Key Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person draws a manga with their own MiniMax key, and that key never reaches our server, our logs, our database, our backups or our worker's traces.

**Architecture:** The worker builds each model request as today, but for an own-key run it sends it to a relay route of our API with a short-lived ticket in the place of the key. The API passes the request body over a WebSocket to the person's open tab. The tab takes the address and the header from its own fixed table, adds the key, calls MiniMax itself and streams the answer back the same way. Goals, tools, checks and traces do not change.

**Tech Stack:** as step 3a, plus the WebSocket support that `uvicorn[standard]` already installs, IndexedDB, and Node 22's own `fetch` and `WebSocket` in the proof. No new package.

**Spec:** `docs/superpowers/specs/2026-12-18-v04-manga-site-design.md` (section 5, 6.6, 7, 10). Frames: `B4Key*`, `B4BookKey`, `B4BookKeyDrawing`, `B4BookPaused`; exact values in the design note `step3-feed-and-key.md`, sections 10 to 14.

## Global Constraints

Those of `2026-12-22-v04-step3a-ready-for-makers.md`, and:

- The key exists in three places only: the field while it is typed, this browser's IndexedDB, and the `Authorization` header of a request from this browser to MiniMax. Never in a cookie, an address, `localStorage`, a log line, `console`, an error text or anything sent to our own address.
- The server never tells the tab an address, a method or a header. The tab sends back stream frames, or a status and an error type from a fixed list. Never a header, never the provider's own error text.
- An own-key run can never use our key. When anything is missing it fails.
- An own-key run uses no free page and none of the day's budget.
- The picker lists fixed, tested pairs. At launch there is one: MiniMax with `MiniMax-M3.1-Flash-Preview`, the model every live manga is drawn with.
- No real key in any test, script or file. Fake keys have no `sk-` start, so that no scrubber can hide a leak.
- Every task here is reviewed on `opus`. Tasks 1 to 4 get a second, separate review that only looks for ways the key or our own key could travel.

## Decisions this plan carries

- Raw relaying, not the Pi library in the tab: 1.4 KB of our own code reads the key instead of 30 KB of other people's, and MiniMax's browser rules refuse the library's extra headers.
- MiniMax allows only `Authorization` and `Content-Type` from a web page. The tab therefore leaves out the two Anthropic headers our server sends today. Whether the answers stay the same needs one paid call; own key stays closed (`OWN_KEY=off`) until the owner has said yes to it and it has passed.
- All pages are rendered per request with a nonce. One method for every page is safer than hashes for some and nonces for others, where a mistake is a blank page. The nav links are prefetched in full so that moving between screens stays fast; the change is measured.
- A tab lost in the middle of a call is a short break (status 503, tried again). No tab for 8 seconds is a pause (status 599, stops at once). So a reload does not pause a run.
- The key is tied to the account that saved it, and goes when that person signs out or deletes the account on this browser.
- What this cannot promise, said in the README: whoever serves a web page can change its code. "Our software does not send us your key", and anyone can check it.

## Review Focus

1. The connection between the run and the ticket is lost inside the worker: the call fails, and our own key is not used. Owned by Task 4.
2. The person closes the laptop in the middle of page 7, and opens it an hour later on another network: the run is paused, the drawn pages are there, "Keep drawing" goes on from page 7. Owned by Tasks 3 and 7.
3. Two tabs open, one of them in the background, or the same person on the phone and the laptop with a key on one only: the call goes to a tab that has the key and answers. Owned by Task 3.
4. The key is wrong, has no credit, or reaches its limit in the middle of a run: the page says which, in plain words, and does not blame PanelSummary. Owned by Tasks 2 and 7.
5. A free run that the provider refused goes on with the person's own key: the older receipts still hide what the provider said about the site's account. Owned by Task 4.
6. Another website, or another signed-in person, tries to open the relay socket or to read what goes through it: refused. Owned by Task 3.

---

### Task 1: The proof, before any relay code

**Files:**
- Create: `scripts/own-key-proof/run.mjs`, `fake-provider.mjs`, `scan.mjs`, `scan.test.mjs`, `recording_app.py`, `README.md`
- Modify: `.github/workflows/ci.yml` (a job `own-key proof` with MongoDB, Python and Node)

**Interfaces:**
- Produces: `node scripts/own-key-proof/run.mjs [--mode direct|own-key]`: starts the real API, runner and worker on free ports with a throwaway database, a fake provider and a folder for all output; draws one manga of the saved book `happy-prince-two-tales`; stops everything it started; searches; exit 0 only when every line of the report is as expected.
- Produces: `recording_app.py`: wraps `app.main:app` and writes every byte the API receives (address, headers, body, socket messages) to a file. It lives here, not in the product.
- Produces: `scan.mjs`: `forms(key: string): Buffer[]` (the key as it is, reversed, base64 at the three offsets, base64url, hex, percent-encoded, JSON-escaped, and its last 8 characters) and `search(paths: string[], key: string): { file: string; form: string; at: number }[]`.
- The search covers: the API recording, the API, runner and worker logs, every collection of the database written out as JSON, the worker's outcome of every run, the process environments given to the three servers, and the exported receipts.

- [ ] **Step 1: Write failing tests** for `scan.mjs`: each form planted in a 5 MB file is found, also when it crosses two read blocks; an empty file list is an error, not a pass.
- [ ] **Step 2: Write the harness** with `--mode direct`: our own (fake) server key, no tab. Expected: the manga is complete, and the search finds the server key at the fake provider.
- [ ] **Step 3: Planted leaks.** `--plant request|log|database|trace` puts the fake user key in one place each. Expected for each: exit 1, and the report names the place. A proof that cannot fail proves nothing.
- [ ] **Step 4: `--mode own-key`** ends with exit 1 and the line `own-key runs do not exist yet`. The CI job runs `direct` and the four plants now, and `own-key` from Task 4 on.
- [ ] **Step 5: Run it** locally and in CI. Expected: green, in under 3 minutes.
- [ ] **Step 6: Commit** `test: the proof that a user's key stays out, before the code it checks`.

### Task 2: The tab's side: the relay module and the key store

**Files:**
- Create: `frontend/lib/ownKey/pairs.ts`, `relayTab.ts`, `keyStore.ts`, `testKey.ts`, and a test for each

**Interfaces:**
- Produces (`pairs.ts`): `PAIRS: Record<PairId, Pair>` with `PairId = "minimax-flash"`; `Pair { provider: "MiniMax"; label: "MiniMax M3.1 Flash"; model: "MiniMax-M3.1-Flash-Preview"; url: "https://api.minimax.io/anthropic/v1/messages"; auth(key: string): Record<string, string> }`. Frozen.
- Produces (`relayTab.ts`), runnable in Node as it is, with everything from outside passed in:

```ts
export function connectRelay(opts: {
  url: string;
  getKey: (pair: PairId) => Promise<string | null>;
  onState: (s: RelayState) => void;           // "connecting" | "open" | "closed" | "refused"
  onCall?: (n: { calls: number }) => void;
  pairs?: Record<string, Pair>; fetchImpl?: typeof fetch; WebSocketImpl?: typeof WebSocket;
}): { close(): void };
```

- Messages, tab to API: `hello {pairs}`, `ack {id}`, `data {id, b}`, `end {id}`, `fail {id, status, type}`. API to tab: `call {id, pair, body}`, `abort {id}`, `run {edition_id, book_id} | null`. Anything else is ignored.
- Error types the tab may send: `authentication_error, permission_error, rate_limit_error, billing_error, overloaded_error, api_error, invalid_request_error, not_found_error, not_a_stream, stream_ended_early, provider_unreachable, key_missing, tab_limit`, or `http_<status>`.
- Produces (`keyStore.ts`): IndexedDB `ps-own-key`: `saveKey(userId, pair, key)`, `readKey(userId, pair): Promise<string | null>`, `removeKeys()`, `keyState(userId, pair): Promise<{ saved: boolean; tested_at: string | null }>`, `markTested(userId, pair, at)`. A browser without IndexedDB gives a `KeyStoreError`.
- Produces (`testKey.ts`): `testKey(pair, key): Promise<"works" | "wrong" | "no-credit" | "limit" | "unreachable">`: one request with `max_tokens: 16`.

- [ ] **Step 1: Write failing tests** (vitest, with a fake `fetch` and a fake socket):
  - the only request that carries the key goes to the pair's own address, with `redirect: "error"`, `credentials: "omit"`, `referrerPolicy: "no-referrer"`, `cache: "no-store"`; an address, method, header or pair sent by the server changes nothing; a model outside the pair, `stream: false` or a body that is not JSON is refused before any request; `__proto__` and `constructor` as a pair are refused.
  - none of these brings the key back to the socket: a header that repeats it, an error body with it whole or masked, an `event: error` in a 200 stream, a 200 with JSON, a frame that holds it, a frame that holds it cut over two chunks.
  - an error text with "insufficient", "balance" or "credit" gives `billing_error`; a stream without `message_stop` gives 502 `stream_ended_early`; `abort` stops the request; more than 6 requests at once or 1,500 in 24 hours give 429 `tab_limit`.
  - a source test: no file under `lib/ownKey` has `console`, `localStorage`, `document.cookie` or `location`; and no other file in `frontend` reads `ps-own-key`.
  - the key of one user id is never given for another.
- [ ] **Step 2: Run them.** `npx vitest run lib/ownKey`. Expected: FAIL.
- [ ] **Step 3: Implement.** Start from the prototype's rules: whole SSE frames only, `Object.hasOwn`, acknowledge each call. The socket opens again after 1, 2, 4, then 8 seconds; codes 4401 and 4403 mean "refused" and end it.
- [ ] **Step 4: Run them.** Expected: PASS. The module is under 6 KB minified.
- [ ] **Step 5: Commit** `feat: the browser's side of the relay, and a key store that stays in the browser`.

### Task 3: The API's side of the relay

**Files:**
- Create: `backend/app/relay.py`, `backend/app/api/relay.py`, `backend/tests/test_relay.py`
- Modify: `backend/app/settings.py`, `backend/app/main.py`, `backend/app/access.py`, `backend/tests/test_access_coverage.py`, `backend/tests/test_origin.py`

**Interfaces:**
- Produces (settings): `own_key: Literal["off", "owner", "open"] = "off"` (env `OWN_KEY`); `relay_tab_wait_seconds = 8.0`, `relay_ack_seconds = 5.0`, `relay_silence_seconds = 300.0`.
- Produces (`app/relay.py`):
  - `make_ticket(user_id: str, edition_id: str, pair: str, now: datetime) -> str` and `read_ticket(text: str, now: datetime) -> Optional[Ticket]`: HMAC-SHA256 with `AGENT_WORKER_TOKEN` over `relay-v1|user|edition|pair|expiry`; valid for 40 minutes.
  - `class Tabs`: `add`, `remove`, `pick(user_id: str, pair: str) -> Optional[Tab]`: the newest tab that said `hello` with this pair and did not miss its last acknowledgement; `async call(ticket, body) -> AsyncIterator[bytes]`.
- Produces: `POST /internal/relay/v1/messages` (the ticket in `x-api-key`; 404 without a good one) and `WS /relay`.
- Statuses inside the stream: `relay_tab_lost` 503 (the tab went away in a call), `relay_tab_gone` 599 (no tab for 8 seconds, or no acknowledgement from any), `relay_silent` 503 (no data for 300 seconds).

- [ ] **Step 1: Write failing tests** against a real uvicorn on a free port:
  - the socket is refused with no `Origin`, a foreign `Origin`, no session, an ended session, and `OWN_KEY=off`; it is closed within 15 seconds after the session ends or the run is over.
  - a ticket that is changed, old, of another edition, or made for another purpose with the same secret is refused with 404; the bearer token of the worker itself is refused too.
  - a call of one person never reaches another person's tab, with 20 people at once.
  - two tabs: the newest gets the call; when it does not acknowledge, the other gets it; a tab without the pair gets none.
  - the three statuses above, each with its time; a tab that comes back within 8 seconds gets the waiting call.
  - the worker goes away: the tab gets `abort`.
  - a body of 2 MB goes through; one of more than 8 MB is refused with 413; a tab message of more than 1 MB closes the socket.
  - no log line holds a ticket, a body or a frame.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The list of tabs is in memory: the API must stay one process, and it says so in the log at the start when `OWN_KEY` is not `off`. The socket checks `Origin` itself with the same list as `app/origin.py`, because that middleware sees HTTP only.
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: the relay between the worker and a person's open tab`.

### Task 4: The own-key run, and the proof goes green

**Files:**
- Modify: `packages/agent-runtime/src/goal-runtime.ts` (+ tests), `apps/agent-worker/src/run-goal.ts`, `server.ts`, `index.ts` (+ tests), `backend/app/worker_client.py`, `backend/app/jobs/generate.py`, `backend/app/starts.py`, `backend/app/access.py`, `backend/app/documents.py`, `backend/app/api/editions.py`, `backend/app/api/auth.py`, `backend/app/preflight.py`, `start.sh`, `.github/workflows/ci.yml`
- Create: `backend/app/pairs.py`, `backend/app/jobs/own_key_run.py`, `backend/tests/test_own_key_run.py`

**Interfaces:**
- Consumes: Tasks 1 to 3; lanes and `start_new`/`start_again` (step 3b).
- Produces (worker): the run request gains `relay?: { pair: string; ticket: string }`; the worker's environment gains `RELAY_URL`. `resolveModel(modelId, route: "ours" | "relay")` keeps a separate runtime for each route. The relay runtime's `streamSimple` always sets the base address to `RELAY_URL` and the key to the ticket of its session, and throws `RELAY_TICKET_MISSING` when there is none. The ticket is in no trace, outcome or log.
- Produces (`app/pairs.py`): `PAIRS: dict[str, Pair]` with `Pair {id, provider, label, model, price_per_million: {input, output, cache_read, cache_write}, price_source, stage_caps_usd: {understanding, plan, page}}`. For `minimax-flash` the model, the prices and the caps are today's.
- Produces (API): `GenerateBody` and `POST /editions/{id}/resume` accept `lane: "own_key"` and `pair`; `Edition.pair: Optional[str]`, `Edition.own_key_calls: int = 0`, `Edition.own_key_cost_usd: float = 0.0`; `/auth/me` gains `own_key: bool` and `own_key_run: {"edition_id", "book_id"} | null`; preflight gains `own_key: {pair, label, low_usd, high_usd, data_mb} | null`.
- Each receipt says the lane it was made in. What a member reads of a receipt, a stop or an error follows that lane and not the edition's present one: a free run that goes on with an own key must not show what the provider said about the site's account (reproduced in the review of step 3b).
- Stop codes: `OWN_KEY_AWAY` (from `relay_tab_gone`, at once), `OWN_KEY_WRONG`, `OWN_KEY_NO_CREDIT` (`billing_error`), `OWN_KEY_LIMIT`, `OWN_KEY_UNAVAILABLE`.

- [ ] **Step 1: Write failing tests.**
  - Worker: a relay run with no ticket, an unknown pair or no `RELAY_URL` fails and sends nothing anywhere, with `MINIMAX_API_KEY` set; a relay run and one on our key at the same time each send their own credential and never the other's (20 of each, mixed); a relay run works with no `MINIMAX_API_KEY` at all; `RELAY_URL` cannot be set by a request.
  - Backend: an own-key run counts no free page and no day budget; a tab that is gone stops the run after one try with `OWN_KEY_AWAY`, the drawn pages stay, no page attempt is used up; each stop code from its cause; a stopped free run goes on with the person's own key and finishes the pages left; after that, no receipt, stop or error of its free part shows its person a word of the provider; one own-key run for each person; a pair that is not in the table is 422; `OWN_KEY=off` answers 403 `"Drawing with your own key is not open yet."`; a run on our key never gets a ticket.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Turn the proof on.** `--mode own-key`: the tab module of Task 2 in Node with a fake user key, the whole manga drawn through the relay. Expected: complete; the fake user key at the fake provider in every call; **0** places on our side; our own fake server key in no call. Again with `--provider-echoes` (the provider sends the key back in headers, error bodies and frames): **0** places.
- [ ] **Step 5: Compare with a direct run**: the same pages, tokens and costs; only ids and times differ.
- [ ] **Step 6: Run** every suite and the CI job. Expected: PASS.
- [ ] **Step 7: Commit** `feat: draw with your own key, through your own browser`.

### Task 5: The Content Security Policy

**Files:**
- Modify: `frontend/middleware.ts` (+ test), `frontend/app/layout.tsx`, `frontend/components/shell/SideRail.tsx`, `TabBar.tsx`, `scripts/look/errors-check.mjs`
- Create: `frontend/lib/csp.ts` (+ test), `scripts/look/csp-check.mjs`

**Interfaces:**
- Produces: `policy(opts: { nonce: string; api: string; dev: boolean }): string`. In production:

```
default-src 'none'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:;
font-src 'self'; connect-src 'self' <the API's origin> <the API's socket origin> https://api.minimax.io; base-uri 'none';
object-src 'none'; frame-ancestors 'none'; form-action 'self'
```

- Middleware covers every page and no static file; it puts the policy on the request and on the answer. The hosts in `connect-src` come from `PAIRS`, so a new pair cannot be forgotten.

- [ ] **Step 1: Write failing tests**: the exact policy; a new nonce for each request; the pair hosts are in it; `middleware` on `/`, `/feed`, `/books/x`, a page that does not exist; none on `/_next/static/…` and `/fonts/…`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Every page is rendered per request; the head script gets the nonce. Measure on a production build with 200 ms of added delay, before and after: first page, and a move from the shelf to Settings and to the feed. A move may not become more than 100 ms slower; full prefetch on the nav links is the means.
- [ ] **Step 4: `csp-check.mjs`** on a production build: every route opens, React starts, 0 violations in the console, in light and dark, also the 404, the error page, the PDF viewer and the reader with page art; a script tag, an `onerror` and a request to another host put in by the test are all blocked.
- [ ] **Step 5: Run** the full look set once: this change touches every page. Expected: all pass.
- [ ] **Step 6: Commit** `feat: a strict Content Security Policy on every page`.

### Task 6: Settings, "Model and key"

**Files:**
- Create: `frontend/components/settings/OwnKeyForm.tsx` (+ CSS, test), `frontend/components/ui/ChoiceCard.tsx` (+ CSS, test)
- Modify: `frontend/components/settings/ModelPanel.tsx`, `AccountPanel.tsx`, `frontend/components/account/DeleteAccountDialog.tsx`, `frontend/lib/words.ts`, `frontend/lib/features.ts` (`ownKey: true`), `frontend/lib/prefs.ts`, `storageKeys.test.ts`, `scripts/look/settings-check.mjs`

**Interfaces:**
- Consumes: Task 2; `me.own_key`.
- Produces: `drawWith(): "ours" | "own"` and `setDrawWith` in `lib/prefs.ts` (`ps-draw-with`, the choice only).
- Words (exact):

| where | words |
|---|---|
| Cards | **Free pages** · {left} of {limit} left. Drawn with our key. Nothing to set up. / **My own key** · Your provider bills you. The key stays in this browser. |
| Model | MiniMax M3.1 Flash |
| Field | MiniMax key · Paste your key · Show / Hide · Test key |
| Empty | Paste the key from your MiniMax account, then test it. |
| Not tested | Test the key before you draw with it. |
| Testing | **Testing the key…** Asking MiniMax for one short answer. |
| Works | **Key works: MiniMax answered.** |
| Wrong | **MiniMax said this key is wrong.** Check you copied all of it, then test again. |
| No credit | **The key is right, but your MiniMax account has no credit left.** Add credit at MiniMax, then test again. |
| Limit | **MiniMax says this key reached its limit.** Try again later. |
| No answer | **MiniMax did not answer.** Check your connection, then test again. |
| No storage | **This browser can't keep a key.** Private windows often can't. Use a normal window. |
| Where it lives | **Where your key lives** · Your key stays in this browser. It is never sent to PanelSummary's server. When your manga draws, this page talks to MiniMax directly. You can check this in the browser's network tab. · **Saved in this browser only.** On a new phone or computer, add it again. Signing out removes it. |
| Remove | Remove key from this browser |

- [ ] **Step 1: Write failing tests**: each row in its state; the field is `type="password"`, `autocomplete="off"`, has no `name`, and is not inside a `form` that posts; the chapter is not there when `me.own_key` is false, except the free pages part; signing out and deleting the account call `removeKeys()` first and go on when it fails.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The key is saved when the test says it works. The full key is not put back in the field after a reload: the panel says "A key is saved in this browser." with "Use another key".
- [ ] **Step 4: Browser check** with `api.minimax.io` answered by the test: every state at 390 px and 1440 px, light and dark; after each, every request to our own address is searched for the fake key with the forms of Task 1: 0 places.
- [ ] **Step 5: Run** the frontend suite and `--only settings,account`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: Settings, Model and key`.

### Task 7: The book page and the open tab

**Files:**
- Create: `frontend/components/relay/RelayProvider.tsx` (+ test), `frontend/components/book/OwnKeyRun.tsx` (+ CSS, test)
- Modify: `frontend/app/layout.tsx`, `frontend/lib/api.ts`, `frontend/lib/words.ts`, `frontend/components/book/EstimateCard.tsx`, `FreePages.tsx`, `RunPanel.tsx`, `pageState.ts`, `bookLogic.ts`, `frontend/app/(app)/books/[id]/page.tsx`, `frontend/components/shelf/pickup.ts`, `frontend/components/reader/Reader.tsx`

**Also:** the site owner's book page gets the line "Draw with PanelSummary's key" here, where there is a choice between keys for the first time (ruling 10 of step 3b).

**Interfaces:**
- Consumes: Tasks 2 to 6.
- Produces: `RelayProvider` in the root layout: opens the socket when `me.own_key_run` is there and this browser has the key, stays open while the person moves between screens, and closes when the run ends. `useRelay(): { state: "off" | "connecting" | "open" | "lost"; calls: number; start(run): void }`.
- Words (exact):

| state | words |
|---|---|
| Estimate | **Draws with your own key (MiniMax M3.1 Flash).** Your provider bills you about {low} to {high}. · Estimates, not a bill. · Drawing uses about {n} MB of your internet connection. |
| Who pays | Draw with **My own key, MiniMax M3.1 Flash** · Change in Settings |
| Drawing here | **Keep this tab open.** Your key draws from this browser. · Calls to MiniMax: **{n}** · your cost so far about **{cost}** |
| Drawing from another browser | **This manga draws with the key in another browser.** Keep that tab open. |
| No key here | **There is no key in this browser.** · Add my key |
| Away | **Paused while you were away.** {n} of {m} pages are drawn. · Keep drawing · Your key draws from this browser, so drawing pauses when the tab closes. Keep it open this time. |
| Wrong key | **MiniMax said your key is wrong.** The pages drawn so far stay. · Check my key |
| No credit | **Your MiniMax account has no credit left.** Add credit at MiniMax, then keep drawing. · Keep drawing |
| Limit | **Your MiniMax key reached its limit.** The pages drawn so far stay. Try again later. · Keep drawing |
| MiniMax did not answer | **MiniMax did not answer.** The pages drawn so far stay. · Keep drawing |

- [ ] **Step 1: Write failing tests**: each row in its state, with one orange control; "Add my key" goes to `/settings#model`; a stopped free run offers "Keep drawing with my key" when a tested key is here; the provider opens no socket for a guest, for a person with no own-key run, or without a key; "Generate manga" with an own key waits until the socket is open before it sends the start.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The paid press keeps its guard and its start check. While drawing in a visible tab the page asks for a screen wake lock where the browser has one, and does without it where it does not. Closing the tab while drawing asks "Leave this page?" with the browser's own question.
- [ ] **Step 4: Browser check** `scripts/look/own-key-check.mjs` on a stack with the fake provider: start, move to the shelf and the reader (the run goes on), reload in the middle of a call (it goes on), close the tab (paused within 15 seconds), open again and press "Keep drawing" (it finishes); two tabs, close the newest (it goes on); then the search over everything our side got: 0 places. One run with the tab in the background for 20 minutes, once, with its result in the report.
- [ ] **Step 5: Run** the frontend suite and `--only book,press,pickup,reader,shelf`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: the book page draws with your own key`.

### Task 8: Say it truly: Privacy, README, going live

**Files:**
- Modify: `frontend/lib/words.ts`, `PrivacyScreen.test.tsx`, `README.md`, `docs/v0.4/STEP3-GO-LIVE.md`, `docs/METRICS.md`, `scripts/look/README.md`

- [ ] **Step 1: Privacy**, pinned in the test. A new section "Your own model key": `If you add your own MiniMax key, it is kept only in this browser. It is never sent to our server, so it is not in our database, logs or backups. When a manga draws with it, our server sends the text and pictures for each step to your open tab, and your browser sends them to MiniMax with your key. The answers come back the same way. MiniMax sees them as calls from your own account. Signing out, or "Remove key from this browser", deletes it.` In "Who else sees data": your browser talks to MiniMax directly only in that case. The browser storage paragraph names the key and the choice of who draws. The review checks every sentence.
- [ ] **Step 2: README**, "Check it yourself": open the network tab, filter by the site's own address, search for the key; what the proof in CI does and how to run it; and the limit in plain words: `Whoever serves a web page can change its code. This shows what the code in this repository does. If you do not want to trust the site, run your own copy.`
- [ ] **Step 3: Go-live notes**: `OWN_KEY=off` at first; `RELAY_URL` for the worker, on the server's own address and never through nginx; nginx answers 404 for `/api/internal/`; the socket `/api/relay` needs the `Upgrade` headers and a read time of more than 20 seconds; one API process; the policy header must not be set twice by nginx; a check with a fake key on the live address before `OWN_KEY=owner`; one short paid call and one whole manga with a real key, each with the owner's yes and its cost, before `OWN_KEY=open`.
- [ ] **Step 4: Metrics** of step 3 in `docs/METRICS.md`: tests, checks, page weight, the time to move between screens, the proof's time.
- [ ] **Step 5: Run** every suite, the proof and the full look set. Expected: all pass.
- [ ] **Step 6: Commit** `docs: what happens with your own key, and how to check it`.

## Before the pull request

- [ ] Two whole-pull-request reviews on `opus`, by different reviewers: one tries to get a user's key to our side or our key into a user's run; the other reviews the rest. One fix wave, one scoped re-review.
- [ ] CI green with the proof job; merge into `release/v0.4`; `main` unchanged.
- [ ] After it, the whole-branch review of step 3.
