# PanelSummary design

This folder holds the design documents. The current look is the v0.4 "Weekly Shonen" look, described first. The v0.2 design is kept below as history.

## v0.4: the Weekly Shonen look

### What the look is

The screens look like a page of a weekly manga magazine. Lines are hard and black (3 px). Shadows are flat and hard, with no blur. There are two themes: newsprint paper by day and night print by night. Each screen state has one orange main action. Sky blue is the calm second colour. Speed lines and halftone dots are decoration only. The page paper is the same in both themes (`--app-page-paper`, an off-white) and is never restyled.

### Where the design lives

- The spec is in the repository: [`docs/superpowers/specs/2026-12-18-v04-manga-site-design.md`](../superpowers/specs/2026-12-18-v04-manga-site-design.md). Section 6.1 is the look (step 1). The build has four steps: the look, accounts, the feed with your own key, and sharing.
- The design frames and the build notes are kept outside the repository. Do not commit them.
- The tokens are in [`tokens.css`](tokens.css). `frontend/app/tokens.css` is a byte copy. The test `frontend/lib/tokens.test.ts` fails if the two differ.
- The shared parts are in `frontend/components/ui/`. See its [README](../../frontend/components/ui/README.md).

### Fonts

All three are self-hosted (no font service) and licensed under the SIL Open Font License 1.1. The files and the licence texts are in `frontend/public/fonts/ui/`.

| Use | Font | Token | Licence file |
|---|---|---|---|
| Display: titles, 24 px and up | Dela Gothic One | `--app-font-display` | `OFL-DelaGothicOne.txt` |
| Numbers: counters, page numbers | Anton | `--app-font-num` | `OFL-Anton.txt` |
| Interface: all other text | Zen Kaku Gothic New (weights 400, 500, 700, 900) | `--app-font-ui` | `OFL-ZenKakuGothicNew.txt` |

The lettering inside manga pages uses Bangers and Comic Neue (`frontend/public/fonts/`). That did not change.

### Tokens

Every token starts with `--app-`. The file has a light set on `:root`, and a dark set that is written twice with the same values: under `:root[data-theme="dark"]` (the person chose Dark) and under `prefers-color-scheme: dark` for `:root:not([data-theme="light"])` (System, and the system is dark).

| Group | Names | Changes with the theme |
|---|---|---|
| Surface and ink | `--app-paper`, `--app-card`, `--app-tint-sky`, `--app-tint-sun`, `--app-ink`, `--app-ink2`, `--app-line`, `--app-shadow`, `--app-sk`, `--app-sheen`, `--app-scrim`, `--app-warn-bg` | Yes |
| Action and accent | `--app-action` (orange), `--app-on-action`, `--app-sky`, `--app-sky-soft`, `--app-sun`, `--app-focus` | Yes (`--app-action` and `--app-sun` keep their value) |
| Decoration | `--app-dot`, `--app-speed` | Yes |
| Shelf | `--app-wall`, `--app-plank`, `--app-grain`, `--app-lamp`, `--app-lampdisp`, `--app-glow` | Yes (the lamp and the glow show only at night) |
| Fixed colour | `--app-page-paper`, `--app-spine-green`, `--app-spine-sky`, `--app-spine-sun`, `--app-spine-ink`, `--app-spine-cream`, `--app-fixed-ink`, `--app-blank`, `--app-pencil` | No |
| Type | `--app-font-ui`, `--app-font-display`, `--app-font-num` | No |
| Border and radius | `--app-border` (3px), `--app-radius` (6px) | No |
| Motion | `--app-ease`, `--app-ease-back` | No |

There are no tokens for shadow size or for spacing. A shadow takes its colour from `--app-shadow`. Its offset (6 px on a card, 3 px on a small button) is written in the component's CSS. `--app-bar-h` is not in `tokens.css`: the `BottomBar` component sets it while the page runs.

