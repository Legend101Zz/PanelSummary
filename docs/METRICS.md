# Metrics by release

This file shows how each release changed the quality, the speed and the cost of the manga. It compares each release
with the release before it. It shows what got better, what got worse and what was not measured. Update it at each release
(see "How to update this file").

## How we measure

- **Judges.** A panel of 3 Sonnet judges scores every page on 8 criteria from 1 to 5 (legibility, reading flow, speaker
  attribution, continuity, variety, page turn, fidelity, beat without a prose wall). The page score is the mean of the
  criteria and the judges. A failed page counts as 0. The judges are AI models, not readers.
- **Strict bar.** A page passes the strict bar when no criterion is below 3, legibility and fidelity are 4 or more, and
  the mean is 3.5 or more.
- **Defect rates.** Blocker and major defects per judge-page, by kind (`scripts/acceptance/judge/kinds.py`). Lower is
  better. The kinds are: key prop not drawn, wrong setting, a key figure (hero) a speck or cropped, a balloon tail at the
  wrong figure, label clutter and repeated panels.
- **Same book, same panel.** Compare a release only with another release on the same book, judged by the same panel.
  Two runs of the same code on the same book can differ by up to about 0.15 in the mean (for example 3.44 and 3.48, or
  3.35 and 3.49). A difference of that size in one run can be noise; more runs per book make a result more certain.
- **Time.** From the edition record: from the start of the edition to its first accepted page, and to its end.
- **Cost.** Pi catalog estimates at MiniMax-M3 rates. This is not a bill. MiniMax published no price for the Flash model when
  these runs were made. Its price list of 24 December 2026 has one: $0.15 for a million input tokens, $0.60 output, $0.015 cache read.
  That is half of the M3 rates or less, so read every cost in this file as twice what the Flash model costs, or a little more. The site
  still counts its own key at M3 rates, so its daily limit stops early and not late. A manga on a person's own key is counted at the
  Flash prices (since step 3 of v0.4): two saved runs that cost $0.46 and $0.59 at M3 rates come to $0.20 and $0.26. **Tokens** are input, output and cache-read tokens of all calls, per accepted page.
- **Recompute** every judged number in this file from the fixtures in the repository:

  ```sh
  python3 scripts/acceptance/judge/compare_runs.py --spec scripts/acceptance/judge/release-history.json \
      --group sealed-fiction=jataka-tales-thirteen,indian-why-stories-eight --base-version v0.2 --out-md cmp.md
  ```

## The releases at a glance

| | Run 8 (Sept. 2026, before v0.1) | v0.1.0 (2026-10-09) | v0.2.0 (2026-10-10) | v0.3.0 (2026-10-14) | v0.4.0 (2026-12-28) |
|---|---|---|---|---|---|
| Goal of the release | the rebuilt pipeline | one path from a PDF to a manga; a run card that tells the truth | a new app; draw part of a book; better pages | better pages on books nobody tuned on | a site: accounts, a feed, own keys, sharing |
| **68-page tuning book** (the same book in every release) | | | | | |
| Mean (1–5) | 3.47 | 3.54 | 3.55 | 3.54 | as v0.3 ⁷ |
| Pages at the strict bar | 7 of 46 | 12 of 60 | **20 of 61** | 9 of 61 | as v0.3 ⁷ |
| Pages accepted | 46 judged | 60 of 60 | 60 of 61 | **61 of 61** | as v0.3 ⁷ |
| First page | 30 min ¹ | 5.0 min | 4.9 min | 4.9 min | as v0.3 ⁷ |
| All pages | 48.5 min ¹ | 15.6 min | 14.7 min | **13.1 min** | as v0.3 ⁷ |
| Cost (estimate) | $1.65 | $1.72 | $1.88 | $1.98 | as v0.3 ⁷ |
| Tokens per page | — | 176k | 199k | 206k | as v0.3 ⁷ |
| **Fiction nobody tuned on** | | | | | |
| *Just So Stories*, mean (runs) | — | 3.38 (1) | 3.42 (3) | 3.46 (1) ² | as v0.3 ⁷ |
| Two sealed fiction books, mean (runs) | — | not run | 3.45 (4) ³ | **3.51** (3) | as v0.3 ⁷ |
| Key prop not drawn (sealed fiction) | — | — | 0.76 | **0.58** | as v0.3 ⁷ |
| Wrong setting (sealed fiction) | — | — | 0.19 | **0.13** | as v0.3 ⁷ |
| Key figure a speck or cropped (sealed fiction) | — | — | 0.69 | 0.70 | as v0.3 ⁷ |
| **Final journey** (a book through the real UI, fresh database) | — | Andersen tales: 18 of 18 pages, first page 3.8 min, mean 3.53 | *Just So Stories*: 29 of 29, first page 1.7 min, mean 3.40 | *Jataka Tales* (sealed): 28 of 28 after a provider stop and one resume, first page 4.9 min, mean 3.54 | none with the site's model |
| Live spend for the build (estimate) | — | $11.61 (cap $25) | $9.4 (cap $50) | $17.77 (cap $50) | $0.51 ⁷ |
| **The app** | | | | | |
| Automatic tests, all parts | — | — | — | 1,621 | **8,036** |
| JavaScript for the first load of the reader | — | — | — | **132 kB** | 191 kB |

