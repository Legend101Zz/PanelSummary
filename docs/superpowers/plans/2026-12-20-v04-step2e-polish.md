# v0.4 Step 2, Part E: Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new visitor's first pages hold still while they load, nothing looks broken at 390 px or 1440 px in light or dark, every control shows it heard the press, and the shelf's hanging lamp becomes the theme switch.

**Architecture:** A remembered view (`maker`, `member` or `guest`) is stored on every `/auth/me` answer and set on `<html data-view>` by a blocking head script, beside today's theme script; CSS uses it only to size empty slots, and skeletons are reshaped to the real pages. The lamp is a `<button>` that calls `useTheme().setPref` inside `document.startViewTransition` (with `flushSync`), so React and `data-theme` change in one update while a `clip-path: circle()` grows from the bulb. Two new look scripts (`shift-check.mjs`, `shelf-check.mjs`) measure what the audit measured by hand.

**Tech Stack:** Next.js 15.5 App Router, React 19, CSS Modules, vitest 4 (node environment, `react-dom/server` renders, no jsdom), playwright-core 1.55 with the system Chrome, and Playwright's WebKit for the Safari check. No new runtime or dev dependency.

**Spec:** `docs/superpowers/specs/2026-12-20-v04-step2e-polish-design.md`. The audit it quotes (`Book-Reel-scratch/v04-build/part-e/audit.md`, outside the repository) and its scratch scripts (`part-e/scripts/cls.mjs`, `darkshelf.mjs`, `lib.mjs`) are the starting point for Tasks 6 and 12.

## Global Constraints

- All work goes to `release/v0.4` through pull requests. Never push to, merge into or open a pull request into `main`.
- Commits use the author identity in the spec's Constraints section. Plain commit messages. No `Co-Authored-By` line and no AI attribution in commits, pull requests or code comments.
- The repository is public: no secret, no real email, no real person's name, no absolute machine path. Placeholders: `<books dir>`, `<browsers dir on the SSD>`, `<dir>`. Test people: Sample Owner (`owner@example.test`, handle `sample_owner`) and Sample Reader (`reader@example.test`, handle `sample`).
- Never change the manga page art, the renderer (`packages/manga-render`), the goals or the prompts. No server change (the carry-ins need none). No new feature beyond the lamp; `feed` and `share` stay off.
- No new runtime dependency and no new dev dependency. WebKit is a browser download, not a package.
- Look rules: `--app-*` tokens only; orange for the one main action of a screen; focus ring `3px solid var(--app-focus)` offset 3px; targets at least 44 px; sentences at least 16 px, labels at least 14 px; light and dark, checked at 390 and 1440.
- Motion: animate only `transform`, `opacity` and `clip-path`; 600 ms or less; nothing moves under `prefers-reduced-motion: reduce`; hover only inside `@media (hover: hover)`; buttons get no hover.
- The remembered view sizes empty space only. No control, no word for a person and no data comes from it. Controls appear only once `/auth/me` has answered.
- Words live in `frontend/lib/words.ts`. Copy quoted in this plan is exact.
- `frontend/app/tokens.css` stays a byte copy of `docs/design/tokens.css` (`lib/tokens.test.ts`): a token change edits both. Every `var(--app-…)` used under `app/` and `components/` must be declared there; local layout properties (`--lamp-at`, `--reveal-x`, …) do not start with `--app-`.
- Look scripts run on the fixture stack only and abort every non-GET request. No real model call. Never run `scripts/acceptance/*`.
- Test hooks that must keep working in the maker's view: exactly one "Generate manga" button on the book page; "Retry failed pages"; `input[type=file]` on `/upload`; "could not be drawn"; "Sources" and `#source-drawer`; the URL shapes `/upload`, `/books/{id}`, `/books/{id}/read?edition=&page=`.

## Commands

- Backend tests: `cd backend && TEST_MONGODB_URL=mongodb://127.0.0.1:27028 .venv/bin/python -m pytest tests -q -rs`
- Frontend: `cd frontend && npx tsc --noEmit && npx vitest run` (one file: `npx vitest run <path>`)
- Fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales GOOGLE_CLIENT_ID=test-client GOOGLE_CLIENT_SECRET=test-secret OWNER_EMAIL=owner@example.test ./start.sh` (sign-up open). Stop only with `./stop.sh`.
- Seed: `SEED_BOOKS_DIR="<books dir>" apps/agent-worker/node_modules/.bin/tsx frontend/scripts/seed-fixture.ts --storage "$PWD/storage" --state done`. Add `--with-visitor-books` for `visitor-check.mjs`; `book-check.mjs` refuses while those books are seeded, so reseed without it before book-check.
- `next dev` rewrites `frontend/next-env.d.ts`: before every commit, `git checkout -- frontend/next-env.d.ts`.
- Stable ids: Happy Prince `1299c0bd0f84fc7722eeb820` (edition `8bd807c518ebcbba9dc61bee`), Civil Disobedience `fa51abc2f62e287bf07874c3`, reading book `bdb96b664a9ad530bf66e4fb`. In the commands below `H` and `C` are the first two.
- Look runs named per task (all from `scripts/look/README.md`): `shots` = `node scripts/look/shots.mjs --fixture --out <dir>`; `guards` = the press guard runs block in the README; `pickup` = `pickup-check.mjs pick $H,$C`; `edge` = `edge-check.mjs`; `upload` = `upload-check.mjs`; `reader` = `reader-check.mjs read $H`; `account` = `account-check.mjs --out <dir>`; `visitor` = `visitor-check.mjs --out <dir>` (seed `done --with-visitor-books`); `settings` = `settings-check.mjs`; `errors` = `errors-check.mjs`; `shift` = `shift-check.mjs` (Task 6); `shelf` = `shelf-check.mjs` (Task 12). Every run ends with 0 FAIL and no unexpected write.

## Review Focus

1. A stored view that is wrong for the person (a maker's browser now signed out, an edited value such as `admin`, storage that throws): no control appears before `/auth/me` answers, and the slot corrects at the answer. Owned by Tasks 7 and 8.
2. The lamp pressed twice fast (double click, Enter held down with key repeat, a click during the reveal): exactly one switch, the theme never half-switched. Owned by Tasks 12 and 13.
3. A view transition that is skipped or fails (tab hidden, a second transition): the new theme is still applied and the lamp takes presses again. Owned by Task 13.
4. Very long titles, authors with brackets or no last word, and 20-character handles at 360 px: titles end in "…", nothing is clipped, handles never break. Owned by Task 3.
5. `/auth/me` that never answers or fails (offline): skeletons do not wait forever, the guest's page is drawn, and the stored view is not overwritten. Owned by Tasks 7 and 11.

---

## Pull request A: carry-ins, words and things that look broken (Tasks 1 to 5)

Static changes only: words, shapes and small layout fixes, plus the carry-ins the spec puts first. No new mechanism, so it ships alone and gives the later measurements a clean base.

### Task 1: Carry-ins from the step 2 re-review

**Files:**
- Modify: `docs/v0.4/STEP2-GO-LIVE.md` (step 7, about line 342; "Changing a setting later", about line 387 on)
- Modify: `frontend/lib/words.ts` (`ACCOUNT`), `frontend/components/settings/AccountPanel.tsx:249`, `frontend/components/settings/SettingsScreen.test.tsx:239-243`
- Modify: `frontend/components/reader/Reader.tsx:45-46` (delete the comment over `type Mode`)
- Modify: `scripts/look/visitor-check.mjs` (`NOT_HERE_WORDS`, about line 243)
- Modify: `scripts/fixtures/seed_states.py:48,487`, `scripts/fixtures/README.md:18`; Test: `backend/tests/test_fixture_seed.py`

**Interfaces:**
- Produces: `ACCOUNT.sampleCantDelete = "This account holds the site's sample book, so it can't be deleted here."` (the server's 409 sentence). `DeleteAccount` with `canDelete === false` shows `ACCOUNT.ownerCantDelete` when `user.role === "owner"`, else `ACCOUNT.sampleCantDelete` (the server's `can_delete` is false for a member only when they hold the sample).
- Produces: `seed_states.py --exports` defaults to `os.environ.get("SEED_EXPORTS_DIR", "none")`; `DEFAULT_EXPORTS` is removed. The README says "default: `$SEED_EXPORTS_DIR`, else `none`".

- [ ] **Step 1: Write the failing tests.** In `SettingsScreen.test.tsx`, rename the stale-owner test to "a member who holds the sample has no button and is told why" and expect `ACCOUNT.sampleCantDelete`, not "The owner account can't be deleted here."; keep the owner case expecting `ownerCantDelete`. In `test_fixture_seed.py`:

```python
def test_fixture_files_hold_no_machine_path():
    repo = Path(__file__).resolve().parents[2]
    for rel in ("scripts/fixtures/seed_states.py", "scripts/fixtures/README.md"):
        text = (repo / rel).read_text()
        assert "/Volumes/" not in text and "/Users/" not in text, rel
