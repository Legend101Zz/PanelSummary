# v0.4 Step 3b: Free Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed-in member can make a manga of up to 10 pages with our key, and the site can never spend more than its daily budget on it.

**Architecture:** The job runner gets lanes with their own slots. One MongoDB row per UTC day holds what each free run may spend and has spent; one atomic update on it decides whether a run may start. All paid starts go through one module that claims the book, the person and the money together or not at all. Inside a free run the plan is cut to the pages the person has left, each accepted page is counted, and the day's budget is checked before every model call.

**Tech Stack:** as step 3a.

**Spec:** `docs/superpowers/specs/2026-12-18-v04-manga-site-design.md` (C1, C2, C10, 6.5). Frames: `B4BookFree`, `B4BookOutOfInk`, `B4BookOutMid`, `B4BookDayCap`, `B4KeyFree` (each with its `Phone` frame); exact values in the design note `step3-feed-and-key.md`, sections 9, 10, 13 and 14.

## Global Constraints

Those of `2026-12-22-v04-step3a-ready-for-makers.md`, and:

- 10 accepted pages for each account, for life. One free run started for each account each UTC day. A site-wide cap of $10 of recorded MiniMax cost each UTC day across all free runs; it counts every call (reading, planning, failed attempts, redraws). The day starts at 00:00 UTC. The site owner has no limit.
- A page that fails and is drawn again counts once, when it is accepted. Reading and planning count no page.
- A free run starts only when the day's budget left covers its estimated cost. There is no ceiling for one run.
- When the pages or the day's budget run out, the run stops like a provider stop: no new call starts, the drawn pages stay.
- The message about the day says when free pages come back, in the reader's local time.
- A member never sees a message about our MiniMax account (plan, credits, key).
- A change to `paidGuard`, `PaidButton` or `components/shelf/pickup.ts` needs a browser check before its review is closed.
- Every task of this plan that touches money is reviewed on `opus`.

## Decisions this plan carries

- Estimates for the budget use the dearest end of the measured range, so a started run does not run out of the day's money. The difference is given back when the run ends.
- A free manga is a whole, shorter manga: the plan is cut to the pages left (design 6.5). The frames that plan 18 pages and stop at 10 are older and lose. A run can still meet the end of the pages when an earlier stopped run is resumed; then "OUT OF INK!" shows on it.
- "Resume" and "Retry" of a free run are not a new start: they do not use up the day's one start, and they need pages left and budget left.
- The owner's lane is claimed first. A free run that is already drawing when the owner starts goes on; no new free run starts until the owner's is done.
- Reading a PDF (a parse job) costs no model call. It has its own two slots, so a long drawing never blocks an upload.
- The "Add my key" button is built here behind a flag, `ownKey: false`; step 3d turns it on.

## Review Focus

1. Two browser tabs, or twenty people, press "Generate manga" at the same instant when the budget covers one run: one run starts, and nobody loses their daily start for a run that did not. Owned by Tasks 2 and 3.
2. The runner is killed in the middle of a free run and starts again: no page is counted twice, the money already spent stays counted, and the run goes on. Owned by Task 4.
3. A free run that crosses 00:00 UTC: each call is counted on the day it was made. Owned by Task 2.
4. A person with 3 pages left and a 68-page book: the plan has 3 pages, and passes the plan checks. Owned by Task 4.
5. A member whose clock or time zone is far from UTC (India, UTC+5:30): the time shown for new free pages is right in their local time, and is "today" or "tomorrow" by their own calendar. Owned by Task 6.

---

### Task 1: Lanes in the runner

**Files:**
- Create: `backend/app/lanes.py`, `backend/tests/test_lanes.py`
- Modify: `backend/app/jobs/runner.py`, `backend/app/documents.py` (index `(lane, status, created_at)` on `generation_jobs`)

**Interfaces:**
- Produces (`app/lanes.py`):
  - `Lane = Literal["owner", "free", "own_key"]`
  - `SLOTS: dict[str, int] = {"owner": 2, "parse": 2, "own_key": 2, "free": 1}`; the order is the claim order.
  - `lane_filter(name: str) -> dict`: `parse` is `{"kind": "parse"}`; `owner` is a generate job whose lane is `owner` or `None`; the others match their lane.
  - `async claimable(name: str) -> bool`: always true, except `free`: false while any generate job of the owner lane is `queued` or `running`, and false while the setting `making` is not `open`. The runner reads the same `MAKING` as the API, so that closing making also stops new free runs; the waiting ones keep their place.
  - `async queue_ahead(job: GenerationJob) -> Optional[int]`: `None` unless the job is `queued`; else the number of running or earlier queued jobs of its lane, plus, for `free`, the owner's queued and running generate jobs.
