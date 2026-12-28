# Development

## Verify

No model calls, no spend. The backend tests need a MongoDB. They use
`$TEST_MONGODB_URL` (default `mongodb://127.0.0.1:27018`) and create their own databases. If you
moved the ports, point the tests at the MongoDB of your stack, for example
`export TEST_MONGODB_URL=mongodb://127.0.0.1:$PANELSUMMARY_MONGO_PORT`. Run the commands from the
repository root.

```sh
(cd backend && .venv/bin/python -m pytest tests -q)        # parser, static guards, offline journey, preflight, samples
(cd apps/agent-worker && npx tsc --noEmit && npx vitest run)   # includes the replay worker
(cd packages/agent-runtime && npx tsc --noEmit && npx vitest run)
(cd packages/manga-render && npx tsc --noEmit && npx vitest run)
(cd frontend && npx tsc --noEmit && npm test)
node scripts/own-key-proof/run.mjs --mode both              # a person's own key stays out (starts its own servers)
python3 -m unittest discover -s scripts/acceptance/judge    # the judge tools (no model call)
./stop.sh                                                  # the build below must not run while the stack runs
(cd frontend && npm run build)
```

`start.sh` runs `next dev` in `frontend/`. A production build in the same folder breaks it, so run
`npm run build` only after `./stop.sh`. The backend tests need the MongoDB, so run them before
`./stop.sh` (or start your own `mongod`).

GitHub Actions runs the same checks on every pull request into `release/v0.1` to `release/v0.4` and
`main`. It
also has a manual lane for a live run with real MiniMax calls. See
[`docs/launch/CI.md`](launch/CI.md).

- `backend/tests/test_generate_journey.py` drives upload → parse → Generate → page API against
  a fake worker and fails if Generate bypasses the worker, if the page API serves anything but
  the worker's exact SVG and geometry, if a failed page's claims vanish from coverage, if resume
  repeats accepted work, or if the backend contacts any other host.
- `backend/tests/test_static_guards.py` fails if an image-generation surface or a direct LLM SDK
  appears in the backend.
- `backend/tests/test_samples.py` verifies the built-in sample: install, idempotence and the API.
- `backend/tests/test_preflight.py` verifies the size limits and the preflight estimates
  against the measured runs.
- A live acceptance check against a running stack (real MiniMax calls) is described in
  [`docs/rebuild/ACCEPTANCE.md`](rebuild/ACCEPTANCE.md). The quality judge harness is in
  [`docs/launch/EVAL.md`](launch/EVAL.md).
- `scripts/acceptance/judge/` holds the judge tools and a fixture of every judged gate run.
  [`docs/METRICS.md`](METRICS.md) says how to recompute the metrics of every release.


## Repository layout

```text
backend/            FastAPI API, job runner, PDF parser (Python); backend/samples/ holds the built-in sample
apps/agent-worker/  MiniMax goals, skills, local tools, the replay worker, experiment CLI (TypeScript)
packages/agent-runtime/  sealed Pi session runtime (the only Pi import)
packages/manga-render/   deterministic renderer: contracts, validators, layout, rigs,
                         environments, props, fx, lettering, SVG, PNG preview
frontend/           Next.js: app screens in app/(app), reader and PDF viewer in app/(reader),
                    shared components in components/ui
scripts/acceptance/ live journey, run export, test books and the quality judge harness
scripts/fixtures/   state seeder (seed_states.py) and the saved runs for the replay worker
.github/workflows/  CI (ci.yml) and the manual live lane (live-journey.yml)
docs/               decisions.md, METRICS.md (every release), RUNNING.md, USING.md, OWN-KEY.md, design/ (v0.4 look, v0.2 design),
                    v0.2/ and v0.3/ (track notes), v0.4/ (go-live guides),
                    launch/ (release notes), rebuild/ (evidence), images/v0.4/ (README screenshots),
                    images/examples/ (README example pages)
```

## How it works, in detail

