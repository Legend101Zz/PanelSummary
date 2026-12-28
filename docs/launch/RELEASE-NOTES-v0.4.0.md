# PanelSummary v0.4.0

Released 2026-12-28 (tag `v0.4.0`). License: PolyForm Noncommercial 1.0.0 (`LICENSE.md`).

v0.3 was a program on one computer. **v0.4 is a site**: people sign in, read a feed of public manga, keep a shelf, make manga of their own and send them to others.

**The manga pages are drawn as in v0.3.** The renderer, the goals and the writing instructions did not change by one line, so this release makes no claim about better pages. The first plan for v0.4 was
exactly that, and it moves to the next release (see "Moved to the next release").

It went live on [panelsummary.comreton.com](https://panelsummary.comreton.com) in three parts, on 22, 25 and 28 December 2026. Everybody can read there. Making new manga is closed for
others for now.

## What is new

### A new look
- The "Weekly Shonen" look on every screen: hard black lines, flat shadows, one orange main action. A day and a night theme; the lamp over the shelf switches them.
- A shelf with volumes, a new book page and a new reader frame. The reader's controls are 44 px now (they were 40 px).
- Nothing jumps while a screen loads. A button that costs money cannot be pressed by accident in the moment that it appears or moves.

### Accounts
- Sign in with Google. Each book has an owner, and is public or private.
- Members can delete their account and remove a book. A public Privacy page says what is kept and for how long.

### The feed
- `/feed` shows the public manga one after the other, without an account. Turn the pages in place, or open the reader.
- **Save** puts a manga on your shelf. **Report** works for guests too, and the owner of the site can hide a manga.

### Making, for members (closed on the live site for now)
- 10 free pages for each member, with a limit for everybody together by day.
- **Your own model key.** It stays in the browser and never comes to the server. A program in the repository searches everything that the servers receive, log and store for the
  key, and runs in CI. How to check it yourself: [`docs/OWN-KEY.md`](../OWN-KEY.md).

### Sharing
- A public manga, or one page of it, has a short link. A chat shows a picture of the page and the title.
- A private manga can get a secret link. Whoever has it reads without an account, until its maker turns it off.

### The first visit
- A film of 17 seconds in five scenes says what the app does. It plays only where everybody may make a manga. "Watch the intro" in Settings shows it again.

### Repairs and safety
- A scanned book of 308 pages with a text layer is read in about 1 second. It took 540.
- A title or an author that only the hidden data of a PDF has (often the name of a computer's user) is not shown any more.
- PDFs are opened in a process of their own, with a limit on its memory. Each page brings its own rules for scripts. The API takes 60 MB for a PDF and little for everything else. The worker refuses
  answers of the model that no page could be drawn from.
- Next.js 15.5.29 closes the "React2Shell" hole (CVE-2025-55182). **If you run v0.3 or older on an open network, move to v0.4.**

## Metrics: what changed since v0.3.0

The history of all releases is in [`docs/METRICS.md`](../METRICS.md).

| Metric | v0.3.0 | v0.4.0 |
|---|---|---|
| **The manga** | | |
| Lines changed in the renderer, the goals and the writing instructions | — | **0** |
| Quality, time, cost and tokens of a page | see the v0.3.0 notes | not measured again (nothing changed in how a page is made) |
| **The app** | | |
| Automatic tests, all parts | 1,621 | **8,036** |
| of these: server / screens | 130 / 155 | **2,781 / 3,741** |
| A scan of 308 pages with a text layer is read in | 540 s | **about 1 s** |
| JavaScript for the first load: shelf | **140 kB** | 184 kB (+31%) |
| a book | **148 kB** | 210 kB (+42%) |
| the reader | **132 kB** | 191 kB (+45%) |
| Settings | **133 kB** | 176 kB (+32%) |
| add a book | **136 kB** | 165 kB (+21%) |
| the feed, a shared page | — | 170 kB, 191 kB (new) |
| **New in v0.4, on the live server** | | |
| The picture beside a link, five pages | — | 1.0 to 2.8 s |
| The site is away while a new version starts | — | 2 to 3 s |
| **The build** | | |
| Model cost of the tests (estimate) | $17.77 | **$0.51** |

- **Better:** other people can use it at all. Five times as many tests. A scan is read at once. A known security hole is closed.
- **Worse:** every page of the app loads more JavaScript, the reader 45% more. The server makes each page anew for each request, which takes 13 to 22 ms on a Mac (one that is ready from the build takes 5 to 6).
- **The same:** how a manga looks, how long it takes and what it costs.
- **Not measured:** the quality of a free manga of 10 pages with MiniMax. A manga on a person's own MiniMax key from a real browser (it was done with another model: 22 of 22 pages). Slow mobile networks.

The sizes are gzipped, from `next build` on the same Mac. The tests are those that ran on GitHub for each release's merge into `main`; 13 of the 8,036 are skipped there.

## Known limits

- A key figure is often tiny or cropped, the largest judged fault on every book (#120). Stand-ins are often hard to read (#121). Places outside Europe look like European towns (#122).
- A member's free manga is drawn after the owner's, one at a time.
- A manga on a person's own key pauses when they close the tab. "Keep drawing" goes on with it.
- A chat app may keep the picture and the title of a secret link, also after the link is turned off.
- The line "`@maker` shared this with you" names the maker, also when somebody else sent the link.
- When the title of a book cannot be trusted, others see "Untitled book". Its maker cannot write a title yet.
- The reader numbers each part of a continued book from 1 (#128).

## From v0.3 to v0.4

Your library needs three short steps: [`docs/RUNNING.md`](../RUNNING.md#move-a-library-from-v03-to-v04). Two things are different on your own computer:

- **You must sign in to add a book.** There is a way [without Google](../RUNNING.md#without-google-the-sample-owner).
- The Python packages changed (`resvg-py` is new). Run `uv pip install -r requirements.txt` in `backend/` again.

A server of your own starts the API with `python -m app.serve` now. The guides are in `docs/v0.4/`.

## Moved to the next release

The drawings: #120 (tiny or cropped figures), #121 (readable stand-ins), #122 (places outside Europe), #123 (plan density), #124 (tokens for each page), #125 (the strict count of the
68-page book), #126 (the judged runs that the token plan stopped), #130 (a new sealed set). Also #128 (series numbers inside the reader).

Done in v0.4: #127 (the reader's controls are 44 px) and #129 (the site is on a server).
