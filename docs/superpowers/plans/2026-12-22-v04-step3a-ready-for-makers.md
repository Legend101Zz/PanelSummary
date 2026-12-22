# v0.4 Step 3a: Ready for Makers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the server and the screens safe for people other than the site owner to add books, and make "Delete my account" do and say what the owner decided.

**Architecture:** Every write in a route becomes a guarded update that can never bring a deleted row back. Uploads are read in blocks and limited per person. A deleted person's processed books move to a separate collection that no route reads, so no access rule can ever show them. One setting, `MAKING`, decides whether members can make manga; it stays `owner` until step 3b has given the runner its lanes.

**Tech Stack:** Python 3.12, FastAPI 0.115, Beanie 1.27 / MongoDB (7 in CI, 8 live), pytest. Next.js 15.5 App Router, React 19, CSS Modules, vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-v04-manga-site-design.md` (sections 4, 6.3, 6.5, 7). Two owner decisions of 2026-12-22 change it: a deleted member's processed books are kept with no owner and are seen by nobody (the PDF file too), and a one-way record of the free pages used outlives the account.

This is the first of four plans for step 3: 3a (this one), 3b free pages, 3c feed and Save, 3d your own key. Each is one pull request into `release/v0.4`.

## Global Constraints

These hold for all four plans.

- All work goes to `release/v0.4` through pull requests. Never push to, merge into or open a pull request into `main`: `main` deploys to the live site.
- Commits: author `Legend101Zz <96632943+Legend101Zz@users.noreply.github.com>`. No `Co-Authored-By` line and no AI attribution anywhere (commit messages, pull requests, code comments).
- The repository is public. No secret, no real email address, no real person's name, no absolute machine path. Test people: `Sample Owner` (`owner@example.test`, `sample_owner`), `Sample Reader` (`reader@example.test`, `sample`), `Sample Writer` (`writer@example.test`, `writer`).
- Log lines about people carry the user id only: no email, no name, no handle, no token.
- No new Python dependency and no new frontend runtime dependency.
- Never change the page art, the renderer (`packages/manga-render`), the goals or the prompts (`apps/agent-worker/src/goals`, `apps/agent-worker/src/skills`).
- No real model call. Never press a paid button against a stack that can reach MiniMax; never run `scripts/acceptance/*`. Local stacks use the replay worker and the fixture database.
- `Document.save()` in Beanie is an upsert. A row that somebody may delete is written with `update_one` and its `matched_count` is checked.
- A person who may not see a book gets 404, never 403. A control a person cannot use is not shown.
- The Privacy page must stay true. A change to what is collected, kept, shared or deleted changes `PRIVACY_SECTIONS` and `PRIVACY_UPDATED` in `frontend/lib/words.ts` in the same pull request.
- Test hooks that keep working in the maker's view: one button containing "Generate manga" on the book page; "Retry failed pages"; `input[type=file]` on `/upload`; the text "could not be drawn"; the "Sources" button and `#source-drawer`; URLs `/upload`, `/books/{id}`, `/books/{id}/read?edition=&page=`.
- Look rules: tokens `--app-*` only; orange for the one main action of a screen; focus ring `3px solid var(--app-focus)` offset 3px; targets at least 44 px; sentences at least 16 px, labels at least 14 px; light and dark; checked at 390 px and 1440 px. Paid buttons are `PaidButton` with an `again` line. Words live in `frontend/lib/words.ts`.
- Plain words on screen: short sentences, everyday words. Copy quoted in a plan is exact.
- Until step 3 is live nothing on the live site may say "You get 10 free manga pages."

## Decisions this plan carries

- "Processed" means the book has at least one edition with reading notes (an `EditionArtifact`). A book that was only uploaded, or whose PDF could not be read, is deleted with the account as before: it holds no result to reuse.
- Kept books leave `library_books`. A `None` owner already means "the site owner's private book", and two kept copies of one PDF would break the unique index on `(owner_id, pdf_hash)`.
- A kept book holds no file name: a file name can name a person. The book's own title stays in its text, the notes and the pages: it comes from inside the PDF, never from the file name (`pdf_source.py` reads a file named by its hash).
- The site owner may read, hide and stop a member's manga, and may not start a paid run on it. That keeps "whose money" answerable from the book alone.
- An upload limit per person and a free-disk floor protect the server, because kept PDFs are never removed by a member.

## Review Focus

1. An upload that arrives while the same person's account is being deleted: no book, no job and no session of that person is left behind. Owned by Task 3.
2. Two people hold one PDF and one of them deletes the account: the other's book, pages and PDF still open. Owned by Task 4.
3. A deleted person's kept book tried by its old id, its edition id, its job id and its PDF page, as a guest, a member, the old handle's new holder and the site owner: 404 on all of them. Owned by Task 4.
4. A 60 MB upload, and a file larger than the limit sent with no length header: memory does not grow by the size of the file, and the second is refused before it is all read. Owned by Task 3.
5. A phone that loses its connection while `/auth/me` or a page loads: the screen says so within 20 seconds, not never. Owned by Task 7.

---

### Task 1: The three small repairs on what is live

**Files:**
- Modify: `frontend/middleware.ts`, `frontend/components/shelf/stand.module.css`, `frontend/components/shelf/shelf.module.css`, `frontend/components/shelf/Stand.tsx`, `frontend/components/shelf/volume.module.css` (or `Lamp.module.css`), `scripts/look/shelf-check.mjs`, `scripts/look/run-set.mjs`, `scripts/look/README.md`
- Test: `frontend/middleware.test.ts` (new)

**Interfaces:**
- Produces: `run-set.mjs --only book` runs every check whose script is `book-check.mjs` (today they can only be named one by one). Later tasks use it.

- [ ] **Step 1: Write the failing test** `middleware.test.ts`, with `NODE_ENV` stubbed to `production`:

```ts
it("answers 404 from the same address the request came in on", () => {
  const request = new NextRequest("http://localhost:3100/dev/components", { headers: { "x-forwarded-proto": "https", host: "panels.example.test" } });
  const response = middleware(request);
  expect(response.status).toBe(404);
  const target = new URL(response.headers.get("x-middleware-rewrite")!);
  expect(target.origin).toBe(request.nextUrl.origin);
  expect(target.pathname).toBe("/_not-found-dev-gallery");
});
```

  Add a second case with `new NextRequest("https://localhost:3100/dev/components")` whose `nextUrl.protocol` is set to `http:`: the rewrite follows `request.nextUrl`, not `request.url`.
- [ ] **Step 2: Run it.** `cd frontend && npx vitest run middleware.test.ts`. Expected: the second case fails.
- [ ] **Step 3: Rewrite from a clone** of `request.nextUrl` with only `pathname` changed. Then prove it on a production build: `npm run build`, `next start` on a free port, `curl -s -o /dev/null -w '%{http_code}' -H 'X-Forwarded-Proto: https' http://127.0.0.1:<port>/dev/components` prints `404`.
- [ ] **Step 4: The lifted book's tag and the lamp.** On the fixture stack (`--state done`), as a guest at 1440x900 and 1440x1100, light and dark, with one book on the stand: hover and focus the spine and take a picture. If the "Finished · 18 pages" tag overlaps the lamp's box, keep the tag inside the stand and away from the lamp: the tag moves to the side of the spine that is farther from the lamp. Add a case to `shelf-check.mjs` that fails when the tag's box and the lamp's box intersect. If they no longer overlap at any of these sizes, add only the case.
- [ ] **Step 5: Task 20's four minors.** N3: the 46 px default for `--drop` moves from `.stand` to `.standCol` and `.emptyMain`, so a stand elsewhere gets none. N1: the first-run row constant is 360 px, and the header constant counts the key notice when it is shown. N2: `shelf-check.mjs` measures the "middle" case also at 821 px and at 1100 px wide, and on the first-run page. N4: correct the comment at `Stand.tsx:19-20`.
- [ ] **Step 6: Run** `npx tsc --noEmit && npx vitest run` and `node scripts/look/run-set.mjs --only shelf,errors --jobs 2`. Expected: all pass.
- [ ] **Step 7: Commit** `fix: the dev gallery answers 404 behind the proxy, and the shelf's small repairs`.

### Task 2: No write in a route can bring a deleted row back

**Files:**
- Create: `backend/app/writes.py`, `backend/tests/test_writes.py`
- Modify: `backend/app/api/library.py`, `backend/app/api/editions.py`, `backend/app/jobs/parse.py`, `backend/app/access.py`

**Interfaces:**
- Produces (`app/writes.py`): `class RowGone(Exception)`; `async write_fields(document: Document, **fields) -> None`: sets the attributes and runs `update_one({"_id": document.id}, {"$set": fields})`; raises `RowGone` when nothing matched. Values that are Pydantic models are dumped first.
- Produces (`app/access.py`): `async owner_missing(book: LibraryBook) -> bool`: true when `owner_id` is set and no user row has it. The loaders `book_for_read`, `_edition_and_book` and `job_for_read` answer 404 for such a book to everyone, the site owner included. `books_for` is unchanged; `library.list_books` leaves out a book whose owner is missing from `owners_of`.

- [ ] **Step 1: Write failing tests.**
  - `test_write_fields_updates_and_never_inserts`: a deleted row raises `RowGone` and `count_documents` stays 0.
  - `test_no_route_or_job_saves_a_whole_document` (static): no `.save()` call in `app/api/*.py` or `app/jobs/*.py`. `app/samples.py` is allowed: it writes only the site owner's own sample.
  - `test_a_route_whose_row_was_deleted_answers_404`, one case each for `visibility`, `cancel`, `resume`, `redraw`: the row is deleted between the loader and the write (monkeypatch the loader to delete after loading). The answer is 404 and nothing is inserted.
  - `test_a_book_whose_owner_row_is_gone_is_not_there`: 404 on `/books/{id}`, `/editions/{id}`, `/jobs/{id}` and absent from `/books?scope=public`, for a guest, a member and the site owner.
- [ ] **Step 2: Run them.** `cd backend && TEST_MONGODB_URL=mongodb://127.0.0.1:27028 .venv/bin/python -m pytest tests/test_writes.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** Replace every `save()` in the two route files and in `parse.py`. `BookSource` in `parse.py` is written with `update_one(..., upsert=True)` only after the book row is known to exist, and is removed again when the following book update raises `BookGone` (as today). `RowGone` in a route becomes 404 with the loader's own sentence.
- [ ] **Step 4: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `fix: a route never brings a deleted row back, and a book without its owner is not shown`.

### Task 3: Uploads: read in blocks, limited, and safe against a deletion

**Files:**
- Modify: `backend/app/api/library.py`, `backend/app/settings.py`, `backend/app/documents.py`
- Create: `backend/app/uploads.py`, `backend/tests/test_uploads.py`

**Interfaces:**
- Consumes: `write_fields` (Task 2).
- Produces (settings): `uploads_per_day: int = 5`, `min_free_disk_gb: float = 5.0`. The site owner has no daily limit.
- Produces (`User`): `upload_day: Optional[str] = None` (UTC day `YYYY-MM-DD`), `uploads_that_day: int = 0`.
- Produces (`app/uploads.py`):
  - `BLOCK = 1024 * 1024`
  - `async measure(file: UploadFile, max_bytes: int) -> str`: reads in blocks, checks the first four bytes, returns the SHA-256 hex and leaves the file at position 0. Raises `UploadRefused(413 | 400, sentence)` as soon as the limit is passed or the first bytes are wrong.
  - `async store(file: UploadFile, path: Path) -> None`: copies in blocks to a `.part` file in a thread, then `os.replace`. Does nothing when the file is there.
  - `async take_upload(user: User, now: datetime) -> None`: one atomic update that counts this upload; raises `UploadRefused(429, "You can add 5 books a day. Try again tomorrow.")` with the number from the settings.
  - `def room_on_disk(folder: Path) -> bool`.

- [ ] **Step 1: Write failing tests.**
  - `test_a_large_upload_is_not_read_into_memory`: a fake `UploadFile` that yields 60 blocks of 1 MB and records the size of every `read()`; no read asks for more than `BLOCK`, and `read()` with no size is never called.
  - `test_a_file_over_the_limit_is_refused_early`: 413 "PDF too large (max 60 MB)" after at most `limit + BLOCK` bytes.
  - `test_the_sixth_book_of_a_day_is_refused`: 429 with the sentence above, no book row, no job and no new file; an upload of a PDF the person already holds is `cached` and is not counted; the next UTC day it works again; the site owner's sixth works.
  - `test_ten_uploads_at_once_count_exactly`: `asyncio.gather` of ten different PDFs gives five books.
  - `test_a_full_disk_refuses`: with `room_on_disk` false, 503 "PanelSummary has no room for new books right now. Try again later."
  - `test_an_upload_during_the_deletion_of_the_account_leaves_nothing`: the user row is deleted right after the book insert (monkeypatch). The answer is 401 "Sign in first." and no book, job, source or unused PDF of that person is left.
  - `test_the_pdf_is_there_after_another_person_deleted_theirs`: the other person's deletion removes the shared file between `store` and the insert; after the upload the file exists.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Order in the route: `require_maker`, name check, `measure`, cached answer, `room_on_disk`, `take_upload`, `store`, insert the book, `store` again (it repairs a file that was removed in between), insert the job, write the job id with `write_fields`, then check that the user row still exists. When it does not, call `deletion.delete_book(book)` and answer 401.
- [ ] **Step 4: Run** `pytest tests/test_uploads.py tests/test_ownership.py tests/test_delete_account.py -q`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: uploads are read in blocks, limited per person and safe against a deletion`.

### Task 4: Deleting an account keeps the processed books, cut loose, and one record of free pages

**Files:**
- Modify: `backend/app/documents.py`, `backend/app/deletion.py`, `backend/app/accounts.py`
- Test: `backend/tests/test_delete_account.py`, `backend/tests/test_person_from_google.py`, `backend/tests/test_kept_books.py` (new)

**Interfaces:**
- Produces (documents, added to `DOCUMENTS`):
  - `KeptBook` (collection `kept_books`): `id` is the id the book had; `pdf_hash: str`, `pdf_path: str`, `page_count: int`, `word_count: int`, `parser: str`, `kept_at: datetime`; index on `pdf_hash`.
  - `FreePagesRecord` (collection `free_pages_records`): `id: str`, `pages_used: int`. Nothing else, no date.
- Produces (`app/accounts.py`): `google_id_code(sub: str) -> str`: SHA-256 hex of `"panelsummary-free-pages:v1:" + sub`. `person_from_google` gives a new row `free_pages_used` from the record, 0 without one.
- Produces (`app/deletion.py`):
  - `async is_processed(book: LibraryBook) -> bool`
  - `async keep_book(book: LibraryBook) -> None`
  - `async let_go(book: LibraryBook) -> Literal["kept", "deleted"]`: `keep_book` for a processed book, `delete_book` for another.
  - `delete_account(user) -> {"kept": int, "deleted": int, "sessions": int}`.

- [ ] **Step 1: Write failing tests** in `test_kept_books.py`:
  - `test_a_processed_book_is_kept_and_cut_loose`: after `/auth/delete` the `library_books` row is gone; a `kept_books` row with the same id has exactly the fields above; the editions with reading notes, their artifacts, understandings, pages (with `svg` and `spec`), the `BookSource` and the PDF file are there; `started_by` and `job_id` of each kept edition are `None`; the book's jobs, its editions without reading notes and its page image cache are gone.
  - `test_nothing_kept_names_the_person`: dump every collection of the database as JSON; the user id, the email, the name, the handle, the Google id and the original file name appear in none of them.
  - `test_nobody_can_open_a_kept_book`: 404 for the old book id, edition id, job id, `/pdf/page/1`, `/pdf/info` and `/receipts`, and absent from every `GET /books` list, for a guest, a member and the site owner.
  - `test_an_upload_only_book_is_deleted`, `test_an_unreadable_book_is_deleted`.
  - `test_two_deleted_people_with_one_pdf_are_both_kept`.
  - `test_the_pdf_stays_while_a_kept_book_needs_it`: `delete_book` of another person's copy leaves the file.
  - `test_a_running_job_of_a_kept_book_stops_and_sweeps_nothing`: the job row is gone, `sweep_leftovers` answers False, and the kept rows are still there.
  - `test_a_crash_half_way_can_be_run_again`: `keep_book` raises after the `kept_books` insert (monkeypatch); a second `/auth/delete` finishes with one row.
  - In `test_person_from_google.py`: `test_free_pages_do_not_come_back`: used 7, delete, sign in again with the same Google id: `free_pages_used == 7`; a different Google id gets 0; used 0 leaves no record; used 7, then 3 more on the new account, deleted again: the record says 10.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `keep_book`: stop the jobs; upsert the `KeptBook` by id; delete editions without reading notes and their pages; cut the kept editions loose (an active status becomes `cancelled`); delete the jobs and the image cache; delete the `library_books` row last; run the edition and job clean-up once more for writes that were on their way. `sweep_leftovers` treats a kept book as present. `remove_pdf_if_unused` counts kept books, and closes the race with an upload: it moves the file aside, counts again, and puts it back when a row holds it now. `delete_account` goes through the person's books once more after the user row is gone: an upload that lands later sees that the person is gone and cleans up after itself. `delete_account` writes the record with `$max` before it deletes the user with `find_one_and_delete`, and again with the final count of the deleted row.
- [ ] **Step 4: Change the tests of step 2 that pinned the old rule** in `test_delete_account.py`: a book with reading notes is now kept. Do not weaken the ones about books without them.
- [ ] **Step 5: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: deleting an account keeps the processed books with no owner, and a one-way record of free pages`.

### Task 5: The delete dialog and the Privacy page say it plainly

**Files:**
- Modify: `frontend/lib/words.ts`, `frontend/components/account/DeleteAccountDialog.tsx` (+ its CSS), `frontend/lib/words.test.ts`, `frontend/components/account/DeleteAccountDialog.test.tsx`, `frontend/components/privacy/PrivacyScreen.test.tsx`, `scripts/look/account-check.mjs`

**Interfaces:**
- Consumes: the behaviour of Task 4.
- Produces: `ACCOUNT.deleteBody: readonly string[]` (three paragraphs).

- [ ] **Step 1: Write failing tests** that pin the exact words:

```
deleteTitle  Delete your account?
deleteBody   This deletes your account: your name, handle, email address, photo address and sign-ins. You can't undo this.
             Books that MiniMax has already read stay with us, private ones too: the PDF, its text, the reading notes and the drawn pages. We remove your account from them, and nobody can open them on the site, not even you. Your other books are deleted.
             If you used free pages, we also keep a code made from your Google id and how many pages you used. The code can't be turned back into the id.
deleteUnclear  We could not tell whether your account was deleted. Load this page again: if you are still signed in, your account is still there.
```

  Privacy, section "Deleting your account" (replaces both paragraphs):

```
In Settings, under Account, press "Delete account…" and type your handle to confirm. This deletes at once your account and all your sessions (you are signed out everywhere). Books that MiniMax has not read yet are deleted too, with their PDF file, unless someone else added the very same file.
Books that MiniMax has already read stay, private ones too, with no owner. We keep the PDF file as you uploaded it, its text, the reading notes, the plans, the drawn pages, and technical records of that work, such as which model was used, what it cost and when. Your account and the name of the file you uploaded are removed from them, but anything written inside the PDF is still there. Nobody can open these books on the site. We keep them so that later the same PDF does not have to be read and drawn again.
If you used free pages, we also keep a one-way code made from your Google account id, with the number of pages you used, so that a new account with the same Google account does not get new free pages. The code can't be turned back into the id.
Backups that still hold your account are gone within 7 days, and server logs within 14 days. The site owner's account can't be deleted there, and neither can an account that holds the site's sample book.
```

  M1, in "What we get when you sign in with Google", after "next to the manga you make.": `We try to make your first handle from your name, and you can change it in Settings.` M2, at the end of the account paragraph of "What we keep about you": `Your account stays until you delete it.` In the same paragraph, in the list of what we keep, after the free-page counter: `the day you last added a book and how many you added that day`. `PRIVACY_UPDATED` is the day the pull request is opened.
- [ ] **Step 2: Run them.** `npx vitest run lib/words.test.ts components/account components/privacy`. Expected: FAIL.
- [ ] **Step 3: Implement.** The dialog shows the three paragraphs at 16 px, the second one with `Notice tone="note"`; it sends what was typed, not the handle it was given (`m-7` of the step 2 review); it closes with the same exit motion as the other dialogs.
  Four small things from earlier reviews, in the same area: (a) a deletion whose 120 seconds pass (status 0) says `deleteUnclear`, never "did not work"; (b) `AccountPanel.tsx` asks `isSiteOwner`; (c) `useServerStatus` asks again every 15 seconds while its answer is missing, through `createPoll`; (d) `app/(reader)/books/[id]/source/page.tsx` calls `replaceState(null, "", url)` as the reader does. And `scripts/look/settings-check.mjs` counts 18 controls (the Privacy link is the 18th) and names it.
- [ ] **Step 4: Check it against the code.** For each changed sentence write in the report the file and line that makes it true.
- [ ] **Step 5: Run** the frontend suite and `node scripts/look/run-set.mjs --only account --jobs 1`; look at the dialog at 390 px and 1440 px in light and dark. Expected: all pass, and the whole dialog can be read and used at 390x700.
- [ ] **Step 6: Commit** `feat: the delete dialog and the Privacy page say what stays`.

### Task 6: Who may make manga: one setting, one rule, and the tests for a writer

**Files:**
- Modify: `backend/app/settings.py`, `backend/app/access.py`, `backend/app/api/editions.py`, `backend/app/api/auth.py`, `backend/app/jobs/runner.py`, `backend/app/dev_session.py`, `start.sh`
- Test: `backend/tests/test_access.py`, `backend/tests/test_access_matrix.py`, `backend/tests/test_start_script.py`

**Interfaces:**
- Produces (settings): `making: Literal["owner", "open"] = "owner"` (env `MAKING`).
- Produces (`app/access.py`):
  - `can_make(user) -> bool`: the site owner always; any signed-in person when `making == "open"`.
  - `require_maker(user)`: 403 `"Making manga is only open to the site owner right now."`
  - `can_start_run(book, user) -> bool`: `owns(book, user) and can_make(user)`.
  - `require_runner(book, user) -> User`: 401 for a guest, the 403 of `require_maker`, then 403 `"Only the person who made this manga can draw it."`
  - `lane_for(user) -> Literal["owner", "free"]`: `owner` for the site owner, `free` for everyone else.
- Produces: `GET /auth/me` gains `"making": "owner" | "open"`. `GET /editions/{id}/receipts` has `worker_egress` only for the site owner (the key is absent for a member) and the worker is not asked for anyone else.
- Produces (`dev_session.py`, the fixture seed's people): a third sample person, `writer`.

- [ ] **Step 1: Write failing tests.**
  - The matrix gets a fourth viewer, `writer`, a member who owns both books, and a second run with `MAKING=open`. Written out: with `MAKING=owner` the writer gets 403 on `/upload`, `POST /books/{id}/editions`, `/resume`, `/approve-plan` and `/redraw`, and is let in on `/cancel` and `/visibility`; with `MAKING=open` the writer is let in on all of them and still gets 404 on the sample install. The site owner on the writer's book: let in on read, source, cancel and visibility; 403 on the four paid starters in both modes.
  - `test_a_members_run_is_never_in_the_owner_lane`: with `MAKING=open`, the edition and the job of a member's start, resume, approve and redraw have `lane == "free"`.
  - `test_the_runner_leaves_a_free_job_alone`: `claim_job()` answers `None` while only a free job waits. (Step 3b replaces this rule with real lanes.)
  - `test_worker_egress_is_for_the_site_owner`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Delete the `LANE` constant. `claim_job` takes jobs whose `lane` is `None` or `owner`. Re-read each `full=True` after a `*_for_write` loader and write in the report why it is still right for a member and for the site owner on a member's book. `start.sh` passes `MAKING` to the API only, default `owner`.
- [ ] **Step 4: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: one setting decides who may make manga, and a member's run is never the owner's`.

### Task 7: The screens stop reading "may make manga" as "is the site owner"

**Files:**
- Modify: `frontend/lib/me.tsx`, `frontend/lib/api.ts`, `frontend/lib/hooks.ts`, `frontend/components/shelf/useSample.ts`, `frontend/components/shelf/FirstRun.tsx`, `frontend/components/settings/chapters.ts`, `frontend/components/settings/SettingsScreen.tsx`, `frontend/components/book/ContentsAbout.tsx`, `frontend/components/reader/Reader.tsx`
- Test: the test file beside each

**Interfaces:**
- Produces (`lib/me.tsx`): `isSiteOwner(me: MeData): boolean` (`me.user?.role === "owner"`); `MeData.making: "owner" | "open"`.
- Produces (`lib/api.ts`): `READ_LIMIT_MS = 20_000`, `WRITE_LIMIT_MS = 30_000`; `request` ends with `ApiError(<offline sentence>, 0)` when the limit passes. The upload keeps no limit, and deleting the account waits 120 seconds: it can have many books to go through.
- Produces (`useSample.ts`): `sampleMode(siteOwner: boolean, ids)`; `sampleModeFor(meStatus, siteOwner, ids)`.
- Produces (`ContentsAbout`): `canSeeSource: boolean` is required.

- [ ] **Step 1: Write failing tests.**
  - `sampleMode(false, ids) === "link"` for a member with `canMake: true`: no POST.
  - The Settings chapters for a member with `canMake: true` have Drawing with the review-plan switch, and have no Server status and no "Models for each step".
  - `FirstRun` for a member with `canMake: true` shows "Make your own manga" and the sample as a link, and no operator notice.
  - `request` rejects with status 0 after `READ_LIMIT_MS` for a GET and `WRITE_LIMIT_MS` for a POST (fake timers and a fetch that never answers), and passes an `AbortSignal`.
  - `usePoll`'s scheduler, taken out as a pure `createPoll(task, ms, clock)`: "visible" while a run is still waiting for its answer starts no second chain; over 10 turns the task never overlaps itself.
  - The reader's address change calls `replaceState` with `null` (read the source as text, as `SignInNotice`'s test does).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A paid request whose limit passes is an unclear answer: it takes the start check's existing path for status 0, and never says that nothing was started.
- [ ] **Step 4: Run** `npx tsc --noEmit && npx vitest run` and `node scripts/look/run-set.mjs --only reader,settings,press,visitor --jobs 2`. Expected: all pass. In the browser: open the reader from the book page, turn three pages, press Back once: the book page shows.
- [ ] **Step 5: Commit** `fix: the screens ask who the site owner is, and no request waits for ever`.

### Task 8: Take a book off your shelf

The owner said yes to this on 2026-12-23. It uses `let_go` of Task 4.

**Files:**
- Modify: `backend/app/api/library.py`, `backend/tests/test_kept_books.py`, `backend/tests/test_access_matrix.py`, `frontend/lib/api.ts`, `frontend/lib/words.ts`, `frontend/app/(app)/books/[id]/page.tsx`
- Create: `frontend/components/book/RemoveBook.tsx`, `RemoveBook.module.css`, `RemoveBook.test.tsx`

**Interfaces:**
- Produces: `POST /books/{book_id}/remove` → `{"ok": true}`: the book's owner only (`owns`), 409 `"The sample book can't be removed."` for the installed sample; `removeBook(id: string): Promise<void>`.

- [ ] **Step 1: Write failing tests**: a processed book is kept with no owner and answers 404 afterwards; an unprocessed one is deleted; a running drawing stops; another member and the site owner get 403 on a public book; a private book of someone else answers 404; the matrix has a row. The dialog's words:

```
button   Remove this book…
title    Remove this book?
body     It leaves your shelf and the site. You can't undo this. If we started to turn it into manga, we keep the PDF, its text, our notes and the drawn pages with no name on them. Nobody can open them.
confirm  Remove it
cancel   Cancel
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The button is quiet, last in the book page's list of controls, with `BinIcon`. After success the browser goes to `/`. The Privacy page's "Deleting your account" section gets one sentence: `Removing one book from its page does the same for that book.`
- [ ] **Step 4: Run** both suites and `--only book,visitor`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: take a book off your shelf`.

### Task 9: Only an upload may have a large body

Added 23 Dec, after the review of Task 3. FastAPI reads and parses a body before any route runs, so before it knows who asks. Measured on the code of `main`, as a guest: 6 MB of JSON to `POST /books/{id}/visibility` stops the API for 3.2 s and is echoed back whole in the 422; 6 MB of an urlencoded form to `POST /upload` stops it for 2.4 s and takes 349 MB.

**Files:**
- Create: `backend/app/body_limit.py`
- Modify: `backend/app/main.py`
- Test: `backend/tests/test_body_limit.py` (new)

**Interfaces:**
- Produces: `BodyLimitMiddleware` (ASGI, same style as `OriginCheckMiddleware` in `app/origin.py`), `SMALL_BODY = 64 * 1024`.
- The rule, in one sentence: a `POST /upload` whose content type is `multipart/form-data` passes untouched; every other HTTP request may have a body of at most `SMALL_BODY` bytes. Above it: 413 with `{"detail": "That request is too large."}`, and the route does not run. WebSockets pass untouched.
- It must also work on the code of `main` as it is (there `/upload` still uses `File(...)`), because it may go live alone.

- [ ] **Step 1: Write failing tests**, with raw ASGI calls where the body matters:
  - `test_a_large_json_body_is_refused_before_it_is_parsed`: 413, the exact sentence, the answer is small, for a guest and for the site owner.
  - `test_a_large_content_length_is_refused_unread`: the `receive` fails the test when it is called.
  - `test_a_body_with_no_length_is_counted`: chunks with no `Content-Length`; refused as soon as the count passes the limit, and no more chunks are asked for.
  - `test_a_body_at_the_limit_reaches_the_route_whole`: exactly `SMALL_BODY` bytes, sent in several chunks with no length.
  - `test_a_plain_form_to_upload_is_refused_when_large` and `test_a_multipart_upload_is_untouched`.
  - `test_the_refusal_has_cors_headers`: for an allowed origin.
  - `test_a_get_does_not_wait_for_a_body`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A request with neither `Content-Length` nor `Transfer-Encoding` passes at once. A decimal `Content-Length` above the limit is refused unread. Otherwise read at most the limit, then replay what was read as one body message, and after it hand over to the real `receive`. The middleware sits inside the CORS one.
- [ ] **Step 4: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `fix: only an upload may have a large body`.

### Task 10: What one small request may cost

Added 23 Dec, after the review of the live fix. Measured on the code of `main`: 64 KB of JSON with 32,749 wrong entries, from a guest and to a book that does not exist, stops the API for 0.25 s and is answered with 3.5 MB; an 8 KB `Range` header on a page image stops it for 0.31 s. nginx lets one address send 10 requests a second, so either one can hold the API down. Steps 1 and 2 are in the live fix too.

**Files:**
- Create: `backend/app/refusals.py`
- Modify: `backend/app/main.py`, `backend/app/api/library.py`, `backend/app/api/samples.py`
- Test: `backend/tests/test_refusals.py` (new), `backend/tests/test_page_images.py` (new, or the file that has the page image tests today)

**Interfaces:**
- Produces (`app/refusals.py`): `MAX_ERRORS = 10`; `async def short_refusal(request, error: RequestValidationError) -> JSONResponse`: 422 with `{"detail": [...]}`, at most `MAX_ERRORS` entries, each with `type`, `loc` and `msg` only (never `input`, `ctx` or `url`). Registered in `main.py` for `RequestValidationError`.

- [ ] **Step 1: Errors are capped.** Tests: 32,749 wrong `section_ids` give 422 with 10 entries, an answer under 4 KB, and the frontend's shape (`detail[].msg`) is kept; 8,000 unknown keys to `/auth/me` the same; a refused body is not echoed back (send a marker word and look for it); a `loc` that carries a key from the body is cut to 100 characters; a `ctx` that cannot be turned into JSON gives no 500.
- [ ] **Step 2: A page image is answered with plain bytes,** read in a thread, and with no `Range` support: `Range: bytes=111...` of 8,000 digits gives 200 and the whole image at once; the cache headers are the same as today.
- [ ] **Step 3 (this branch only): drawing a page image does not stop the API.** `get_pixmap` for a book's page and for a sample's page runs in a thread behind one lock (PyMuPDF must not run in two threads at once). While one is drawn, another request is answered. A page number above the book's page count is 404 before any path is built from it: a 400-digit number gives 404 or 422, never 500. The page image of a book that was deleted while it was drawn leaves no file: check the book again after the write and remove its folder.
- [ ] **Step 4: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `fix: a small request costs little`.

### Task 11: A stranger's PDF is opened in a process of its own

Added 23 Dec, after Task 10. PyMuPDF keeps Python's interpreter lock while it works, so a thread does not help during one heavy page: a PDF made for it can stop the API for as long as the page takes, stop the job runner's heartbeat while it is read, or take the server's 8 GB. Only the site owner can upload today; this must stand before `MAKING=open`.

**Files:**
- Create: `backend/app/pdf_process.py` (it replaces `backend/app/pdf_thread.py`, which goes)
- Modify: `backend/app/api/library.py`, `backend/app/api/samples.py`, `backend/app/jobs/parse.py`, `backend/app/main.py` (the child ends with the API)
- Test: `backend/tests/test_pdf_process.py` (new), `backend/tests/test_page_images.py`, the parse job's tests

**Interfaces:**
- Produces (`app/pdf_process.py`):
  - `class PdfTooHeavy(Exception)`: the time limit passed, the memory limit was met, or the child died.
  - `class PdfBusy(Exception)`: `MAX_WAITING = 40` calls are waiting already.
  - `async def in_pdf_process(function, *args, limit_s: float)`: one child process for each parent process, one call at a time, the others wait their turn. The time limit counts from the start of the call, not from the start of the waiting. When it passes, the child is killed and the next call gets a new one.
  - `PAGE_LIMIT_S = 15`, `READ_LIMIT_S = 120`, `MEMORY_LIMIT_MB = 1500`.
- The child never loads the web app, the database or the settings; it starts in under a second; it ends when its parent ends, also when the parent is killed. The memory limit is `RLIMIT_AS`, set by the child itself; where the system refuses it (macOS), that is logged once and the rest still holds.

- [ ] **Step 1: Write failing tests**, with small functions of the test module as the work:
  - `test_the_api_answers_while_a_page_takes_long`: a call that holds the interpreter lock for 2 seconds; `/health` answers in under 0.2 s meanwhile.
  - `test_a_call_over_its_time_is_ended`: a call that never ends, limit 0.5 s: `PdfTooHeavy`, the child is gone, the next call works.
  - `test_a_child_that_dies_is_replaced`: `os._exit(1)` in the child.
  - `test_memory_is_limited`: Linux only (skipped with a reason elsewhere; CI runs it).
  - `test_calls_wait_their_turn_and_too_many_are_refused`.
  - `test_the_child_ends_with_its_parent`: kill a parent started by the test, look for the child.
  - `test_an_error_in_the_child_is_the_error_in_the_parent`: `NoTextError` keeps its type and sentence.
  - The page image: `PdfTooHeavy` is 422 `This page is too heavy to show.`, and a small marker in the book's cache folder answers the next request without trying again; `PdfBusy` is 503 `Too many pages are being drawn right now. Try again in a moment.`
  - The parse job: `PdfTooHeavy` ends the book as failed with `This PDF is too heavy to read. Try a smaller or simpler one.`; the runner's heartbeat goes on while a PDF is read.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** One waiting thread in the parent talks to the child over a pipe; it waits with the interpreter lock free.
- [ ] **Step 4: Measure**: 40 different uncached pages at once from a guest and the longest `/health` wait; one honest page before and after (it must not be more than 20 ms slower); the child's memory when idle.
- [ ] **Step 5: Run the whole backend suite.** Expected: PASS, and not more than 5 seconds slower than before.
- [ ] **Step 6: Commit** `feat: PDFs are opened in a process of their own, with a time and a memory limit`.

### Task 12: Signed out means deleted, and a file name is its owner's business

Added 23 Dec, after the review of Task 5.

**Files:**
- Modify: `backend/app/deletion.py` (`delete_account`), `backend/app/documents.py` (`LibraryBook`), `backend/app/sources/pdf_source.py`, `backend/app/jobs/parse.py`, `backend/app/jobs/runner.py`, `backend/app/api/library.py` (`book_view`, `pdf_info`, `_add_book`), `backend/app/api/editions.py` if it shows a book's title
- Test: `backend/tests/test_delete_account.py`, `backend/tests/test_library_views.py` (or the file that tests `book_view`), the parse job's tests

**Interfaces:**
- `delete_account`: books twice, the free-page record, the person, the record again from the deleted row, the sessions, books once more. Every stop before the person goes leaves the person signed in and able to try again; after it, no session finds a person.
- `LibraryBook.title_from_file: bool = False`: True when the title is made from the uploaded file's name. A new upload sets it; the parse job sets it to False when the PDF gives a title.
- `parse_pdf` answers `title=""` when the PDF has neither a title in its data nor a heading on page 1 (now it answers the hash the file is stored under, and the shelf shows 64 letters and digits as the title). The book then keeps the title made from its file name. The model is still told `Untitled` (`jobs/generate.py`), never the file name.
- `shown_title(book, viewer) -> str` (`app/access.py`): `Untitled book` for a viewer who may not edit the book while `title_from_file` is True; the title otherwise. Every answer of the API that carries a book's title to a viewer uses it.

- [ ] **Step 1: Write failing tests.**
  - `test_a_deletion_that_stops_before_the_person_goes_can_be_tried_again`: removing the person raises; the session still works, `/auth/me` shows the person, a second deletion succeeds.
  - `test_after_the_person_is_gone_no_session_signs_in`: removing the sessions raises; `/auth/me` answers as for a guest.
  - `test_a_pdf_without_a_title_keeps_the_name_of_its_file_for_its_owner`: through the real parser and the parse job; the title is not the hash.
  - `test_others_never_see_a_title_made_from_a_file_name`: guest and other member get `Untitled book` on the shelf, the book, `pdf/info` and the edition, before reading, after a failed reading and after a reading that found no title; the owner and the site owner get the title.
  - `test_the_model_is_never_told_the_file_name` stays green.
  - `test_a_book_never_stays_on_parsing_when_its_job_is_over`: an error after the reading, a cancelled job whose book remains, and a job taken up for the fourth time (`attempts`; reading jobs only, a drawing job may go on as often as it needs): the book ends as `failed` with `We could not read this PDF right now. Upload it again in a few minutes.`, and the same file can be uploaded again. A book found on `parsing` or `uploaded` whose job is over or gone is treated the same when its file is uploaded again.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Search every place that sends or draws `book.title` (also the cover, the reader and the sample) and list them in the report.
- [ ] **Step 4: Run the whole backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `fix: a deletion can be tried again, and a file name is shown only to its owner`.

## Before the pull request

- [ ] The full look set once: `node scripts/look/run-set.mjs --jobs 2`. The result goes into the pull request body.
- [ ] Backend, frontend and package tests green locally and in CI.
- [ ] Whole-pull-request review on `opus`, with the Privacy words checked sentence by sentence. One fix wave, one scoped re-review.
- [ ] Merge into `release/v0.4`; `git ls-remote origin refs/heads/main` is unchanged.
