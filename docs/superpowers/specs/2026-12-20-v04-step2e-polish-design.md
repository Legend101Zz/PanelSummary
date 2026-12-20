# v0.4 step 2, part E: polish (design)

Status: written 2026-12-20 for the owner to approve. It builds on `2026-12-18-v04-manga-site-design.md` (the v0.4 design) and on step 2 as merged into `release/v0.4` (e5e2500).

## Why

Step 2 opens sign-in to everyone. From go-live, strangers arrive at the welcome page and the public shelf. Today some pages jump while they load, some parts look unfinished, and many controls give no sign they react. The owner asked to "refine the UI, make it better and smoother". They named the dark shelf, and asked that the hanging lamp switch the theme when clicked, with an animation.

Success means:
- a new visitor's first pages hold still while they load;
- nothing looks broken at 390 px or at 1440 px, in light or dark;
- every control shows that it heard the press;
- the lamp is a small delight that also works as the theme switch.

## Where the facts come from

A look-only audit of every screen, for guest, member and owner, at 390 and 1440, in light and dark. It measured layout shift with a normal API and a slow one. It is outside the repository, at `Book-Reel-scratch/v04-build/part-e/audit.md` (15 ranked items, a layout-shift table, and the lamp facts), with screenshots in `part-e/shots/`. Numbers below come from it. The builder reads it before planning.

## Decisions already made

These are the owner's:
- Scope: all five groups below, plus the lamp.
- The lamp is a **night lamp**. The dark theme is night, with the lamp lit. A click turns the lamp off and daylight spreads out from it. In the light theme the lamp hangs unlit. A click lights it, and night falls around it.
- The two fixture files that hold a machine path with a name (`scripts/fixtures/seed_states.py:48`, `scripts/fixtures/README.md`) are cleaned up here.

## Approaches

**The lamp's animation.**
- **1A (chosen):** the browser's own View Transitions. The click swings the lamp a little on its cord, and the bulb goes on or off. The new theme then spreads across the page as a circle that grows from the bulb, in about half a second (`document.startViewTransition`, with a `clip-path: circle()` animation on the new view). Chrome, Edge and Safari 18+ have it. Other browsers get a 200 ms cross-fade. Reduced motion gets an instant switch.
- 1B: every colour on the page fades at once. Simple, but nothing comes from the lamp, so it reads as a plain button.
- 1C: a painted circle covers the screen from the lamp, the theme swaps under it, and the circle fades. It works everywhere, but it is fragile (text flashes under the cover) and it is more code.

**Stopping the jumps.**
- **2A (chosen):** the browser remembers whether it was last a guest, a member or the maker. A blocking script in `<head>`, like today's theme script, sets that on `<html>` before the first paint. Styles then hold exactly the right space for that person from the first frame. Skeletons are reshaped to match the real pages.
- 2B: always hold the guest's space. Simpler, but the maker sees a jump on every visit.

1A and 2A were the build lead's picks. They were stated to the owner, who raised no objection; they are not owner decisions.

## Goals

### Group 1: nothing jumps

Target: every page in the audit's table has a layout-shift score of **0.1 or less**, at 390 and 1440, for guest, member and owner, with the API fast and with it 800 ms slow. Today the welcome page is 0.33–0.93 and the book pages are 0.38–0.88 on phones.

- **Remembered view.**
  - Store the last known view (`maker`, `member` or `guest`) in localStorage whenever `/auth/me` answers. Clear it on sign-out and on account deletion.
  - A blocking head script sets `data-view` on `<html>` before the first paint. With no stored value it sets `guest`.
  - **The remembered view only sizes empty space.** No control, no word for a person and no data is shown from it. Controls still appear only once `/auth/me` has answered, as today. Who-sees-what is unchanged, and the server still decides everything.
