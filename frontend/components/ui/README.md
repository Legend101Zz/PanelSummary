# Shared UI components (v0.4, design B "Weekly Shonen")

This file is the contract for the app screens. The screen tracks (shelf, Add a book, book page, landing, Settings) build only from this file and `docs/design/`. Import from `@/components/ui`.

The look is design B: newsprint paper, 3 px ink lines, hard offset shadows, square or 6 px corners. Orange (`--app-action`, always with `--app-on-action` lettering) is only the fill of the one main action of a screen. Sky blue is the second colour (on, now, chosen). Dela Gothic One (`--app-font-display`) for display, Anton (`--app-font-num`) for big numbers, Zen Kaku Gothic New (`--app-font-ui`) for the interface. The values come from the design B frames and notes, which are kept outside the repository. The token list and its rules are in `docs/design/README.md`.

Look at every component in both themes at `/dev/components` (the gallery, in `app/(app)/dev/components/`). That page is only for development: a production build answers 404. Every component here uses only `--app-*` colour tokens (it may set local custom properties of its own), so a component looks right in both themes with no extra CSS.

## Rules for every screen

- Use only `--app-*` tokens (from `app/tokens.css`). Do not write a colour in a component. Do not change a reader token.
- One primary button for each view and state. `Button` variant `primary` is the one orange action: at most one per screen state. It is the one thing you want the person to do next.
- Never show an error on a button. Show it in a `Notice` next to the button.
- Sun yellow (`--app-sun`, the `Starburst`) is only for "PAGE 1 IS READY!".
- A thick dashed ink edge is only for a place where a file can drop (`DropZone` and the "Add a book" tile). Thin dashed edges also mean "not yet" or "off" (an off button, a page not drawn yet).
- The reason for an off control is written in words beside it. A tooltip may repeat the reason. It is never the only place.
- Say every state with a word or a shape as well as with colour.
- Every number, time, cost and page count uses tabular figures. `.app-root` sets them. Use the functions in `format.ts` for the words.
- No colourful hovers. A pressed button drops its shadow and moves 4 px (3 px small). Every control has the focus ring `3px solid var(--app-focus)`, offset 3 px.
- Motion is only for moments: the page 1 burst (240 ms pop), the drawing-now square of the tone strip (a slow blink), the loading sheen, the switch knob. Each has a `prefers-reduced-motion` path (a fade or nothing).
- Do not restyle the page art. `PageFrame` only puts a frame around it.
- Test hooks are fixed (`docs/design/SCREENS-AND-STATES.md` section 0). Use `Button` with `accessibleName` for the busy names.

## The app frame

`app/(app)/layout.tsx` draws the frame with `AppShell` (`components/shell/`): the left rail from 821 px up, the phone tab bar at 820 px and below. A screen does not draw a header, a rail or a footer. `BottomBar` sits above the tab bar on a phone.

| Part | What it is |
|---|---|
| `SkipLink` | "Skip to content". It moves focus to `<main id="main">`. Each screen has its own `<main id="main">`. |

The reader and the PDF viewer are in `app/(reader)/`. They do not get this frame. The reader layout keeps the v0.1 skip link.

### Theme

Light, Dark or "Use the system setting" (the default). The choice is in `localStorage` under `ps-theme` and in `data-theme` on `<html>` (no attribute = system). A blocking script in `<head>` sets the attribute before the first paint. Use `useTheme()` from `@/lib/useTheme` for a Settings control: it returns `pref`, `resolved`, `setPref` and `toggle`. The pure parts are in `@/lib/theme`.

The app frame has no theme button. The theme control is in Settings, chapter "Look": a three-way choice (Light, Dark, Use the system setting) that calls `useTheme().setPref("light" | "dark" | "system")`. `/dev/components` has the same control built from `SegmentedControl`.

## Components

Each entry names the design board it comes from, where there is one. The boards are kept outside the repository.

