# v0.4 Step 3c: The Feed and Save Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everybody, guests included, can go through all public manga one per screen, read them, and keep the ones they like on a second shelf.

**Architecture:** Each book row says when it came into the feed and with which edition, so the feed is one indexed query with a cursor. A feed answer carries page numbers and no page art; the card asks for each page as the reader does. The feed screen is a list of full-height cards with CSS scroll snap; only the card in view and its neighbours hold page art. Saves are rows of (person, book). Reports are one row for each book and name nobody.

**Tech Stack:** as step 3a.

**Spec:** `docs/superpowers/specs/2026-12-18-v04-manga-site-design.md` (goals, C8, C10, 6.4, 7). Frames: `B2FeedDesktop`, `B2FeedPhone`, `B3FeedLoading`, `B2FeedEndDesktop`, `B2FeedEndPhone`, `B4SignIn`, `B2StyleSheet` "06 · Moments", `B3ReaderEnd`; exact values in the design note `step3-feed-and-key.md`, sections 1 to 8. Where a frame and the design document disagree, the document wins.

## Global Constraints

Those of `2026-12-22-v04-step3a-ready-for-makers.md`, and:

- A private book, a hidden book and a book whose owner is gone never show in the feed, in a saved shelf of someone else, or in a count.
- No like counts, no view counts, no tracking of what a person reads.
- The feed answer has no page art, no email, no name and no user id: only the handle.
- Copy on the feed card: "Read", "Save", "Saved", "Next manga". No Share until step 4 (`FEATURES.share` is off).
- Motion: next manga 280 ms, page turn 220 ms, burst 240 ms, easing `--app-ease`; with reduced motion a 120 ms fade and no burst.
- One maker's manga do not stand next to each other in the feed when another order is possible inside the same answer.

## Decisions this plan carries