The reader follows the theme like the other screens. Only the PDF viewer ignores it and always uses the dark values (the class `.app-reading-room`). The older reader tokens (for example `--board` and `--sheet`) stay in `frontend/app/globals.css` under their old names. `tokens.css` does not redefine them, and the test guards that.

### Rules

- Sentences are 16 px or more. Secondary labels are 14 px or more.
- Touch targets are 44 px or more.
- The focus ring is `3px solid var(--app-focus)` with a 3 px offset.
- Every motion has a `prefers-reduced-motion` path: a fade, or no motion.
- Orange is only for the one main action. It always carries ink lettering (`--app-on-action`), because white on orange has a contrast of only 3.0. Orange is never used for text.
- Sun yellow is only for the "PAGE 1 IS READY!" moment. Spines are never orange.
- Colour is never the only signal. Every state also has an icon and a word.
- Components use only `--app-*` tokens and never write a colour.

### Themes

There are three choices: Light, Dark and "Use the system setting" (the default). They are set in Settings, chapter "Look". The choice is saved in this browser only, in `localStorage` under the key `ps-theme`. Light and Dark store their name. System removes the key.

A small script in the `<head>` of `frontend/app/layout.tsx` reads the key and sets `data-theme` on `<html>` before the first paint, so the page never flashes the wrong theme. With System there is no attribute, and `tokens.css` follows `prefers-color-scheme`. The code is in `frontend/lib/theme.ts` and `frontend/lib/useTheme.ts`.

### Feature flags

The flags are in `frontend/lib/features.ts`. All three are `false` in step 1, so the parts that need them stay out of the page.

| Flag | What it will switch on | Step |
|---|---|---|
| `accounts` | Sign-in, the avatar and handle at the foot of the rail, and the Privacy and Account chapters in Settings. | 2 |
| `feed` | The Feed link in the rail and on the phone tab bar, and "Go to the feed" on the 404 page. | 3 |
| `share` | Sharing a volume (the share menu). Today it only changes one sentence on the 404 page. | 4 |

### How to check the look

Open the component gallery at `/dev/components` in a development server (a production build answers 404). It shows every shared component in light and dark. To check whole screens in a real browser, see [`scripts/look/README.md`](../../scripts/look/README.md).

---

## v0.2 design (history)

Everything below describes the v0.2 design. The v0.4 look replaced its typefaces, tokens and screens. Keep it as a record. Where it disagrees with the section above, the section above is right.

This folder holds the finished v0.2 redesign as documents. The design was made in Claude Design (rounds 1 to 4b, 9 to 10 October 2026). The v0.2 frames are kept outside the repository. This folder has no UI code.

| File | What it is |
|---|---|
| `PRODUCT.md` | Who uses PanelSummary, what it does, the terms, the limits and the owner decisions. |
| `DESIGN.md` | The design system: colours, type, layout, shapes, components, do and don't. The YAML front matter holds the token values. |
| `tokens.css` | The normative token file. The UI foundation imports it. Since v0.4 it holds the v0.4 tokens (see above). |
| `SCREENS-AND-STATES.md` | Every screen, every state, the copy, the test hooks and the build notes. |
| `PAGES.md` | The real Andersen page beats. Use these as test data. Never invent beats. |

The root files `PRODUCT.md` and `DESIGN.md` are symbolic links to the two files here. The impeccable tool reads the root files. The links keep both copies the same.

### Where the frames are

The v0.2 design exports (the round 4b frames, the kit of inputs, the chat replies and the run log) are kept outside the repository. Do not commit them or the zips.

### Open the prototype offline

The click-through prototype is part of the v0.2 design exports, which are kept outside the repository. It needs no server and no network.

### Frame folder to screen

Folders are under `round-4b/round-4b/`.