### Button
Board: `10-design-system/DS-components` (Button), `2-components/Comp-Parts`.
- Props: `variant` (`primary` orange, `secondary` card, `quiet` underlined with no frame, `danger` = the secondary look), `size` (`lg` 56, `md` 48, `sm` 44), `children` (the visible label), `accessibleName`, `href` (renders a link that looks like the button), `prefetch={false}` (the page behind the link is not fetched before the press), `iconStart`, `iconEnd`, `loading`, `disabled`, `why`, `fullWidth`, and all normal button attributes.
- States: default, pressed, focus, off, busy. No hover look.
- Off: set `disabled` and `why` (the reason, in words, beside the button). An off button is `aria-disabled="true"`, not native `disabled`: it stays focusable (so a `Tooltip` works on it), it has no click handler and it is always `type="button"`. Dashed, soft ink, no shadow. An off button with `href` renders a button, not a link.
- Busy: set `loading`. The button shows three still dots and the label. The label is a verb ("Starting"). Set `accessibleName` to "Generate manga: starting" so the hook name stays.
- Labels never wrap.
- Rule: `primary` is the one orange action of a screen state. Use `secondary` for the others and `quiet` for a low-key action.

### PaidButton
A button whose press starts a paid model run (on the book page: Generate manga, Draw the pages, Resume drawing, Try again, Retry failed pages, Continue with the next section, Draw this page again). The kit `Button` behind a press guard (`paidGuard.ts`): the same props and the same look, but no `href` (a paid button is always a `<button>`, never a link), plus `again`, the line a refused press shows (`lib/words.ts`, `PAID_AGAIN`).
- A press is taken only when it began on this button (its own pointerdown, or its own fresh Enter or Space) at least 400 ms after the button last appeared, changed size or moved. It has moved only when both its box on the screen and its box on the page changed: a scroll moves one of them only (a button in the page's flow on the screen, a fixed or stuck one on the page), so a scroll is not a move. Otherwise nothing is sent and "Press again to ..." shows. A held key never presses again and again.
- The line shows for 6 s (it goes sooner when a press is taken or the button goes away). A new refusal while it shows (a bare click after the button moved) shows it 6 s from then and says it again to assistive technology. The refusal is remembered until a press is taken or the button unmounts: the next press 400 ms after it, on a settled button, is taken, even after the line has gone. A bare click (no press began on the button: some screen readers, or a stray touch) is taken that way only if the button has not moved since the refusal; if it has, the click is refused and becomes the remembered refusal, so the next bare click 400 ms later is taken. So nobody is locked out, however slowly they press.
- `data-paid` on the `<button>` is `wait` until the button has been still for 400 ms, then `ready`. Scripts and acceptance tests wait for `ready` before they press. The server render is `wait` with no line.
- The line: a polite status region (`role="status"`) right after the button, always there and empty until a press is refused. It shows under the button (in a row of buttons, after the row), 16 px, soft ink, never orange. Where there is no room under the button, wrap it in `PaidLineSlot` and show the line in a place of its own: `PaidLineText` in a status line of fixed height (the phone bottom bar), `PaidLineCover` over a live total that must keep its box (with nothing to cover, it keeps one line's room, so the bar keeps its box then too), or in place of a note beside the button.
- One sampler for every paid button on the page: one animation-frame loop, only while one is mounted and the tab is visible; back on view every clock starts again.
- Off and busy are the kit `Button`'s: no click handler, nothing to guard.
- No `href`: the kit renders a link for it, which has no click handler of its own, so the guard would never be asked. A paid action is a button.

### TextLink
Board: DS-components (TextLink), `4-round-2a/Shell`.
- Props: `href`, `kind` (`inline`, `nav`, `back`, `secondary`), `current` (nav only), `menuRow` (nav only, 56 px row).
- Bold ink with a 2 px underline. `back` starts with the back arrow. `nav` fills the current page with ink and sets `aria-current="page"`.

### IconButton
- Props: `label` (the accessible name, required), `icon`, `pressed` (a toggle), `expanded` (a menu button), and button attributes.
- 48 x 44 px, 3 px line, 3 px shadow. Pressed (`aria-pressed`) fills with ink.

### Notice
Board: DS-components (Notice).
- Props: `tone` (`needs`, `note`, `info`, `wait`), `title` (bold first line), `children` (what to do), `detail` (shown behind a "Technical detail" disclosure), `icon` (in place of the tone's own), `inCard`, `role`.
- A 3 px ink box. `needs`: warning tint with the problem icon; use it for every error. `note`: the inverse ink note with a sky shadow. `info`: sky tint. `wait`: card with a clock. The icon and the bold first sentence carry the meaning.
- Inside a card, use `inCard`: the notice runs edge to edge with square corners.

### Disclosure
- Props: `label`, `children`, `defaultOpen`. A button that shows or hides a block. Closed by default.

### Checkbox, Switch
- `Checkbox` props: `label`, `extra` (small value at the right), and input attributes. A design B section row: a 28 px box, 52 px row, a dotted rule under it. Checked: ink box with a paper tick, sky tint, bold.
- `Switch` props: `label` and input attributes. A real checkbox input with `role="switch"`. 72 x 44 track; on = sky with the ink knob on the right. The word On or Off shows beside it (hidden from assistive technology: the input says it).

### RadioList
- Props: `legend` (or `labelledBy`, the id of words that name the group already), `name`, `options` (`value`, `label`), `value` (null: nothing chosen), `onChange`.
- Rows of 52 px, one under the other, each a real radio input: tap anywhere on the row, arrow keys work. For choices whose words are too long for a `SegmentedControl`. The chosen row has the sky tint and a shadow.

### SegmentedControl
Board: Comp-Parts (Theme setting).
- Props: `name`, `legend`, `options` (`value`, `label`, `disabledReason`), `value`, `onChange`.
- Real radio inputs: arrow keys work. The chosen option is filled with ink and has a check. An option with `disabledReason` cannot be chosen and shows the reason as a second line.

### ChoiceCard
- Props: `name`, `value`, `checked`, `onChange`, `icon`, `title`, `children` (what the choice means).
- One of two or three big choices ("Free pages" / "My own key"). A real radio input in a label: put the cards of one choice in one `fieldset` with a legend. The chosen one has a dot, a sky tint and a 5 px ink shadow.

### NumberField
- Props: `label`, `hint`, `invalid`, `suffix`, and input attributes.
- 3 px ink line, no hover look. Invalid: a 4 px edge and a written hint with an X mark. Disabled: a dashed edge.

### Meter
Board: DS-components (StepList, Meter, ResultLine).
- Props: `label`, `valueText` (always shown), `value` and `limit` (a limit meter), or `fraction` (a progress bar), `note`, `bare` (only the bar: the screen sets the label and the value itself; `valueText` is read as the bar's value text).
- A 3 px ink outline; the fill is sky with ink stripes and an ink edge. Over a limit the bar turns peach (`--app-warn-bg`), the ink edge marks the limit and the excess is hatched. Say the value and the excess in words. A progress value is in Anton.

### TickMeter
- Props: `left`, `limit`. The free pages of an account: "Free pages: 6 of 10 left" over ten ticks, the pages left in ink and the used ones clear and dashed. One `role="img"` named "6 of 10 free pages left"; the words over it are hidden from assistive technology.

### Tooltip
- Props: `text`, `children` (one control). Shows on hover and on keyboard focus. Escape hides it. The control gets `aria-describedby`. A tip badge: card, 2 px line, 3 px shadow, no arrow.

### Skeleton
Board: DS-components (PageFrame and Skeleton).
- Props: `shape` (`cover`, `line`, `block`), `width`, `height`.
- No edge, no text. A moving sheen (none with reduced motion). It must never look like a blank cover.
- A loading view is a `<main id="main" aria-busy="true">` with ONE `<p role="status" className="sr-only">` that says what loads ("Loading your shelf"); the blocks are `aria-hidden` (this component is). Its boxes have the sizes of the screen it stands for, so the page does not jump. A group-level `loading.tsx` is neutral (`components/shell/ScreenSkeleton`: no title, no link, no button); a screen with its own shape has its own (`ShelfLoading`, `BookSkeleton`).

### PageFrame
Board: DS-components (PageFrame), Comp-Parts (Page tile).
- Props: `state` (`drawn`, `drawing`, `waiting`, `failed`, `blank`), `variant` (`cover`, `thumbnail`), `children` (the art, for `drawn`), `label`.
- Always 2:3. The frame is as wide as its container.
- Square corners. `drawn`: the art on the page paper with a 2 px ink edge. `drawing`: screen tone on sky soft in a 3 px ink frame, with speed lines. `waiting`: an empty slot with a dashed soft edge. `failed`: a torn, hatched card with "?!". `blank`: the blank sheet with a dashed pencil edge. No text and no tone.
- Put the status band, the page number and any label outside the frame, never over the art.

### ToneStrip
Board: `2-components/Comp-RunStrip`.
- Props: `segments` (one state per planned page), `indeterminate`, `legend`, `showSummary`, `label`.
- Segment states: `drawn` (ink), `drawing` (sky with an ink edge; a slow blink, still with reduced motion), `waiting` (an outline), `failed` (hatched with an ink edge). Before the plan exists: `indeterminate` (one dashed outline).
- It is a picture with a text alternative (`describeSegments`). The Pages grid holds the links.
- Rows of 20 below 640 px of width, up to 40 above. 3 px gaps.
- Logic is in `toneStripLogic.ts`: `segmentsFromPages(pages, total)`, `describeSegments`, `summaryLine`, `formatPageList`.

### StepList
- Props: `steps` (`label`, `detail`), `current` (index; use `steps.length` when all are done), `numbered`.
- Done: an ink square with a tick. Now: a sky square with a pencil, bold label. Next: an empty dashed square, soft label. The words ", done", ", now", ", next" are read by assistive technology.

### ResultLine
Board: Comp-RunStrip (range strip).
- Props: `title`, `actual`, `low`, `high` (numbers in one unit), `actualLabel`, `lowLabel`, `highLabel`, `note`, `outsideWords` (the words for a value under or over the range; the default is time words).
- A sky-tinted range bar with a 2 px ink edge and an ink mark for the actual value. The label of the actual value leans by position: under 20% it starts at the mark, over 80% it ends at the mark, between it is centred.

### EstimatePanel
Board: Comp-RunCard (A).
- Props: `rows` (`label`, `value`), `basis` (one short line), `detail` (behind a disclosure), `detailLabel`, `tab`.
- The labels can change. A description list. With `tab` ("Estimate") it is the framed design B block with the ink tab on its top edge; leave `tab` out inside a card.

### Card
- `Card` props: `as`, `narrow`. A design B panel: card ground, 3 px ink line, 6 px hard shadow, square corners, 22 x 26 px padding (16 px below 768 px).

### BottomBar
- Props: `children` (one primary action), `narrowOnly` (default true: hidden from 768 px), `reserveSpace` (default true: the bar measures its height and sets `--app-bar-h` on the document; the app frame pads its bottom by that value, so the bar covers no content and not the footer, also when the bar is taller, for example the page 1 band with two buttons).
- Fixed to the bottom, with the safe-area padding of a phone.

### DropZone
Board: Comp-Parts (Drop zone), `B3UploadIdle`, `B3UploadDrag`.
- Props: `onFile(file, { extra })`, `error` (the error layout of the screen, set inside the zone), `errorActions`, `disabled`, `title` / `phoneTitle`, `subtitle` / `phoneSubtitle`, `buttonLabel`, `accept` (default `application/pdf,.pdf`).
- A real `<input type="file">` is inside the "Choose a PDF" label (visually hidden, still focusable). A drop, a click, Enter or Space on the label and a test script all use it. The screen opens `/books/{id}` when the upload is done.
- Idle: a 4 px dashed ink edge on screen tone with faint speed lines, a tilted file tile, the title (Dela) and the orange "Choose a PDF" (the main action of the upload screen). A desktop and a phone wording are both in the page; the phone one shows at 820 px and below.
- Drag over: the edge turns solid, sky soft fill, it lifts a little, a DROP! burst (hidden on a phone) and "Let go to add it". No file name: a browser does not tell it while the file is dragged. A status line (always in the page, empty until a file is over) says it for assistive technology. More than one file: the first is used and the zone says so.
- `error`: the zone is a solid card with `role="alert"`; the chooser (and `errorActions`) stay below the error layout. The chooser is the orange action unless `errorActions` has one.

### OfflineBanner and StatusLine
- `OfflineBanner` shows "Can't reach the PanelSummary server. Check that it is running (./start.sh)." in a full-width warning band with an ink rule. Props: `children` (to replace the text).
- `StatusLine` props: `children`, `tone` (`default`, `wait`, `needs`), `live`. One line of status in words.

### Badge
- Props: `tone` (`plain`, `sky`, `sun`, `warn`, `ink`), `icon`, `children`, `shape` (`box`, `pill`, `dashed`). One `<span>`.
- Each state has its own icon, word and shape: Finished = ink, Drawing now = sky, Stopped = sun tint, Couldn't read = warning tint with a 3 px line, Not drawn yet = dashed.

### Sfx, Burst, Starburst
- `Sfx({ text, size, tilt })`: SFX lettering (Dela, skewed, a hard sky shadow). Always `aria-hidden`. Never on a page or body text.
- `Burst({ size })`: speed lines, absolutely centred on its parent and behind it. The parent needs `position: relative` and `isolation: isolate`. Only for moments.
- `Starburst({ text, colour: "sky" | "sun", size, width?, height?, tilt?, pop? })`: the jagged burst with fixed-ink lettering (`\n` breaks a line). `size` is the font size; `width` and `height` set the box of the frames, or leave them out and it grows around the word. Sun only for "PAGE 1 IS READY!". Always `aria-hidden`: the caller says the same in a status line.

### ChapterLabel
- Props: `number` (Anton), `children` (Dela), `size` (16, 18, 20, 22, 24; default 22), `as` (`h2`, `h3`, `p`: a label that is not a heading), `id`.
- The slashed section label: an ink plate with a sky slash. The heading holds only the words; the number sits beside it.

### Mark and Wordmark
- `Mark({ size })`: the page cut into three panels; the first panel is orange (the logo, not an action). Works down to 16 px.
- `Wordmark({ size: 12 | 15 | 40 })`: PANEL knocked out of a tilted ink block, SUMMARY in Dela. Says "PanelSummary" to assistive technology.

### motifs
- `motifs.tone` (dot screen tone), `motifs.hatch` (hatching), `motifs.burst` (speed lines): class names for decoration surfaces only.

### Icons (`icons.tsx`)
The design B icons are line icons on a 24 x 24 grid, a 2.4 line, round caps and joins (components.md section 32). Icons with no design B twin (`InfoIcon`, `MoonIcon`, `MoonFilledIcon`, `MenuIcon`, the chevrons up and down, `DotsIcon`) keep the v0.2 20 x 20 grid with a 2.2 px line on screen. `strokeWidth` sets the line in grid units. Only `MoonFilledIcon` has a fill. Do not use `components/Icons.tsx`: the reader owns it.

## Pure logic (with tests)

| File | What it holds |
|---|---|
| `format.ts` | `formatDuration`, `formatDurationRange`, `formatUsd`, `formatUsdRange`, `formatCount`, `pluralize`, `formatPercent`, `rangePosition`, `meterParts`. |
| `toneStripLogic.ts` | Segment states from page lists, the text alternative, the summary line, columns. |
| `steps.ts` | Step states. |
| `paidGuard.ts` | The paid press guard: `paidPress` (take or refuse a press), `nextSettledAt` (the button's clock, from its screen and page boxes), `isHeldKey`, the one shared sampler, `createPaidGate` (one button's line and remembered refusal). |
| `lib/theme.ts`, `lib/useTheme.ts` | Theme choice, storage, the blocking script, the hook. |

## Known limits

- The status band "MiniMax refused the key, {a} of {t} drawn" is the longest shelf copy. At 14 px it can take three lines in 160 px. Verify a longer copy change at 160 px.
