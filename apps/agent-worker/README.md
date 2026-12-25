# @panelsummary/agent-worker

The agent worker runs the production goals in sealed Pi sessions on MiniMax. It is the only process that holds `MINIMAX_API_KEY`. The backend job runner calls it; nothing else calls it.

## Goals

| Goal | Input | Result |
|---|---|---|
| `BOOK_UNDERSTANDING` | the parsed book | cast with looks, locations, sections, claims |
| `ADAPTATION_PLAN` | book + understanding | pages, beats, claim-to-page ledger |
| `MANGA_PAGE` | understanding + plan + page number + source units | the accepted `manga-page.v1` spec and its SVG |

Each goal has tools that run in this process: `preview_page` and a submit tool. The tools validate and render with `@panelsummary/manga-render`. A submit tool accepts one `candidate_json` string and returns every validator error to the model.

`src/goals/experimental/` holds goals that only `scripts/experiment.ts` runs (a review pass and a whole-section pass). The HTTP server does not serve them.

## HTTP

All `/internal/*` routes need `Authorization: Bearer $AGENT_WORKER_TOKEN`.

| Route | Purpose |
|---|---|
| `POST /internal/v2/runs` | Run a goal: `{run_id, goal_type, input, model?, thinking?, vision?}`. A repeated `run_id` returns the first result and does not run again. `429` when the worker is at capacity. |
| `POST /internal/v2/relay-runs` | Run a goal on a person's own key: the same body plus `relay: {pair, ticket}`. See below. |
| `GET /internal/v2/runs/:id` | The state of one run. |
| `POST /internal/v2/runs/:id/cancel` | Abort a running goal. |
| `GET /internal/v2/egress` | Every outbound `host/path` this process called, with counts. |
| `GET /healthz`, `GET /readyz` | Liveness; readiness (the key is present). |

## Runs on a person's own key

The key stays in the person's browser. The worker sends each call to our API (`$RELAY_URL/internal/relay/v1/messages`, the ticket as `x-api-key`), the API passes it to the person's open tab, and the tab asks MiniMax.

- `/internal/v2/relay-runs` answers `404` when `RELAY_URL` is not set to `http://` and an address on this machine. It answers `400` without a good `relay`, and `/internal/v2/runs` answers `400` with one. No run changes from one key to the other.
- They have places of their own (`RELAY_MAX_CONCURRENCY`): they do not take those of the other runs, and the other way round. The job runner is given the same number and shares them out in turn, so it asks only when a place is free; `429` is for a runner that thinks otherwise.
- Each runs in a process of its own (`src/relay-run.ts` starts `src/relay-child.mjs`). It has neither `MINIMAX_API_KEY` nor `AGENT_WORKER_TOKEN`, and the ticket reaches it through a channel, not as an argument. The answers can be invented by the person, so it is ended when it is busy for a minute without a break, when JavaScript keeps more than 512 MB, and when the whole process is over 1 GB (looked at every second, so it can reach 1.5 GB for a moment). A goal ends after 12 minutes; its process is ended when it is still there a minute later, or 10 s after a cancel. Its place is free when it is gone.
- `SIGTERM` and `SIGINT` do not end these processes: a restart under systemd sends them to all, and the worker lets its runs finish first. When the worker ends, also by `SIGKILL`, they end themselves within about a second (`src/relay-watch.mjs`). In a systemd unit, set `OOMPolicy=continue`: else systemd stops the whole worker when Linux ends one of them for want of memory.
- A failed run has one of these codes (`packages/agent-runtime/src/relay.ts`) and never a word of the provider: `OWN_KEY_AWAY`, `OWN_KEY_WRONG`, `OWN_KEY_NO_CREDIT`, `OWN_KEY_LIMIT`, `OWN_KEY_UNAVAILABLE`, `OWN_KEY_CLOSED`, `OWN_KEY_BAD_REQUEST`, `OWN_KEY_BAD_ANSWER`. The other codes (`TIMEOUT`, `LIMIT`, `NO_SUBMISSION`, ...) are as for every run.

## Run and test

```sh
AGENT_WORKER_TOKEN=... MINIMAX_API_KEY=... pnpm start   # 127.0.0.1:8788 (./start.sh does this)
npx tsc --noEmit && npx vitest run                      # no model calls
npx tsx scripts/experiment.ts --book X.units.json --out DIR --stage understanding   # spends MiniMax tokens
```

Configuration: `AGENT_WORKER_HOST` (default `127.0.0.1`), `AGENT_WORKER_PORT` (default `8788`), `AGENT_MAX_CONCURRENCY` (default `4`; runs on our key), `RELAY_URL` (no default: own keys are closed), `RELAY_MAX_CONCURRENCY` (default `4`; runs on people's own keys).