```

- [ ] **Step 2: Run** `npx vitest run components/settings` and the backend command → both fail.
- [ ] **Step 3: Implement.** Words and `DeleteAccount` as above; delete the Reader comment (leave `type Mode` and one blank line above it); `NOT_HERE_WORDS = ["This manga is not here.", "This page is not here."]`; the exports default. Runbook: step 7 says the stranger's reader shows "This manga is not here."; "Changing a setting later" says to move the books to the new owner FIRST, before the new owner installs the sample or adds a PDF (the unique index on owner and PDF hash), and checks `db.library_books.countDocuments({ owner_id: "<old hex>" })` → `0` instead of "`distinct("owner_id")` must be exactly one value".
- [ ] **Step 4: Run** the frontend and backend commands → pass. `rg -n "/Volumes/|/Users/" scripts/fixtures` → nothing. Look: `visitor` → 0 FAIL.
- [ ] **Step 5: Commit** `docs, web, dev: carry-ins from the step 2 re-review`.

### Task 2: Words for people who cannot make manga

**Files:**
- Modify: `frontend/lib/words.ts`, `lib/words.test.ts` (lines 350 and 377 pin the old hint)
- Modify: `frontend/components/shell/nav.ts`, `nav.test.ts`, `SideRail.tsx`, `TabBar.tsx`, `AppShell.test.tsx`
- Modify: `frontend/components/book/BookHero.tsx`, `book-hero.module.css`, `BookHero.test.tsx`, `KeepPrivate.test.tsx`
- Modify: `frontend/components/shelf/ShelfScreen.tsx`, `shelf.module.css`, `Stand.tsx`, `stand.module.css`, `NotFoundScreen.tsx`, `MakeSoon.tsx`, `AddBookScreen.tsx`, `ShelfScreen.test.tsx`, the not-here heading's CSS (`state.module.css`) and the reader's not-here title CSS
- Modify: `frontend/components/reader/FinView.tsx`, `frontend/components/settings/SettingsScreen.tsx`, `SettingsScreen.test.tsx`, `scripts/look/visitor-check.mjs`

**Interfaces:**
- Produces (`words.ts`): `shelfLabel(canMake: boolean): string` ("My shelf" / "Shelf"); `shelfButton(canMake: boolean): string` ("Go to my shelf" / "Go to the shelf"); `notHereHint(canMake: boolean): string` ("Check the link, or go to your shelf." / "Check the link, or go to the shelf."), used by `readerEnd` and `NotFoundScreen`; `settingsLede(signedIn: boolean): string` (signed in: today's `SETTINGS_LEDE`; guest: "Your reading settings, and how to sign in."); `aboutHeading(canMake: boolean): string` ("What leaves your computer" / "About PanelSummary"); `kickerParts(author: string | null | undefined, handle: string | null, mine: boolean): { lead: string; handle: string | null }`; `KEEP_PRIVATE.on = "Private, only you see it"`, `KEEP_PRIVATE.off = "Public, anyone with the link can read it"`.
- Produces (`nav.ts`): `railItems(f: Features, canMake: boolean): NavItem[]`, `tabItems(f: Features, make: MakeSlot, canMake: boolean): NavItem[]`; the shelf item's label is `shelfLabel(canMake)`. Callers pass `me.status === "ready" && me.canMake`, so the word while loading is "Shelf" (never decided by the remembered view).
- Rules: the BookHero back link, FIN's shelf link, `NotFoundScreen` and `AddBookScreen` buttons and `MakeSoon` use the two functions with `useMe().canMake`. `PublicShelf`'s `h1` is `VISITOR.publicTitle` for guests and members. Its plate shows only at 821 px and up (the `h1` says it on a phone): `Stand` and `StandFrame` take `plate?: "always" | "wide"` (default `"always"`). At 1440 the public `h1` stays on one line (`white-space: nowrap`, and the head column is wide enough for it). The kicker renders `lead` and then `<span data-part="handle">` with `text-transform: none; letter-spacing: normal; white-space: nowrap`. The not-here headings get `text-wrap: balance`. Settings → About: `aboutHeading(me.canMake)`, and `SETTINGS_COST` only when `me.canMake`; the lede is `settingsLede(me.user !== null)`.

- [ ] **Step 1: Write the failing tests.**

```ts
// lib/words.test.ts
it("the shelf words are the maker's own only", () => {
  expect([shelfLabel(true), shelfLabel(false)]).toEqual(["My shelf", "Shelf"]);
  expect([shelfButton(true), shelfButton(false)]).toEqual(["Go to my shelf", "Go to the shelf"]);
  expect(notHereHint(false)).toBe("Check the link, or go to the shelf.");
  expect(notHereHint(true)).toBe("Check the link, or go to your shelf.");
});
it("About and the lede say nothing a visitor does not have", () => {
  expect(aboutHeading(false)).toBe("About PanelSummary");
  expect(aboutHeading(true)).toBe("What leaves your computer");
  expect(settingsLede(false)).not.toMatch(/privacy/i);
});
it("the kicker keeps the handle apart, as typed", () => {
  const k = kickerParts("Oscar Wilde", "sample_owner", false);
  expect(k.handle).toBe("@sample_owner");
  expect(k.lead + k.handle).toBe(madeByLine("Oscar Wilde", "sample_owner"));
  expect(kickerParts("Oscar Wilde", "sample_owner", true).handle).toBeNull();
});
```

Also: `nav.test.ts` (shelf label per `canMake` in both lists); `AppShell.test.tsx` (owner ready: "My shelf"; guest, member, loading: "Shelf" and no "My shelf"); `BookHero.test.tsx` (a visitor's back link says "Shelf"; the kicker has `data-part="handle">@sample_owner<`); `KeepPrivate.test.tsx` (the line says neither "On ·" nor "Off ·"); `SettingsScreen.test.tsx` (guest and member About: "About PanelSummary", no "MiniMax-M3"; owner About unchanged); `ShelfScreen.test.tsx` (a member's public shelf has no "My shelf").
- [ ] **Step 2: Run** `npx vitest run lib components` → fail.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Add to `visitor-check.mjs`:** on the guest shelf at 390, "Public manga" is visible once (`visibleCount` of elements whose own text is "Public manga" is 1); at 1440 the `h1` is one line (`height < 1.5 × line-height`). **Run** the frontend command → pass; look: `visitor`, `errors`, `reader`, `settings`, `account` → 0 FAIL (the owner's expectations in `errors-check` and `reader-check`, "Go to my shelf" and "My shelf", do not change).
- [ ] **Step 5: Commit** `web: words for people who cannot make manga`.

### Task 3: Spines, authors, handles and "Room for more"

**Files:**
- Modify: `frontend/components/shelf/Volume.tsx`, `volume.module.css`, `spine.ts`, `Stand.tsx`, `stand.module.css`, `PickedVolume.tsx`, `pickup.module.css`, `frontend/components/shell/SideRail.tsx`, `shell.module.css`
- Test: `frontend/components/shelf/Volume.test.tsx`, `spine.test.ts`, `Stand.test.tsx`; Modify: `scripts/look/kit.mjs`, `shots.mjs`, `visitor-check.mjs`

**Interfaces:**
- Produces (`Volume.tsx`): `authorLine(author: string): string` (drops every bracketed part, `(…)` or `[…]`, and an unclosed bracket to the end; trims); `surname(author: string): string` becomes the last word of `authorLine(author)`, upper-cased, `""` when none is left. The picked-up volume uses `authorLine` wherever it shows the full author.
- Produces (`spine.ts`): `type SpineTitleRoom = { columns: number; perColumn: number }`; `spineTitleRoom(book: LibraryBook, phone: boolean, withAuthor: boolean): SpineTitleRoom` (columns from `spineWidth` minus the 20 px author column and padding, over the line height: 16 px × 1.1 desktop, 14 px × 1.1 phone; `perColumn` from the title box height over a measured average glyph advance of the display font, rounded down); `fitSpineTitle(title: string, room: SpineTitleRoom): string`: words are placed greedily into columns of `perColumn` characters; if all fit, the title is returned unchanged; otherwise the result is the words that fit with "…" joined to the last one, dropping words until the last column holds its word plus "…"; only a first word longer than one column is cut, to `perColumn - 1` characters plus "…".
- `Volume` renders the fitted title in `<span data-part="title">` with `overflow-wrap: normal` (no mid-word break); the full title stays in the volume's accessible name.
- `Stand` renders "Room for more" only when `addSlot` is true (the maker). `.roomBox` is hidden when its container is under 120 px wide and is at most 260 px wide.
- Handles (`.coverMaker` on the pick-up, `.handle` in the rail foot): `overflow-wrap: normal; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0`.
- Produces (`kit.mjs`): `export async function shelfChecks(page, tag): Promise<string[]>`: problems found. Every visible `[data-part="title"]` has `scrollHeight <= clientHeight + 1` and `scrollWidth <= clientWidth + 1` and ends in "…" or equals its volume's full title; a visible "Room for more" box is 120 to 260 px wide.

- [ ] **Step 1: Write the failing tests.**

```ts
it("the author line drops what is in brackets", () => {
  expect(surname("Hans Christian Andersen (Project Gutenberg #1597)")).toBe("ANDERSEN");
  expect(surname("Andersen [tr. Someone]")).toBe("ANDERSEN");
  expect(surname("Andersen (#1597")).toBe("ANDERSEN");
  expect(surname("(anon)")).toBe("");
  expect(authorLine("Oscar Wilde (1854-1900)")).toBe("Oscar Wilde");
});
it("a spine title is cut at a whole word and ends in …", () => {
  expect(fitSpineTitle("The Happy Prince", { columns: 2, perColumn: 12 })).toBe("The Happy Prince");
  expect(fitSpineTitle("The Happy Prince and Other Tales", { columns: 2, perColumn: 12 })).toBe("The Happy Prince and…");
  expect(fitSpineTitle("Supercalifragilistic", { columns: 1, perColumn: 10 })).toBe("Supercali…");
  const long = fitSpineTitle("word ".repeat(40).trim(), { columns: 3, perColumn: 11 });
  expect(long.endsWith("…")).toBe(true);
  expect(long).not.toMatch(/ …$/);
});
it("Room for more is the maker's only", () => {
  expect(renderToStaticMarkup(<Stand books={BOOKS} onPick={noop} addSlot={false} />)).not.toContain("Room for more");
  expect(renderToStaticMarkup(<Stand books={BOOKS} onPick={noop} />)).toContain("Room for more");
});
```

- [ ] **Step 2: Run** `npx vitest run components/shelf` → fail.
- [ ] **Step 3: Implement** the interfaces; measure the glyph advance in Chrome on the fixture shelf and write it as a named constant next to `spineTitleRoom`.
- [ ] **Step 4:** Call `shelfChecks` on the shelf in `shots.mjs` (owner) and in `visitor-check.mjs` (guest and member); in `visitor-check.mjs` also check that the picked-up volume's `@handle` line is one line at 390. **Run** the frontend command → pass; look: `shots`, `visitor`, `pickup`, `edge` → 0 FAIL.
- [ ] **Step 5: Commit** `web: spine titles end in …, authors drop brackets, handles never break`.

### Task 4: Bursts fade out, and the "opens soon" page

**Files:**
- Modify: `frontend/components/ui/motifs.module.css` (`.burst`), `frontend/components/shelf/state.module.css` (drop the 404's own mask, now the same), `frontend/components/shelf/MakeSoon.tsx`, `add.module.css`, `frontend/lib/words.ts`
- Test: `frontend/components/ui/Sfx.test.tsx`, `frontend/components/shelf/MakeSoon.test.tsx`

**Interfaces:**
- `.burst` mask and `-webkit-mask` become `radial-gradient(closest-side, transparent 40%, #000 78%, #000 86%, transparent 100%)` (the 404's values), which fixes the book page, FIN and the pick-up at once.
- Produces: `VISITOR.soonLine = "Until then, read the public manga on the shelf."`. `MakeSoon` is an empty state: a `<Burst>` behind the title, the `h1` `VISITOR.soon`, the line, and the button `shelfButton(false)` to `/`.

- [ ] **Step 1: Write the failing tests.** `Sfx.test.tsx` "the burst fades back to transparent before its box edge": read `motifs.module.css`, take the `.burst` block, expect both mask declarations to match `/#000 86%, transparent 100%\)/`. `MakeSoon.test.tsx`: the markup has `<span aria-hidden="true"` with an inline `width:…px;height:…px` (the burst), the title, `VISITOR.soonLine`, and a link to `/` reading "Go to the shelf"; still no `input`.
- [ ] **Step 2: Run** `npx vitest run components/ui components/shelf` → fail. **Step 3: Implement.** **Step 4: Run** → pass; look: `upload`, `account`, `reader`, `errors` → 0 FAIL.
- [ ] **Step 5: Commit** `web: bursts fade before their edge; a proper "opens soon" page`.

### Task 5: The phone bar after a MiniMax stop, the reader's top bar, and the Settings strip

**Files:**
- Modify: `frontend/components/book/RunPanel.tsx` (stopped state on a phone; `barEndLine`), `frontend/lib/words.ts`, `RunPanel.test.tsx`
- Modify: `frontend/components/reader/Reader.tsx`, `reader.module.css`
- Modify: `frontend/components/settings/settings.module.css`
- Modify: `scripts/look/book-check.mjs`, `reader-check.mjs`, `settings-check.mjs`

**Interfaces:**
- Produces: `BAR_PROVIDER_STOP = "MiniMax stopped the drawing."`, the phone bar's line after a provider stop (fits one line at 360). It is the maker's view only: a guest or member never sees a provider word (step 2's rule; `visitor-check.mjs` fails on "MiniMax").
- On a phone, the stopped state with a provider stop puts the buttons (`Resume drawing`) above the note, so they sit well clear of the bar; the order elsewhere is unchanged.
- The reader's `.title` is no longer clipped (line box tall enough for the display font; ellipsis kept). In FIN the tools row keeps its box (an empty `aria-hidden` row with no control) and `.counter` has a fixed minimum width, so "The end" sits where "Page N of M" was.
- Settings at 820 px and below: `.tocList` wraps onto two rows (`flex-wrap: wrap`, no sideways scroll).

- [ ] **Step 1: Write the failing test.** `RunPanel.test.tsx` "after a MiniMax stop the bar says one short line": render `RunBar` kind `read` with a provider-stop edition; the bar text is "MiniMax stopped the drawing." and the render for `narrow` stopped has "Resume drawing" before the note's text.
- [ ] **Step 2: Run** `npx vitest run components/book` → fail. **Step 3: Implement.**
- [ ] **Step 4: Add look assertions:** `book-check.mjs` with `--expect stopped` at 390×844: "Resume drawing" is fully above the phone bar's top and the bar's line has `scrollWidth <= clientWidth`; `reader-check.mjs`: the top-bar title has `scrollHeight <= clientHeight`, and the counter's centre is the same within 1 px on the last page and on FIN; `settings-check.mjs`: at 390 every contents link is inside `0..390`. **Run** the frontend command → pass; seed `provider-stop` and run `book-check.mjs stop-390 $H --expect stopped`; then `guards`, `reader`, `settings`, `shots`, `visitor` (reseed `done --with-visitor-books`) → 0 FAIL.
- [ ] **Step 5: Commit** `web: the phone bar clears Resume drawing; the reader's title and The end hold still; the Settings strip wraps`.
- [ ] **Step 6: Pull request A** "Step 2e-A: carry-ins, words and things that look broken" into `release/v0.4`. CI green, whole-PR review, owner screenshots (below), merge.

**Owner screenshots, pull request A** (fixture stack, light and dark unless said): the book page kicker with `@sample_owner` (guest, 1440); the not-here screen at 390 (heading lines); the guest shelf at 390 ("Public manga" once) and 1440 (one line); spines with "…" and "ANDERSEN" (owner 1440 dark); the picked-up volume's handle (guest 390); "Room for more" for the owner at 390 and none for the guest; bursts on the book page, FIN and the pick-up (1440); the member's `/upload` at 390 and 1440; the provider-stop book at 390 (owner); the reader's top bar at 390 and the last page beside FIN; Settings at 390 (strip), guest and member About; Keep private in both positions.

---

## Pull request B: nothing jumps (Tasks 6 to 11)

One mechanism (the remembered view and reshaped skeletons) and the check that measures it. It is written first, fails on today's pages, and turns green task by task, so the safety rule ("space only") is reviewed on its own.

### Task 6: The layout-shift look check

**Files:**
- Create: `scripts/look/shift-check.mjs`
- Modify: `scripts/look/kit.mjs` (move `readStack` and `stackProblem` here from `visitor-check.mjs`, exported, unchanged), `visitor-check.mjs` (import them), `scripts/look/README.md` (a table row and a "Layout shift" paragraph)

**Interfaces:**
- `node scripts/look/shift-check.mjs [--who guest,member,owner] [--w 390,1440] [--delay 0,800] [--pages shelf,welcome,book,reader,upload,settings,404] [--states finished,partial,stopped,private,not-drawn,drawing] [--max 0.1] [--json <file>] [--no-reseed]`. Defaults: every value listed. Height 844 at 390, 900 at 1440.
- Book states come from three seeds, which the script runs itself (it needs `SEED_BOOKS_DIR`, else it stops with one plain line, unless `--no-reseed`): `complete` → finished (Happy Prince); `done --with-visitor-books` → partial (Happy Prince), not drawn (Civil Disobedience), private ("Private Fixture Tales"), stopped ("Stopped Fixture Tales"), with those two ids read from `GET /books` as the owner; `drawing` → drawing. It ends by reseeding plain `done`. It refuses to run when `stackProblem(readStack())` reports one.
- Per row (page, state, who, width, delay): one warm-up load in its own context (not measured, keeps dev compile time out); then two measured loads, each in a NEW context (nothing cached), with `signInAs(context, who)`, an init script that stores the person's own view (`localStorage["ps-view"]` = `maker` for the owner, else `who`) and installs the layout-shift observer from the audit's `cls.mjs` (buffered; sums entries without `hadRecentInput`; keeps the three largest sources' selectors and moves), every API GET held `delay` ms, every non-GET aborted and counted. Read the sum `2500 + 2 × delay` ms after network idle. The row's value is the worse of the two.
- Safety part, always first: as a guest with `ps-view` = `maker` stored and `/auth/me` held unanswered for 3 s, on `/welcome`, `/upload`, `/`, `/settings` and `/books/<C>`: no `input[type=file]`, no visible `a[href="/upload"]`, no text "Make your own manga", "Generate manga" or "Keep private". Then `/auth/me` is released.
- Output: `ok   safety /welcome: no maker control before /auth/me answers`; `ok   book:stopped owner 390 800ms 0.004`; `FAIL book:stopped owner 390 800ms 0.861 (main > section moved 375 px)`; then `writes attempted: N (all aborted)` and `R rows, F failed`. Exit 1 when `F > 0`. `--json` writes every row with its value, its sources and, on book rows, the height of the hero's `.top` (used in Task 9).

- [ ] **Step 1: Write the script** (above). `node --check scripts/look/shift-check.mjs` → no output.
- [ ] **Step 2: Run** on the fixture stack against today's code → FAIL on the welcome rows (guest, member) and the book rows on a phone, matching the audit's table; ok on reader and 404; safety rows ok. Look: `visitor` → 0 FAIL (the moved helpers).
- [ ] **Step 3: Commit** `look: a layout-shift check for every page, person and width`.

### Task 7: The remembered view

**Files:**
- Create: `frontend/lib/view.ts`, `frontend/lib/view.test.ts`
- Modify: `frontend/lib/me.tsx`, `lib/me.test.tsx`, `frontend/lib/api.ts`, `lib/api.test.ts`, `frontend/app/layout.tsx`

**Interfaces:**
- Produces (`lib/view.ts`):
  - `VIEW_KEY = "ps-view"`; `type RememberedView = "maker" | "member" | "guest"`
  - `parseView(raw: string | null | undefined): RememberedView` (anything else → `"guest"`)
  - `viewOf(me: Pick<MeData, "status" | "user" | "canMake">): RememberedView | null` (`null` unless `status === "ready"`; no user → `guest`; `canMake` → `maker`; else `member`)
  - `rememberView(me: Pick<MeData, "status" | "user" | "canMake">, storage?: Storage | null, root?: Element | null): void` (on a ready answer: writes the key and sets `data-view` on `<html>`; otherwise does nothing; never throws)
  - `forgetView(storage?: Storage | null, root?: Element | null): void` (removes the key, sets `data-view="guest"`; never throws)
  - `VIEW_SCRIPT: string`: reads the key in `try`, sets `data-view` on `document.documentElement` to `maker` or `member` when stored, else `guest`; in `catch` sets `guest`.
- Produces (`lib/me.tsx`): `reportMe(set: (s: MeData) => void): (s: MeData) => void` (calls `rememberView(s)` then `set(s)`); `MeProvider` builds its loader with `meLoader(reportMe(setData))`.
- `signOut()` and `deleteAccount()` in `lib/api.ts` call `forgetView()` after the server says yes (not on failure).
- `app/layout.tsx`: the head script is `THEME_SCRIPT + VIEW_SCRIPT` in the one `<script>`. Nothing else reads the remembered view: React code never reads `data-view` or the key.

- [ ] **Step 1: Write the failing tests** (`view.test.ts`, with a memory storage and a fake root like `theme.test.ts`):

```ts
const run = (stored: string | null | "throws") => { /* new Function("localStorage","document",VIEW_SCRIPT) */ };
it("the head script sets the stored view, else guest", () => {
  expect(run(null)).toBe("guest"); expect(run("maker")).toBe("maker");
  expect(run("member")).toBe("member"); expect(run("admin")).toBe("guest"); expect(run("throws")).toBe("guest");
});
it("a ready answer is remembered; loading and offline are not", () => {
  rememberView({ status: "ready", user: OWNER, canMake: true }, s, root);
  expect(s.getItem("ps-view")).toBe("maker"); expect(root.getAttribute("data-view")).toBe("maker");
  rememberView({ status: "offline", user: null, canMake: false }, s, root);
  expect(s.getItem("ps-view")).toBe("maker");
});
it("forgetting clears the key and the page is a guest's", () => { /* removes; data-view guest */ });
it("only view.ts, me.tsx, api.ts and layout.tsx name the remembered view", () => {
  // walk app/, components/, lib/ (.ts/.tsx, not tests): /VIEW_KEY|VIEW_SCRIPT|rememberView|forgetView|"ps-view"|dataset\.view|getAttribute\("data-view"\)/
  expect(hits).toEqual([]);
});
```

`me.test.tsx`: `reportMe(set)` with a stubbed global `localStorage`: a ready member answer stores `member` and calls `set`. `api.test.ts`: after `signOut()` resolves the key is gone; after a 500 it stays; the same for `deleteAccount("sample")`.
- [ ] **Step 2: Run** `npx vitest run lib` → fail. **Step 3: Implement.** **Step 4: Run** the frontend command → pass; look: `shift` safety rows ok, `account` → 0 FAIL.
- [ ] **Step 5: Commit** `web: the browser remembers whether it was a guest, a member or the maker`.

### Task 8: The frame, the welcome page and `/upload` hold the right space

**Files:**
- Modify: `frontend/components/shell/shell.module.css`, `TabBar.tsx`, `SideRail.tsx`, `AppShell.test.tsx`, `nav.test.ts`
- Modify: `frontend/components/landing/LandingScreen.tsx` (`MakeArea`), `landing.module.css`, `LandingScreen.test.tsx`
- Modify: `frontend/components/shelf/AddBookScreen.tsx`, `add.module.css`, `AddBookScreen.test.tsx`
- Create: `frontend/components/shell/rememberedView.test.tsx`

**Interfaces:**
- CSS pattern everywhere: the base rule is the guest's; `:global(html[data-view="member"]) .x` and `:global(html[data-view="maker"]) .x` override. Only `min-height` and `display` of empty boxes change.
- Tab bar: `grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr)` and no `--tabs` (the inline style goes). The empty `[data-slot="make"]` is `display: none` unless the view is `maker`. The rail's `.sidemakeSpace` likewise. The rail foot keeps the guest sign-in block's height for a guest.
- `MakeArea` while loading returns `<div className={styles.makeRoom} data-reserve="make" aria-hidden="true">` holding today's `UploadPanelRoom`; `.makeRoom` has the guest sign-in block's height, the member's one line, or (maker) shows the `UploadPanelRoom` inside, which is `display: none` for the others. Heights measured from the real blocks at 390 and 1440.
- `/upload` while loading returns `<main id="main" aria-busy="true" data-skeleton="upload">` with one `sr-only` status line "Loading" and an `aria-hidden` box sized per view (maker: the drop zone page; member: the "opens soon" page from Task 4; guest: the sign-in line).

- [ ] **Step 1: Write the failing tests.** `rememberedView.test.tsx` "with a stored maker view and /auth/me unanswered, no maker control is rendered": stub global `localStorage` with `ps-view` = `maker`, render `SideRail`, `TabBar`, `MakeArea` and `AddBookScreen` with `MeContext` status `loading`, and expect none of `href="/upload"`, `type="file"`, "Make your own manga", "Generate manga" in any markup. `AppShell.test.tsx`: no `--tabs` style; loading has one `data-slot="make"` in the tab bar, `aria-hidden`; owner ready has the `/upload` link. `LandingScreen.test.tsx`: loading has `data-reserve="make"` and no `<button`. `AddBookScreen.test.tsx`: loading has `aria-busy="true"` and `data-skeleton="upload"`, no `<input`.
- [ ] **Step 2: Run** `npx vitest run components` → fail. **Step 3: Implement.**
- [ ] **Step 4: Run** the frontend command → pass; look: `shift --pages welcome,shelf,upload` → 0 FAIL; `upload`, `account`, `errors` → 0 FAIL.
- [ ] **Step 5: Commit** `web: the tab bar, the welcome page and /upload hold the right space while loading`.

### Task 9: The book page arrives in one step

**Files:**
- Modify: `frontend/app/(app)/books/[id]/page.tsx`, `frontend/components/book/pageState.ts`, `pageState.test.ts`, `BookSkeleton.tsx`, `BookHero.tsx`, `VisitorBook.tsx`, `book-hero.module.css`, `BookHero.test.tsx`

**Interfaces:**
- Produces: `bookReady(book: BookDetail | null, editionsLoaded: boolean): boolean` (`book !== null && editionsLoaded`). The page (and the visitor's view) shows `BookSkeleton` until it is true, then the whole top at once.
- `.top` gets `min-height` per breakpoint (≥ 1180, 821–1179, ≤ 820), the largest top among the six states at that width from `shift-check --json`; the skeleton uses the same `.top`. `.coverWrap` has the volume's fixed box (286×500, phone 136×314), and the burst is centred at fixed pixel offsets in it, so neither its size nor its place changes. `BookSkeleton` draws the same `<Burst size={820} className={styles.burst} />`.

- [ ] **Step 1: Write the failing tests.** `pageState.test.ts`: `bookReady(null, true) === false`, `bookReady(BOOK, false) === false`, `bookReady(BOOK, true) === true`. `BookHero.test.tsx` "the skeleton and the hero draw the burst at the same size": both markups contain `style="width:820px;height:820px"`.
- [ ] **Step 2: Run** `npx vitest run components/book` → fail. **Step 3: Implement**; take the `min-height` values from `node scripts/look/shift-check.mjs --pages book --json <dir>/top.json`.
- [ ] **Step 4: Run** the frontend command → pass; look: `shift --pages book` → 0 FAIL for all six states, both widths, three people, both delays; reseed `done`; `guards`, `shots`, `visitor` → 0 FAIL.
- [ ] **Step 5: Commit** `web: the book page's top is as tall as it will be, from the first frame`.

### Task 10: "Draw only part of the book" holds its estimate and slides the rest

**Files:**
- Create: `frontend/components/book/flip.ts`, `flip.test.ts`
- Modify: `frontend/components/book/EstimateCard.tsx`, its CSS, `EstimateCard.test.tsx`, `frontend/lib/words.ts`

**Interfaces:**
- Produces: `ESTIMATE_PICK = "Pick a section"`. The estimate box is always rendered (`data-slot="estimate"`) with the height of a filled estimate: it says `ESTIMATE_PICK` in sections mode with nothing picked, and is empty in range mode.
- Produces (`flip.ts`): `flipFrom(prevTop: number, nextTop: number): string | null` (`translateY(<prev − next>px)` when the gap is at least 1 px, else `null`); `useFlip(ref: RefObject<HTMLElement | null>, key: unknown): void` (in a layout effect, compares the element's top with the last one and plays `el.animate([{ transform: from }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(.2,.7,.2,1)" })`; nothing under reduced motion). The block under the chooser uses it, keyed on the scope; a part that appears is revealed with `clip-path: inset(0 0 100% 0)` → `inset(0)` in the same 200 ms.

- [ ] **Step 1: Write the failing tests.** `flip.test.ts`: `flipFrom(400, 31) === "translateY(369px)"`, `flipFrom(0, -419) === "translateY(419px)"`, `flipFrom(10, 10.4) === null`. `EstimateCard.test.tsx` "the chooser open with nothing picked keeps the estimate box": `data-slot="estimate"` and "Pick a section".
- [ ] **Step 2: Run** `npx vitest run components/book` → fail. **Step 3: Implement.** **Step 4: Run** → pass; look: `book-check.mjs guard-choose $C --guard done --expect choose --choose` and `scroll-choose $C --guard done --expect choose --choose --scroll --long-chooser` and `book-check.mjs line-choose $C --expect choose --choose --line` → 0 FAIL.
- [ ] **Step 5: Commit** `web: choosing part of a book no longer jumps the page`.

### Task 11: Settings waits for the person; error lines take a slot

**Files:**
- Modify: `frontend/components/settings/SettingsScreen.tsx`, `settings.module.css`, `SettingsScreen.test.tsx`, `AccountPanel.tsx`, its CSS
- Modify: `frontend/components/book/KeepPrivate.tsx`, `KeepPrivate.test.tsx`

**Interfaces:**
- `SettingsScreen` shows `SettingsSkeleton` (`<main id="main" aria-busy="true" data-skeleton="settings">`, the title, the contents strip and one chapter's boxes) only while `me.status === "loading"`; `ready` and `offline` draw the chapters at once (offline: the guest's).
- Produces (`KeepPrivate.tsx`): `keepPrivateLine(on: boolean, error: string | null): { text: string; alert: boolean }`: the error, when there is one, takes the hint line's place (`role="alert"` on that same `<p>`), so the page keeps its height.
- The sign-out row always holds its problem slot (`<p data-slot="sign-out-problem">`, empty until a failure, at least one line high on a phone).

- [ ] **Step 1: Write the failing tests.** `SettingsScreen.test.tsx`: loading → `aria-busy="true"` and none of the chapter titles; offline → the guest chapters, no `aria-busy`; owner ready → Privacy, Drawing, Account and About in one render; signed in → `data-slot="sign-out-problem"` present. `KeepPrivate.test.tsx`: `keepPrivateLine(true, null)` is `{ text: KEEP_PRIVATE.on, alert: false }`; `keepPrivateLine(false, ACCOUNT.saveFailed)` is `{ text: "Saving did not work. Try again.", alert: true }`.
- [ ] **Step 2: Run** `npx vitest run components` → fail. **Step 3: Implement.**
- [ ] **Step 4: Run** the frontend command → pass. Look, the whole set: `shift` (every row) → 0 FAIL; `shots`, `guards`, `pickup`, `edge`, `upload`, `reader`, `account`, `visitor`, `settings`, `errors` → 0 FAIL.
- [ ] **Step 5: Commit** `web: Settings waits for the person; error lines take their own slot`.
- [ ] **Step 6: Pull request B** "Step 2e-B: nothing jumps" into `release/v0.4`, with the `shift-check` output (before from Task 6, after) in the body. CI green, whole-PR review, owner screenshots, merge.

**Owner screenshots, pull request B:** the welcome page while loading and loaded for guest, member and owner at 390; the book page skeleton and the loaded page at 390 and 1440 (finished, stopped), side by side; the `/upload` and Settings skeletons; the chooser before and after picking a section (1440 and 390); Keep private's error line (390).

---

## Pull request C: the night lamp, the dark shelf and controls that answer (Tasks 12 to 17)

Everything that moves, reviewed together against reduced motion, the 600 ms limit and the transform-only rule; it also brings the WebKit check the Safari item needs.

### Task 12: The shelf look check, in Chrome and WebKit

**Files:**
- Create: `scripts/look/shelf-check.mjs`
- Modify: `frontend/components/shelf/Stand.tsx` (hooks only: `data-lamp` on the lamp, `data-plate` on `ShelfLabel`), `scripts/look/README.md`

**Interfaces:**
- `node scripts/look/shelf-check.mjs [--browser chrome|webkit] [--who guest,member,owner] [--theme light,dark] [--widths 360,390,820,821,900,1024,1180,1280,1281,1366,1440,1920] [--measure] [--out <dir>]`. Height 844 at ≤ 820, else 900. Seed `done`. WebKit needs `PLAYWRIGHT_BROWSERS_PATH`, else the script stops with one plain line.
- Layout checks (both browsers): the lamp's rect and the plate's rect do not overlap; at ≥ 821, when the page does not scroll, `innerHeight − stand.bottom ≤ 48`; at ≥ 1281, the key-hint column and every `kbd` end inside `documentElement.clientWidth`; `shelfChecks` from Task 3.
- Light (Chrome, dark): mean luminance of an 80×30 crop of wall right under the bulb over a 30×30 crop of wall at the stand's far end at the same height (decoded through a canvas as `compare-shots.mjs` does; a crop that touches a spine or the plate is a FAIL) is at least 3 at ≥ 821 and 2.5 at ≤ 820.
- Lamp (Chrome, from Task 14 on; skipped with a line while there is no `button[data-lamp]`): a button named "Turn the lamp off (light theme)" in dark and "Turn the lamp on (dark theme)" in light, at least 44×44, reached by Tab with a 3 px outline. With `reducedMotion: "reduce"`: Enter flips `data-theme` and the name at once and `document.getAnimations()` is empty. Without it: a click sets `data-theme-switch="reveal"`; Enter pressed twice more at once leaves the theme as the first switch set it once the reveal ends; every animation running is 600 ms or less; a screenshot at 250 ms goes to `--out`. After the switch, a client move to `/settings` shows the matching Look choice checked, and `meta#ps-theme-color` has the theme's colour. No write leaves the browser.
- `--measure` prints, per width, the rects of the lamp, the plate, the stand and the key column, the light ratio, and in WebKit the computed widths of `.main`, `.head`, `.keys` and its grid tracks.

- [ ] **Step 1: Install WebKit** into the SSD folder, from the repository root: `PLAYWRIGHT_BROWSERS_PATH="<browsers dir on the SSD>" node node_modules/playwright-core/cli.js install webkit` → `ls "<browsers dir on the SSD>"` shows `webkit-2203` (the revision playwright-core 1.55 wants). See the notes about this folder.
- [ ] **Step 2: Write the script.** `node --check` → no output.
- [ ] **Step 3: Run** `shelf` in Chrome against today's code → FAIL on overlap (360, 900–1024, 1281–1366), the light ratio and the empty band (about 438 px at 1440 and 618 px at 1920). Run `PLAYWRIGHT_BROWSERS_PATH="<browsers dir on the SSD>" node scripts/look/shelf-check.mjs --browser webkit --widths 1281,1366,1440,1920 --measure`, and find from its numbers why the key column is cut in WebKit. Write the cause in the commit message body. Do not change product CSS in this task.
- [ ] **Step 4: Commit** `look: a shelf check for the lamp, the light and the key hints, in Chrome and WebKit`.

### Task 13: The theme switch, and the browser bar follows the choice

**Files:**
- Create: `frontend/lib/themeSwitch.ts`, `frontend/lib/themeSwitch.test.ts`
- Modify: `frontend/lib/theme.ts`, `lib/theme.test.ts`, `frontend/app/globals.css`, `frontend/app/tokens.css` and `docs/design/tokens.css` (`--app-reveal: 500ms;` in `:root`)

**Interfaces:**
- Produces (`theme.ts`): `THEME_COLORS: Record<ResolvedTheme, string> = { light: "#F4EFE3", dark: "#0E1424" }`; `THEME_COLOR_ID = "ps-theme-color"`; `applyThemeColor(pref: ThemePref, doc?: Document | null): void`: Light or Dark puts `<meta name="theme-color" id="ps-theme-color">` with that colour FIRST in `<head>` (it wins over the two media-query metas); System removes it. `applyTheme` calls it. `THEME_SCRIPT` does the same for a stored Light or Dark before the first paint, and still contains `localStorage.getItem("ps-theme")`.
- Produces (`themeSwitch.ts`):
  - `type Origin = { x: number; y: number }`; `type SwitchMode = "reveal" | "fade" | "instant"`; `FADE_MS = 200`
  - `interface SwitchDoc { documentElement: HTMLElement; startViewTransition?: (update: () => void) => { finished: Promise<unknown> } }`
  - `switchMode(doc: Pick<SwitchDoc, "startViewTransition">, reducedMotion: boolean): SwitchMode` (reduced motion → `instant`; else `reveal` when `startViewTransition` exists, else `fade`)
  - `bulbCentre(rect: { left: number; top: number; width: number; height: number }): Origin`
  - `revealRadius(origin: Origin, view: { width: number; height: number }): number` (distance to the farthest corner, rounded up)
  - `switchTheme(o: { apply: () => void; origin: Origin; view: { width: number; height: number }; doc: SwitchDoc; reducedMotion: boolean }): SwitchMode | null`
- `switchTheme` order: (1) if a switch is running for this `doc` (a module `WeakSet`), return `null`; (2) `instant`: `apply()`, return; (3) mark busy and set `data-theme-switch` = mode on `<html>`; (4) `reveal`: set `--reveal-x`, `--reveal-y`, `--reveal-r` (px) on `<html>`, `doc.startViewTransition(apply)`, and on `finished` settling either way, clear; (5) `fade`: `apply()`, clear after `FADE_MS`. Clearing removes the busy mark, the attribute and the three properties.
- `globals.css`: under `html[data-theme-switch="reveal"]`, `::view-transition-old(root)` has no animation and `::view-transition-new(root)` plays `ps-reveal` for `var(--app-reveal)` with `var(--app-ease)`, from `clip-path: circle(0 at var(--reveal-x) var(--reveal-y))` to `circle(var(--reveal-r) at …)`; `::view-transition-old(ps-lamp)` is hidden and the `ps-lamp` group and new view have no animation (the bulb changes at once). `html[data-theme-switch="fade"] .app-root` plays an opacity rise from 0.6 to 1 over 200 ms. The reduced-motion block already cuts all of these.

- [ ] **Step 1: Write the failing tests** (`themeSwitch.test.ts`, fake docs; `theme.test.ts`):

```ts
it("picks reveal, fade or instant", () => {
  expect(switchMode({ startViewTransition: vt }, false)).toBe("reveal");
  expect(switchMode({}, false)).toBe("fade");
  expect(switchMode({ startViewTransition: vt }, true)).toBe("instant");
});
it("measures from the bulb", () => {
  expect(bulbCentre({ left: 100, top: 20, width: 20, height: 12 })).toEqual({ x: 110, y: 26 });
  expect(revealRadius({ x: 0, y: 0 }, { width: 300, height: 400 })).toBe(500);
});
it("a reveal applies the new theme inside the transition's update", () => { /* apply not called before the update callback runs; --reveal-x set */ });
it("a second switch while a reveal runs is ignored and apply runs once", async () => {
  expect(switchTheme(o)).toBe("reveal"); expect(switchTheme(o)).toBeNull(); expect(apply).toHaveBeenCalledTimes(1);
  finished.resolve(); await flush(); expect(switchTheme(o)).toBe("reveal");
});
it("reduced motion switches at once with no transition", () => { /* vt not called, apply once, no data-theme-switch */ });
it("without View Transitions the theme changes at once and the fade ends after 200 ms", () => { /* fake timers */ });
it("a transition that fails still frees the lamp, and the theme was applied", async () => { /* finished rejects */ });
```

`theme.test.ts`: `THEME_SCRIPT` with `dark` stored prepends a meta with id `ps-theme-color` and content `#0E1424`; with nothing stored adds none; `applyThemeColor("light", doc)` updates the same meta to `#F4EFE3`; `applyThemeColor("system", doc)` removes it.
- [ ] **Step 2: Run** `npx vitest run lib` → fail. **Step 3: Implement.** **Step 4: Run** the frontend command → pass (`tokens.test.ts` included); look: `settings` → 0 FAIL.
- [ ] **Step 5: Commit** `web: a theme switch that reveals from a point, and the browser bar follows the choice`.

### Task 14: The night lamp

**Files:**
- Create: `frontend/components/shelf/Lamp.tsx`, `Lamp.module.css`, `Lamp.test.tsx`
- Modify: `frontend/components/shelf/Stand.tsx` (`StandFrame` renders `NightLamp` and the light; the old `Lamp()` goes), `stand.module.css`, `Stand.test.tsx`, `frontend/lib/words.ts`, `frontend/app/tokens.css` and `docs/design/tokens.css` (the dark `--app-lamp` value in both dark blocks, if the ratio needs it)

**Interfaces:**
- Produces (`words.ts`): `LAMP = { turnOff: "Turn the lamp off (light theme)", turnOn: "Turn the lamp on (dark theme)" }`; `lampLabel(resolved: ResolvedTheme): string` (dark → `turnOff`); `lampNext(resolved: ResolvedTheme): "light" | "dark"`.
- Produces (`Lamp.tsx`): `NightLamp({ className }: { className?: string })`, a `<button type="button" data-lamp aria-label={lampLabel(resolved)}>` around the `aria-hidden` SVG (cord, shade, bulb; rays and glow drawn with `display: var(--app-lampdisp)`, so day has none). The bulb's lit or unlit look comes from the theme tokens, so the first paint is right before React runs. `SWING_MS = 600`; `SWING_KEYFRAMES: Keyframe[]` (transform only, `rotate()` about the cord's top: `0deg, 6deg, -4deg, 2.5deg, -1deg, 0deg`).
- Click: `const mode = switchTheme({ apply: () => flushSync(() => setPref(lampNext(resolved))), origin: bulbCentre(bulb.getBoundingClientRect()), view: { width: innerWidth, height: innerHeight }, doc: document, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches })`; when `mode` is `reveal` or `fade`, the lamp body plays `SWING_KEYFRAMES` for `SWING_MS` with `element.animate` (never blocks). `null` does nothing. The button has `view-transition-name: ps-lamp`, a 3 px focus ring offset 3 px, and its box is at least 44 px.
- One shared value: `.stand` sets `--lamp-x: 50%` (84% at ≤ 820) and `--lamp-at: clamp(var(--lamp-min), var(--lamp-x), calc(100% - var(--lamp-half) - 8px))`, where `--lamp-min` is the plate's inline end plus `--lamp-half` plus 12 px. The lamp (`left: var(--lamp-at); transform: translateX(-50%)`) and the light both use `--lamp-at`. At narrow phones the lamp may draw smaller (a `scale()` on the lamp, with `--lamp-half` to match) so the clamp keeps it clear of the plate.
- The light is its own `aria-hidden` layer in `StandFrame` (replacing `.stand`'s first background), a cone from the bulb: a radial gradient of `var(--app-lamp)` clipped to a widening trapezoid with soft edges, under the books. Spines keep `.wash` unchanged.

- [ ] **Step 1: Write the failing tests.** `Lamp.test.tsx`: the server render is `<button type="button"` with `data-lamp` and `aria-label="Turn the lamp on (dark theme)"`, its SVG `aria-hidden`; `lampLabel("dark") === "Turn the lamp off (light theme)"`; `lampNext("dark") === "light"`; `SWING_KEYFRAMES` only sets `transform`, starts and ends at `rotate(0deg)`, and each turn is smaller than the one before. `Stand.test.tsx`: `StandFrame` holds exactly one `data-lamp` button, in both `plate` modes.
- [ ] **Step 2: Run** `npx vitest run components/shelf lib` → fail. **Step 3: Implement.** Set `--lamp-min`'s plate width and the dark `--app-lamp` from `shelf-check --measure`.
- [ ] **Step 4: Run** the frontend command → pass; look: `shelf` (Chrome) → the lamp, overlap and light checks ok at every width (the empty band may still fail until Task 15); `pickup`, `edge`, `visitor` → 0 FAIL.
- [ ] **Step 5: Commit** `web: the night lamp switches the theme`.

### Task 15: The wall fills the window, and the key hints fit in Safari

**Files:**
- Modify: `frontend/components/shelf/shelf.module.css`, `stand.module.css`, `ShelfScreen.tsx` (only if the Task 12 cause needs markup)

**Interfaces:**
- At ≥ 821: `.main` is at least the window's height and stretches its children; `.standCol` is a flex column and `.stand` grows (`flex: 1 0 auto`) so the wall, its dot screen and the light continue below the plank; the plank and the books keep their place and size. The books' row is centred under the lamp (`justify-content: safe center`). The same rules hold in light.
- The key column: the fix for the cause written in Task 12, nothing else.

- [ ] **Step 1: Run** `shelf` in Chrome and in WebKit (`--widths 1281,1366,1440,1920`) → FAIL on the empty band (and on the keys in WebKit), as recorded in Task 12.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** `shelf` in Chrome (all widths, both themes, three people) and in WebKit → 0 FAIL; `shots`, `visitor`, `pickup` → 0 FAIL.
- [ ] **Step 4: Commit** `web: the shelf wall fills the window; the key hints fit in Safari`.

### Task 16: One hover and one press

**Files:**
- Create: `frontend/components/ui/interact.module.css`, `frontend/components/ui/interact.test.ts`
- Modify: `frontend/components/ui/TextLink.module.css`, `Disclosure.module.css`, `Button.module.css`; `frontend/components/shell/shell.module.css` (`.nav`, `.tab`); `frontend/components/landing/landing.module.css` (`.thumb`); `frontend/components/settings/settings.module.css` (`.radio`, `.tocLink`); `frontend/components/book/Book.module.css` (a class on the contents links); `frontend/app/tokens.css` and `docs/design/tokens.css` (`--app-press: 70ms;`)

**Interfaces:**
- Produces (`interact.module.css`): `.hoverLine` (thicker underline, 4 px), `.hoverFill` (ink fill: `var(--app-ink)` ground, `var(--app-paper)` text), `.hoverLift` (`translateY(-2px)`), each only inside `@media (hover: hover)` and with no transition of its own; `.press` (`transition: transform var(--app-press) var(--app-ease)`, `:active` → `translateY(1px)`).
- Use (by `composes: … from "<relative path>/ui/interact.module.css"` in a single-class rule): `hoverLine press` on text links, contents links, Settings contents links and disclosure summaries; `hoverFill press` on side-rail links; `hoverLift press` on tabs, landing thumbnails and Settings rows.
- Kit buttons keep their 4 px press, now `transition: transform var(--app-press) var(--app-ease)` (the shadow still drops at once); still no `:hover` on `.btn`.

- [ ] **Step 1: Write the failing test** (`interact.test.ts`, reading the CSS files as text): every `:hover` rule in `interact.module.css` sits inside `@media (hover: hover)`; every `transition` in it and in `Button.module.css` names only `transform` or `opacity` and uses `var(--app-press)`; each listed module composes the listed classes from `interact.module.css`; `Button.module.css` has no `:hover`.
- [ ] **Step 2: Run** `npx vitest run components/ui` → fail. **Step 3: Implement.** **Step 4: Run** the frontend command → pass; look: `shots`, `settings`, `account`, `guards` → 0 FAIL.
- [ ] **Step 5: Commit** `web: one hover and one press for links, tabs, rows and thumbnails`.

### Task 17: Dialogs and sheets leave the way they came

**Files:**
- Create: `frontend/components/account/presence.ts`, `presence.test.ts`
- Modify: `frontend/components/account/Modal.tsx`, `Modal.module.css`, `SignInProvider.tsx`, `account.test.tsx`; `frontend/app/tokens.css` and `docs/design/tokens.css` (`--app-exit: 160ms;`); `scripts/look/account-check.mjs`

**Interfaces:**
- Produces: `type Presence = "closed" | "open" | "closing"`; `EXIT_MS = 160`; `presenceAfter(prev: Presence, open: boolean): Presence`; `usePresence(open: boolean): { mounted: boolean; closing: boolean }` (closing lasts `EXIT_MS`, 0 under reduced motion, then unmounts).
- `Modal` takes `closing?: boolean`. When it turns true: the page is un-inerted, scrolling is unlocked and focus returns to the opener AT ONCE (as today, only earlier); the scrim and dialog get `data-closing`, the dialog `aria-hidden="true"` and `inert`, `pointer-events: none`, and play the reverse of their opening for `var(--app-exit)` with `var(--app-ease-back)`: the scrim's opacity, the dialog's opacity and scale, the sheet sliding down (`translateY(100%)`) at ≤ 820. `SignInProvider` mounts the sign-in dialog and the handle dialog through `usePresence`.

- [ ] **Step 1: Write the failing tests.** `presence.test.ts`: `(closed, true) → open`, `(open, false) → closing`, `(closing, true) → open`, `(closing, false) → closing`, `(closed, false) → closed`; `EXIT_MS` is between 140 and 180. `account.test.tsx`: a `Modal` rendered with `closing` has `data-closing`, `aria-hidden="true"` and still `role="dialog"`.
- [ ] **Step 2: Run** `npx vitest run components/account` → fail. **Step 3: Implement.**
- [ ] **Step 4:** In `account-check.mjs`, after Esc on the sign-in dialog and the handle dialog: focus is on the opener within 50 ms, and the dialog is gone within 300 ms. **Run** the frontend command → pass; look, the whole set: `shift`, `shelf` (Chrome, and WebKit at ≥ 1281), `shots`, `guards`, `pickup`, `edge`, `upload`, `reader`, `account`, `visitor`, `settings`, `errors` → 0 FAIL. `npm run build` in `frontend` → passes.
- [ ] **Step 5: Commit** `web: the sign-in and handle dialogs leave the way they came`.
- [ ] **Step 6: Pull request C** "Step 2e-C: the night lamp, the dark shelf and controls that answer" into `release/v0.4`, with the Safari cause from Task 12 in the body. CI green, whole-PR review, owner screenshots, merge.

**Owner screenshots, pull request C:** the lamp lit (dark) and unlit (light) at 390 and 1440, guest and owner; the reveal mid-way both ways (1440); the lamp's focus ring; the dark shelf at 1440, 1920 and 390 and the light shelf at 1440 and 1920; the plate clear of the lamp at 360, 900, 1281 and 1366; the key hints at 1281 and 1440 from WebKit, then the owner's own look in Safari; Settings → Look after a lamp press; the browser bar colour on the owner's phone after a press; hover on a rail link, a tab, a thumbnail and a Settings row (1440); a dialog and a sheet mid-exit.

---

## Self-review

- **Spec coverage.** Group 1: remembered view (7), welcome, tab bar, `/upload` (8), book page (9), chooser (10), Settings and error lines (11), the committed check (6). Group 2: lamp button, labels, focus, click → `setPref` (14); animation, fallback, reduced motion, ignored second click (13, 14, checked in 12); shared position and cone light (14); wall, empty band, centred books, light theme (15); no plate overlap (14, checked in 12); theme-colour meta (13). Group 3: bursts (4), spine titles, authors, Room for more, handles (3), Settings strip, phone bar, reader title, "The end" (5), "opens soon" page (4), Safari keys (found in 12, fixed in 15). Group 4: hover and press (16), dialog and sheet exits (17). Group 5: every item (2). Carry-ins (1). Non-goals and anti-goals: Global Constraints, the source guard in Task 7, the safety rows in Task 6, `interact.test.ts`. Every existing look script is named in the last task of each pull request.
- **Step scan.** Each code step names its file, signature and pinned values; bodies are left out except the switch order and the title fitting, which the tests do not fully settle. Measured values (heights, glyph advance, `--lamp-min`, the dark `--app-lamp`) each name the command that produces them.
- **Type consistency.** `RememberedView`, `viewOf`, `rememberView`, `forgetView`, `VIEW_SCRIPT` (7) are what Tasks 6 and 8 assume; `switchTheme`, `bulbCentre`, `SwitchMode` (13) are what Task 14 calls; `shelfLabel`, `shelfButton` (2) are reused in 4; `shelfChecks` (3) is reused in 12; `data-lamp` and `data-plate` (12) stay on the new lamp (14).
- **Review Focus.** Line 1: Task 7 (`"admin"`, throwing storage, the source guard) and Task 8 (the safety render). Line 2: Task 13 (second switch ignored) and Task 12 (Enter twice during the reveal). Line 3: Task 13 (failed transition). Line 4: Task 3 (`fitSpineTitle` with a 40-word title, `surname("(anon)")`, the handle line in `visitor-check`). Line 5: Task 7 (offline does not overwrite) and Task 11 (offline draws the guest chapters).
- **Proportion.** About as long as the step 2 accounts plan for a spec of about the same size; the code blocks are tests.

## Notes for the build lead

Each note ends with the build lead's ruling (recorded in the build ledger).

1. **Playwright's browsers folder.** The spec says WebKit goes into "the browsers folder on the SSD that Playwright already points to". No such folder is set: there is no `PLAYWRIGHT_BROWSERS_PATH` in the environment or the shell files, so Playwright uses its macOS default `~/Library/Caches/ms-playwright`, on the internal disk. Its WebKit and several Chromium entries are links into a folder on the SSD that no longer exists, and there is no entry for `webkit-2203`, the revision playwright-core 1.55 needs. Ruling: install into an SSD folder outside the repository, which the build lead names in the Task 12 dispatch, with `PLAYWRIGHT_BROWSERS_PATH="<browsers dir on the SSD>"` set for the install and for every WebKit run (Task 12). The Chrome look scripts use the system Chrome and need no folder.
2. **"Animate the height" against "transform, opacity and clip-path only".** The chooser item asks for an animated height, and the anti-goals allow only those three properties. Ruling: the estimate box keeps its place, and the block below slides with a transform (FLIP), while a part that appears is revealed with `clip-path`. It looks like a height animation without animating layout (Task 10).
3. **The 200 ms cross-fade without View Transitions.** A colour cross-fade would animate colours, which the same rule forbids. Ruling: switch at once, then fade the page's opacity up from 0.6 over 200 ms (Task 13).
4. **"Shelf" beyond the three named places.** The spec names the rail, the tab bar and the back link. A guest would still see "Go to my shelf" on the 404 and `/upload` buttons, in FIN and on the "opens soon" page, and a member's shelf is headed "My shelf". Ruling: use "Go to the shelf" there for people who cannot make, and head the member's shelf "Public manga" as the guest's is. The maker's words do not change, so the owner checks in `errors-check` and `reader-check` stay as they are (Task 2).
5. **A guest when sign-in is owner-only.** There are three remembered views, but a guest gets either the sign-in block (open mode) or the "opens soon" line (owner mode). Ruling: `guest` holds the sign-in block, since go-live is open mode. An owner-mode guest keeps a small shift on the welcome page, and `shift-check` runs in open mode.
6. **"Room for more" above 260 px.** "Shows only when it can be a sensible size (about 120 to 260 px)" could mean hiding it above 260 px. Ruling: hide it under 120 px, and above that show it capped at 260 px wide (Task 3).
7. **Who the 0.1 target covers.** `shift-check` stores each person's own view, as for a returning visitor. A member's or the maker's very first visit is drawn as a guest's and may shift. Ruling: accept this. That first visit has no memory by design (approach 2A), and every guest visit is held to 0.1.