- Changes: `claim_job(lane: str) -> GenerationJob | None`; `run_forever` keeps `running: dict[asyncio.Task, str]` and fills each lane up to its slots on every turn.

- [ ] **Step 1: Write failing tests**: the owner's job is claimed before an older free one; two owner jobs, one free, two own-key and two parse jobs can run at once and a third of each waits; a free job waits while an owner job is queued or running, and is claimed on the next turn after it ends; a job whose lease has run out is claimed again in its own lane; a waiting free job is not claimed while `MAKING` is `owner`, and is claimed after it is `open` again; `queue_ahead` is 2, 1, 0 for three free jobs and counts the owner's; a parse job is claimed while every drawing slot is taken.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Take the turn of `run_forever` out as `async fill_slots(running) -> bool` (true when it claimed something) so that the tests run it without the endless loop. Replace the step 3a test `test_the_runner_leaves_a_free_job_alone`.
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: the runner has lanes: the owner first, own keys, then one free run`.

### Task 2: The day's budget and the page counter

**Files:**
- Create: `backend/app/free_pages.py`, `backend/tests/test_free_pages.py`
- Modify: `backend/app/settings.py`, `backend/app/documents.py`, `backend/app/preflight.py`

**Interfaces:**
- Produces (settings): `free_pages_per_account: int = 10`, `free_runs_per_day: int = 1`, `free_daily_usd: float = 10.0`. `free_daily_usd = 0` closes the free lane.
- Produces (documents): `SpendDay` (collection `free_spend_days`): `id: str` (UTC day), `runs: dict[str, RunSpend]` with `RunSpend {estimate: float, spent: float, open: bool}` by edition id. `FreeStart` (collection `free_starts`): `id: str` (`accounts.google_id_code(google_sub)`, or the user id when the row has no Google id, then `:` and the UTC day), `count: int`, `expires_at: datetime` two days after that day began, with a TTL index. It is not on the user row on purpose: deleting the account and signing in again must not open a second start, or a loop of start, delete and sign in uses up the day's budget. `delete_account` leaves it alone.
- Produces (`app/preflight.py`): `high_cost(source_words: int, pages: int, *, reading: bool = True) -> float`: `(COST_PER_KWORD * kwords if reading else 0) + COST_PER_PAGE * pages`, times `COST_HIGH_FACTOR`. `estimate()` uses it for its high end; no number it returns changes.
- Produces (`app/free_pages.py`):
  - `utc_day(now) -> str`, `next_reset(now) -> datetime` (the next 00:00 UTC)
  - `pages_left(user: User) -> int` (never below 0)
  - `class Refusal(Exception)`: `code: str`, `message: str`, `resets_at: Optional[datetime]`
  - `async take_start(user: User, now) -> None` and `async give_start_back(user: User, day: str) -> None`
  - `async hold(edition_id: str, usd: float, now) -> bool`: opens or reopens the run in today's row, only when `committed + usd <= free_daily_usd`. For a run that is there already, its earlier spending stays and the hold is `spent + usd`.
  - `async spend(edition_id: str, usd: float, now) -> float`: adds to today's row (made when missing) and answers the day's recorded total.
  - `async settle(edition_id: str) -> None`: closes the run in every row where it is open.
  - `async spent_on(day: str) -> float`; `async committed_on(day: str) -> float` (`max(estimate, spent)` of the open runs plus `spent` of the closed ones)
  - `async count_page(user: User) -> None` (after a deletion only the Google id leads to the record)
  - `refusal(code, now) -> Refusal`: the exact sentence and `resets_at` of a code
- Codes and sentences (exact):

| code | message | resets_at |
|---|---|---|
| `FREE_PAGES_OUT` | You used your 10 free pages. | none |
| `FREE_RUN_TODAY` | You can start one free manga a day, and you started one today. | next reset |
| `FREE_DAY_BUDGET` | Free pages are used up for today. | next reset |
| `ONE_RUN` | You already have a manga being drawn. Wait until it is done, or stop it. | none |

  The "10" comes from the setting.

- [ ] **Step 1: Write failing tests.**
  - `test_twenty_holds_at_once_never_pass_the_cap`: `asyncio.gather` of 20 holds of $0.60 with a cap of $10: exactly 16 succeed and `committed_on(day) <= 10`.
  - `test_the_hold_becomes_the_real_cost`: hold 0.60, spend 0.10 + 0.15, `committed` is 0.60; `settle`: 0.25.
  - `test_spending_more_than_the_hold_counts`: hold 0.60, spend 0.80: committed 0.80.
  - `test_a_run_over_midnight`: hold at 23:50, spend 0.2 at 23:58 and 0.3 at 00:05: the first day has 0.2, the second 0.3.
  - `test_one_start_a_day`: two `take_start` at once: one works, the other is `FREE_RUN_TODAY` with `resets_at` at the next 00:00 UTC; `give_start_back` opens it again; the next day works.
  - `test_a_new_account_of_the_same_google_id_gets_no_second_start`: start, delete the account, sign in again with the same Google id: `FREE_RUN_TODAY`; the row holds no email, name, handle or user id.
  - `test_a_zero_budget_closes_the_lane`, `test_pages_left_is_never_negative`, `test_high_cost_equals_the_estimate`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `hold` makes today's row with an upsert of an empty one first, then does one `update_one` whose filter is an `$expr`: the sum over `$objectToArray: "$runs"` of `cond(open, max(estimate, spent), spent)`, leaving out this run, plus the new hold, is at most the cap. Money is compared after rounding to 6 places.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: the day's budget for free runs, and the free page counter`.