¹ From the v0.1 release notes; that run used other models (MiniMax-M3) and another clock.
² In v0.3 this book was the diagnosis book for issue #81, so it is not unseen for v0.3.
³ v0.2.0 was run on the sealed books during v0.3, with the tag `v0.2.0`.
⁷ No judged run was made for v0.4: the renderer (`packages/manga-render/src`), the goals and the writing instructions (`goals` and `skills` in `apps/agent-worker/src`) have no
changed line since `v0.3.0`, and the model and its settings are the same. One guard is new (`hard-candidates.ts`): it refuses answers that no page could be drawn from. Its limits are
about twice the most in the saved answers of real runs, so it should not touch a normal page. The $0.51 is for three tests of the free pages and of own keys, with Claude Haiku in the place of MiniMax.

## What got better, release by release

### v0.1.0, against run 8 of the September rebuild

Same 68-page book, same judge panel.

- **Speed.** The first page came after 5.0 min, not 30 min. All pages were done after 15.6 min, not 48.5 min. Cause: one
  model (`MiniMax-M3.1-Flash-Preview`) on every step with low or no thinking (D13), and four pages drawn at the same time.
- **Quality.** Mean 3.47 → 3.54. Pages at the strict bar 7 of 46 → 12 of 60. Continuity 2.88 → 3.02. Fidelity 3.34 →
  3.51. Cause: the single sealed harness, the continuity and writer fixes, renderer 0.5.0.
- **Trust.** Every model call has a receipt. A failed page shows as failed. A provider stop stops the run where you can
  see it, and **Resume drawing** continues it.
- **Not better.** Cost is about the same ($1.65 → $1.72). Reading flow and speaker attribution are lower than the
  single-judge numbers of run 8; most of that gap comes from the change of judge.

### v0.2.0, against v0.1

- **68-page book.** Pages at the strict bar 12 → 20. Key figure a speck or cropped 0.48 → 0.35 ⁴. Tail at the wrong
  figure 0.20 → 0.11. Label clutter 0.16 → 0.08. Speaker attribution 3.53 → 3.68. Fidelity 3.51 → 3.61. All pages
  15.6 → 14.7 min. Cause: renderer 0.6.0 (camera push, tails aimed at the speaker, new props and looks) and writer checks
  calibrated on 319 judged pages (D26).
- **Two-tale book.** Mean 3.46 (2 runs) → 3.60. Pages at the strict bar 2 and 4 → 6.
- **The reader.** Balloon text at 1440×900 is about 16.8 px, not 9–11 px.
- **New.** The new app UI, draw part of a book, the plan review, the built-in sample.
- **Not better or worse.** On *Just So Stories* (not tuned on) the mean is the same within noise (3.38 → 3.42). Key prop
  not drawn 0.59 → 0.75 and wrong setting 0.09 → 0.15 are worse there. Pages at the strict bar per run 4 → 1–2. Page turn
  on the 68-page book 3.51 → 3.35. Tokens per page on the 68-page book +13%; cost $1.72 → $1.88.

⁴ The v0.2 notes give 0.62 → 0.35. That compares with the v0.1 Gate 2 run that the token plan cut at 46 pages. Against
the complete v0.1 run of the same book (60 pages) it is 0.48 → 0.35.

### v0.3.0, against v0.2.0

