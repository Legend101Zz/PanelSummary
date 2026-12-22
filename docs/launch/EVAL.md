# Quality evaluation harness

This page shows how to score the quality of one generated book. It uses the same rubric
and the same judge prompt as acceptance run 8. The tools are in `scripts/acceptance/judge/`.
The short command list is in `scripts/acceptance/README.md`.

## What it measures

A panel of 3 or more independent Sonnet judges scores every page on 8 criteria from 1 to 5
(rubric: `docs/rebuild/research/craft.md`, section "(g) Acceptance rubric"):
legibility, reading flow, speaker attribution, continuity, variety, page turn, fidelity, and
beat without prose wall. Every judge gets the same prompt and the same schema.

A page meets the strict ship bar when:

- no criterion is below 3;
- legibility is 4 or more;
- fidelity is 4 or more;
- the mean of the 8 criteria is 3.5 or more.

With a panel, the bar applies to the panel mean of each criterion (the mean over the judges).
The report also shows how many pages a majority of the judges marked `ships`.

## Steps

1. **Run a live journey** (spends MiniMax tokens; the orchestrator runs it).
   Locally: `node scripts/acceptance/journey.mjs --pdf book.pdf --out OUT --session-file FILE --full`
   (`FILE` is the owner's session file: see "Signing in" in `scripts/acceptance/README.md`).
   In CI: the `live-journey` workflow.
2. **Export the edition** with `scripts/acceptance/export_run.py`
   (`--mongo URL --db NAME [--edition ID] --out DIR`). It writes `understanding.json`,
   `plan.json`, `units.json`, `edition.json`, `receipts.json`, `egress.json` and
   `judge/page-NN.{json,svg}`. A CI run uploads this export as the `live-run` artifact.
3. **Draw the PNGs**: `cd packages/manga-render && npx tsx scripts/svg-dir-to-png.ts DIR/judge 1000`.
4. **Run the judge workflow** with the Workflow tool: `scriptPath` is
   `scripts/acceptance/judge/judge-workflow.js` and `args` is
   `{ "judgeDir": "DIR/judge", "pages": [1, 46], "judges": 3, "groupSize": 6, "model": "sonnet", "label": "launch1", "rubric": "docs/rebuild/research/craft.md" }`
   (`rubric` is required: the workflow stops without it).
   Add `bookTitle` for a book other than the Wilde tales. Save the returned list as
   `DIR/judgments.json`.
5. **Aggregate**:
   `python3 scripts/acceptance/judge/aggregate.py DIR/judgments.json --judge-dir DIR/judge --plan DIR/plan.json --baseline docs/rebuild/baselines/run8.json --label launch1 --out-json DIR/aggregate.json --out-md DIR/aggregate.md`
6. **Read `DIR/aggregate.md`.** The last section is the Gate 2 verdict.
7. Optional, no model call: `cd packages/manga-render && npx tsx scripts/structural-metrics.ts --run DIR --out DIR/structure.json`.

## Score a CI live run

1. Find the run: `gh run list --workflow live-journey.yml`.
2. Download the artifact: `gh run download RUN_ID -n live-run -D DIR`.
3. If `DIR/judge/` has no `page-NN.png` files, do step 3 above.
4. Do steps 4 to 6 above.

## How the numbers are made

- **Panel mean.** For each page and criterion, the mean over the judges. The page mean is the
  mean of the 8 panel means. The overall mean is the mean of the page means.
- **Failed pages.** A page whose status is not `accepted` never ships. Its scores count as 0 in
  every mean, because a failed page is a gap that the reader sees (decision D11). The report
  lists these pages and also shows the overall mean for accepted pages only. Run 8 has no failed
  page in the judged set (page 36 was judged after its retry), so the baseline is the same
  either way.
- **Defects.** The report counts the defects of all judges. With 3 judges the total is about 3
  times the total of one judge. Compare `per_judge` with the baseline, not `total`.
- **Sections.** The mean per tale comes from `section_id` in `plan.json`.

## Gate 2 pass bar

All four must hold against `docs/rebuild/baselines/run8.json`:

1. strict ship-bar pages: more than 5;
2. overall mean: more than 3.37;
3. continuity: more than 2.43;
4. no criterion more than 0.2 below its baseline mean.

Note: the exact run-8 overall mean is 3.375. `ACCEPTANCE.md` shows 3.37 because it cuts the
number instead of rounding it. The bar uses 3.37 as written, so run 8 itself passes bar 2.
Bar 1 and bar 3 are the real tests.

## Baseline

`docs/rebuild/baselines/run8.json` is the output of `aggregate.py` on the run-8 judge scores
(one judge, 46 pages). It matches `docs/rebuild/ACCEPTANCE.md`: 5 of 46 pages ship; mean 3.37;
reading flow 4.41, speaker attribution 3.83, variety 3.57, page turn 3.43, legibility 3.30,
beat 3.09, fidelity 2.93, continuity 2.43; 258 defects (writer 133, renderer 93, plan 19,
understanding 13); by tale 3.24, 3.48, 3.06, 3.57, 3.46. A unit test verifies these numbers.

A panel of 3 judges is not the same instrument as 1 judge. A change in score can come from
the panel. For a fair comparison, judge a fresh run of the old code with the same panel, or
read the deltas with that limit in mind.

## Structural metrics

`packages/manga-render/scripts/structural-metrics.ts` renders stored page specs with the
public API of the renderer package. It reports, per page: panel count, words per page, per
panel and per balloon, balloon count, text over a figure head, text boxes that overlap, text
that did not fit, panels with no figure and no environment, figures outside their panel, and
reading-order breaks. The same input gives the same output. The numbers do not replace the
judges. The test `packages/manga-render/test/structural-metrics.test.ts` uses the 46 run-8 specs
in `test/fixtures/run8/`. It verifies determinism and valid ranges. It does not compare exact
geometry, so a renderer change does not break it.

A new deterministic check must be calibrated on judged pages before it becomes an error
(run 6: a too-strict guard collapsed two tales).

## Hold-out books (v0.2, #50)

Two test books were never used to tune PanelSummary: `just-so-three-tales` (fiction, Kipling) and `self-reliance` (nonfiction, Emerson). Sources, sizes and parse numbers are in `docs/v0.2/E1-holdout-books.md`. The PDFs are in `scripts/acceptance/books/`.

Rules:
- Never tune on them. Do not read their pages to write a prompt, a skill, a hint or a validation. Do not add them to a fixture set or to `FIT_RUNS`.
- They measure generalisation. Compare their judge scores with the scores of the tuning books (the two Wilde tales and the Thoreau book). A large gap means the system is fitted to the tuning books.
- Run each book 2 times where the budget allows (about 1 to 2 USD a run). Run both with the same model policy, and record the policy with the scores.
- If a hold-out book shows a defect, record the defect. Fix it with a change that is tested on other material. Do not fix it only for this book.
- If a hold-out book is used to tune, replace it with a new book and say so in `docs/v0.2/E1-holdout-books.md`.

Start a run with `gh workflow run live-journey.yml --ref <branch> -f book=just-so-three-tales` (real spend: only when the owner asks).

## Defect kinds and comparing runs (v0.3, #92)

The tools are in `scripts/acceptance/judge/`. They need no model call.

- `kinds.py`: the v0.1 classifier. It sorts a defect text into 21 kinds with keyword rules. The rules are
  unchanged since v0.1. Do not edit them: all published rates use them.
- `kinds_rates.py`: the rate of each kind, blocker plus major defects per judge-page. Example:
  `python3 scripts/acceptance/judge/kinds_rates.py scripts/acceptance/judge/fixtures/v01-gate2-flash.json.gz`
  gives hero a speck or cropped 0.62, tail at the wrong figure 0.22, label clutter 0.20, repeated panels 0.17.
- `fixtures/`: the judgments of the 13 runs behind the v0.1 and v0.2 numbers. A test reproduces the
  published rates (`docs/v0.2/GATES.md`) from them.
- `compare_runs.py`: the table of the v0.3 hold-out protocol. It compares runs per book and version,
  with the pooled mean (failed pages as 0), the spread of the run means, the strict count, the criteria
  and the defect rates, and a delta against a base version per book and per group of books.

Kind names for the gate measures: hero a speck or cropped = `hero_tiny`; key prop not drawn =
`key_prop_not_drawn`; wrong setting = `setting_wrong`; tail at the wrong figure = `tail_wrong`; label
clutter = `label_clutter`; repeated panels = `repeat_variety`. Details and an example command are in
`scripts/acceptance/README.md`.

An AI judge panel is not a reader. A rate from 3 judges on one run has noise: compare runs of the same
book and the same panel, and use the spread when a book has 2 or more runs.

## Files

| File | Use |
|---|---|
| `scripts/acceptance/judge/judge-workflow.js` | Workflow script: the judge panel |
| `scripts/acceptance/judge/prompt.md` | The judge prompt (run 8 text, with placeholders) |
| `scripts/acceptance/judge/aggregate.py` | Panel means, ship bar, defects, comparison |
| `scripts/acceptance/judge/test_aggregate.py` | Unit tests, including the prompt copy and the baseline |
| `scripts/acceptance/judge/check-workflow.mjs` | Offline run of the workflow script with a fake agent |
| `scripts/acceptance/judge/kinds.py`, `kinds_rates.py` | Defect-kind classifier and the rate script |
| `scripts/acceptance/judge/compare_runs.py`, `fixture.py`, `make_fixture.py` | Run comparison, fixture reader, fixture maker |
| `scripts/acceptance/judge/fixtures/` | Judgments of the v0.1 and v0.2 runs (see its README) |
| `scripts/acceptance/judge/test_kinds.py`, `test_compare_runs.py` | Tests that reproduce the published rates and numbers |
| `docs/rebuild/baselines/run8.{json,md}` | Baseline |