### Task 3: One door for every paid start

**Files:**
- Create: `backend/app/starts.py`, `backend/tests/test_starts.py`
- Modify: `backend/app/api/editions.py`, `backend/app/documents.py`, `backend/app/migrate.py`, `backend/tests/test_migrate.py`

**Interfaces:**
- Consumes: Tasks 1 and 2; `require_runner`, `lane_for` (step 3a Task 6); `write_fields` (step 3a Task 2).
- Produces (indexes): on `editions`, unique on `book_id` where `status` is one of `queued, understanding, planning, drawing, awaiting_plan_review` (name `one_open_edition_per_book`); on `generation_jobs`, unique on `(started_by, lane)` where `status` is `queued` or `running` and `lane` is `free` or `own_key` (name `one_run_per_person_and_lane`).
- Produces (`app/starts.py`):
  - `@dataclass Started: edition: Edition; job: GenerationJob; already_running: bool`
  - `async start_new(book, user, lane, edition: Edition, *, words: int, sections: int) -> Started`
  - `async start_again(edition, book, user, lane, message: str, *, before: Optional[Callable] = None) -> Started`: resume, approve and redraw. `before` runs after the edition is claimed and before the job exists (it resets the page of a redraw).
- Produces (API): a `Refusal` answers 409 with `detail = {"code", "message", "resets_at"}` (ISO text or `null`). `GenerateBody` gains `lane: Optional[Literal["free"]]`, which must fit `lane_for(user)` (422 `"This lane is not open to you."`). Step 3d adds `own_key`.
- Produces: `python -m app.migrate step3 [--apply]`. In this task it only counts: `books_with_two_open_editions` (must be 0 before the new release starts, or the index cannot be built) and `people_with_two_open_runs`. Step 3c adds to it.

