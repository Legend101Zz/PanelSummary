<div align="center">

<img src="docs/images/logo.svg" width="88" height="88" alt="PanelSummary logo: a manga page with an orange panel">

# PanelSummary

**Turn a book PDF into a manga that you read in your browser.**

<a href="https://github.com/Legend101Zz/PanelSummary/releases/tag/v0.4.0"><img alt="Release v0.4.0" src="https://img.shields.io/github/v/release/Legend101Zz/PanelSummary?label=release&color=2F43D9"></a>
<a href="https://github.com/Legend101Zz/PanelSummary/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Legend101Zz/PanelSummary/actions/workflows/ci.yml/badge.svg"></a>
<a href="LICENSE.md"><img alt="License: PolyForm Noncommercial 1.0.0" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-EE6A45"></a>
<a href="#how-it-works"><img alt="Art: deterministic SVG, no image models" src="https://img.shields.io/badge/art-deterministic%20SVG%2C%20no%20image%20models-121212"></a>

**[Read one now](https://panelsummary.comreton.com)** · [Examples](#examples) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Quality](#quality) · [Docs](#documents)

<img src="docs/images/v0.4/how-it-works.webp" width="920" alt="A manga page in five panels: you drop in a book, the AI reads the story, then it draws panel by panel, you read it as manga, and then it is your turn.">

</div>

## Why PanelSummary

> I started building this for myself because I was tired of reading books, but somehow I never get tired of
> reading manga (lol).
>
> So I thought, why not turn books into manga?
>
> — **Mrigesh Thakur**, creator of PanelSummary

PanelSummary reads the whole book, plans how it becomes pages, and writes a plan for each page: panels, camera, characters and lettering.
Then code draws every page as ink and screentone. **No image model is used.** Every page knows which parts of the book it comes from, and the reader can show them.

You can read the public manga on **[panelsummary.comreton.com](https://panelsummary.comreton.com)** without an account. Making new ones is closed there for now.
To make your own today, [run your own copy](#quick-start).

## What you get

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/v0.4/feed.webp" alt="The feed: a manga page on the left, its title, maker and the buttons Read, Save and Share on the right."><br><b>A feed of manga.</b> Turn the pages in place, or go on to the next one.</td>
<td width="50%" valign="top"><img src="docs/images/v0.4/shelf-night.webp" alt="The shelf at night: a lamp over the volumes made by you, and a second board with the saved ones."><br><b>A shelf of your own.</b> What you made and what you saved. Press the lamp for day or night.</td>
</tr>
<tr>
<td valign="top"><img src="docs/images/v0.4/book-drawing.webp" alt="A book while it is drawn: 6 of 8 pages, with the stages reading, planning and drawing."><br><b>Read while it draws.</b> You see each stage, and you can stop and go on later.</td>
<td valign="top"><img src="docs/images/v0.4/share.webp" alt="The share window: the picture that a chat shows, the link, and buttons for WhatsApp, X, Telegram and email."><br><b>Send it to a friend.</b> The chat shows the page. A private manga can have a secret link that you can turn off.</td>
</tr>
</table>

<div align="center">
<br>
<img src="docs/images/v0.4/phone-feed.webp" width="240" alt="The feed on a phone."> &nbsp;
<img src="docs/images/v0.4/phone-reader.webp" width="240" alt="The reader on a phone, panel by panel."> &nbsp;
<img src="docs/images/v0.4/phone-share.webp" width="240" alt="The share window on a phone.">
<br><sub>The feed, the reader panel by panel, and sharing, on a phone. The pictures show the real app with sample books and sample people.</sub>
</div>

- **A whole book in one run.** Up to 75 PDF pages and 17,500 words. A book took 8 to 14 minutes in the v0.3 runs, the first page about 3 to 8. A longer book
  is drawn in parts, with the same cast, looks and places.
- **Faithful to the book.** Every line is marked as quote, paraphrase, dramatized or metaphor. Every panel names its PDF pages, and "Sources" shows them.
- **Honest about failure.** A page that cannot be drawn says so, with the reason. "Retry failed pages" draws only those. Nothing accepted is paid for twice.
- **Your own model key.** Where the site allows it, people draw with their own MiniMax key. It stays in their browser and never comes to the server.
  [You can check that yourself](docs/OWN-KEY.md#check-it-yourself).
- **Low cost.** A whole book cost about $0.70 to $2.00 in the v0.3 runs. This is an estimate at MiniMax-M3 rates, not a bill.
- **No telemetry.** [What leaves the computer](#limits) is listed below.

### New in v0.4

The new look, sign-in with Google, the feed and the shelf, free pages for members, drawing with a key of your own, share links with a picture, and a short film for a first visit.
**The pages themselves are drawn as in v0.3.** The [release notes](docs/launch/RELEASE-NOTES-v0.4.0.md) say what got better, what got worse and what was not measured.

## Examples

Real pages from real runs. Nothing is retouched: each image is the page that the app stored.

| *The Happy Prince*, Oscar Wilde | *Self-Reliance*, Ralph Waldo Emerson | *Just So Stories*, Rudyard Kipling |
|---|---|---|
| ![The Happy Prince weeps on his column while the Swallow watches.](docs/images/examples/wilde-happy-prince-p05.webp) | ![Emerson: "A foolish consistency is the hobgoblin of little minds."](docs/images/examples/emerson-self-reliance-p11.webp) | ![The Cat that walked by himself, with the Man, the Dog and the Baby.](docs/images/examples/kipling-just-so-p35.webp) |
| 68 PDF pages → 60 of 61 pages in 14 min 42 s, about $1.88 | An essay → 36 pages in 6 min 41 s, about $0.82 | 38 PDF pages → 35 pages in 7 min 44 s, about $0.99 |

<details>
<summary><b>More pages: Jataka Tales, The Selfish Giant, Thoreau, Who Moved My Cheese?</b></summary>
<br>

*Thirteen Jataka Tales*, Ellen C. Babbitt (1912): 39 PDF pages → 28 pages, about $0.97. The code was never tuned on this book.
On the right, the deer and the elephant are neutral stand-ins with name tags. They are not wrong, but the elephant has no trunk ([#121](https://github.com/Legend101Zz/PanelSummary/issues/121)).

| "Why the Owl Is Not King of the Birds" | "The Foolish, Timid Rabbit" |
|---|---|
| ![The birds choose the Owl as king; the Old Crow asks how he will look when he is angry.](docs/images/examples/babbitt-jataka-tales-p28.webp) | ![A coconut falls behind the Rabbit; the rabbits, the deer, the fox and the elephant run.](docs/images/examples/babbitt-jataka-tales-p14.webp) |

| "The Selfish Giant", Oscar Wilde | "How the First Letter was Written", Rudyard Kipling | "There is simply the rose", Emerson |
|---|---|---|
| ![The Selfish Giant's garden in winter, and the little boy who cannot reach the tree.](docs/images/examples/wilde-selfish-giant-p33.webp) | ![Taffy and her father Tegumai by the Wagai river.](docs/images/examples/kipling-just-so-p13.webp) | ![Roses under his window: "This bloom remembers older blooms."](docs/images/examples/emerson-self-reliance-p20.webp) |

*On the Duty of Civil Disobedience*, Henry David Thoreau (1849): 36 pages in 8 min 11 s, about $0.81.

| "The right is not won by counting heads" | "Serve it with your conscience" |
|---|---|
| ![Thoreau at his desk and the ballot box.](docs/images/examples/thoreau-civil-disobedience-p12.webp) | ![The State and Conscience as drawn characters.](docs/images/examples/thoreau-civil-disobedience-p07.webp) |

*Who Moved My Cheese?*, Spencer Johnson (1998): 39 PDF pages → 44 pages in 9 min 9 s, about $1.01.

| Hem: "I like it here. It's comfortable." | Haw, alone in the Maze |
|---|---|
| ![Haw wants to go; Hem says no and stays at the empty Cheese Station C.](docs/images/examples/johnson-who-moved-my-cheese-p13.webp) | ![Haw in the Maze hears a movement and hopes it is his friend Hem.](docs/images/examples/johnson-who-moved-my-cheese-p28.webp) |

> *Who Moved My Cheese?* © 1998 Spencer Johnson. The book is under copyright. These two pages were made from the
> owner's own copy, only to show what the app does with a modern nonfiction book. They are not licensed for reuse.
> The other books on this page are in the public domain.

The Jataka pages are from a v0.3 run, the others from v0.2 runs.

</details>

**What still goes wrong.** A key figure is often tiny or cropped ([#120](https://github.com/Legend101Zz/PanelSummary/issues/120)), many stand-ins are hard to read
([#121](https://github.com/Legend101Zz/PanelSummary/issues/121)), and places outside Europe look like European towns ([#122](https://github.com/Legend101Zz/PanelSummary/issues/122)).

## Quick start

You need macOS or Linux, Node 22.19 or newer with pnpm 10.15.1 (`corepack enable`), Python 3.12 with `uv`, and `mongod`.

```sh
git clone https://github.com/Legend101Zz/PanelSummary && cd PanelSummary
git checkout v0.4.0

pnpm install --frozen-lockfile
(cd frontend && npm ci)
(cd backend && uv venv -p 3.12 && uv pip install -r requirements.txt)   # 3.12 exactly
```

**See it work first: no key, no Google, no cost.** This plays a saved run through the real app.

```sh
OWNER_EMAIL=owner@example.test \
  PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales ./start.sh
```

Then [sign in as the sample owner](docs/RUNNING.md#without-google-the-sample-owner) (one command and one line to paste), open **http://localhost:3100**, add
`scripts/acceptance/books/happy-prince-two-tales.pdf` and press **Generate manga**. About one minute later you have 22 pages. `./stop.sh` ends it.

**Draw your own books.** Give it a MiniMax API key and start it without the replay worker:

```sh
MINIMAX_API_KEY=... OWNER_EMAIL=owner@example.test ./start.sh
```

[Run your own copy](docs/RUNNING.md) has the rest: Google sign-in, ports, the database, all settings, the move from v0.3, and a live server.

## How it works

```text
PDF ──► parse job ──────────► sections + page-true source units          backend (PyMuPDF)
          │
Generate ─┼─► BOOK_UNDERSTANDING  cast + looks, places, claims            ┐
          ├─► ADAPTATION_PLAN     pages, beats, claim → page ledger       │ MiniMax through the
          └─► MANGA_PAGE × N      one session per page, 4 in parallel:    │ sealed Pi harness
                                  preview (rendered PNG, vision) → submit ┘ (apps/agent-worker)
                                  submit = validate + render SVG           packages/manga-render
          ▼
MongoDB: edition, artifacts, pages (spec + SVG + panel geometry + receipts)
          ▼
Reader: shows the persisted SVG; panel mode moves the camera over the stored geometry
```

- **One path to the model.** Every model call for a manga goes through one sealed worker with no built-in tools, and with limits on turns, cost and time. The
  backend never holds the key.
- **Every page is checked.** The model writes a page plan. Code checks it, draws it, and shows it to the model before it can be handed in.
- **The same plan gives the same page.** Characters, places, props, balloons and lettering are all code.
- **Neutral stand-ins, not wrong guesses.** What the renderer cannot draw becomes a plain figure, place or prop with a name tag. "About this adaptation" lists them.

[`docs/decisions.md`](docs/decisions.md) has every decision and its reason.

## Quality

Three AI judges (Claude Sonnet, not readers) score every page from 1 to 5 on eight criteria. A page passes the *strict bar* when no criterion is below 3, legibility and
fidelity are 4 or more, and the mean is 3.5 or more. Two runs of the same code can differ by about 0.15.

| Book | v0.1.0 | v0.2.0 | v0.3.0 and v0.4.0 ¹ |
|---|---|---|---|
| *The Happy Prince and Other Tales*, 68 pages (used for tuning) | 3.54, 12 of 60 strict | **3.55, 20 of 61 strict** | 3.54, 9 of 61 strict |
| *Just So Stories* | 3.38 | 3.42 (3 runs) | **3.46** |
| Two fiction books nobody tuned on (sealed) | — | 3.45 (4 runs) | **3.51** (3 runs) |
| One nonfiction book nobody tuned on (sealed) | — | **3.43** (2 runs) | 3.37 (1 run) |

¹ v0.4 changed nothing in how a page is written or drawn: the renderer, the goals and the writing instructions are those of v0.3. So no new judged run was made, and these are the v0.3 numbers.

**Most pages do not pass the strict bar yet**, and v0.3 did not reach its own goal of +0.08 on new books. The biggest fault on every book is a key figure that is too small or cut off. [`docs/METRICS.md`](docs/METRICS.md) compares every
release on the same books, with what got better and what got worse.

## Limits

- **Size:** 60 MB for the file; 75 PDF pages and 17,500 words for one run. A longer book is drawn in parts.
- **PDFs with selectable text, in English.** There is no OCR: a scan needs a text layer.
- **The drawing vocabulary is closed.** What is not in it becomes a stand-in.
- **Estimates are ranges.** The speed of MiniMax varied from 31 to 324 tokens per second across the runs.
- **What leaves the computer.** The book text and page previews go to MiniMax: from the worker, or from your browser when you draw with [your own key](docs/OWN-KEY.md).
  With sign-in set up, the browser and the API talk to Google for it. "Share to" opens WhatsApp, X, Telegram or your mail program only when you press it. The app makes no
  other third-party request.
- **A shared link is out of your hands.** A chat app may keep the picture and the title, also after you turn a secret link off.

## Roadmap

v0.4 set out to make the figures and the stand-ins easier to read. It became the release of the site instead: accounts, the feed, own keys and sharing.
**So the drawings come next**, measured on new books that nobody tuned on:

- [#120](https://github.com/Legend101Zz/PanelSummary/issues/120): key figures that are tiny or cropped, the largest fault on every book.
- [#121](https://github.com/Legend101Zz/PanelSummary/issues/121): stand-ins that are easier to read.
- [#122](https://github.com/Legend101Zz/PanelSummary/issues/122): places outside Europe and before modern times.
- [#124](https://github.com/Legend101Zz/PanelSummary/issues/124): fewer tokens for each page.
- [#130](https://github.com/Legend101Zz/PanelSummary/issues/130): a new set of sealed books.

## Documents

| | |
|---|---|
| [Using PanelSummary](docs/USING.md) | Every screen: reading, the shelf, making a manga, sharing |
| [Run your own copy](docs/RUNNING.md) | Install, sign-in, settings, the move from v0.3, the replay worker |
| [Your own model key](docs/OWN-KEY.md) | How a key stays in the browser, and how to check it |
| [Development](docs/DEVELOPMENT.md) | The tests, the folders, how it works and the limits in detail |
| [Metrics](docs/METRICS.md) | Quality, time, cost and page size of every release |
| Release notes | [v0.4.0](docs/launch/RELEASE-NOTES-v0.4.0.md) · [v0.3.0](docs/launch/RELEASE-NOTES-v0.3.0.md) · [v0.2.0](docs/launch/RELEASE-NOTES-v0.2.0.md) · [v0.1.0](docs/launch/RELEASE-NOTES-v0.1.0.md) |
| [Decisions](docs/decisions.md), [design](docs/design/README.md) | Why it is built as it is, and the "Weekly Shonen" look |
| Live server | The go-live guides: [accounts](docs/v0.4/STEP2-GO-LIVE.md), [making](docs/v0.4/STEP3-GO-LIVE.md), [sharing](docs/v0.4/STEP4-GO-LIVE.md) |

## Contributing

Bug reports, ideas and pull requests are welcome. Open an
[issue](https://github.com/Legend101Zz/PanelSummary/issues) first for a large change. Run the checks in
[Development](docs/DEVELOPMENT.md#verify) before you send a pull request. Read the [License](#license) before you use the code.

## License

Copyright © 2026 **Mrigesh Thakur** ([@Legend101Zz](https://github.com/Legend101Zz)). All rights not granted by the
license are reserved.

PanelSummary is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).

- **You may** read, run, change and share the code for any **noncommercial** purpose. Examples: personal use,
  study, research, hobby projects, and use by a charity, a school, a public research body or a government body.
- **You may not** use it for a commercial purpose without written permission from the owner. Examples: sell the
  software or a changed copy, sell a hosted service or a product built on it, or use it to earn money in a business.
- **A commercial license** is possible. Contact Mrigesh Thakur through [GitHub](https://github.com/Legend101Zz).
- When you share the code, include [`LICENSE.md`](LICENSE.md) and its `Required Notice:` line.

This is not an OSI-approved open-source license, because it does not allow commercial use.

Some parts have their own licenses, and those licenses apply to them:

- The fonts: SIL Open Font License 1.1. The license text is next to each font family, in an `OFL-*.txt` file:
  Bangers and Comic Neue in `frontend/public/fonts/`; Dela Gothic One, Anton and Zen Kaku Gothic New
  in `frontend/public/fonts/ui/`; Bangers and Comic Neue in `packages/manga-render/fonts/`; all five in `backend/app/card_fonts/`,
  as whole TTF files from the [Google Fonts repository](https://github.com/google/fonts).
- `.claude/skills/simple-english/`: MIT License (its own `LICENSE` file).
- The books in `scripts/acceptance/books/` are public-domain texts from Project Gutenberg.
- The two *Who Moved My Cheese?* example pages are © 1998 Spencer Johnson (see the note in [Examples](#examples)).

---

<div align="center">
<sub>Made by <a href="https://github.com/Legend101Zz">Mrigesh Thakur</a>, for people who would rather read manga.</sub>
</div>
