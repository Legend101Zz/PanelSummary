# v0.4 design: the manga site, accounts, the feed, your own key, sharing

Date: 2026-12-18. Status: approved by the owner on 2026-12-18 ("great").
Visual design: Claude Design project "PanelSummary manga B: Weekly Shonen"
(https://claude.ai/artifact/69CgZq5jd3bXRdaSXz26EM). Pages "Round 1" to "Round 4". Round 3 was approved
by the owner on 2026-12-18 ("looks great, start building"). Round 4 (share menu, model and key, free pages,
Google-only sign-in) is on the canvas too and follows the decisions below. Where this document and the canvas disagree, this document wins for behaviour
and the canvas wins for looks.

## 1. Why

PanelSummary now makes good manga. The site around the manga still looks like a plain tool. It also
only works for one person: there are no accounts, writes sit behind the owner's password, and a
visitor who has not uploaded a book sees nothing to read.

The owner wants three things:

1. The whole site should feel like a manga magazine (One Piece, Naruto, Bleach and Berserk as
   references), not like a generic AI tool.
2. Strangers should be able to come in, scroll other people's manga like Reels, read them, save
   them, share them with friends, and make their own.
3. Making manga must not drain the owner's MiniMax plan, and a user's own model key must never
   reach us.

Success: a visitor lands on the feed, reads a manga without signing in, signs in with Google to save
it, makes a short manga of their own on free pages, then keeps going with their own key, and sends a
link to a friend that looks good in WhatsApp.

## 2. Goals, non-goals, anti-goals

Goals
- The B look ("Weekly Shonen") on every screen, in light and dark.
- Google sign-in. Each book has an owner. Books are public by default with a "Keep private" switch.
- A Reels feed of public manga for everyone, guests included. Save to "Saved from the feed".
- The shelf as manga volumes on a stand, with the pick-up animation.
- Free pages on our key (10 per Google account). After that, the user's own key, which stays in
  their browser.
- A share menu with good link previews, sharing one page, and secret links for private manga.

Non-goals (this version)
- Email sign-in, passwords, friends lists, follows, comments, likes, notifications.
- Changing how pages are drawn. The manga art, the renderer and the prompts stay as they are.
- Payments. Users pay their own provider directly.

Anti-goals (would be a failure even if it works)
- A user's key reaches our server, our logs, our database or our backups.
- A stranger can use up the owner's MiniMax plan, or stop the owner's own runs.
- The page art changes, or the reader gets slower.
- It looks like a template: rounded grey cards, purple gradients, stock icons.
- A private manga shows in the feed, in search results or in a link preview.

## 3. What exists today (origin/main 3b1712b)

- Frontend: Next.js 15.5.29, React 19, CSS Modules, `app/tokens.css`, no UI library. Routes:
  `/` shelf, `/upload`, `/books/[id]`, `/books/[id]/read`, `/books/[id]/source`, `/settings`, `/welcome`,
  `/dev/components` (404 in production).
- Backend: FastAPI + Beanie on MongoDB. `LibraryBook` has a unique index on `pdf_hash`, so the same
  PDF can exist only once in the whole site. Editions, pages, artifacts and jobs hang off a book.
- Generation: the job runner calls the agent worker (`apps/agent-worker`), which runs sealed Pi
  sessions (`@earendil-works/pi-coding-agent` 0.80.10) on MiniMax through
  `https://api.minimax.io/anthropic`. Every model call passes through `runtime.streamSimple` in
  `packages/agent-runtime/src/goal-runtime.ts`. The worker is the only process with `MINIMAX_API_KEY`.
- Live site: nginx asks for the owner's password on every non-GET under `/api/`. Browsing is public.
  Pushing to `main` deploys to the live site within minutes.
- Test hooks that must keep working: exactly one button containing "Generate manga" on the book
  page; a "Retry failed pages" button; `input[type=file]` on `/upload`; the text "could not be drawn";
  the "Sources" button and `#source-drawer` in the reader; the URLs `/upload`, `/books/{id}`,
  `/books/{id}/read?edition=&page=`.

## 4. Decisions

Made by the owner
- D1. Direction B, "Weekly Shonen", plus a dark theme for every screen. The shelf is manga volumes on
  a stand, with a pick-up animation.
- D2. A user's manga is public by default, with a "Keep private" switch.
- D3. Sign-in is Google only for now. Guests can browse and read.
- D4. Anyone signed in can make manga. Two ways: free pages on our key, or the user's own key for any
  provider. The user's key must never reach us.
- D5. Free pages: 10 per Google account.
- D6. Sharing is a share menu (copy, WhatsApp, X, Telegram, email, the phone's share menu), link
  previews, one-page sharing, and secret links for private manga. Friends and follows come later.

My calls (the owner can overrule any of them)
- C1. "10 pages" means 10 accepted manga pages. Understanding and planning do not count. A page that
  fails and is retried counts once, when it is accepted.
- C2. Free drawing has three limits, all settings: 10 accepted pages per account (lifetime), one free
  run started per account per day, and a site-wide cap of $10 of recorded MiniMax cost per day across
  all free runs, counting every call (understanding, planning, failed attempts, redraws). A free run
  starts only if the account has free pages left and the site has budget left. The owner's own account
  has no limit.
- C3. The books on the live site today move to the owner's account and start private. Only the
  Andersen sample starts public. Reason: several of them are copyrighted books.
- C4. Reading direction stays left to right, because the renderer letters English left to right.
- C5. MiniMax stays the recommended provider. A provider shows in the picker only after one full
  test manga has been drawn with it.
- C6. A handle (`@name`) is picked at first sign-in, suggested from the Google name, changeable once
  every 30 days.
- C7. The original PDF pages (`/books/{id}/source`, `GET /books/{id}/pdf/page/{n}`, `/pdf/info`) and
  the receipts (`/editions/{id}/receipts`) are visible only to the book's maker and the owner. Everyone
  else sees the Sources drawer with the quotes and their marks, but no "open the PDF page" link.
  Reason: a public manga must not republish the uploaded book.
- C8. Reports go to an in-app list that only the owner sees (Settings, a "Reports" chapter for the
  owner role). No email service is needed.
- C9. Steps 1 and 2 do not need Round 4. Steps 3 and 4 are built after Round 4 is reviewed.
- C10. Answers to the designer's Round 4 questions: link previews use the light card; the model list is
  a fixed list of tested pairs (never loaded from the provider); the daily-cap message says when free
  pages come back, in the reader's local time (the cap resets at 00:00 UTC); the feed card and the
  picked-up volume open the same share menu as the other places.

## 5. Approaches for "the key never reaches us"

A. Relay through the user's browser (chosen). The agent keeps running on our server, exactly as
   today. When a model call is needed for a run on the user's key, the worker sends the request
   (model id, messages, tools, settings) to the user's open tab. The tab calls the provider itself,
   with the key it keeps in the browser, and streams the answer back. Our server sees prompts and
   answers, which it already makes and reads, but never the key. All five providers allow calls
   straight from a web page (checked 2026-12-18: MiniMax, Anthropic with the direct-browser header,
   OpenAI, OpenRouter, Google Gemini). Cost: the tab must stay open while drawing. If it closes, the
   run pauses and resumes when the tab comes back.

B. The server stores the key encrypted (rejected). It is simple and needs no open tab, but whoever
   runs the server can always decrypt it, so it breaks D4.

C. Run the whole agent in the browser (rejected). The Pi agent SDK, the sessions and the validators
   are built for Node. Moving them to the browser is a rewrite of the generation system, which is
   out of scope and risks the page quality the project just won.

Build order: four steps, each a pull request into `release/v0.4`, merged to `main` only when the
owner says so. Step 1 (the look) has no server changes and can go live alone.

## 6. The design

### 6.1 The look (step 1)

- Tokens: newsprint `#F4EFE3` paper and ink `#17140F` (light); night print `#0E1424` paper and
  `#F2E9D6` ink (dark). Orange `#F26B1D` only for the main action on a screen, with ink lettering.
  Sky `#5BB8EA` as the second colour. Sun yellow only for the "PAGE 1 IS READY!" moment. Spine colours
  never include orange (Four Tales is green `#4DB87A`). Every pair meets WCAG AA.
- Type, self-hosted, all OFL: Dela Gothic One for display (24 px and up), Anton for numbers,
  Zen Kaku Gothic New for the interface. Body text 16 px or more, secondary 14 px or more.
- Theme: follows the system by default; Settings has Light, Dark and System. The choice is saved per
  browser and applied before first paint, so there is no flash.
- Motifs from the canvas: the slashed gutter, hard offset shadows, speed-line bursts behind pages
  only, SFX moments (FWOOSH, DONE!, FIN, SAVED, DROP!, HUH?!, KRAK!, OUT OF INK!), the
  wanted-poster book card, Settings as a table of contents (Ch.01 and on).
- Navigation: a left rail on desktop (Feed, My shelf, Settings, "Make your own manga"); a bottom tab
  bar on the phone (Feed, My shelf, + Make, You).
- The shelf: two shelves, "Made by you" and "Saved from the feed", on an ink-drawn stand. Spine
  width follows the page count. Spine states: finished, drawing (inked from the bottom, FWOOSH tag),
  stopped (ribbon), couldn't read (torn, "?!", file name), not drawn (blank, dashed), saved (maker's
  handle). Pick-up: hover lifts 12 px; click pulls the volume out and turns it to its cover, centred
  on the visible screen, page scroll locked, actions per state; Esc or "Put back" returns it. 540 ms
  out, 420 ms back. Reduced motion: a fade. Keyboard: arrows move along the shelf, Enter picks up,
  Esc puts back. The phone shows a bottom sheet instead.
- The book page in every state from Round 3 (before drawing, choose sections, drawing, page 1 ready,
  stopped by the provider, finished with failed pages, failed), plus the existing plan review step,
  restyled.
- The reader: only the top bar, the bottom bar, the Sources drawer and a FIN page change. The page
  art and the reader's zoom and gesture code do not change.
- Add a book, Settings, 404, the crash page and loading skeletons as drawn.
- Until step 2 ships, the screens that need accounts (feed, saved shelf, sign in) are hidden. The
  current shelf (all books) shows on "Made by you".

### 6.2 Accounts (step 2)

- Google sign-in with the authorization code flow and PKCE, done by the backend. Only the scopes
  `openid email profile`. The owner creates the Google OAuth client (we cannot create it) and puts
  its id and secret in the VPS secrets.
- Sessions: a random session id in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; sessions stored
  in MongoDB with a 30-day sliding expiry. Writes check the `Origin` header as CSRF protection.
- `users` collection: Google subject id, email, name, picture URL, handle, role (`owner` or
  `member`), created time, free pages used. The account whose email equals `OWNER_EMAIL` gets the
  owner role.
- The nginx password on writes is removed when this step goes live. In its place: every write needs
  a signed-in user, and the owner keeps the owner-only actions. nginx rate limits stay (sign-in
  about 2 per minute per IP, API about 10 requests per second per IP, like PaperTree).
- A guest can open everything public. Tapping Save, Make or Share-as-yourself opens the sign-in
  sheet (phone) or dialog (desktop) with the official Google button, then returns to the same place.
- Delete account (Settings, Account): "This deletes your account and the manga you made. You can't
  undo this." It deletes the user, their books, editions, pages, PDFs, saves and secret links.

### 6.3 Ownership and privacy (step 2)

- `LibraryBook` gets `owner_id` and `visibility` (`public` or `private`, default `public`).
- The unique index moves from `pdf_hash` to `(owner_id, pdf_hash)`, so two people can upload the
  same PDF. The stored PDF file can stay shared by hash.
- Every read checks access: public books are readable by anyone; private books only by the owner or
  through a valid secret link. A private book returns 404 to everyone else (not 403), so its
  existence does not leak.
- Every write checks that the caller owns the book.
- Migration: all existing books get the owner's user id; visibility per C3.

### 6.4 The feed and Save (step 3)

- `GET /api/feed?cursor=`: public editions with at least the first page drawn, newest first, lightly
  mixed so one maker does not fill the screen. Each item carries the book, the maker's handle, the
  page count and the first pages to show.
- The feed card: one manga per screen. Up and down move to the next manga. Left and right turn pages
  (left to right reading). Read, Save, Share. No like counts. At the end: "FIN, you're caught up".
- Guests see the same feed. "Make your own manga" sits on the feed for everyone.
- `saves` collection: user, book, time. Saving adds the volume to "Saved from the feed". A saved
  book that its maker later makes private or deletes disappears from the shelf quietly.

### 6.5 Who pays for the drawing (steps 2 and 3)

- Each run is marked `owner`, `free` or `own_key` when it starts. The estimate block says which,
  before "Generate manga" is pressed.
- Job lanes (today one queue, 2 jobs at once, first come first served): the owner lane always runs
  first and keeps its 2 slots. The free lane runs 1 job at a time and waits while any owner job is
  running, so strangers never share the MiniMax plan's rate limit with the owner. The own-key lane runs
  up to 2 jobs at a time (they use the users' keys, only our CPU). A job waiting in a lane shows
  "In line: 2 books ahead of yours".
- Free runs work like today, on the server, with our key. The runner counts accepted pages against
  the user's 10 and recorded cost against the site's daily cap. When either runs out, the run stops
  like a provider stop, keeps the pages drawn so far, and the book page shows "OUT OF INK!" with
  "Add my key". A free plan is cut to the pages the user has left, so it never plans 18 pages for
  someone with 10.
- Own-key runs follow 6.6. They cost us nothing but server time, so they have no page limit. To
  keep the server healthy, each user can have one own-key run at a time.

### 6.6 Your own key (step 3)

Providers and models
- The picker lists fixed, tested provider and model pairs, never a free-typed model id. Each pair must
  read images, because the page check sends the drawn page back to the model.
- One pair draws all three stages; the per-stage thinking levels stay as today.
- The per-stage spending caps (today priced in MiniMax terms) come from a small price table per pair,
  so a pricier model does not hit a cap made for MiniMax.
- Launch set: see the open question in section 10.

In the browser
- Settings, "Model and key": provider, model, key field with Show and Hide, "Test key",
  "Remove key from this browser".
- The key is stored only in this browser (IndexedDB), never in a cookie, never in a URL, never in a
  request to our domain. It is per browser, so a new device needs it again.
- A strict Content Security Policy: `connect-src` lists only our API and the five provider hosts;
  no third-party scripts on any page that can read the key.

The relay
- When an own-key run needs a model call, the worker's model layer does not call the provider. It
  sends the call (provider, model id, messages, tools, settings) over the backend to the user's tab
  through a WebSocket that the tab opens while the book page is open.
- The tab makes the call with the Pi AI library's browser support (or the provider's HTTP API
  directly) and streams events back the same way. The worker turns them into the same stream the Pi
  agent already reads, so the goals, tools, validators and traces do not change.
- If no tab is connected, or it goes away mid-call, the call fails as `PROVIDER_UNAVAILABLE`, the run
  pauses like a provider stop, and the book page shows "Paused while you were away" with
  "Keep drawing", which resumes it.
- Provider errors from the user's provider (wrong key, no credit, rate limit) come back as error
  codes only and show on the book page in plain words.
- The browser shows "Keep this tab open" and a live line with the call count and the cost so far.

Proof that the key stays out
- A test sends a fake key through a whole own-key run and checks that the fake key appears in no
  request our backend received, no log line, no database document and no worker trace.
- The README explains how anyone can check this in the browser's network tab.

### 6.7 Sharing (step 4)

- The share menu (sheet on the phone, dialog on desktop): a preview of the link card, "Whole manga"
  or "This page", then Copy link, WhatsApp, X, Telegram, Email, and the phone's own share menu (Web
  Share API). Drawn icons, not the real logos.