- [ ] **Step 1: Write failing tests.**
  - `test_ten_starts_at_once_make_one_run`: ten parallel `POST /books/{id}/editions` by one owner of the book: one edition, one job, every answer 200 with the same edition id, nine of them `already_running`.
  - `test_ten_resumes_at_once_make_one_job`; the same for approve and redraw; for a resume beside a new start on the same book.
  - `test_one_free_run_per_person_over_two_books`: two books, both pressed at once: one starts, the other is 409 `ONE_RUN`, its edition row is gone, and the start of the day is used once.
  - `test_a_refused_start_leaves_no_trace`: for each code of Task 2: no edition, no job, no hold, no start used, and the pages of a redraw are unchanged.
  - `test_a_start_that_crashes_gives_everything_back`: the job insert raises.
  - `test_an_edition_whose_job_never_came_can_be_resumed`: status `queued` with a `job_id` of no row.
  - `test_the_owner_has_no_limits`: the site owner starts three books in a row with `FREE_DAILY_USD=0`.
  - `test_the_estimate_that_is_held`: a member with 10 pages left and 5,794 words: `high_cost(5794, 10)`; a resume with 4 pages to go and the reading done: `high_cost(5794, 4, reading=False)`.
  - `test_cancel_of_a_queued_free_run_settles_it`.
  - Four cases from the review of step 3a (`_stop_without_a_job` in `api/editions.py` cancels an edition that says it is at work, has no job and was not written for a minute):
    - `test_a_start_that_wakes_up_after_a_stop_makes_no_job`: a new start, an approve, a resume and a redraw, each held for over a minute before its job is inserted, while Stop answers 200: no job is made, nothing is drawn, no hold is left, the answer is 409 (404 when the edition is gone).
    - `test_the_same_after_the_job_was_inserted`: held between the job's insert and the last write: the job does not stay, and the edition stays `cancelled`.
    - `test_stop_reaches_a_job_that_is_not_linked`: a queued or running job of the edition is stopped whatever the age of the edition's last write.
    - `test_stop_leaves_a_fresh_resume_alone`: a resume links its new job while Stop is looking: Stop answers 409 and the new job stays. It must fail when the `job_id` filter of the conditional write is taken out.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Order: checks that need no write; `take_start` (new free runs only); `hold`; claim the edition (insert, or a compare-and-set on `_id`, `status` and `job_id`); insert the job under an id made beforehand. Any failure undoes the earlier steps in reverse. A `DuplicateKeyError` on the edition is "already running": answer with the running one. On the job it is `ONE_RUN`.