| Frame folder | Screens |
|---|---|
| `0-prototype/` | The click-through prototype of the full flow (offline). |
| `1-final/` | Final shelf (light, dark), final book page (light, dark, 390), landing (light), handover, tokens. |
| `2-components/` | Run card, run strip (tone strip), other parts. |
| `3-directions/` | Round 1 directions A to F. Direction F won. For history only. |
| `4-round-2a/` | Shell (header menu, skip link, footer), shelf, Add a book, component library sheet. |
| `5-round-2b/` | Book page: loading, not found, errors, estimate, over the limit, refused, starting, run states, the page 1 moment. |
| `6-round-2c/` | Book page end states (`Book-C`: complete, completed with failures, MiniMax usage limit; `Book-C2`: retrying, stopped, failed, MiniMax key and no-answer stops, action errors; `Book-DEF`: About, Contents, page beats, the 60-page Pages grid). |
| `7-round-3a/` | Landing page and first run. |
| `8-round-3b/` | Settings, PDF viewer (dark only), 404, crash page, "Server not reachable" band. |
| `9-round-3c/` | Choose sections (6A), review the plan (6B), reader page-picker idea (reference only). |
| `10-design-system/` | `DS-foundations.html`, `DS-states.html`, `DS-components.html`, plus `DESIGN.md` and `tokens.css`. |

The landing page frames show the showcase variant too. v0.2 builds the local variant only.

### Decisions

The design decided these. Do not open them again.

- (v0.2; replaced in v0.4, see above) Light theme from direction F: ground #F4F5F0, white cards, ink outlines, one blue action #2F43D9, mint for done #5CC6A0, coral for needs-you #EE6A45 (a fill only), yellow #F7DD5A only for the page 1 moment.
- (v0.2; replaced in v0.4, see above) Dark theme is the reader's graphite reading room: ground #26272A, cards #2E2F33, text #ECEBE6. No near-black and no pure white.
- One family: Bricolage Grotesque, self-hosted, with tabular figures for every time and cost. (v0.2; replaced in v0.4, see above: Dela Gothic One, Anton and Zen Kaku Gothic New.)
- Signature move: the tone strip (one segment for each planned page).
- Theme setting: Light, Dark or "Use the system setting". The default is the system setting.
- Routes: the shelf is at `/shelf` (v0.4; it was at `/`, which now leads a visitor to `/feed` and a signed-in person to their shelf). The first run replaces the empty shelf there. The landing page is at `/welcome`. Settings is at `/settings`.

Owner decisions of 10 October 2026:

- No deploy in v0.2 (issue #52). The release is a GitHub release plus a local `./start.sh`. Build the local landing variant at `/welcome`. Keep the showcase frames for later.
- Build "Choose sections" (issue #40, frame 6A) and "Review the plan" (issue #49, frame 6B). Plan review is a setting. It is off by default.
- Ship the built-in sample manga: the Andersen edition from the v0.1 final journey ("Four Tales by Hans Christian Andersen", 18 manga pages). The first run shows "Or read the sample first". The landing page shows "Read a sample" next to the drop zone. The sample is built, so it carries no "needs backend" mark.
- The live spend cap for v0.2 is $50.

### Defaults applied to open design points

| # | Point | Default applied | Where |
|---|---|---|---|
| 1 | Cover with no art | A plain sheet with a solid 1 px edge, no text, no screentone. Title and author once, under it. The skeleton (no edge, no text) looks different. This follows Choice 2, item 5. | `DESIGN.md` Components, Skeleton |
| 2 | Choose sections at 390 | The one "Generate manga" button stays in the fixed bottom bar while sections are chosen. | `DESIGN.md`, `SCREENS-AND-STATES.md` |
| 3 | Phone page 1 band | It lives in the bottom bar (Round 2b). | `DESIGN.md` Moment band |
| 4 | Dark tone strip | v0.2.0: drawn is solid app-text, waiting is fine tone inside an edge. Owner answers of 11 October 2026 (below): drawn is grey #B4B5B8, waiting is an outline only (in `release/v0.3`). | `DESIGN.md` Progress strip |
| 5 | Hook names while busy | "Generate manga: starting" and "Retry failed pages: retrying". Visible labels: "Starting", "Retrying". | `SCREENS-AND-STATES.md` Test hooks |
| 6 | Drop place corners | 22 px everywhere. The "Add a book" tile was 12 px. | `DESIGN.md` Shapes |
| 7 | Designer copy | Kept. Listed below. Cast names, beats, coverage and timings come from real API data. | this file |
| 8 | Old-token table | Checked against `frontend/app/globals.css` and fixed. | `tokens.css` header |
| 9 | Settings "Check again", "Change models" | Disabled, with "Not available in this version". | `SCREENS-AND-STATES.md` section 8 |
| 10 | Landing GitHub link | https://github.com/Legend101Zz/PanelSummary | `SCREENS-AND-STATES.md` section 2 |
| 11 | Build notes | Kept as build tasks: `NEXT_TELEMETRY_DISABLED=1` in `start.sh`, and "BookReel v0.1" to "PanelSummary" in `backend/app/preflight.py`. A separate track does the code. | `SCREENS-AND-STATES.md` section 11 |

Other build notes: (v0.2; replaced in v0.4, see above) `tokens.css` expected the font file at `/fonts/BricolageGrotesque-VF.woff2`; it now loads the fonts in `/fonts/ui/`. Put `.app-root` on the app layout and never on the reader. The PDF viewer uses `.app-reading-room`.

### The open points from the design run, and how each one ended

Source: `chat-log/RUN-LOG.md`, section "Open points for the owner". "Default" means a default above. "Owner" means an owner decision of 10 October 2026. "Open" means nobody has decided.

| # | Round | Point | Status |
|---|---|---|---|
| 1 | Choice 1 | Dark drawn segments #B4B5B8 instead of paper #ECEBE6 | Owner (11 October 2026): yes, grey #B4B5B8 (`app-seg-drawn`) |
| 2 | 2a | A cover with no art: text on the sheet (Round 2a) or none (Choice 2, item 5) | Default 1 |
| 3 | 2a | Two shorter band labels: "MiniMax: key refused", "MiniMax: no answer" | Default 7 (kept, listed below) |
| 4 | 2a | Earlier frames not rebuilt from the new components; the ink focus ring in the yellow band is left for the build | Build task. `tokens.css` has `--app-focus-on-moment` (v0.2) |
| 5 | 2b | The page 1 band moves to the bottom bar on a phone | Default 3 |
| 6 | 2b | In the "Starting" frame no button holds "Generate manga" | Default 5 |
| 7 | 2b | Designer copy: the Not found sentence, the No estimate line, run card B note | Default 7 (listed below) |
| 8 | 2b | The Wilde estimate uses v0.1 screenshot numbers and the 75-page limit; "Pi catalog" removed | The build uses real API data. "Pi catalog" stays out |
| 9 | 2c | 11 Andersen thumbnails are cut from the v0.1 screenshot and are soft | Design only. The build uses the real sample pages |
| 10 | 2c | Copy changes: the MiniMax stop has no "Title" line; one short sentence at 390; the retry and read buttons sit above the failure panel | Default 7 (kept) |
| 11 | 2c | Invented text: "Left out on purpose" points, raw error texts, server reasons, the 8 min 40 s run time | Default 7. The build shows real data only |
| 12 | 2d | A drawing segment next to a waiting one is under 3:1 by colour alone; outline-only waiting segments in dark | Owner (11 October 2026): yes, outline only (`app-seg-wait-tone` is transparent in dark) |
| 13 | 2d | Test hooks "Generate manga: starting" and "Retry failed pages: retrying"; no "Generate manga" once a run exists; the `&from=` link form is only in the reader | Default 5 |
| 14 | 3a | Opening phrase "Your book's PDF, drawn as a manga" | Default 7 (listed below) |
| 15 | 3a | GitHub link target | Default 10 |
| 16 | 3a | "Check again" is a secondary button; the limits line reads "Choosing sections of a longer book is planned" | "Check again" is disabled (default 9). The limits line needs new words, because sections are built in v0.2 (listed below) |
| 17 | 3a | The sample is marked "needs backend"; the public showcase is undecided (#52) | Owner: sample built; no deploy |
| 18 | 3b | Copy: the crash page lines, the "Report it on GitHub" link, the tab titles | Default 7 (listed below) |
| 19 | 3b | Settings shows two disabled controls with "Needs backend: ..." reasons | Default 9 |
| 20 | 3b | The range bars in the run card are an outline inside an outline | Fixed in Round 4b |
| 21 | 3c | At 390 the card is long and "Generate manga" falls below the first screen | Default 2 |
| 22 | 3c | Cast names and roles are the designer's | Default 7. The build uses the real cast from the API |
| 23 | 3c | Plan review assumed to be a setting, off by default | Owner: confirmed |
| 24 | 3c | The meter fill is ink, not blue; the estimate panel labels can change | Accepted, in `DESIGN.md` |
| 25 | 4a | The old-token table was written without the v0.1 code | Default 8 |
| 26 | 4a | The wdth axis is held at 100; the font path; `.app-root`; `.app-reading-room` | Recorded in `DESIGN.md` and `tokens.css` |
| 27 | 4a | New tokens and changed values (hover, pressed, wash-2, drag-over fill, dark track, meter edge) | Accepted, in `tokens.css` |
| 28 | 4b | Claude no longer had the original Round 1 and Choice wording after the compactions and checked "against the rules as I have them recorded" | Open. No fix is possible. The build review checks the screens against `SCREENS-AND-STATES.md` |
| 30 | 2d | Contents shows manga page ranges only after planning | Kept as designed; recorded in `SCREENS-AND-STATES.md` §6 E |
| 29 | after 4b | Claude's open questions in the chat, the HTML export that failed, no handoff file | Not needed. The zip has every board as a standalone page |

### Copy waiting for owner approval

Keep this copy in the build. The owner has not approved it yet. The exact words are in the frames and in `SCREENS-AND-STATES.md` (marked **[suggested]**).

- The Not found sentence on the book page (frame `5-round-2b/Book-0-A.html`, "Not found").
- The No estimate line: "There is no estimate for this book, so the time and the cost are known only after the run."
- Run card B note: "Four pages are drawn at the same time."
- The crash page lines, including "Your books and drawn pages are safe on your computer" and the "Report it on GitHub" link.
- The opening phrase on the landing page: "Your book's PDF, drawn as a manga".
- The tab titles of every page.
- The two shorter band labels: "MiniMax: key refused" and "MiniMax: no answer".
- The "Left out on purpose" points in About, the raw error texts, and the server reasons in the action errors (the build shows real values).
- The limits line on the landing page. Its frame text says "Choosing sections of a longer book is planned". Sections are built in v0.2, so the words need a change.
- Every other string marked **[suggested]** in `SCREENS-AND-STATES.md`.

**Accepted by default in v0.3 (#94).** The owner has not answered the copy questions in #94, so the default applies: the shipped copy stays as it is, including every line of the list above (the opening phrase, the Not found, crash and tab-title lines, the No estimate line, "Four pages are drawn at the same time.", "MiniMax: key refused", "MiniMax: no answer", the first-run and sample sentences and the new `lib/words.ts` lines). The same default keeps "sections" in the scope label. Track U1, 2026-10-14.

### Answered owner questions

1. In the dark theme, should drawn tone-strip segments be grey #B4B5B8 instead of paper #ECEBE6? **Yes** (owner, 11 October 2026).
2. In the dark theme, should waiting tone-strip segments be outline-only with no dots? (A drawing segment next to a waiting one is under 3:1 by colour alone.) **Yes** (owner, 11 October 2026).

v0.2.0 shipped the design as drawn (drawn is solid app-text, waiting is fine tone inside an edge). The change is in `release/v0.3`: the roles `app-seg-drawn` and `app-seg-wait-tone` in `tokens.css`, used by `components/ui/ToneStrip.module.css`.