- Links: `/m/{book_id}` for a manga and `/m/{book_id}/{page}` for a page; both open the reader at the
  right page. A guest who opens one sees a slim strip "@maker shared this with you · Read the feed".
- Link previews: Open Graph and Twitter card tags with a 1200 x 630 image. The image is the cover
  crop or the shared page, with the title and the mark, rendered on the server from the page SVG
  (PyMuPDF can render SVG to PNG, so no new dependency) and cached by page hash.
- Private manga: "Make a secret link" creates a random token (`/s/{token}`). Anyone with the link can
  read; the book never shows in the feed. "Turn off this link" deletes the token, so old links stop
  working. Secret-link pages and their previews send `noindex`, and the preview for a private book
  never shows page art unless the link is a valid secret link.

## 7. Safety and privacy

- Public by default means people may post copyrighted books. Add a short "Report this manga" link on
  the feed card menu and the reader, which emails the owner; the owner can hide any book.
- No user email or name in URLs, previews or logs. Handles only.
- Keys: see 6.6. Our own MiniMax key stays only in the worker, as today.

## 8. Testing and rollout

- Each step: unit tests, the existing CI (backend pytest with MongoDB, TypeScript with vitest), and
  a run on the owner's laptop with the real app before the pull request is marked ready.
- Visual check of every screen in light and dark at 390 px and 1440 px against the canvas.
- Accessibility: keyboard paths, focus rings, reduced motion, contrast.
- The existing end-to-end checks and test hooks keep passing.
- Merge order into `release/v0.4`: step 1, then 2, then 3, then 4. `release/v0.4` goes to `main` only
  with the owner's yes, after a backup of the live database.

## 9. Left to the builder

- Component structure, file names, and how CSS Modules share the tokens.
- The exact WebSocket message format for the relay, and its timeouts.
- How the feed mixes makers.
- The cache policy for link preview images.

## 10. Own keys at launch

Default (my recommendation, confirm with the owner when step 3 starts): MiniMax only at launch, and each
other provider added after one test manga drawn with a key for it (about $1 to $2 each). The other
option was all five at once, untested.

## 11. What the owner still has to do

- Create a Google OAuth client (Google Cloud console, "Web application", redirect URL
  `https://panelsummary.comreton.com/api/auth/google/callback`) and give us its id and secret.
- Say which email is the owner account.