- [ ] **Step 4: The newest-part 409.** Only the book's owner can start a run on it (step 3a Task 6), so "per writer" and "per book" are the same: write the test that shows it (`test_nobody_else_can_make_a_newer_part`), and change nothing.
- [ ] **Step 5: Run the backend suite.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: every paid start goes through one door, together or not at all`.

### Task 4: The free run itself

**Files:**
- Modify: `backend/app/jobs/generate.py`, `backend/app/jobs/runner.py`, `backend/app/preflight.py`, `apps/agent-worker/src/replay/handler.ts`, `apps/agent-worker/test/replay-worker.test.ts`
- Create: `backend/app/jobs/free_run.py`, `backend/tests/test_free_run.py`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces (`app/jobs/free_run.py`):
  - `class FreeRun`: made with the job, or `None` for another lane. `async before_call() -> None` raises `ProviderStop` when the day's recorded total has reached the cap; `async after_call(receipt) -> None` records the cost; `async page_accepted() -> None`; `async left() -> int`.
  - `FREE_STOPS = ("FREE_PAGES_OUT", "FREE_DAY_CAP")`; both are stored in `Edition.provider_stop` as `{code, at, stage, page, resets_at}`.
- Produces (`app/preflight.py`): `free_plan_pages(words: int, sections: int, left: int) -> Optional[dict]`: `None` when `left` is at least the maximum of the page budget, else `{"min": min(minimum, left), "max": left, "target": left}`.
- The plan goal already accepts `input.pages` (`apps/agent-worker/src/goals/adaptation-plan.ts`, `parseInput`). No goal, skill or prompt changes.

- [ ] **Step 1: Write failing tests** (with the fake worker of `test_generate_journey.py`):
  - `test_a_free_plan_is_cut_to_the_pages_left`: 3 left: the plan call's payload has `pages == {"min": 3, "max": 3, "target": 3}`; 10 left on a small book whose budget is below 10: no `pages` key; the owner lane: never a `pages` key.
  - `test_each_accepted_page_counts_once`: a page that fails once and is then accepted counts 1; a page that fails twice counts 0; a job that is claimed again after its lease ran out counts no page again.
  - `test_a_run_with_no_pages_left_stops_before_it_reads_the_book`: no worker call at all, `FREE_PAGES_OUT`.
  - `test_resuming_with_two_pages_left_draws_two`: 4 pages pending, 2 left: two more accepted in page order, then `FREE_PAGES_OUT`, the other two `pending`.
  - `test_the_day_cap_stops_a_run`: the cap is reached after the third page: no call starts after it, the calls that are going end and are counted, the drawn pages stay, code `FREE_DAY_CAP` with `resets_at`.
  - `test_every_call_is_counted`: reading, plan, failed attempts and pages: the day's total equals the edition's `totals.cost_usd`.
  - `test_a_call_with_no_answer_is_counted_at_its_dear_price`: the worker's answer never arrives (time-out, connection lost, a crash of the runner is the exception and is said in the report): the money may be spent, so the day's row gets the dear end of what such a call costs (from the numbers in `preflight.py`), marked in the job's events as an estimate. The edition's `totals.cost_usd` stays what the receipts say.
  - `test_the_budget_is_checked_before_every_attempt`: `_call` in `generate.py` tries again by itself: the check stands inside that loop.
  - `test_a_run_that_crosses_midnight`: it goes on without a hold in the new day, each call is counted on its own day, and the check before each call holds the new day's cap too.
  - `test_the_end_of_a_run_settles_it`, for each ending: complete, failed, stopped, cancelled, crashed, book deleted. The hold is settled BEFORE the edition leaves its "at work" status: `hold` and `settle` know only the edition, and a late `settle` would close the hold of a fresh resume (`app/starts.py` builds on this). A run whose lease was lost settles nothing: it is claimed again.
  - `test_a_receipt_without_a_cost`: the worker can answer with no `cost_usd` (`BAD_INPUT`, `WORKER_ERROR`): it counts as 0.0 and nothing raises.
  - `test_the_check_reads_the_day_each_time`: the check before a call reads `spent_on(today)`, never the last answer of `spend`.
  - `test_a_full_worker_ends_the_run_once`: the 30 minutes of waiting for a place are the job's, not each call's: when one call gives up, the others stop, as `breaker` does (22 pages took 6.2 times the limit).
  - `test_a_database_error_while_waiting_is_not_the_end`: `_look` logs the type of the error and looks again; at the start of a run a `pending` page that stands at the attempt limit is lowered by one, a `drawing` one is left alone (a page that ends the runner must not be asked for ever).
  - `test_a_dropped_call_counts_as_sent`: `_NoMoreCalls` carries `sent` as `JobCancelled` does.
  - `test_a_database_error_in_the_claim_does_not_end_the_runner`: the loop of `runner.py` logs its type and goes on after a short pause; the runs at work go on.
  - `test_our_account_is_never_named_to_a_member`: a `PROVIDER_LIMIT` refusal of a free run: job events, job error and `edition.error` hold no "MiniMax", "plan", "credits", "key" or provider text. The provider's text is stored only in `provider_stop.message` (which Task 5 hides).
  - In the replay worker: with `input.pages.max = 3` the answer is the first 3 pages of the saved plan, with the claims of the other pages in `omitted` with a reason; without it nothing changes.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `_give_back` gets `"status": "drawing"` in its filter. The sentence of `FREE_AGAIN_TODAY` in `free_pages.py` becomes `"You continued a free manga {goes_on} times today. Try again tomorrow."`. `run_generate_job` asks `FreeRun` in three places only: before a call, after a receipt, after an accepted page. In the drawing stage a page takes one of `left()` tickets before its first call and gives it back when it fails. The words for a free run, in place of `provider_stop_message`: `"PanelSummary could not draw right now. The pages drawn so far stay. Try again later."`
- [ ] **Step 4: A cut plan must pass the plan checks.** Run the plan goal's own submit tool (no model) on a plan of 3 pages made from the saved understanding of `happy-prince-two-tales`, with the other claims in `omitted`: accepted. Keep it as a test in `apps/agent-worker/test/`.
- [ ] **Step 5: Run** the backend suite and `apps/agent-worker` `npx tsc --noEmit && npx vitest run`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: a free run plans what is left, counts its pages and stops at the day's budget`.

### Task 5: What the screens are told

**Files:**
- Modify: `backend/app/api/auth.py`, `backend/app/api/library.py`, `backend/app/api/editions.py`, `backend/app/api/status.py`, `backend/app/free_pages.py`
- Test: `backend/tests/test_free_views.py` (new), `backend/tests/test_status.py`