- **Welcome page (`/welcome`).** While waiting, hold the space of the remembered view's block: the sign-in block for a guest, the "opens soon" line for a member, the drop zone for the maker. Do not always hold the maker's drop zone, as today.
- **Book page.** The skeleton's top part is as tall as the real top at each width, so Contents never moves. The burst behind the cover does not change size when the book arrives. The top grows in one step, not two.
  - The 0.1 target holds for every book state, on a direct load with nothing cached: finished, partial, stopped, private, not drawn and drawing.
  - How to meet it is the builder's choice, for example a top area with a minimum height per width, or using the book's state when the shelf already has it. *(Build lead's call.)*
- **"Draw only part of the book".** Hold the estimate card's space from the start, empty or reading "Pick a section". Animate the height of the rest instead of jumping it. Today each change moves the page by up to 419 px.
- **Settings.** Keep the skeleton until the person is known, then draw the right chapters at once. Today the owner's Privacy and Drawing arrive late and push Account and About down 92 px.
- **`/upload`.** A skeleton while waiting, not a blank area.
- **Phone tab bar.** Draw the Make slot from the remembered view, so "You" does not slide 63 px on every load.
- **Error lines.** "Saving did not work. Try again." under Keep private, and the sign-out failure on a phone, show in a slot that is already there, or in place of the hint line. They do not push the page down.
- **A committed look check.** It measures layout shift per page, per person, at both widths, with the API fast and slow, and fails above 0.1. The audit's scratch scripts in `part-e/scripts/` are a starting point. It aborts every non-GET request, like every look script.
  - It runs on the fixture stack like the other look scripts, which is the dev server.
  - It loads each page once to warm it up, then measures, and takes the worse of two measured loads. This keeps dev compile time out of the number. *(Build lead's call.)*

### Group 2: the dark shelf and the night lamp

- **The lamp is a real button in both themes.**
  - By day it hangs unlit: same shape, no glow, no rays. By night it is lit.
  - It is a `<button>` with a plain label: "Turn the lamp off (light theme)" at night, "Turn the lamp on (dark theme)" by day (final words in `words.ts`).
  - It takes focus with the standard focus ring, and its whole box is the target (at least 44 px).
- **What a click does.** It sets an explicit Light or Dark choice through the existing `useTheme().setPref`. It leaves "System" if that was the choice. Settings → Look keeps its three choices and shows the new one.
- **The animation (1A).** Everything starts at the click and runs at the same time. The whole thing takes at most 600 ms. *(Build lead's call.)*
  - The bulb switches at once.
  - The lamp swings on its cord: a damped swing of about 600 ms.
  - The view transition starts in the same frame. A circle grows from the bulb's centre and reveals the new theme over the whole page in about 500 ms.
  - Only `clip-path`, `transform` and `opacity` animate.
  - Without View Transitions there is a 200 ms cross-fade. With reduced motion the switch is instant, with no swing.
- **Input during the reveal.** While a view transition runs, the browser does not pass clicks to the page. That pause, about 500 ms, is accepted: it follows a click that asked for exactly this change. A second lamp click during the reveal is ignored, and the lamp takes clicks again when the reveal ends. The swing itself never blocks anything. *(Build lead's call.)*
- **The light follows the lamp.** One shared value positions both the lamp and its light, so on phones (lamp at 84%) the light falls under the lamp, not at 50%.
- **A stronger light.** The light is shaped like a cone, and under the lamp it is clearly brighter than the far wall: at least 3x on desktop and 2.5x on a phone, against about 2x and 1.2–1.7x today. Spines under the light pick it up, as they do today through `.wash`.
- **Less empty dark.** At wide widths, cap the stand's width or centre the books under the lamp, so the books do not bunch on the left under an empty wall.
  - The wall fills the window's height at wide and middle widths, so the empty band below the stand becomes wall, with its dot screen and the lamp's light. The plank and the books stay where they are.
  - Target: at most 48 px of plain background below the stand at 1440 and at 1920. Today it is 438 px and 618 px. *(Build lead's call: this keeps the spines' size and the light ratios, where a taller stand or a second row would change both.)*
- **The lamp never covers the shelf plate.** This holds at every width from 360 to 1920. Today it covers "Made by you" or "Public manga" at 1281–1366, 900–1024 and 360.
- **The browser bar follows the chosen theme.** Set the theme-colour meta from the person's choice, not only from the system setting.
- The light theme gets the same layout fixes (no plate overlap, less empty space). By day the lamp has no glow.

### Group 3: things that look broken

- **Speed-line bursts** fade out before the edge of their box, on the book page, on FIN and behind the picked-up volume. No straight edges (`components/ui/motifs.module.css` `.burst`; the 404 burst already does it).
- **Spine titles** fit a set number of lines and end in "…" when cut, never mid-word with nothing.
- **Spine authors.** The author line drops anything in brackets, so the sample reads "Andersen" and not "#1597)". The same goes for the picked-up volume.
- **"Room for more"** shows only to the maker, and only when it can be a sensible size (about 120–260 px). Otherwise the plank runs empty.
- **Handles** never break mid-word ("@sample_ow / ner"). They shrink, or end in "…".
- **Settings on a phone.** The chapter strip wraps onto two rows, or shows a fade at the right edge and scrolls the current chapter into view.
- **The key-hint column in Safari.** On the wide shelf (1281 px and up), the column of key hints on the right (arrow keys, Enter, Esc) is cut at the right edge in Safari. The owner saw it there. Chrome draws it whole, so the audit could not reproduce it. Fix: the column fits inside the window at every width from 1281 up, in Safari as well as Chrome.
  - Check it in WebKit. Playwright's WebKit must first be installed into the browsers folder on the SSD that Playwright already points to (it is missing today). The fix is also confirmed by the owner in Safari on the owner screenshots.
  - The cause is not known yet. Find it in WebKit before changing anything; do not guess.
- **Smaller ones from the audit:**
  - on a phone, the owner's stopped-by-MiniMax sticky bar no longer covers "Resume drawing", and its line is not cut;
  - the reader's top-bar title is no longer clipped by 3 px;
  - "The end" no longer changes place between the last page and FIN;
  - the member's "Making your own manga opens soon" page becomes a proper empty state, with the burst motif, the line and the button, instead of one line on an empty page.

### Group 4: things that feel dead

- **One shared hover** for links, the side-rail links, tabs, thumbnails, disclosures, Settings rows and contents links: a thicker underline, an ink fill or a 2 px lift, using tokens only.
- **One shared press** of 60–80 ms for the same controls. The kit buttons keep their 4 px press, now with a short ease instead of a snap.
- Buttons still have no hover, by design (step 1). Hover shows only on devices that can hover.
- **Dialogs and sheets exit** with a short reverse of their opening, 140–180 ms: the sign-in dialog and sheet, and the handle dialog and sheet. Focus returns as today.

### Group 5: words

- Someone who cannot make manga sees "Shelf", not "My shelf", in the rail, the tab bar and the back link. The maker keeps "My shelf".
- The guest "not here" line says "go to the shelf", not "your shelf".
- The guest Settings intro no longer talks about privacy settings a guest does not have (audit item 11).
- On a phone, "Public manga" shows once, not twice. At 1440 it does not wrap onto two lines.
- Keep private says "Off" or "On" once, not twice.
- The book page kicker shows the handle as typed, not in capitals ("@sample_owner").
- The "not here" heading does not leave "here." alone on a line.
- **Settings → About for guests and members.** The heading "What leaves your computer" is untrue on a hosted site, and the cost line ("Costs are estimates at MiniMax-M3 rates…") means nothing to someone who cannot pay. Build lead's proposal, for the owner to change while reading:
  - the heading becomes "About PanelSummary" for everyone but the maker;
  - the cost line shows to the maker only;
  - the maker's About stays as it is.

### Carried in from the step 2 final re-review

These go in the first task:
- In the go-live runbook (`docs/v0.4/STEP2-GO-LIVE.md`), step 7 quotes the reader's old words. A stranger's reader now says "This manga is not here.", not "This edition does not exist.".
- In "Changing a setting later", say to move the books first, before the new owner installs the sample or adds a PDF. Check with `countDocuments({ owner_id: "<old hex>" })` → 0, not "exactly one value". This is because of the unique index on owner and PDF hash.
- The Account panel tells a member who holds the sample "The owner account can't be deleted here.". Give the true reason: they hold the sample.
- Remove the stray comment over `type Mode` in `Reader.tsx`.
- `visitor-check.mjs` should no longer accept "This edition does not exist." as a visitor's not-here word.
- The machine-path clean-up in `scripts/fixtures` (owner decision above).

## Non-goals

- No change to the manga page art, the renderer (`packages/manga-render`), the goals or the prompts.
- No new feature beyond the lamp switch. The feed and share flags stay off.
- No server change, apart from anything the carry-ins need.
- No new runtime dependency. View Transitions is built into the browser.
- No redesign of the book page or the reader beyond the items listed.

## Anti-goals (a failure even if it works)

- Motion for someone who asked their system for less motion.
- Animation that delays reading or blocks a click. The one accepted pause is the lamp's reveal, about 500 ms, right after the click that asked for it (see Group 2). A second lamp click during it is ignored and never leaves the theme half-switched.
- Showing a control before the server has said who the person is. The remembered view sizes space only.
- A lamp that is hard to find or to use from the keyboard, or that a screen reader cannot name.
- Jank on a slow phone. Animate `transform`, `opacity` and `clip-path` only, and keep motion to 600 ms or less.
- Breaking a test hook. In the maker's view these must keep working:
  - exactly one "Generate manga" button on the book page;
  - "Retry failed pages";
  - `input[type=file]` on `/upload`;
  - "could not be drawn";
  - "Sources" and `#source-drawer`;
  - the URL shapes `/upload`, `/books/{id}` and `/books/{id}/read?edition=&page=`.

## Constraints

- **The step 1 look rules hold:**
  - `--app-*` tokens only;
  - orange for the one main action of a screen;
  - focus ring `3px solid var(--app-focus)` offset 3px;
  - targets at least 44 px;
  - sentences at least 16 px, labels at least 14 px;
  - light and dark, checked at 390 and 1440.
- Words live in `frontend/lib/words.ts`.
- Commits are authored `Legend101Zz <96632943+Legend101Zz@users.noreply.github.com>`, with no AI attribution. The repository is public: no secret, real email, real name or machine path.
- All work goes to `release/v0.4` through a pull request. Never to `main`.
- Look scripts run on the fixture stack only, and abort every non-GET request. No real model call. Never run `scripts/acceptance/*`.
- Every existing look script stays green. The new layout-shift check joins them.

## Left to the builder

- Exact easing curves and timings within the ranges above.
- The exact lamp drawing (cord, shade, bulb, unlit look), within the current style.
- Exact skeleton heights, measured from the real pages.
- How the plan is cut into tasks and pull requests. The carry-ins go first.
- Whether the Settings strip wraps or scrolls with a fade.