- **Books nobody tuned on (the v0.3 goal).** On two sealed fiction books, v0.2.0 and v0.3 judged by the same panel:
  mean 3.45 → 3.51. Key prop not drawn 0.76 → 0.58 (−24%). Wrong setting 0.19 → 0.13 (−32%). Continuity 2.74 → 2.85.
  Fidelity 3.41 → 3.59. Beat without a prose wall 3.30 → 3.48. Cause: neutral stand-ins for animals, places and props
  (D29, D30) and writer guidance (D32–D34).
- ***Jataka Tales* (animal fables).** Mean 3.46 → 3.57 over two runs each. The run ranges do not overlap (3.44–3.48
  against 3.54–3.59).
  Continuity 2.76 → 2.96. Fidelity 3.43 → 3.71.
- **Camera push.** Figures lost or cut by a camera push: 21 → 0 (290 judged v0.2 pages drawn again offline, D31).
- **68-page book.** 61 of 61 pages accepted (v0.2: 60 of 61). All pages 14.7 → 13.1 min. Page turn 3.35 → 3.45.
- **New.** Continue with the next section, with the same cast, looks and places.
- **Not better or worse.**
  - The v0.3 bar was not met: it asked for +0.08 on the sealed fiction books and a quarter fewer tiny or cropped key
    figures. Key figure a speck or cropped is flat (0.69 → 0.70).
  - 68-page book: pages at the strict bar 20 → 9; repeated panels 0.08 → 0.18; key prop not drawn 0.43 → 0.51.
  - Two-tale book: mean 3.60 → 3.48 (2 runs); wrong setting 0.14 → 0.31.
  - Legibility on the sealed fiction books 3.44 → 3.32. *Indian Why Stories* is flat (3.44 → 3.43). *On a Piece of
    Chalk* 3.43 → 3.37 (inside the v0.2.0 spread of 3.35–3.49).
  - Tokens per page: +16% pooled over the six books that both versions ran (from −6% to +28% per book); cost per page
    +13%. The MiniMax token plan stopped 7 runs during the build.