**Interfaces:**
- Produces:
  - `GET /auth/me`: `"free": {"limit": 10, "used": n, "left": m, "goes_on_left": k, "resets_at": iso} | null`, `goes_on_left` being how often a stopped manga can still be continued today (`FreeStart.again`), (`null` for a guest and for the site owner).
  - `GET /books/{id}/preflight`: `"free": {"pages": p, "can_start": bool, "code": str | null, "message": str | null, "resets_at": iso | null} | null`. `pages` is what this run would draw at most: `min(left, estimated_manga_pages.high)`.
  - An edition: `"lane": "owner" | "free" | "own_key" | null` for those who may edit it, else `null`. `GET /editions/{id}`: `"queue": {"ahead": n, "closed": bool} | null`: for a queued job, and for a free one that a runner left on "running" (its lease ran out) while making is closed; `closed` is true for a free job while `making` is not `open`. Settings are read once, so closing making means a restart: a free run at work is cut there, keeps its pages, and must not say "drawing" for ever.
  - `provider_stop` of a free run, for anyone but the site owner: `{code, at, stage, page, resets_at}` only; the codes `PROVIDER_LIMIT`, `PROVIDER_AUTH` and `PROVIDER_UNAVAILABLE` become `"FREE_NOT_WORKING"`. `GET /editions/{id}/receipts` of a free run, for a member: no `provider_error`, `error`, `last_output_excerpt` or `cost_basis`. `provider_stop.message` holds the provider's own text: it is never in a member's answer. An `error` that a member reads begins with no Python class name ("RuntimeError: plan failed after 2 attempts: ..."); `failedStage` in `frontend/lib` reads that text today, so give the stage a field of its own (`failed_stage`) and keep the text for the site owner.
  - `GET /status` for the site owner: `"free_today": {"day", "spent_usd", "held_usd", "cap_usd", "runs"}`.