- A guest who opens `/` lands on the feed (the design's own success sentence). A person with a session lands on their shelf. The shelf has its own address, `/shelf`.
- The feed shows the newest edition that has its first page drawn. A new part of a book moves it to the top. Making an old manga public does not move it, so nobody climbs by switching back and forth.
- The count on a card is the number of drawn pages, not planned ones.
- A person cannot save their own manga; its card shows "Book page" in that place.
- A report keeps no name and no account id. The owner can hide a manga; its maker still sees it, and cannot undo that.
- The swipe up and down is the browser's own scrolling with snap points, not our own gesture. It keeps the momentum people know, and works with a wheel, a trackpad and a screen reader.

## Review Focus

1. A manga is made private, hidden or deleted while somebody looks at it in the feed, or between two pages of the feed: no error page, the card says it is gone, and "Next manga" works. Owned by Tasks 2 and 5.
2. New manga come in while somebody scrolls: no card shows twice, none is skipped. Owned by Tasks 2 and 5.
3. A guest presses Save, signs in, and comes back: the same manga, the same page, saved once. The same when the sign-in fails or is left half way: nothing is saved later by surprise. Owned by Task 6.
4. A small phone (360x640), a short laptop (1366x650) and a window between 821 and 1150 px: the whole card fits, and no control is under the tab bar. Owned by Task 5.
5. Fifty manga scrolled on a phone: memory and the number of page drawings held stay flat. Owned by Task 5.

---

### Task 1: Which manga are in the feed

**Files:**
- Modify: `backend/app/documents.py`, `backend/app/jobs/generate.py`, `backend/app/samples.py`, `backend/app/access.py`, `backend/app/migrate.py`, `backend/app/api/editions.py`
- Test: `backend/tests/test_feed_rows.py` (new), `backend/tests/test_migrate.py`, `backend/tests/test_access.py`

**Interfaces:**
- Produces (`LibraryBook`): `feed_at: Optional[datetime] = None`, `feed_edition_id: Optional[str] = None`, `hidden_at: Optional[datetime] = None`; index `[("visibility", 1), ("hidden_at", 1), ("feed_at", -1), ("_id", -1)]` named `feed_order`.
- Produces (`app/feed.py`, new): `async enter_feed(book_id: str, edition_id: str, at: datetime) -> None`: one guarded update.
- Changes (`app/access.py`): `is_private(book)` is also true when `hidden_at` is set. So a hidden book answers 404 to everyone but its owner and the site owner, in every route. `books_for(user, "public")` leaves hidden books out of its query.
- Produces: `book_view` has `hidden: bool` for those who may edit the book, else the field is `false`.
- Changes: `python -m app.migrate step3 [--apply]` also fills `feed_at` and `feed_edition_id` for books that have none, from the newest edition with page 1 accepted (`feed_at` = the edition's `completed_at`, else `created_at`); it reports `books_put_in_feed`. A second applied run changes nothing.

- [ ] **Step 1: Write failing tests**: page 1 accepted puts the book in the feed with this edition and this time; page 2 accepted before page 1 does not; a second edition of the book replaces both fields when its page 1 is accepted, and not before; a deleted book does not come back; an installed sample has both fields; hiding a public book makes it 404 for a guest and another member on `/books/{id}`, `/editions/{id}`, `/editions/{id}/pages/1`, and 200 for its owner and the site owner, and takes it out of `GET /books?scope=public` for everyone; `POST /books/{id}/visibility` by the owner of a hidden book leaves `hidden_at` as it is; the migration in both modes, twice.
- [ ] **Step 2: Run them.** `pytest tests/test_feed_rows.py tests/test_migrate.py tests/test_access.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: a book knows when it came into the feed, and can be hidden`.

### Task 2: `GET /feed`

**Files:**
- Create: `backend/app/api/feed.py`, `backend/tests/test_feed.py`
- Modify: `backend/app/feed.py`, `backend/app/main.py`, `backend/tests/test_access_matrix.py`, `backend/tests/test_access_coverage.py`

**Interfaces:**
- Consumes: Task 1; `owners_of` (`app/api/library.py`).
- Produces: `GET /feed?cursor=<text>&start=<book id>` for everyone:

```json
{"items": [{"book_id": "…", "edition_id": "…", "title": "Four Tales", "author": "Hans Christian Andersen",
            "owner_handle": "sample", "pages": [1, 2, 3], "drawing": false, "mine": false, "saved": false}],
 "next_cursor": "…", "has_newer": false}
```

- Produces (`app/feed.py`): `PAGE_SIZE = 8`; `read_cursor(text: str) -> tuple[datetime, ObjectId]` (raises `ValueError`) and `write_cursor(at, id) -> str` (URL-safe base64 of the time in microseconds and the id); `mix(items: list, maker: Callable) -> list`: keeps the order and moves an item down only when its maker is the same as the one before and another maker is left.
- Rules: order `feed_at` then `_id`, newest first. `start` gives that book first and then the ones after it; `has_newer` says whether newer ones exist. A `start` that is not in the feed answers like no `start`. A bad cursor is 422 `"This place in the feed is not valid."` A book whose edition has no accepted page 1, or whose owner is gone, is left out. `next_cursor` comes from the last book read, not the last one shown; `null` at the end.
- `saved` is filled in Task 3; here it is `false`.

- [ ] **Step 1: Write failing tests.**
  - `test_a_guest_sees_every_public_manga_once`: 20 books over 3 answers, no repeat, no gap, newest first after un-mixing.
  - `test_what_never_shows`: private, hidden, no owner, owner gone, page 1 not accepted, unreadable: none of the ids in any answer, for a guest, a member, the maker and the site owner.
  - `test_new_manga_while_scrolling`: two books enter between the first and the second answer: the second has no repeat and no gap.
  - `test_two_books_of_the_same_moment`: equal `feed_at`: both show once.
  - `test_makers_are_mixed`: makers A A A B C give A B A C A; one maker only keeps the order.
  - `test_start_and_has_newer`, `test_a_bad_cursor`, `test_the_answer_names_nobody` (the JSON holds no user id, email or name).
  - `test_the_feed_is_a_fixed_number_of_queries`: 8 books cost the same number of database commands as 2 (count with a command listener).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Pages come from one query over the edition ids that reads `edition_id` and `page_number` only.
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: GET /feed`.

### Task 3: Save

**Files:**
- Create: `backend/app/saves.py`, `backend/tests/test_saves.py`
- Modify: `backend/app/documents.py`, `backend/app/api/library.py`, `backend/app/api/feed.py`, `backend/app/access.py`, `backend/app/deletion.py`, the two access test files

**Interfaces:**
- Produces (documents): `Save` (collection `saves`): `user_id: str`, `book_id: str`, `created_at: datetime`; unique `(user_id, book_id)`, index `book_id`.
- Produces (`app/saves.py`): `async set_saved(user_id: str, book_id: str, saved: bool) -> None`; `async saved_among(user: Optional[User], book_ids: list[str]) -> set[str]`; `async saved_books(user: User) -> list[LibraryBook]` (newest save first, only books this person may read and that are not hidden).
- Produces: `POST /books/{id}/save` with `{"saved": bool}` → `{"saved": bool}`. 401 `"Sign in first."` for a guest; 404 for a book they may not read; 409 `"This manga is already on your shelf."` for their own. Repeating it changes nothing.
- Produces: `GET /books?scope=saved` (401 for a guest); `book_view` and the feed item carry `saved`.

- [ ] **Step 1: Write failing tests**: save twice makes one row; ten at once make one row; unsave of a book not saved is 200; the two lists; a saved book made private, hidden or deleted leaves the list and comes back when it is public again (not after deletion); deleting an account removes the person's saves and everyone's saves of their books, kept books included; a member's save of a private book of someone else is 404.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A `DuplicateKeyError` on insert means saved. `keep_book` and `delete_book` both remove the saves of the book.
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: save a manga`.

### Task 4: Report a manga, and hide one

**Files:**
- Create: `backend/app/api/reports.py`, `backend/tests/test_reports.py`
- Modify: `backend/app/documents.py`, `backend/app/main.py`, `backend/app/deletion.py`, the two access test files

**Interfaces:**
- Produces (documents): `BookReport` (collection `book_reports`, one row for each book): `book_id: str` (unique), `reasons: dict[str, int]`, `notes: list[str]` (the newest 20), `first_at`, `last_at`, `open: bool`.
- Produces:
  - `POST /books/{id}/report` for everyone, `{"reason": "copyright" | "harmful" | "other", "note": str = ""}` (at most 300 characters) → `{"ok": true}`; 404 for a book they may not read. A new report opens a closed row again.
  - `GET /reports` for the site owner (404 for everyone else): open rows first, with `book_id, title, owner_handle, hidden, reasons, notes, first_at, last_at, open`.
  - `POST /reports/{book_id}/close` with `{"last_at": "<last_at of the row, as the list gave it>"}`, for the site owner; 404 for everyone else. It closes only what was read: when a newer report has come since, it stays open and the answer is 409.
  - `POST /books/{id}/hidden` with `{"hidden": bool}`, for the site owner; 404 for everyone else. Hiding closes the report, whatever has come since.

- [ ] **Step 1: Write failing tests**: 25 reports of one book make one row with 20 notes and right counts; the row and the log lines of the request hold no user id, handle or email of the reporter; every rule above by guest, member, maker and site owner; the row goes with the book.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** with one upsert (`$inc`, `$push` with `$slice: -20`).
- [ ] **Step 4: Run the backend suite.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: report a manga, and the owner can hide one`.

### Task 5: The feed screen

**Files:**
- Create: `frontend/app/(app)/feed/page.tsx`, `frontend/app/(app)/feed/loading.tsx`, `frontend/components/feed/FeedScreen.tsx`, `FeedCard.tsx`, `FeedEnd.tsx`, `FeedSkeleton.tsx`, `PageTicks.tsx`, `useFeed.ts`, `feedLogic.ts`, `feed.module.css`, and `feedLogic.test.ts`, `FeedCard.test.tsx`, `FeedEnd.test.tsx`; `scripts/look/feed-check.mjs`
- Modify: `frontend/lib/api.ts`, `frontend/lib/words.ts`, `scripts/look/run-set.mjs`

**Interfaces:**
- Consumes: Task 2; `SvgPage`, `loadPage`, `spineColour`, `Skeleton`, `Button`, `IconButton`.
- Produces (`lib/api.ts`): `FeedItem`, `FeedAnswer`, `getFeed(opts: { cursor?: string; start?: string }): Promise<FeedAnswer>`.
- Produces (`feedLogic.ts`, pure):
  - `append(have: FeedItem[], more: FeedItem[]): FeedItem[]`: no book twice.
  - `holdsArt(index: number, current: number): boolean`: true for the current card and one on each side.
  - `wantsMore(current: number, count: number, cursor: string | null): boolean`: true from the third card before the end.
  - `dragTurns(dx: number, width: number): -1 | 0 | 1`: turns when `|dx| > max(48, width / 3)`; left is next.
  - `feedHref(bookId: string, page?: number): string` → `/feed?book=…&page=…`; `readFeedPlace(search: string): { book: string | null; page: number }`.
  - `pageSize(box: { width: number; height: number }): { width: number; height: number }`: 2:3, at most 507 wide on a desktop, fits the room left by the card's own rows.
- Produces: `<FeedCard item current page onPage save={ReactNode} menu={ReactNode} />`: Task 6 fills `save`, Task 8 fills `menu`.

- [ ] **Step 1: Write failing tests** for each pure function, and for the markup: the labels of the frames ("Page 3 of 18. Use the left and right arrow keys to turn.", "Previous page", "Next page", "Previous manga", "Next manga", "Read from page 3", "Book by …", "Made by @…"); no "Share"; "Previous page" is `aria-disabled` on page 1 and "Next page" on the last; cards that are not current are `inert`. Words with no frame:

| state | words |
|---|---|
| No public manga | **No manga here yet.** · Make your own manga |
| The feed did not load | **The feed could not be loaded.** · Try again |
| The next ones did not load | The next manga could not be loaded. · Try again |
| Gone while looking | **This manga is not here any more.** · Next manga |
| End | FIN · **You're caught up.** · That's every new manga in the feed for now. · New ones show up here when people finish them. (desktop) · Make your own manga · Go to my shelf (guest: Go to the shelf) · Read today |

- [ ] **Step 2: Run them.** `npx vitest run components/feed`. Expected: FAIL.
- [ ] **Step 3: Implement.** The list scrolls in its own box with `scroll-snap-type: y mandatory`; every card is as high as the box; the page surface has `touch-action: pan-y`. The current card comes from an `IntersectionObserver` at 60%. ↑ ↓ and the two buttons scroll to a card; ← → turn pages; keys rest while a dialog is open, as in the reader. The address follows the card and the page with `replaceState(null, …)` after 300 ms of rest. On the first card with `has_newer`, "Previous manga" loads the feed from the top. Between 821 and 1150 px the up-next link and the key hints are left out. "Read today" shows the last three manga of this visit from memory; nothing is stored.
- [ ] **Step 4: Write `feed-check.mjs`** on the fixture stack: sizes 1440x900, 1366x650, 1100x800, 390x844 and 360x640: every control of the card is inside the box, at least 44 px, and not under the tab bar; fifty faked items scrolled to the end: at most 3 cards hold a page drawing at any moment, and the first request count is 1 feed answer and at most 2 pages; a 404 on the current page shows the "gone" card; a faked second answer with a repeated book shows it once; Back from the reader returns to the same card and page; reduced motion has no slide.
- [ ] **Step 5: Run** the frontend suite and `--only feed`. Look at the pictures in light and dark next to the frames.
- [ ] **Step 6: Commit** `feat: the feed`.

### Task 6: The Save button, and saving through a sign-in

**Files:**
- Create: `frontend/components/feed/SaveButton.tsx` (+ CSS, test), `frontend/lib/pendingSave.ts` (+ test)
- Modify: `frontend/lib/api.ts`, `frontend/lib/words.ts`, `frontend/components/feed/FeedScreen.tsx`, `frontend/components/reader/Reader.tsx`, `FinView.tsx`, `fin.ts`, `frontend/components/account/SignInProvider.tsx`, `frontend/components/settings/storageKeys.test.ts`

**Interfaces:**
- Consumes: Task 3, Task 5.
- Produces: `saveBook(id: string, saved: boolean): Promise<{ saved: boolean }>`; `<SaveButton bookId saved mine bookHref onChange />`; `lib/pendingSave.ts`: `PENDING_SAVE_KEY = "ps:pending-save"` (session storage), `leaveSave(bookId, now)`, `takeSave(now): string | null` (reads and removes; `null` after 10 minutes), `dropSave()`.
- Produces: `signIn.open(from, { next?: string; reason?: "save" })`; with `"save"` the title is "Sign in to save".

- [ ] **Step 1: Write failing tests**: `takeSave` gives the id once and only once, `null` after 10 minutes and for damaged text; the button has `aria-pressed`, "Save" and "Saved"; for `mine` it is a link "Book page"; the sign-in link of a guest's Save has `next` of `feedHref(book, page)`; the FIN of someone else's manga has "Next manga" (orange, to `/feed?book=…&after=1`) and "Save", and the FIN of the maker has neither.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The button changes at once and goes back with "Saving did not work. Try again." when the server refuses. "SAVED!" pops once beside it; a hidden status line says "Saved to your shelf." or "Removed from your shelf." The pending save is done only when `/auth/me` says who this is, on a page that shows that book; closing the dialog, `?signin=failed`, `?signin=closed` and signing out all drop it. `/feed?book=…&after=1` opens on the manga after that one.
- [ ] **Step 4: Check in the browser** with the fake Google of the account check: a guest saves from page 3 of the second card, signs in, and is on that card, page 3, "Saved", with one row in the database; the same with a failed sign-in: no row, also after a later normal sign-in.
- [ ] **Step 5: Run** the frontend suite and `--only feed,account,reader`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: save from the feed and the reader, also through a sign-in`.

### Task 7: The second shelf, the way in, and the switch

**Files:**
- Create: `frontend/app/(app)/(shelf)/shelf/page.tsx`, `frontend/components/shelf/SavedRow.tsx` (+ test)
- Modify: `frontend/lib/features.ts` (`feed: true`), `frontend/next.config.*`, `frontend/lib/words.ts`, `frontend/components/shelf/ShelfScreen.tsx`, `Stand.tsx`, `Volume.tsx`, `PickedVolume.tsx`, `pickup.ts`, `spine.ts`, `views.ts`, `frontend/components/shell/nav.ts`, `SideRail.tsx`, `TabBar.tsx`, `frontend/components/shelf/NotFoundScreen.tsx`, and their tests; `scripts/look/shelf-check.mjs`, `visitor-check.mjs`

**Interfaces:**
- Consumes: Tasks 3 and 6.
- Produces: `/shelf` shows the shelf; the shelf link and every "Go to my shelf" button go there; `/` redirects (307) to `/feed` when the request has neither `__Host-ps_session` nor `ps_session`, by a `redirects()` rule in the Next config with two `missing` cookies, and shows the shelf otherwise.
- Produces: `SpineState` gains `"saved"`; `volumeActions` for it: "Read" (or "Continue from page N" and "Start from page 1"), "Book page", "Remove from my shelf".

- [ ] **Step 1: Write failing tests**: `ShelfLabel` "02", "Saved from the feed" with ids of its own; both rows are in one `StandFrame` with one lamp; a saved spine says `@reader_one`, its aria label ends "Saved · made by @reader_one. Press Enter to pick up."; the picked-up volume's line "Made by **@reader_one** · 35 pages. Saved from the feed."; the empty row "Save a manga from the feed and it stands here." with "Go to the feed"; the sub-line "5 volumes made by you. 3 saved from the feed. Pick one up to see what you can do with it."; a member who cannot make manga has only the saved row; a guest's `/shelf` is the public stand; nav: a guest has Feed, Shelf, Make, You and a signed-in person Feed, My shelf, Make, You; the words "Read as a guest. Sign in to save manga or make your own."
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `usePickUp` gets both lists as one; a book cannot be in both, because a person cannot save their own. The saved row is loaded beside the first and never delays it; its failure shows one line in its own place.
- [ ] **Step 4: Prove the way in** on a production build with `Host: panels.example.test` and `X-Forwarded-Proto: https`: `/` without a cookie answers 307 with `Location: /feed`; with a cookie 200.
- [ ] **Step 5: Run** the frontend suite and `--only shelf,visitor,pickup,feed,errors`. A change in `pickup.ts` runs `pickup-check.mjs` before the review closes. Check that the loading view of the shelf does not move when both rows arrive (`shift-check.mjs`).
- [ ] **Step 6: Commit** `feat: Saved from the feed, and the feed is the way in`.

### Task 8: Report and hide on screen

**Files:**
- Create: `frontend/components/feed/CardMenu.tsx`, `frontend/components/report/ReportDialog.tsx`, `frontend/components/settings/ReportsPanel.tsx` (+ CSS and tests)
- Modify: `frontend/lib/api.ts`, `frontend/lib/words.ts`, `frontend/components/feed/FeedScreen.tsx`, `frontend/components/reader/Reader.tsx`, `frontend/components/settings/chapters.ts`, `SettingsScreen.tsx`, `frontend/app/(app)/books/[id]/page.tsx`

**Interfaces:**
- Consumes: Task 4, Task 5 (`menu`).
- Produces: `reportBook`, `getReports`, `closeReport`, `setHidden` in `lib/api.ts`; Settings chapter id `"reports"` for `isSiteOwner(me)` only.

- [ ] **Step 1: Write failing tests** for the words: menu button aria "More about this manga"; item "Report this manga"; dialog title "Report this manga", choices "It copies a book it should not", "It is harmful or hateful", "Something else", field "Say more, if you like", button "Send report", small print "The site owner reads this. We do not keep who sent it."; after: "Thank you. The site owner will look at it."; the panel "Reports", empty "No reports.", buttons "Hide this manga", "Show it again", "Nothing wrong"; the maker's book page of a hidden manga: "**The site owner hid this manga.** Only you and the site owner can see it." with no Keep private switch; the maker's own card has no Report item.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** with the existing `Modal`.
- [ ] **Step 4: Run** the frontend suite and `--only feed,reader,settings,book`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: report a manga, and the owner's list of reports`.

### Task 9: The Privacy page, the fixtures and the go-live notes

**Files:**
- Modify: `frontend/lib/words.ts`, `frontend/components/privacy/PrivacyScreen.test.tsx`, `frontend/scripts/seed-fixture.ts`, `scripts/look/README.md`, `docs/v0.4/STEP3-GO-LIVE.md`, `README.md`

**Interfaces:**
- Produces: fixture state `feed`: 12 public manga by 4 sample makers, 3 of them saved by the sample reader, 1 private, 1 hidden, 1 with one page only.

- [ ] **Step 1: Privacy**, pinned in the test: in "What we keep about you" `The manga you saved, and when. Nobody else sees that list.`; `Public manga can be read by anyone and show in the feed with your handle. Private ones only by their maker and the site owner.`; `If someone reports a manga we keep the reason and the note, not who sent it.`; in "Cookies and your browser" `If you press Save before you sign in, your browser remembers that one manga for up to 10 minutes, so that it can be saved when you come back.`; in "Deleting your account" the list of what goes gains `the list of manga you saved`. The Keep private switch's hint: `Public manga show in the feed with your handle.` The review checks each sentence against the code.
- [ ] **Step 2: Go-live notes**: `python -m app.migrate step3` first without and then with `--apply`, before the new release starts, and once more after; what to look at on `/feed`, `/` and `/shelf` afterwards.
- [ ] **Step 3: Pictures for the owner**: feed (desktop, phone), FIN, Saved, sign-in from Save, both shelves, Reports; light and dark.
- [ ] **Step 4: Run** every suite and the full look set. Expected: all pass.
- [ ] **Step 5: Commit** `docs: the Privacy page, the fixtures and the go-live notes for the feed`.

## Before the pull request

- [ ] Whole-pull-request review on `opus`: first who can see what (feed, saves, hidden, reports), then the phone. One fix wave, one scoped re-review.
- [ ] CI green; merge into `release/v0.4`; `main` unchanged.