- **Not measured** (the token plan stopped the runs): *Self-Reliance*, the private Cheese PDF, and the second runs of
  *Indian Why Stories* and *On a Piece of Chalk* (#126).

### v0.4.0, against v0.3.0

**The pages of a manga: nothing changed, and nothing was measured again** (note ⁷ above). The numbers here are about the app.

| | v0.3.0 | v0.4.0 | Source |
|---|---|---|---|
| Backend tests | 130 | 2,781 (13 of them skipped) | CI on the merge into `main` (runs 38639750417 and 52152754008) |
| Frontend tests | 155 in 14 files | 3,741 in 177 files | the same |
| Agent worker | 265 | 332 | the same |
| Agent runtime | 32 | 143 | the same |
| Renderer | 1,039 | 1,039 | the same |
| **All tests** | **1,621** | **8,036** | |
| A scan of 308 pages with a text layer is read in | 540 s | about 1 s | the reader of PDFs before and after #166; the old one is that of v0.3.0 |

**What the browser loads for a page** (JavaScript for the first load, gzipped, from `next build` on the same Mac):

| Page | v0.3.0 | v0.4.0 | Change |
|---|---|---|---|
| The shelf (`/` in v0.3, `/shelf` now) | 140 kB | 184 kB | +31% |
| A book | 148 kB | 210 kB | +42% |
| The reader | 132 kB | 191 kB | +45% |
| The PDF viewer | 133 kB | 161 kB | +21% |
| Settings | 133 kB | 176 kB | +32% |
| Add a book | 136 kB | 165 kB | +21% |
| Welcome | 139 kB | 168 kB | +21% |
| The feed, a shared page | — | 170 kB, 191 kB | new |

**On the live server** (28 December 2026):

| | Measured |
|---|---|
| The picture beside a link, five pages of the sample | 1.0 to 2.8 s (4 s is the limit in the go-live guide; a Mac takes 0.3 to 1.0 s) |
| 60 shared pages, 12 at a time | each has its title and its picture's address |
| The site is away while a new version starts | about 3 s (25 December) and 2 s (28 December) |

- **Better.** Other people can use it: accounts, a feed, a shelf, free pages, own keys, share links. Five times as many tests. A scan is read at once. Next.js 15.5.29 closes CVE-2025-55182.
- **Worse.** Every page of the app loads 21 to 45% more JavaScript. The server makes each page anew for each request (13 to 22 ms on a Mac; one that is ready from the build takes 5 to 6).
- **The same.** The art, the time and the cost of a manga.
- **Not measured.** A free manga of 10 pages with MiniMax, and a real MiniMax call from a person's browser. With Claude Haiku both passed (10 of 10 and 22 of 22 pages). Slow mobile networks.

## v0.4, step by step

These are the notes of the build, as they were written then. Step 2 (sign-in, one library for each person) came first. Step 3 (free pages for members, the feed, drawing with a
model key of one's own) comes first in this chapter, then step 4 (share links) and the first-visit film that went live with it. **No judged run was made in step 3**, so it says nothing about the quality of the pages: the goals and
the prompts are the ones of before. The numbers below are about the app.

| | Step 2 (2026-12-22) | Step 3 (2026-12-24) | Source |
|---|---|---|---|
| Backend tests | 649 | 2,511 | Step 2: CI on `695b25d` (647 passed, 2 skipped). Step 3: counted with `pytest --collect-only`. CI runs them on the pull request. |
| Frontend tests | 1,619 in 83 files | 3,287 in 152 files | Step 2: the same CI run. Step 3: counted with `vitest list`. |
| Agent worker, agent runtime | not counted | 331 and 143 | `vitest list` |
| Checks in a real browser | not counted as one number | 11,054 in 30 groups after the first part (3a). Since then the largest groups alone: `press` 4,046, `settings` 2,356 (with the check of the key), `shelf` 1,466, `account` 1,209, `answers` 954, `csp` 653. Seven of them failed the first time: one page of `press` came too slowly and passed again; four of `settings` and two of `answers` were scripts that were behind the site, and are repaired | `scripts/look/`, each group's own last line |
| A key that must not leak | — | the own-key proof: 10 min 34 s on a Mac, 7 min 2 s on GitHub (its limit is 15) | `scripts/own-key-proof/`, CI job `own-key proof` |

**What the browser loads for a page** (JavaScript for the first load, gzipped, from `next build`; both built on the same Mac on 24 December 2026
with the same packages):

| Page | Step 2 | Step 3 | Change |
|---|---|---|---|
| The shelf (`/` in step 2, `/shelf` in step 3) | 161 kB | 184 kB | +23 |
| A book | 176 kB | 210 kB | +34 |
| The reader | 155 kB | 192 kB | +37 |
| Settings | 146 kB | 173 kB | +27 |
| Add a book | 149 kB | 162 kB | +13 |
| Welcome | 152 kB | 165 kB | +13 |
| The PDF viewer | 145 kB | 158 kB | +13 |
| The feed | — | 165 kB | new |
| Privacy | — | 107 kB | new since the step 2 build |

**The time between screens** (Chrome on a Mac, production build, 200 ms added to every answer, the middle of several tries). The comparison is with the
step 3 build before the pages got their policy for scripts, not with step 2:

| Move | Before the policy | With it |
|---|---|---|
| First paint of the shelf | 752 ms | 754 ms |
| The shelf is drawn | 2,150 ms | 2,166 ms |
| Shelf to Settings, and back | 322 ms, 222 ms | 323 ms, 222 ms |
| First manga of the feed | 1,726 ms | 1,730 ms |
| Feed to Settings, and back | 319 ms, 232 ms | 327 ms, 233 ms |
| Feed to shelf, shelf to feed | 830 ms, 220 ms | 828 ms, 223 ms |
| The server makes one page | 5 to 6 ms | 13 to 22 ms |

- **Better.** Members can make manga at all: 10 free pages each, with a daily limit for everybody together. A person can go on with a key of their own.
  A program searches everything that our servers receive, log and store for that key and finds none, also when the provider sends it back in 19 ways. It finds
  each of 6 faults that were put in on purpose.
- **The same.** Moving between screens did not get slower with the policy (8 ms at most). A manga on an own key has the same pages as one on the site's key from the
  same saved run (22 of 22).
- **Worse.** Every page loads more JavaScript, the reader 24% more. The server makes each page anew for each request, which takes it two to four times as long.
- **Not measured.** The quality of a free manga of 10 pages with the real model, and any call from a browser to the real MiniMax: both are steps of
  [`docs/v0.4/STEP3-GO-LIVE.md`](v0.4/STEP3-GO-LIVE.md). Step 2's times between screens. Phones other than in a simulated size. Safari with an own key.

### Step 4: share links

A public manga, or one page of it, has a short link, and a private one can get a secret link. No judged run here either: the goals, the prompts and the
page art are the ones of before.

| | Step 3 (2026-12-24) | Step 4 (2026-12-25) | Source |
|---|---|---|---|
| Backend tests | 2,511 | 2,780 | `pytest --collect-only` |
| Frontend tests | 3,287 in 152 files | 3,610 in 166 files | `vitest run` |
| Agent worker, agent runtime | 331 and 143 | 331 and 143 | `vitest list` |
| Checks of the shared pages in a real browser | — | 320, and 720 in `csp` with these pages in it | `scripts/look/share-check.mjs` and `csp-check.mjs`, their last lines |

**What the browser loads for a page** (as above: gzipped, from `next build`, on the same Mac):

| Page | Step 3 | Step 4 | Change |
|---|---|---|---|
| The shelf | 184 kB | 184 kB | 0 |
| A book | 210 kB | 209 kB | −1 |
| The reader | 192 kB | 191 kB | −1 |
| Settings | 173 kB | 175 kB | +2 |
| Add a book | 162 kB | 164 kB | +2 |
| Welcome | 165 kB | 167 kB | +2 |
| The PDF viewer | 158 kB | 160 kB | +2 |
| The feed | 165 kB | 168 kB | +3 |
| Privacy | 107 kB | 107 kB | 0 |
| A shared page (`/m/...`, `/s/...`) | — | 191 kB | new |

The share menu is not in these numbers: 5.3 kB more, loaded when somebody goes for the button.

**The preview picture for a chat** (on a Mac, from the API):

| | Time |
|---|---|
| The first one after the API started | 0.50 s |
| Each other one that is not kept yet (the 18 pages of the built-in sample) | 0.31 to 1.02 s |
| One that is kept | 2 to 5 ms |

- **Better.** A manga can be sent to somebody who has no account. A private manga by its normal address answers a stranger like one that does not exist, to the byte.
- **The same.** The pages of the manga and what they cost.
- **Worse.** The Share button adds 2.4 to 2.9 kB to each page that has one. (On the shelf, the book page and the reader other changes of this step took as much or more away.)
  The server draws pictures now: one at a time, with up to 0.6 GB of memory while it does, and it keeps up to 200 MB of them.
- **Measured since** (28 December 2026): WhatsApp fetched the page and the picture of a public link; the live server takes 1.0 to 2.8 s for a picture.
- **Not measured.** What the other chat apps show. Safari on a real phone (its engine, WebKit 26, was looked at on a Mac in two phone sizes).

### The first-visit film

Who opens the site for the first time in a browser, and is not signed in, sees 17 seconds of what it does, over the feed. No judged run: the goals, the prompts and
the page art are the ones of before.

| | Step 4 without it | With it (2026-12-25) | Source |
|---|---|---|---|
| Frontend tests | 3,610 in 166 files | 3,741 in 177 files | `vitest run` |
| Backend, agent worker, agent runtime | 2,780, 331 and 143 | not touched | |
| Checks of the film in a real browser | — | 355 in Chrome and 346 in WebKit (Safari's engine), none fails | `scripts/look/intro-check.mjs`, its last line |
| The same on the production build | — | 341 in Chrome and 329 in WebKit; `csp` 720 and `share-check` 320; none fails | the same with `--built`; `csp-check.mjs`, `share-check.mjs` |
| Faults put into the film on purpose | — | 14 of 14 found by the check, and 21 of 21 after the last review | by hand |

**What the browser loads for a page** (as above; the three builds were made one after the other on the same Mac):

| Page | Without it | With it | Change, exactly |
|---|---|---|---|
| The feed | 168 kB | 170 kB | +1.77 kB |
| Settings, with "Watch the intro" | 175 kB | 176 kB | +1.38 kB |
| A book | 209 kB | 210 kB | +0.61 kB |
| Add a book | 164 kB | 165 kB | +0.58 kB |
| Welcome | 167 kB | 168 kB | +0.59 kB |
| The shelf, the reader, the PDF viewer, a shared page | 184, 191, 160, 191 kB | 184, 191, 161, 191 kB | +0.58 to 0.61 kB |
| Privacy | 107 kB | 107 kB | +0.06 kB |

The style of every page is 0.1 kB larger (the feed: 39.9 to 40.0 kB): the plain paper before the film, and one line in Settings. The film's own style is in its script.

**What a first visitor loads for the film**, once, on top of the feed: **153.9 kB** (its limit is 170). Everybody else loads none of it.

| Pictures | Script, with the style in it | Lettering | The example's page, fetched ahead |
|---|---|---|---|
| 130.1 kB | 12.5 kB | 10.0 kB | 1.4 kB |

- **Better.** A new visitor is told what the site does before a stranger's manga stands there without a word. It plays by itself in 17.0 s, and one press ends it. Without motion it goes on by a button "Next".
- **The same.** The feed loads behind the film as before. A link to a manga, a shared page and a person who is signed in get no film. Nor does anybody while making or sign-up is
  closed: the film ends with "Add a PDF". (A visitor sees plain paper then at every visit to the feed, until the server has answered.)
- **Worse.** The feed is 1.9 kB larger for everybody (script and style), nearly every other page 0.7 kB, and a first visit loads 154 kB more. Somebody who is signed in sees plain paper for a moment on their first
  visit with a new browser, until the server has said who they are.
- **When something is late or lost.** A picture or the script: the feed is there after 4 seconds at most, and the next visit tries again. The lettering: the film waits
  1.5 seconds for it at most, and then begins in another face. The style can't be either alone, because it is in the script. That needs a policy that lets a page bring its own style
  (`style-src 'unsafe-inline'`), which the site has already.
- **Not measured.** A real phone and the real Safari (its engine was looked at on a Mac, in six sizes). A slow mobile network. Whether people watch it to the end:
  the site counts no such thing.

## Details by book

Columns: Leg = legibility, Flow = reading flow, Spk = speaker attribution, Cont = continuity, Var = variety, Turn = page
turn, Fid = fidelity, Beat = beat without a prose wall. Defects per judge-page: Prop = key prop not drawn, Set = wrong
setting, Hero = key figure a speck or cropped, Tail = tail at the wrong figure, Lab = label clutter, Rep = repeated
panels. Runs of one version are pooled; "Strict" is per run.

### 68-page tuning book (*The Happy Prince and Other Tales*)

| Release | Pages | Mean | Strict | Leg | Flow | Spk | Cont | Var | Turn | Fid | Beat | Prop | Set | Hero | Tail | Lab | Rep |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v0.1 | 60 | 3.54 | 12 | 3.58 | 3.97 | 3.53 | 3.02 | 3.68 | 3.51 | 3.51 | 3.53 | 0.55 | 0.21 | 0.48 | 0.20 | 0.16 | 0.09 |
| v0.2 | 61 (1 failed) | 3.55 | 20 | 3.61 | 3.92 | 3.68 | 2.99 | 3.62 | 3.35 | 3.61 | 3.57 | 0.43 | 0.20 | 0.35 | 0.11 | 0.08 | 0.08 |
| v0.3 | 61 | 3.54 | 9 | 3.60 | 3.97 | 3.65 | 3.03 | 3.54 | 3.45 | 3.55 | 3.57 | 0.51 | 0.20 | 0.43 | 0.15 | 0.11 | 0.18 |

### Two-tale tuning book (*The Happy Prince*, *The Selfish Giant*)

| Release | Runs | Mean (runs) | Strict | Leg | Flow | Spk | Cont | Var | Turn | Fid | Beat | Prop | Set | Hero | Tail | Lab | Rep |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v0.1 | 2 | 3.46 (3.42, 3.49) | 2, 4 | 3.39 | 3.80 | 3.41 | 3.02 | 3.70 | 3.65 | 3.32 | 3.36 | 0.61 | 0.15 | 0.68 | 0.27 | 0.26 | 0.08 |
| v0.2 | 1 | 3.60 | 6 | 3.65 | 4.02 | 3.55 | 3.08 | 3.65 | 3.56 | 3.64 | 3.64 | 0.50 | 0.14 | 0.55 | 0.24 | 0.08 | 0.12 |
| v0.3 | 2 | 3.48 (3.53, 3.43) | 4, 4 | 3.55 | 3.96 | 3.56 | 2.80 | 3.52 | 3.43 | 3.55 | 3.44 | 0.72 | 0.31 | 0.61 | 0.17 | 0.20 | 0.24 |

### *Just So Stories* (three tales; not tuned on in v0.1 and v0.2)

| Release | Runs | Mean (runs) | Strict | Leg | Flow | Spk | Cont | Var | Turn | Fid | Beat | Prop | Set | Hero | Tail | Lab | Rep |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v0.1.0 | 1 | 3.38 | 4 | 3.33 | 3.97 | 3.42 | 2.68 | 3.64 | 3.37 | 3.44 | 3.18 | 0.59 | 0.09 | 0.78 | 0.26 | 0.43 | 0.16 |
| v0.2 | 3 | 3.42 (3.44, 3.41, 3.40) | 2, 1, 2 | 3.42 | 3.87 | 3.53 | 2.57 | 3.73 | 3.45 | 3.39 | 3.37 | 0.75 | 0.15 | 0.65 | 0.19 | 0.12 | 0.12 |
| v0.3 | 1 | 3.46 | 4 | 3.36 | 3.97 | 3.67 | 2.70 | 3.64 | 3.41 | 3.54 | 3.40 | 0.62 | 0.19 | 0.52 | 0.15 | 0.21 | 0.19 |

### Sealed books of v0.3 (nobody saw them during the v0.3 build; `docs/v0.3/HOLDOUT.md`)

| Book | Release | Runs | Mean (runs) | Strict | Leg | Flow | Spk | Cont | Var | Turn | Fid | Beat | Prop | Set | Hero | Tail | Lab | Rep |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| *Jataka Tales* | v0.2.0 | 2 | 3.46 (3.48, 3.44) | 1, 7 | 3.38 | 4.01 | 3.51 | 2.76 | 3.61 | 3.56 | 3.43 | 3.45 | 0.78 | 0.18 | 0.75 | 0.18 | 0.16 | 0.12 |
| *Jataka Tales* | v0.3 | 2 | **3.57** (3.59, 3.54) | 6, 4 | 3.30 | 4.05 | 3.59 | 2.96 | 3.68 | 3.62 | 3.71 | 3.59 | 0.58 | 0.11 | 0.73 | 0.23 | 0.18 | 0.10 |
| *Indian Why Stories* | v0.2.0 | 2 | 3.44 (3.44, 3.44) | 6, 5 | 3.49 | 4.00 | 3.68 | 2.71 | 3.57 | 3.48 | 3.39 | 3.19 | 0.75 | 0.21 | 0.64 | 0.11 | 0.15 | 0.10 |
| *Indian Why Stories* | v0.3 | 1 | 3.43 | 1 | 3.34 | 4.01 | 3.75 | 2.71 | 3.52 | 3.37 | 3.43 | 3.33 | 0.59 | 0.15 | 0.67 | 0.16 | 0.14 | 0.18 |
| *On a Piece of Chalk* (nonfiction) | v0.2.0 | 2 | 3.43 (3.49, 3.35) | 6, 2 | 3.52 | 3.98 | 3.75 | 2.93 | 3.44 | 3.38 | 3.44 | 2.99 | 0.48 | 0.23 | 0.48 | 0.14 | 0.16 | 0.16 |
| *On a Piece of Chalk* (nonfiction) | v0.3 | 1 | 3.37 | 3 | 3.40 | 3.94 | 3.68 | 2.92 | 3.52 | 3.10 | 3.45 | 2.95 | 0.45 | 0.22 | 0.46 | 0.14 | 0.23 | 0.15 |
| **Sealed fiction pooled** | v0.2.0 | 4 | 3.45 | 1, 7, 6, 5 | 3.44 | 4.00 | 3.60 | 2.74 | 3.59 | 3.51 | 3.41 | 3.30 | 0.76 | 0.19 | 0.69 | 0.14 | 0.16 | 0.11 |
| **Sealed fiction pooled** | v0.3 | 3 | **3.51** | 6, 4, 1 | 3.32 | 4.03 | 3.66 | 2.85 | 3.61 | 3.51 | 3.59 | 3.48 | 0.58 | 0.13 | 0.70 | 0.20 | 0.16 | 0.13 |

The first v0.3 run of each sealed book used `release/v0.3` at `f58801b`, before the last two fixes (#117, #118). The
second *Jataka Tales* run is the final journey on the final code (27 of its 28 pages judged).

### Other books (v0.2 only)

| Book | Release | Runs | Mean (runs) | Strict | Cont | Fid | Prop | Set | Hero |
|---|---|---|---|---|---|---|---|---|---|
| *Self-Reliance* (nonfiction) | v0.2 | 2 | 3.57 (3.55, 3.60) | 11, 8 | 3.33 | 3.68 | 0.27 | 0.13 | 0.38 |
| *Civil Disobedience* (nonfiction) | v0.2 | 1 | 3.53 | 11 | 3.34 | 3.47 | 0.30 | 0.14 | 0.27 |

## Speed, cost and tokens per run

From the edition records. "First page" is the first accepted page (often not page 1).

| Book | Release | Pages | First page | All pages | Cost | Tokens per page |
|---|---|---|---|---|---|---|
| 68-page tuning book | v0.1 | 60 of 60 | 298 s | 935 s | $1.72 | 176k |
| 68-page tuning book | v0.2 | 60 of 61 | 292 s | 882 s | $1.88 | 199k |
| 68-page tuning book | v0.3 | 61 of 61 | 296 s | 789 s | $1.98 | 206k |
| Two-tale book | v0.1 ⁶ | 22 of 22 | 1,358 s | 2,066 s | $0.87 | 212k |
| Two-tale book | v0.2 | 22 of 22 | 187 s | 447 s | $0.69 | 180k |
| Two-tale book | v0.3 (Gate 1, Gate 1b) | 22, 22 | 179 s, 245 s | 483 s, 676 s | $0.71, $1.03 | 180k, 280k |
| *Just So Stories* | v0.1.0 | 30 of 30 | 121 s | 427 s | $0.80 | 152k |
| *Just So Stories* | v0.2 (3 runs) | 34, 35, 29 | 189 s, 131 s, 104 s | 550 s, 464 s, 367 s | $0.99, $0.99, $0.80 | 170k, 163k, 160k |
| *Just So Stories* | v0.3 | 35 of 35 | 153 s | 456 s | $0.94 | 154k |
| *Jataka Tales* | v0.2.0 (2 runs) | 34, 28 | 428 s, 566 s | 799 s, 978 s | $1.06, $1.12 | 180k, 232k |
| *Jataka Tales* | v0.3 (2 runs) | 28, 28 | 463 s, 291 s | 857 s, — ⁵ | $1.18, $0.97 | 267k, 199k |
| *Indian Why Stories* | v0.2.0 (2 runs) | 41, 36 | 421 s, 267 s | 869 s, 605 s | $1.19, $0.90 | 163k, 137k |
| *Indian Why Stories* | v0.3 | 41 of 41 | 309 s | 679 s | $1.13 | 160k |
| *On a Piece of Chalk* | v0.2.0 (2 runs) | 33, 28 | 268 s, 139 s | 575 s, 609 s | $0.76, $0.73 | 127k, 144k |
| *On a Piece of Chalk* | v0.3 | 31 of 31 | 156 s | 473 s | $0.89 | 168k |

⁵ The MiniMax token plan stopped this run at page 18. One **Resume drawing** press finished it 121 s after the press.
⁶ This v0.1 run used MiniMax-M3 for the understanding step (a model A/B arm), which is slower.

Per page on the same six books, v0.3 used +16% tokens and +13% cost against v0.2 (pooled). The page step uses 96% of the
tokens. It went from 164k to 190k tokens per page with about the same number of turns (6.59 and 6.65 for each page call),
so each turn sends more text. The understanding and the plan steps together use less than 4%.

## How to update this file

Do these steps at each release, before the release pull request into `main`:

1. Make a fixture of every judged gate run of the release (`scripts/acceptance/judge/make_fixture.py`; see
   `scripts/acceptance/judge/fixtures/README.md`). Do not make a fixture of a private or copyrighted book.
2. Add the fixtures to `scripts/acceptance/judge/release-history.json` with the release version.
3. Run the command in "How we measure". Copy the new rows into "Details by book".
4. Add the speed, cost and token numbers from the edition records.
5. Add a column to "The releases at a glance".
6. Write "What got better" for the release, against the release before it: the numbers, the change that caused each
   one, what got worse and what was not measured.
7. Put the same comparison into the release notes (`docs/launch/RELEASE-NOTES-vX.Y.Z.md`, section "Metrics: what
   changed since vX.Y") and into the GitHub release.