The [README](../README.md#how-it-works) has the drawing of the whole way.

- **One path to the model.** Every MiniMax call for a manga is made by `apps/agent-worker`, which runs
  a sealed Pi session (`packages/agent-runtime`, Pi 0.80.10 pinned): no built-in tools, no
  ambient files, only the goal's domain tools, source text tagged as untrusted data, and
  limits on turns, tool calls, submissions, cost and time. The backend never holds the key. When a
  manga draws with [a person's own key](OWN-KEY.md), the worker does not hold one either: it
  sends the call to the person's open tab, and the tab asks MiniMax.
- **Goals and tools.** Understanding and plan submit one JSON candidate each; a validator
  replies `ACCEPTED` or lists every error to fix. A page goal can `preview_page` (the
  renderer's issues plus the rendered PNG for M3 vision) before `submit_page`.
- **Visible failure.** A page that fails every attempt is stored as `failed` with its
  reason and shown as a failed page. An edition with failed pages ends
  `completed_with_failures`, and the coverage report lists the claims those pages carried.
  Resume redraws only failed or pending pages; nothing accepted is paid for twice.
- **Faithfulness.** Every lettered line is labelled `quote`, `paraphrase`, `dramatized` or
  `metaphor`, and every panel cites its source units and PDF pages. The reader's Sources
  drawer shows them.
- **Stand-ins.** The understanding says what the book wanted and what it could not map. A
  figure, place or prop that the renderer cannot draw becomes a neutral stand-in with a name
  tag (decisions D29 and D30).
- **Continue.** A new part reads the stored understanding of the earlier part as data and keeps
  its cast, looks and places (D38). The book page numbers the parts as one series (D39).

The generation policy (models per goal, thinking levels, retries) came from measured
experiments: [`docs/rebuild/EXPERIMENTS.md`](rebuild/EXPERIMENTS.md). The current policy is
decision D13 in [`docs/decisions.md`](decisions.md). That file also holds every other
decision and its reason. The launch notes are indexed in
[`docs/launch/README.md`](launch/README.md). The v0.2 and v0.3 documents are indexed in
[`docs/v0.2/README.md`](v0.2/README.md) and [`docs/v0.3/README.md`](v0.3/README.md). The metrics
of every release are in [`docs/METRICS.md`](METRICS.md).

## Limits, in detail

The limits that the tracks measured are listed here. The detail is in
[`docs/launch/`](launch/README.md), [`docs/v0.2/`](v0.2/README.md) and [`docs/v0.3/`](v0.3/README.md).

- **Book size.** A run draws up to 75 PDF pages and 17,500 words (decision D19). The limit
  applies to the part you choose. A longer book can be drawn in parts: choose sections or a range
  of PDF pages for each run. The largest book that finished end to end in the launch runs has 68
  PDF pages and 16,159 words. `POST /books/{id}/editions` refuses a larger run with HTTP 422 and a
  plain reason. It starts no job and spends nothing. Upload accepts any PDF that parses, up to 60
  MB. The limits are configuration (`MAX_PDF_PAGES`, `MAX_SOURCE_WORDS`). A slow MiniMax hour can
  still time out the understanding of a book that is inside the limits. The edition then fails
  with a visible reason.
- **Estimates are ranges.** Time and cost estimates come from measured runs. MiniMax output speed
  varied from 31 to 324 tokens per second across the runs. An estimate is not a bill.
- Born-digital PDFs only (no OCR).
- The drawn vocabulary is closed: characters, places, props and effects must map to what the
  renderer can draw. The model is told the vocabulary and validation rejects anything else. What
  it cannot draw becomes a neutral stand-in with a name tag. Stand-ins are often hard to read
  ([#121](https://github.com/Legend101Zz/PanelSummary/issues/121)), and places outside Europe are drawn as European towns ([#122](https://github.com/Legend101Zz/PanelSummary/issues/122)).
- English, left-to-right pages by default (the layout compiler also supports right-to-left).
- "Continue with the next section" makes a new edition for each part. A part cannot repeat text
  that an earlier part drew. The reader numbers each part from 1 ([#128](https://github.com/Legend101Zz/PanelSummary/issues/128)); the book
  page shows the series numbers.
- **Page quality is uneven.** In the acceptance runs a panel of judge agents rated a minority of
  pages at the strict ship bar. The largest fault on every book is a key figure that is tiny or
  cropped ([#120](https://github.com/Legend101Zz/PanelSummary/issues/120)). Other faults are claims only partly shown, a character's state
  across pages, and props that the closed vocabulary draws loosely. See
  [`docs/rebuild/ACCEPTANCE.md`](rebuild/ACCEPTANCE.md) and the track notes in `docs/launch/`
  `docs/v0.2/` and `docs/v0.3/`. The built-in sample is a v0.1 run, not a v0.3 run.
- **What leaves the computer.** Only the book text and page previews go to MiniMax: from the
  worker, or from the browser when a manga draws with [a person's own key](OWN-KEY.md).
  "Test key" in Settings sends MiniMax one short greeting. If you set up the sign-in with Google, the
  browser goes to Google for it and the API asks Google who signed in. The buttons under "Share to" are links: a
  service learns of a manga only when you press one, or when somebody sends it a link. The app makes no other
  third-party request: the fonts are in the repository and Next.js telemetry is off.
