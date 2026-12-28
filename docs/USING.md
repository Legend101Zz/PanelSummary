# Using PanelSummary

Screen by screen. The [README](../README.md) has the short version.

## Reading, without an account

- **The feed** (`/feed`) shows the public manga one after the other. Swipe, use the arrow keys or the mouse wheel to go on; turn the pages in place, or open the reader.
- **A shared link** opens the manga at once. No account is needed.
- **Report** is in the menu of every manga that is not yours. The owner of the site sees the reports in Settings and can hide a manga.
- **The first visit** begins with a film of 17 seconds that says what the app does. It plays only where everybody may make a manga. "Watch the intro" in Settings shows it again.

## With an account

![The shelf by day: four volumes made by you, and nine saved from the feed.](images/v0.4/shelf-day.webp)

- **Sign in with Google.** The account has a name and a handle, which stands beside your public manga. "Delete my account" is in Settings.
- **Your shelf** (`/shelf`) has two boards: the manga that you made, and those that you saved from the feed.
- **Public or private.** Each manga has the switch "Keep private". A public one stands in the feed.
- **Free pages.** Where the owner of the site has opened the making, each member has 10 free pages, one free run and 5 new books a day. There is also a limit for everybody
  together, by day. After that a person can go on with [a key of their own](OWN-KEY.md).

## Making a manga

![The reader on a desktop: page 1, with Share, Page, Panels and Sources above it.](images/v0.4/reader.webp)

1. **An empty shelf** says "Your first volume goes here", with "Make your own manga" and "Or read the sample first". On a
   copy of your own its owner also sees three facts in one line: the server is reachable, the job runner runs, and the MiniMax key is
   set or not set.
2. **Add a book.** Drop a born-digital PDF (selectable text, in English) or press "Choose a PDF".
   The limits are 60 MB, 75 PDF pages and 17,500 words for one run. Parsing takes seconds. The
   screen says what it read ("Read 22 PDF pages and found 4 sections.") and moves to the book page.
   A scan with no text layer is refused with the next step. A book that is already on the shelf is
   not added twice.
3. **The estimate.** The book page shows the size of the book, the limits, and a low and a high
   estimate of pages, cost and time. The estimate is a range from measured runs. It is not a quote.
   If the book is over a limit, you must choose a smaller part first (step 6).
4. **Generate manga.** One button starts the run. The run card names the stage (reading the book,
   planning the pages, drawing pages 12 to 15 of 35), the running time and a **tone strip**: one
   cell for each page. A cell is drawn, drawing now, waiting, or could not be drawn. The page
   updates itself, so you can leave it open. Four pages are drawn at the same time.
5. **The page 1 moment.** When page 1 is drawn, the run card says "Page 1 is ready." and you can start to read while the rest is drawn. Page 1 comes after the whole
   book is read and planned. In the runs shown here that took 2 to 4 minutes. A whole run took about 7 to 8 minutes. Earlier
   v0.1 runs took up to 30 minutes, depending on MiniMax output speed at the time.
6. **Choose what to draw.** "Draw only part of the book" opens a control. Choose one or more
   sections, or a range of PDF pages. The estimate and the limits follow your choice. A book over
   the limits can be drawn in parts. When a part is drawn, "Continue with the next section" draws
   the next sections as a new part with the same cast, looks and places. "Parts of the book" on the
   book page numbers the pages of all parts as one series; the reader numbers each part from 1.
7. **Review the plan (optional).** Turn on "Review the plan before drawing" in Settings. Generate
   then reads the book and makes the plan, and stops. The screen shows the page count, a cost
   range for drawing, the cast, one line for each page and the key points that the plan leaves
   out. Press "Draw the pages" to go on, or "Stop". The choice is off by default.
8. **Stop, resume, retry.** "Stop drawing" ends a run. "Resume drawing" continues it and redraws
   only the pages that are not accepted. "Retry failed pages" redraws only the failed pages.
   "Draw this page again" redraws one page. Nothing accepted is paid for twice.
9. **MiniMax stops.** If MiniMax refuses a call (a usage limit, a key that it refuses, or no
   answer), the run stops and the card says which. Fix the cause, then press "Resume drawing".
10. **Read.** "Start reading" opens the reader. Page mode on wide screens, panel mode (the camera
    steps panel by panel) on phones. On a desktop the page is shown at a larger "read size" so that
    captions are readable (about 15 px). It needs scrolling. "Whole page" shows the full page, as in
    v0.1. "All pages" opens a picker with a button for each page, in groups by section. Arrow keys,
    Space, swipe, tap zones, zoom and reduced motion work. The page number is in the URL.
11. **Sources.** The Sources drawer lists what the page conveys, each panel's PDF pages (links to
    the source viewer), and every line with its fidelity label.
12. **Settings.** Choose a light, dark or system theme (it is kept in this browser and applied before the page shows). Settings also shows the server status, the
    models, the limits, what leaves the computer, the plan review switch and, where the site allows it, a model key of
    your own.
13. **The sample.** "Read the sample" on the first run installs the built-in edition "Four Tales by
    Hans Christian Andersen" (18 pages, public-domain text). It makes no model call. It is a real
    v0.1 run, so it shows the run's real cost and time, and it is a first draft.
14. **Share.** "Share" stands in the feed, on a volume of the shelf, on the book page and in the reader. For a public manga it
    has the link and shows how it looks in a chat; from the reader you can send the page that you are on. No account is
    needed, to send it or to read it. For a private manga only its maker has the button, and "Make a secret link" makes the
    link. It works until the maker turns it off, makes the manga public and then private again, or removes it. Whoever has
    it can pass it on. A stack on your own computer makes links to `localhost`, which open only there.

## What a failed page looks like

A page that fails every attempt is never hidden. On the book page it shows in the list of failed
pages with a plain reason and the technical detail. The shelf card and the progress text show a
red "N of M drawn, K missing" and the edition ends `completed_with_failures`. In the reader, the
page shows "This page could not be drawn", the reason, the number of failed pages, a "Retry
failed pages" button and a link back to the book. Retry redraws only the failed pages.