- [ ] **Step 1: Write failing tests** for each line above, each as a guest, the writer, another member and the site owner. One test walks every JSON answer a member can get after a free run was refused by the provider and finds none of: "MiniMax" (except in `policy` and the cost basis of the estimate), "Token Plan", "credits", "invalid api key".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: the screens are told about free pages, the line and why a free run stopped`.

### Task 6: The book page with free pages

**Files:**
- Create: `frontend/components/book/FreePages.tsx` (+ CSS, test), `frontend/components/ui/TickMeter.tsx` (+ CSS, test), `frontend/lib/localTime.ts` (+ test)
- Modify: `frontend/lib/api.ts`, `frontend/lib/words.ts`, `frontend/lib/features.ts` (`ownKey: false`), `frontend/components/book/EstimateCard.tsx`, `RunPanel.tsx`, `pageState.ts`, `bookLogic.ts`, `phoneBar.ts`, `frontend/app/(app)/books/[id]/page.tsx`, `frontend/components/ui/Notice.tsx` (an optional `icon`)

**Interfaces:**
- Consumes: Task 5.
- Produces:
  - types `FreeState`, `FreeStart`, `Lane` and `StopCode` in `lib/api.ts`; `ApiError.code?: string` and `ApiError.resetsAt?: string` from the structured detail.
  - `backAt(iso: string, now: Date, timeZone?: string): string` → `"today at 5:30 am"` or `"tomorrow at 5:30 am"`, by the reader's own calendar and hour format.
  - `TickMeter({ left, limit })`: `role="img"`, `aria-label="6 of 10 free pages left"`; frame values in the design note, section 10.
  - `bookPageState` gains `"queued"` and `"ink"` (out of pages, or the day's budget used).
- Words (exact; `{n}` from the server):

| where | words |
|---|---|
| Estimate, row 1 | **Uses up to {n} of your free pages.** (one left: "Uses your last free page.") |
| Estimate, row 1, when the book would get more pages | This is a short manga of the whole book. |
| Estimate, row 1, with `ownKey` on | With your own key it gets about {low} to {high} pages. |
| Estimate, foot | Free pages cost you nothing. |
| Before Generate, a member | The text of the book and pictures of its drawn pages go to MiniMax, an AI service. |
| Before Generate, a member whose book is public | New manga are public: anyone can find them on this site. "Keep private" changes that. |
| Who pays | Draw with **Free pages, {left} of {limit} left** · Change in Settings (the link only with `ownKey` on) |
| Who pays, site owner | Draw with **PanelSummary's key** |
| Waiting | **In line: {n} books ahead of yours.** · **In line: 1 book ahead of yours.** · **In line. Yours is next.** and "You can close this page. Your place is kept." |
| Waiting while making is closed (`queue.closed`), also for a run that was cut by it | **Making new manga is closed right now.** and "You can close this page. Your place is kept." |
| Out of pages | OUT OF INK! · **You used your 10 free pages.** · with `ownKey`: Add your own key to keep drawing. |
| Out of pages in a run | **Your free pages ran out after page {p}.** · The {p} pages drawn so far stay. The other {q} wait. |
| Day's budget used | OUT OF INK! · **Free pages are used up for today.** · They come back {backAt}. · You still have {n} free pages. We share a daily limit across everyone, and today's is gone. |
| One a day | **You started a free manga today.** · You can start the next one {backAt}. |
| Continued five times today | **You continued a free manga {n} times today.** · You can continue {backAt}. The pages drawn so far stay. |
| Another manga of theirs at work (`ONE_RUN`) | the server's sentence (`message`), and the link "See my shelf" |
| Not working (`FREE_NOT_WORKING`) | **PanelSummary can't draw right now.** · The pages drawn so far stay. Try again later. |

- [ ] **Step 1: Write failing tests**: `backAt` for `2026-12-23T00:00:00Z` seen from Asia/Kolkata at 23:30 local on 22 December ("tomorrow at 5:30 am"), at 03:00 local on 23 December ("today at 5:30 am"), and from America/Los_Angeles; each row of the table rendered in its state; the owner's page has none of the free words and its estimate is unchanged; "Generate manga" is not there when `free.can_start` is false, and the reason is in its place; in every state there is exactly one orange control.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The start check, `PaidButton` and its guard do not change. A 409 with a `code` is a refusal: the page reads the preflight again and shows that state.
- [ ] **Step 4: Run** the frontend suite. Extend `scripts/look/press-check.mjs` and `book-check.mjs` with the member's states (faked answers for each code), then run `--only book,press` and look at each state at 390 px and 1440 px, light and dark.
- [ ] **Step 5: Commit** `feat: the book page shows free pages, the line and OUT OF INK`.

### Task 7: The other screens for a member who can make manga

**Files:**
- Modify: `frontend/lib/words.ts`, `frontend/components/shelf/pickup.ts`, `spine.ts`, `ShelfScreen.tsx`, `views.ts`, `AddBookScreen.tsx`, `MakeSoon.tsx`, `UploadPanel.tsx`, `useUploadFlow.ts`, `frontend/components/reader/Reader.tsx`, `frontend/components/settings/chapters.ts`, `SettingsScreen.tsx`, `frontend/components/landing/LandingScreen.tsx`, `frontend/components/shell/nav.ts`, `frontend/components/account/SignInDialog.tsx`
- Create: `frontend/components/settings/ModelPanel.tsx` (+ CSS, test)

**Interfaces:**
- Consumes: Tasks 5 and 6.
- Produces: the Settings chapter id `"model"`, titled "Model and key", after Drawing, at `/settings#model`; in this plan it holds the meter and two sentences. `me.making` picks the words for people who cannot make manga.

- [ ] **Step 1: Write failing tests** for the exact words and states:
  - Sign-in: title "Sign in to make your own manga"; body, with `making === "open"`: "Sign in to save manga to your shelf and make your own. **You get 10 free manga pages.**"; otherwise today's words. "Save" and "share" are named only when their flags are on.
  - With `making === "owner"`: "Making new manga is closed right now." in place of "Making your own manga opens soon.", and "Until it opens, read the public manga."
  - Settings, "Model and key": the meter, "Free pages are drawn with our key." and, with `ownKey` on, "When they run out, add your own key to keep drawing."
  - The shelf: a queued run's spine says "In line"; a stopped free run's volume says why in one line, with no "MiniMax", and offers "Resume drawing" only when the server would accept it, else "Book page"; a member with books has the heading "My shelf" and "Add a book".
  - Upload: 429, 503 and 403 show the server's sentence with no "Try another PDF" after it.
  - Upload, before a PDF is chosen, for a member: "Nothing goes to anyone else until you press Generate. Then the text of your PDF goes to MiniMax, an AI service." and "If you remove a book after it was drawn, we keep it without your name. Nobody can open it." with a link to the Privacy page.
  - The site owner has "Stop drawing" on the page of a member's book that is waiting or being drawn (the API allows it since step 3a), and no other making control there.
  - The reader's stopped page uses the same words as the book page.
  - The guest's rail and phone tab have "Make your own manga"; pressed as a guest it opens `/upload`, which asks to sign in and comes back to `/upload`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A change in `pickup.ts` runs `pickup-check.mjs` before the review closes.
- [ ] **Step 4: Run** the frontend suite and `--only shelf,visitor,settings,upload,account,reader,pickup`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: members can make manga from every screen`.

### Task 8: The Privacy page, the fixtures and the notes for going live

**Files:**
- Modify: `frontend/lib/words.ts`, `frontend/components/privacy/PrivacyScreen.test.tsx`, `frontend/scripts/seed-fixture.ts`, `scripts/look/session.mjs`, `scripts/look/README.md`, `start.sh`, `README.md`
- Create: `docs/v0.4/STEP3-GO-LIVE.md`

**Interfaces:**
- Produces: fixture states `free-ready`, `free-queued`, `free-out`, `free-out-mid`, `free-day` for the sample writer; `signInAs(context, "writer")`; `./start.sh` starts a local stack with `MAKING=open`. The README's `MAKING` row no longer says that members' drawing waits. Also in the go-live notes: the live MongoDB is 6.0 or newer (the two unique indexes of Task 3 use `$in` in a partial filter). Also: before going back to the release before lanes, cancel the free jobs that are queued (its runner takes any lane, with no budget); closing making is a restart of both services and cuts a free run at work, which goes on when making opens again; the live `AGENT_MAX_CONCURRENCY`. The seeded editions "at work" get a lane and a lease that ends, or they keep the free lane closed on a local stack.

- [ ] **Step 1: Privacy.** Change, and pin in the test: the sentence that the count of free pages is zero for everyone for now becomes `how many free pages you used, the last day you added books and how many you added that day`; a sentence for the daily start: `On a day you start or continue a free manga, or try to, we also keep the one-way code made from your Google account id with that date and how often you did, for up to three days, so that a new account does not get more that day.` (read the TTL in the code before you pin the number; a start that was given back leaves its row with 0); "Today only the site owner can add books and make manga." goes; the MiniMax paragraph says `When you make a manga, PanelSummary sends the text of your book and pictures of its drawn pages to MiniMax.` and keeps `It never gets your name, email address or anything else from your Google account.`; a sentence for the day's list: `For each day we also keep how much each free manga cost us, by the manga's number, not by your name. This list stays when the manga or the account is deleted.` The review checks every sentence against the code.
- [ ] **Step 2: The whole journey on the replay worker.** As the sample writer: add a PDF, see the estimate, press Generate, watch it wait behind an owner's run, get a manga of 10 pages, see 0 of 10 left, try another book, see OUT OF INK. Take pictures at 390 px and 1440 px for the owner.
- [ ] **Step 3: The go-live notes.** The settings and their defaults (`MAKING`, `FREE_PAGES_PER_ACCOUNT`, `FREE_RUNS_PER_DAY` (keep it at 1: the sentence says "one"; close the lane with `FREE_DAILY_USD=0`), `FREE_GOES_ON_PER_DAY`, `FREE_DAILY_USD`, `UPLOADS_PER_DAY`, `MIN_FREE_DISK_GB`), which of the two services reads each one (`MAKING` is read by both from now on, and must be the same in both), the check `python -m app.migrate step3` before the new release starts and before `step2` (with two open editions of one book neither the API nor the runner starts: `E11000 ... one_open_edition_per_book`; what the operator then does is in Task 3's report), the order (deploy with `MAKING=owner`, check, the owner has changed the MiniMax key, then `MAKING=open`), and how to close making at once (`MAKING=owner`, or `FREE_DAILY_USD=0`, and a restart).
- [ ] **Step 4: Run** every suite and the full look set. Expected: all pass.
- [ ] **Step 5: Commit** `docs: the Privacy page, the fixtures and the go-live notes for free pages`.

## Before the pull request

- [ ] Whole-pull-request review on `opus`: money first (can any path start a call outside the budget or the page count?), then privacy, then the screens. One fix wave, one scoped re-review.
- [ ] CI green; merge into `release/v0.4`; `main` unchanged.
