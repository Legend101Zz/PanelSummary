// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md).
// Then, from the repo root: `node scripts/look/book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced]`.
// Env: LOOK_URL (default http://localhost:3100), LOOK_OUT (screenshots; default the temp dir), SEED_BOOKS_DIR (REQUIRED with
// --arrive, --transition and --guard, which reseed the fixture: the folder of the three PDFs frontend/scripts/seed-fixture.ts
// parses; it is passed to the seed, and the script stops with one line when it is not set).
//
// Opens the book page at 1440x900 and three phones (390x844, 390x664 = an iPhone with Safari's bars showing, 360x740), light
// and dark, takes a viewport and a full-page screenshot of each, and checks: the page shows the expected state
// (main[data-state]); no sideways scroll; exactly one visible button with "Generate manga" in the states that have it (before,
// choose, and reading, where it is off) and none in the others; at most one orange control; "Retry failed pages" and the words
// "could not be drawn" when pages are missing (partial); on a phone the bottom bar sits above the tab bar and the raised Make
// circle covers none of its buttons or its status line; on a phone the bar is there in drawing, ready1, stopped, partial and
// finished and holds no paid button, after a run it holds one button (the read button) and the body no second one, before
// page 1 it holds no Stop and Stop drawing is in the first screen; every link to the reader has the shape
// /books/{id}/read?edition=...&page=...; every line of an estimate's text lies inside the estimate's frame; no console errors.
// --choose presses the quiet "Draw only part of the book" first (it opens the chooser: no request is made).
// --arrive seeds --state drawing-start, opens the page, then seeds --state drawing: page 1 arrives while the page is open
// (the PAGE 1 IS READY! moment). It reseeds before every page it opens. With --reduced the burst must not move.
// --transition <from>:<to> --expect-from <state> (with --expect <state>): the geometric check of one state change with the
// page open, at every size and theme. It seeds <from> (or uses what is seeded when <from> is "-") and opens one page per
// scroll position (phones: 0, 150, 300, 450 px and the old state's action row just above the bar; desktop: 0 and the action
// row). In each it records who gets a tap at each point (every 2 px: the enabled button, link, input, label, [role=button] or
// [role=switch] that is topmost there) and the box of every enabled control a tap can reach. Then ONE change reaches all the
// pages: it seeds <to> (or, when <to> is "choose", presses "Draw only part of the book" in each page by script, which does
// not scroll it), so each page is measured at the scroll it had when the state changed. It fails when a PAID control of the
// new state (Generate manga, Draw the pages, Resume drawing, Try again, Retry failed pages, Continue with the next section,
// Draw this page again) owns a sampled point that a DIFFERENT enabled control owned just before (a tap there went to the
// other control before and goes to the paid one now) AND that paid control is not guarded; the loop is over the sampled points
// themselves, so an input or a label counts as the old owner too. Box overlaps are printed as "info" lines. On a phone
// (<= 820 px) every such point is then proved guarded (the "transition proof"): the page is opened again in the old state at
// the same scroll, the change is made again, and a REAL tap lands on the point the moment the paid control owns it. It passes
// only when the paid control said data-paid="wait" at the change (a new one at once, one that moved by the next frame), the
// tap began within 100 ms of the change, no request was attempted (the guard refused it) and the "Press again" line shows.
// A bottom bar that is there before and after must keep its box. On a desktop such a point is "info".
// It also reports ("info", "any scroll") every paid control in the page body that some other scroll position would put on
// the pixels of a control the phone bar held just before. --beats switches "Show page beats" on first (its "Draw this page
// again" buttons appear when a run ends).
//
// --guard <seed state> (with --expect <state>; SEED_BOOKS_DIR required): the browser proof of the press guard on the book
// page's paid buttons (components/ui/PaidButton.tsx), at 1440x900 light and 390x844 dark. It PRESSES PAID BUTTONS ON PURPOSE,
// only against the fixture stack, with every write aborted in the browser. For each paid button of the state (see
// guardTargets below; --beats adds "Draw page 1 again"; --continue rewrites the parts GET so "Continue with ..." shows, which
// the fixture itself cannot reach):
//  (a) it waits for data-paid="ready" and stays 6 s, reading it every 200 ms across the page's polls: it never says "wait"
//      again and stays the same element (no remount, no clock restarted by a poll);
//  (b) ONE real mouse press while ready: exactly ONE attempted request, to the button's own endpoint (held 1.5 s, then
//      aborted): meanwhile the button is busy, and a second real press sends nothing more;
//  (c) reloaded: a real press within 100 ms of the button's first appearance (data-paid="wait"): NO request, and the line
//      "Press again to ..." shows; 450 ms later a second real press: exactly ONE request, to its endpoint (if the button
//      moved after it appeared, the second press waits for data-paid="ready" again, and the line says how long);
//  (d) reloaded and ready: a bare element.click() from page script (no press began on it): NO request, and the line shows.
//      With the line shown: the button keeps its box, a phone bar keeps its box, the line is 16 px, not orange, not moving,
//      on no control and not covered, at most one orange control, no sideways scroll; a screenshot of it. Then, as a screen
//      reader presses, a second bare click with the line up and the button still: exactly ONE request, to its endpoint;
//  (e) the keyboard on the focused, ready button: Enter held down (6 repeats): exactly ONE request; Space the same; focus
//      that arrives by Tab is no press (a bare click after it: NO request, and the line). Then, as a slow screen reader
//      user: 6.3 s after that refusal the line has gone, and the next bare click is taken (the refusal is remembered):
//      exactly ONE request;
//  (f) a remembered refusal vouches for a bare click only while the button has not moved since: a bare click is refused,
//      the button moves (in the page, a layout shift: the top of <main> grows 48 px; in the phone bar, the screen grows
//      56 px, as when a phone's address bar goes away), 1 s after the move a bare click: NO request, and the line (still up
//      from the first refusal) is said again: the button's status region gets it as new text; the next bare click, 450 ms
//      later: exactly ONE request.
// It reseeds and reloads after every press. --steady: (a) only, for 10 s, a turned-off button allowed (the reading book's
// page polls and renders again every 2 s). --cost (with --guard complete --expect finished --beats): the GET of the edition
// is rewritten to 140 drawn pages, so "Show page beats" puts 140 "Draw this page again" buttons on the page; it reports what
// one frame of the guard's one sampler costs (performance.now() around its loop), checks that scrolling through the whole
// page restarts no clock, that the loop stops while the tab is hidden and every clock starts again when it is visible, and
// that the loop stops when no paid button is left.
// --scroll (with --guard): a scroll is not a move. For each paid button at 1440x900 light and 390x844 dark, the page scrolls
// by the mouse wheel and, within 100 ms of its last scrolled frame, one real press: exactly ONE request (taken), and
// data-paid never left "ready". In the phone bar (fixed) and in the chooser's stuck column (sticky) the button's box on the
// page moves with the scroll and its box on the screen does not; in the page's flow it is the other way round. In review on
// a phone it also makes the screen 56 px taller, as a phone's address bar does when it goes away: the fixed bar moves on
// the screen and on the page, a move, so a real press right after is refused (the line) and the next one, 450 ms later, is
// taken. --long-chooser (with --scroll, --guard done --expect choose --choose): the book GET gets 24 more sections, so the
// chooser's right column (sticky) sticks while the page scrolls; it also scrolls on, step by step, past the point where the
// column lets go and reports whether that frame restarted the clock.
// --line (the plain state checks): after the checks, a bare element.click() on every enabled paid button on the page (in
// view or not: each line is scrolled into view to be checked) shows its line (refused: nothing is sent), and the line checks
// of (d) run at every size and theme. With --choose it first ticks
// the first section, which shows the chooser's estimate (in the narrow right column on a desktop), and checks its frame.
// --no-limits (with --choose --line): the GETs of the book's preflight and of the server status answer 503, so the page has
// no limits: no estimate, no live total, and on a phone the bar holds Generate manga alone. The line checks then prove the
// bar keeps its box when Generate's line shows there too.
// --member <state> (the plain checks, on the seed state done): a member's page with free pages. The GETs of who is signed in, the book, its
// estimate and its edition are rewritten to a member's (MEMBER below), the rest is the fixture's own: its titles and its drawn pages. States:
// before, one-a-day, ink-pages, ink-day (a book that is not drawn yet; before also with --choose), line, line-closed, ran-out, day-cap
// (the fixture's drawn book). It adds: the words of the state, no "$", and at most one orange control as everywhere; in OUT OF INK! there is none.
// The states' words and what a refused press shows are proved, case by case, by press-check.mjs --only free.
// --slide (with --choose, the plain checks, light and dark, every size; it stops with one line without --choose or with --reduced): the chooser's slide starts from where
// the block is. A section is ticked and its estimate arrives, "How the estimate is made" is opened (it grows the estimate and
// moves what is under it with no render of the page), then a second section is ticked. Every frame from the tick on, the place
// of the block under the estimate box (the one that holds Generate manga) and of the page under the hero is read: each goes ONE
// way, from where it was to where it ends (never past its end place, never back), and never by more than 70 % of its way in one
// frame (a jump the slide does not explain). A block that moves more than a screen does not slide: it must be at its end place
// in the first frame. Either part not moving at all FAILS (the second tick moves both, so nothing was tested). Nothing presses a button.
// Safety, before the first press in --guard, --line and the transition proof: the API must list only the fixture's books (the
// run stops otherwise), and a probe POST from the page must be aborted and counted by the route below (the run stops
// otherwise). Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted; a
// run passes only when the attempts are exactly the ones its cases expect, and none reached the network. The plain checks
// (without --line) and --arrive never press a paid button: any attempt there fails the run.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { fixtureBooks, ownerHeaders, signInAs } from "./session.mjs";
import { errorBlock, seedFixture, launchChrome, untilClosed } from "./kit.mjs";
import { seedTargetProblem } from "./lib.mjs";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const args = process.argv.slice(2);
const label = args[0] ?? "book";
const bookId = args[1] ?? "";
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const expect = opt("expect");
const choose = args.includes("--choose");
const arrive = args.includes("--arrive");
const reduced = args.includes("--reduced");
const transition = opt("transition");
const expectFrom = opt("expect-from");
const beatsOn = args.includes("--beats");
const guard = opt("guard");
const lineMode = args.includes("--line");
const costMode = args.includes("--cost");
const continueMode = args.includes("--continue");
// --steady (with --guard): case (a) only, a 10 s watch, and an off button is fine (the reading book's Generate manga, whose
// page polls and renders again every 2 s); --with-reading seeds the book whose PDF is still being read
const steady = args.includes("--steady");
const withReading = args.includes("--with-reading");
// --scroll (with --guard): a scroll is not a move: scroll, then a real press within 100 ms (see the head);
// --long-chooser (with --scroll, choose): the book GET gets 24 more sections, so the chooser's right column sticks
const scrollMode = args.includes("--scroll");
const longChooser = args.includes("--long-chooser");
// --no-limits (the plain checks, with --choose): the preflight and the server status GETs fail, so the page has no limits
// and the chooser no live total (see the head)
const noLimits = args.includes("--no-limits");
// --member <state>: see the head
const memberState = opt("member");
// --slide (with --choose): see the head
const slideMode = args.includes("--slide");
// the slide is the chooser's, and reduced motion has none: anywhere else --slide would check nothing, so it stops instead of passing
if (slideMode && (!choose || reduced)) {
  console.error(`book-check: --slide needs --choose and runs without --reduced (${!choose ? "--choose is missing" : "--reduced is set"}); nothing was checked.`);
  process.exit(2);
}
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const API = process.env.LOOK_API ?? "http://localhost:8000";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });
if (!/^[0-9a-f]{24}$/.test(bookId)) throw new Error("usage: book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced] [--line] [--no-limits] [--member <state>] | --guard <seed state> [--beats] [--cost] [--continue] [--steady] [--scroll [--long-chooser]]");
if (!expect) throw new Error("--expect <state> is required");
// --arrive, --transition and --guard reseed the fixture; the seed parses three PDFs from SEED_BOOKS_DIR (frontend/scripts/seed-fixture.ts)
const reseeds = arrive || !!guard || (!!transition && !(transition.split(":")[0] === "-" && transition.split(":")[1] === "choose"));
if (reseeds && !process.env.SEED_BOOKS_DIR) {
  console.error("book-check: --arrive, --transition and --guard reseed the fixture: set SEED_BOOKS_DIR to the folder of the seed's three PDFs (see frontend/scripts/seed-fixture.ts)");
  process.exit(2);
}
// aimed at another stack without its database: stop before any seed (a seed would write the first stack's data)
if (reseeds && seedTargetProblem(process.env)) {
  console.error(seedTargetProblem(process.env));
  process.exit(2);
}

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
/** The attempts the run expects (the guard's deliberate presses that must be taken): each one aborted too. */
const expected = [];
/** Requests other than GET / HEAD that finished on the network (must stay empty: an aborted request only fails). */
const reached = [];
/** The route probes (a POST to PROBE from the page, before the first press): each must be aborted here. */
const probes = [];
const PROBE = "/__paid-guard-route-probe";
/** A mode that presses paid buttons on purpose (each case judges its own attempts); everywhere else an attempt fails the run. */
const pressing = !!guard || lineMode || !!transition;
const fail = (msg) => results.push("FAIL " + msg);
const info = (msg) => results.push("info " + msg);
const ok = (msg) => results.push("ok   " + msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

// the fixture's books (frontend/scripts/seed-fixture.ts): stable ids
const PRINCE = "1299c0bd0f84fc7722eeb820";
const CIVIL = "fa51abc2f62e287bf07874c3";
const UNREADABLE = "8b43e0e8120d99d1aed9105b";
const READING = "bdb96b664a9ad530bf66e4fb";
const FIXTURE_IDS = new Set([PRINCE, CIVIL, UNREADABLE, READING]);

/**
 * Is this the fixture stack? Only its books, by their stable ids, and its always-there book among them (as edge-check.mjs).
 * Anything else (a real shelf, an empty database, no answer) stops the run before the first press: a paid button is pressed
 * only against the fixture.
 */
async function assertFixture() {
  let ids = null;
  try {
    ids = (await fixtureBooks(API))?.map((b) => b?.id) ?? null;
  } catch {
    ids = null;
  }
  const strangers = ids ? ids.filter((id) => !FIXTURE_IDS.has(id)) : [];
  if (!ids || strangers.length > 0 || !ids.includes(CIVIL) || !FIXTURE_IDS.has(bookId)) {
    console.error(
      !ids
        ? `book-check: no book list from ${API}/books; start the fixture stack and seed it first. Nothing was pressed.`
        : strangers.length > 0
          ? `book-check: ${API} has books that are not the fixture's (${strangers.length}); refusing to press a paid button there.`
          : !ids.includes(CIVIL)
            ? `book-check: ${API} does not hold the fixture (its always-there book is missing); refusing to press a paid button there.`
            : `book-check: ${bookId} is not a fixture book; refusing to press a paid button on it.`,
    );
    process.exit(1);
  }
}

/** The route is on this page's context: a POST from the page to PROBE must be aborted and counted. Stops the run otherwise. */
async function assertRoute(page, tag) {
  const before = probes.length;
  const outcome = await page.evaluate((p) => fetch(p, { method: "POST", body: "probe" }).then(() => "sent", () => "blocked"), PROBE);
  if (outcome !== "blocked" || probes.length !== before + 1) {
    console.error(`book-check: ${tag}: the abort route did not stop a probe POST (${outcome}, probes ${probes.length - before}); refusing to press a paid button.`);
    process.exit(1);
  }
}

/** The fixture seed (it only ever writes the fixture database; its Python side refuses any other). seed-run.mjs gives it a 90 s limit and one more try. */
const SEED_RUN = join(REPO, "scripts/look/seed-run.mjs");
const seedArgs = (state) => ["--state", state, ...(withReading ? ["--with-reading"] : [])];
function seed(state) {
  const r = spawnSync(process.execPath, [SEED_RUN, ...seedArgs(state)], {
    cwd: REPO,
    env: process.env,
    encoding: "utf8",
    timeout: 400000, // the backstop: seed-run ends itself after two tries of 90 s
  });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.error || r.status !== 0) throw new Error(`seed ${state} failed: ${r.error ? String(r.error) : r.stderr.slice(0, 400)}`);
}
/** After a reseed the page must still be signed in as the owner: the seed keeps the two sample sessions (the same tokens). A GET /auth/me from the page itself. */
async function ownerStill(page, tag) {
  const who = await page.evaluate(async (api) => {
    try {
      const r = await fetch(`${api}/auth/me`, { credentials: "include" });
      const b = await r.json();
      return b.user ? `${b.user.handle} (${b.user.role})` : "nobody (a guest)";
    } catch (e) {
      return `no answer (${String(e).slice(0, 60)})`;
    }
  }, API);
  check(who === "sample_owner (owner)", `${tag}: after the reseed the page is still signed in as the owner (${who})`);
}
/** The same seed, not blocking: the transition proof watches the page (and taps) while it runs. */
const seedAsync = (state) => seedFixture(REPO, seedArgs(state)).then(() => {});

const browser = await launchChrome();
// a desktop and three phones: 390x844, 390x664 (an iPhone with Safari's bars showing) and 360x740
const sizes = [
  [1440, 900],
  [390, 844],
  [390, 664],
  [360, 740],
];

/** Runs in the page before its own scripts (an init script): see openPage. Exposes window.__paid. */
function watchPaid() {
  const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
  const born = new WeakMap();
  const seen = new WeakSet();
  const state = { flips: [], downs: [], change: null, watchFor: null };
  const note = (root) => {
    const now = performance.now();
    const list = root.querySelectorAll ? root.querySelectorAll("button[data-paid]") : [];
    const all = root.matches?.("button[data-paid]") ? [root, ...list] : list;
    for (const b of all) if (!born.has(b)) born.set(b, now);
  };
  const snap = () =>
    Array.from(document.querySelectorAll("button[data-paid]")).map((b) => ({ label: label(b), dp: b.getAttribute("data-paid"), existed: seen.has(b) }));
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "childList") for (const n of r.addedNodes) if (n.nodeType === 1) note(n);
      if (r.type === "attributes" && r.attributeName === "data-paid") {
        state.flips.push({ t: performance.now(), label: label(r.target), dp: r.target.getAttribute("data-paid") });
      }
      if (r.type === "attributes" && r.attributeName === "data-state" && r.target.tagName === "MAIN") {
        const now = r.target.getAttribute("data-state");
        if (state.watchFor && now === state.watchFor && !state.change) {
          const c = { t: performance.now(), at: snap(), next: null };
          state.change = c;
          requestAnimationFrame(() => requestAnimationFrame(() => (c.next = snap())));
        }
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-paid", "data-state"] });
  addEventListener(
    "pointerdown",
    (e) => {
      const b = e.target instanceof Element ? e.target.closest("button[data-paid]") : null;
      state.downs.push({ t: performance.now(), label: b ? label(b) : null, dp: b ? b.getAttribute("data-paid") : null, born: b ? (born.get(b) ?? null) : null });
    },
    true,
  );
  window.__paid = {
    state,
    /** Before a state change: remember the paid buttons there now, and watch for main[data-state] = s. */
    arm(s) {
      for (const b of document.querySelectorAll("button[data-paid]")) seen.add(b);
      state.watchFor = s;
      state.change = null;
    },
    bornOf: (b) => born.get(b) ?? null,
  };
}

/** GET rewrites for --cost and --continue (set below, before the first page opens); null: none. */
let rewrites = null;
/** ms the route waits before it aborts a write (0: at once). */
let holdWrites = 0;

async function openPage(theme, w, h) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
  // nothing but GET and HEAD leaves the browser, to any host: the route is on the context before any page exists, so it
  // covers every page and frame from the first request
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      reached.push(`${req.method()} ${req.url()}`);
      fail(`a ${req.method()} reached the network: ${req.url()}`);
    }
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      if (new URL(req.url()).pathname === PROBE) probes.push(req.url());
      else {
        attempts.push(`${req.method()} ${req.url()}`);
        // a mode that presses paid buttons judges its attempts case by case (and all of them at the end)
        if (!pressing) fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
        // (b) holds the request a moment before aborting it, so the button stays busy as it does while a request is out
        if (holdWrites > 0) await new Promise((r) => setTimeout(r, holdWrites));
      }
      return route.abort();
    }
    return route.continue();
  });
  await signInAs(ctx, "owner");
  // the GETs --cost and --continue rewrite (only there): the page then shows what the fixture cannot reach by itself
  if (rewrites) await rewrites(ctx);
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  // What the guard checks read, from the first moment of the page: when each paid button appeared, data-paid when the
  // page's state changed (and one frame later), every change of data-paid, and where each press began.
  if (pressing) await ctx.addInitScript(watchPaid);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|404/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

/** Opens the book page. A page that does not load (a network error, a timeout, a status that is not 2xx, no main) fails the run. */
async function load(page, tag) {
  let resp = null;
  try {
    resp = await page.goto(`${WEB}/books/${bookId}`, { waitUntil: "load", timeout: 45000 });
  } catch (e) {
    fail(`${tag}: the page did not load: ${String(e).slice(0, 200)}`);
    return false;
  }
  if (!resp || !resp.ok()) {
    fail(`${tag}: the page did not load: status ${resp ? resp.status() : "none"}`);
    return false;
  }
  try {
    await page.waitForSelector("main[data-state]", { timeout: 20000 });
  } catch {
    fail(`${tag}: the page loaded but shows no book page (no main[data-state])`);
    return false;
  }
  return true;
}

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" });

/** Everything the checks read, in one pass over the page. */
function measure(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, r: r.right, b: r.bottom };
    };
    const controls = Array.from(document.querySelectorAll("main a, main button, [data-bar] a, [data-bar] button"));
    const unique = Array.from(new Set(controls));
    const gen = Array.from(document.querySelectorAll("button")).filter((b) => b.textContent.includes("Generate manga"));
    const bar = document.querySelector("[data-bar]");
    const barBox = bar?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const circle = tabbar?.querySelector('a[aria-label="Make your own manga"] span') ?? null;
    const barItems = bar ? Array.from(bar.querySelectorAll("a, button, p")).filter(visible).map((el) => ({ text: el.textContent.trim().slice(0, 40), ...rect(el) })) : [];
    return {
      state: document.querySelector("main")?.getAttribute("data-state") ?? null,
      pagesSection: !!document.getElementById("pages-title"),
      live: Array.from(document.querySelectorAll('[role="status"], [aria-live="polite"]')).map((el) => (el.textContent ?? "").trim().slice(0, 60)),
      h2: Array.from(document.querySelectorAll("main h2")).map((el) => (el.textContent ?? "").trim().slice(0, 50)),
      scrollW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      genDom: gen.length,
      genVisible: gen.filter(visible).length,
      orange: unique.filter((el) => visible(el) && getComputedStyle(el).backgroundColor === "rgb(242, 107, 29)").map((el) => el.textContent.trim().slice(0, 40)),
      retry: Array.from(document.querySelectorAll("button")).filter((b) => /retry failed pages/i.test(b.getAttribute("aria-label") ?? b.textContent)).length,
      text: document.body.innerText,
      readerLinks: Array.from(document.querySelectorAll("a[href]")).map((a) => a.getAttribute("href")).filter((h) => /\/read(\?|$)/.test(h)),
      bar: barBox && visible(barBox) ? rect(barBox) : null,
      tabbar: tabbar && visible(tabbar) ? rect(tabbar) : null,
      circle: circle && visible(circle) ? rect(circle) : null,
      barItems,
      barCtl: bar ? Array.from(bar.querySelectorAll("a[href], button")).filter(visible).map((el) => (el.getAttribute("aria-label") ?? el.textContent).trim()) : [],
      bodyRead: Array.from(document.querySelectorAll("main a[href], main button")).filter(
        (el) => !el.closest("[data-bar]") && visible(el) && /^(Read the|Read it now|Start reading|Continue from page)/.test((el.getAttribute("aria-label") ?? el.textContent).trim()),
      ).length,
      // the phone bar's one line (it must fit: no "..." cut) and the main "Resume drawing" button
      barLine: (() => {
        const el = bar?.querySelector("p");
        return el && visible(el) ? { text: el.textContent.trim(), sw: el.scrollWidth, cw: el.clientWidth } : null;
      })(),
      resume: (() => {
        const el = Array.from(document.querySelectorAll("main button")).find((b) => !b.closest("[data-bar]") && /^Resume drawing/.test(b.textContent.trim()));
        return el && visible(el) ? rect(el) : null;
      })(),
      stopBody: (() => {
        const el = Array.from(document.querySelectorAll("main button")).find((b) => !b.closest("[data-bar]") && /^Stop drawing/.test(b.textContent.trim()));
        return el && visible(el) ? rect(el) : null;
      })(),
      stars: Array.from(document.querySelectorAll("main [aria-hidden=true]")).filter((el) => /PAGE 1/.test(el.textContent)).length,
      starAnims: Array.from(document.querySelectorAll("main [aria-hidden=true]"))
        .filter((el) => /PAGE 1/.test(el.textContent))
        .flatMap((el) => el.getAnimations({ subtree: true }).map((a) => a.animationName ?? "anim")),
    };
  });
}

const overlaps = (a, b) => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
// "reading" (a PDF still being read) keeps today's view: the one Generate manga, turned off until the PDF is read
const HAS_GENERATE = new Set(["before", "choose", "reading"]);
const READER = /^\/books\/[0-9a-f]{24}\/read\?edition=[0-9a-f]{24}&page=\d+$/;

// The product's guard (PAID_GUARD_MS in frontend/components/ui/paidGuard.ts): a press this soon after a paid button appears is refused.
const GUARD_MS = 400;

// "Draw this page again" is named "Draw page N again" for a screen reader (its aria-label is what is read here)
const PAID = /^(Generate manga|Draw the pages|Resume drawing|Try again|Retry failed pages|Continue with the next section|Draw this page again|Draw page \d+ again)/;

/**
 * The controls a tap can reach now, in viewport pixels: enabled links and buttons that are visible, topmost at their centre,
 * clipped to the viewport and, for controls in the page body, to what the fixed bars leave visible.
 */
function reachable(page) {
  return page.evaluate((paidSrc) => {
    const paid = new RegExp(paidSrc);
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
    const cover = Math.min(vh, ...tops);
    const name = (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const out = [];
    for (const el of document.querySelectorAll("a[href], button")) {
      if (!el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      const inBar = !!el.closest("[data-bar]");
      const fixed = inBar || !!el.closest('nav[aria-label="Tabs"]');
      const bottom = fixed ? Math.min(r.bottom, vh) : Math.min(r.bottom, cover);
      const box = { x: Math.max(0, r.left), y: Math.max(0, r.top), r: Math.min(vw, r.right), b: bottom };
      if (box.r - box.x < 1 || box.b - box.y < 1) continue;
      const cx = (box.x + box.r) / 2;
      const cy = (box.y + box.b) / 2;
      const top = document.elementFromPoint(cx, cy);
      if (!top || !(top === el || el.contains(top))) continue;
      const disabled = el.disabled === true || el.getAttribute("aria-disabled") === "true";
      const label = name(el);
      out.push({ label, disabled, paid: paid.test(label), inBar, fixed, ...box });
    }
    return out;
  }, PAID.source);
}

/** Every paid control in the page body, wherever it is, in page pixels; with how far the page scrolls and what covers its foot. */
function paidInBody(page) {
  return page.evaluate((paidSrc) => {
    const paid = new RegExp(paidSrc);
    const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
    const out = [];
    for (const el of document.querySelectorAll("main a[href], main button")) {
      if (el.closest("[data-bar]") || !el.getClientRects().length) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
      const label = (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!paid.test(label)) continue;
      const r = el.getBoundingClientRect();
      out.push({ label, disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true", x: r.left, r: r.right, docY: r.top + scrollY, docB: r.bottom + scrollY });
    }
    return { paid: out, maxScroll: document.documentElement.scrollHeight - innerHeight, cover: Math.min(innerHeight, ...tops) };
  }, PAID.source);
}

/** Scroll so the old state's action row (its lowest run button in the body) sits just above the bar or the tab bar. */
function scrollToActions(page) {
  return page.evaluate(() => {
    const want = /^(Stop drawing|Stop|Draw only part of the book|Read the drawn pages|Read it now|Generate manga)/;
    const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
    const cover = Math.min(window.innerHeight, ...tops);
    const body = Array.from(document.querySelectorAll("main button, main a[href]")).filter(
      (el) => !el.closest("[data-bar]") && el.getClientRects().length && want.test((el.textContent ?? "").trim()),
    );
    if (!body.length) return null;
    const el = body[body.length - 1];
    const r = el.getBoundingClientRect();
    window.scrollBy(0, r.bottom - (cover - 12));
    return (el.textContent ?? "").trim();
  });
}

/**
 * Who gets a tap at each point of the screen now: the name of the topmost ENABLED control there (a button, link, input, label,
 * [role=button] or [role=switch]; or null), on a grid every 2 px, with whether that control is a paid one. The check of a state
 * change loops this grid directly: a point whose owner after is a PAID control and whose owner before was a different enabled
 * control is a failure (a tap meant for the old control would start a paid run). Boxes over-report near shapes that are not
 * rectangles (the round Make circle stands 3 px up over the bar's foot), which is why the grid, not the boxes, decides.
 */
const GRID = 2;
const OWNER = "a[href], button, input, label, [role=button], [role=switch]";
function ownership(page) {
  return page.evaluate(
    ([step, paidSrc, sel]) => {
      const paid = new RegExp(paidSrc);
      const text = (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      const name = (el) => {
        const t = text(el);
        if (t) return t;
        // an input has no text of its own: the label that names it, else its kind
        const l = el.labels?.[0];
        return (l ? text(l) : "") || `${el.tagName.toLowerCase()}${el.type ? `[${el.type}]` : ""}`;
      };
      const disabled = (el) => {
        if (el.disabled === true || el.getAttribute("aria-disabled") === "true") return true;
        // a label for a disabled input does nothing
        return el.tagName === "LABEL" && el.control?.disabled === true;
      };
      const cols = Math.ceil(innerWidth / step);
      const rows = Math.ceil(innerHeight / step);
      const names = [];
      const paids = [];
      const at = new Map();
      const grid = new Array(cols * rows).fill(-1);
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const el = document.elementFromPoint(i * step + step / 2, j * step + step / 2)?.closest(sel);
          if (!el || disabled(el)) continue;
          const n = name(el);
          if (!at.has(n)) {
            at.set(n, names.length);
            names.push(n);
            paids.push(paid.test(n));
          }
          grid[j * cols + i] = at.get(n);
        }
      }
      return { cols, names, paids, grid };
    },
    [GRID, PAID.source, OWNER],
  );
}

/**
 * Every sampled point where the owner after is a PAID control and the owner before was a different enabled control:
 * [{ was, now, px }] by pair (px = about how many pixels).
 */
function gridHits(before, after) {
  const pairs = new Map();
  for (let k = 0; k < after.grid.length; k++) {
    const n = after.grid[k];
    const w = before.grid[k];
    if (n < 0 || w < 0 || !after.paids[n]) continue;
    if (before.names[w] === after.names[n]) continue;
    const key = `${before.names[w]}\u0000${after.names[n]}`;
    pairs.set(key, (pairs.get(key) ?? 0) + GRID * GRID);
  }
  return Array.from(pairs, ([key, px]) => {
    const [was, now] = key.split("\u0000");
    return { was, now, px };
  });
}

/** One sampled point (viewport px) where a tap went to `was` before and goes to the paid `now` after: the one nearest their middle. */
function hitPoint(before, after, was, now) {
  const w = before.names.indexOf(was);
  const n = after.names.indexOf(now);
  const pts = [];
  for (let k = 0; k < after.grid.length; k++) {
    if (after.grid[k] === n && before.grid[k] === w) pts.push([(k % after.cols) * GRID + GRID / 2, Math.floor(k / after.cols) * GRID + GRID / 2]);
  }
  if (!pts.length) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  pts.sort((a, b) => Math.hypot(a[0] - mx, a[1] - my) - Math.hypot(b[0] - mx, b[1] - my));
  return { x: pts[0][0], y: pts[0][1] };
}

/** The pixels (about) in a box where a tap went to `was` before and goes to `now` after. */
function sharedTaps(before, after, box, was, now) {
  const w = before.names.indexOf(was);
  const n = after.names.indexOf(now);
  if (w < 0 || n < 0) return 0;
  let count = 0;
  for (let j = Math.floor(box.y / GRID); j * GRID < box.b; j++) {
    for (let i = Math.floor(box.x / GRID); i * GRID < box.r; i++) {
      const k = j * before.cols + i;
      if (before.grid[k] === w && after.grid[k] === n) count++;
    }
  }
  return count * GRID * GRID;
}

const boxText = (b) => `${b.label} [x${Math.round(b.x)}-${Math.round(b.r)}, y${Math.round(b.y)}-${Math.round(b.b)}]`;
// the shared pixels of two boxes; edges that only touch (less than a pixel either way, sub-pixel layout) share none
const area = (a, b) => {
  const w = Math.min(a.r, b.r) - Math.max(a.x, b.x);
  const h = Math.min(a.b, b.b) - Math.max(a.y, b.y);
  return w >= 1 && h >= 1 ? w * h : 0;
};

/** The bottom bar's box now (viewport pixels), or null when the page has none. */
const barBoxOf = (page) =>
  page.evaluate(() => {
    const b = document.querySelector("[data-bar]")?.parentElement;
    if (!b || !b.getClientRects().length) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left, y: r.top, r: r.right, b: r.bottom };
  });

// ---- the press guard (--guard, --line, the transition proof) ---------------------------------------------------------------

const ORANGE = "rgb(242, 107, 29)";

/**
 * The "Press again" lines a person sees now (a paid button's own region when it shows, or the words a slot shows) and what
 * each touches: its size and colours, its box (viewport), the controls its box meets, whether it is on top at its middle.
 * Also the polite regions that say a line (the button's own region, read by assistive technology wherever the words show).
 */
function lines(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, r: r.right, b: r.bottom };
    };
    const name = (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
    const cover = Math.min(innerHeight, ...tops);
    const controls = Array.from(document.querySelectorAll("a[href], button, input, label, [role=button], [role=switch]")).filter(visible);
    const shown = Array.from(document.querySelectorAll("span, p")).filter((el) => {
      if (el.children.length || !/^Press again to /.test((el.textContent ?? "").trim()) || !visible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    });
    // a line in the bar is drawn over the page body: it can only lie on the bar's own controls (and a body line on the body's)
    const layer = (el) => (el.closest("[data-bar]") ? "bar" : el.closest('nav[aria-label="Tabs"]') ? "tabs" : "body");
    const y0 = scrollY;
    const out = shown.map((el) => {
      const cs = getComputedStyle(el);
      // a line in the page body below or above the screen is brought into view to be judged there (then the scroll is put back)
      const r0 = el.getBoundingClientRect();
      if (!el.closest("[data-bar]") && (r0.top < 0 || r0.bottom > cover)) {
        window.scrollBy(0, r0.top - (cover - r0.height) / 2);
      }
      const b = box(el);
      const on = controls
        .filter((c) => layer(c) === layer(el))
        .filter((c) => {
          const r = box(c);
          return Math.min(r.r, b.r) - Math.max(r.x, b.x) >= 1 && Math.min(r.b, b.b) - Math.max(r.y, b.y) >= 1;
        })
        .map(name);
      const inBar = !!el.closest("[data-bar]");
      // judged where a person can see it: in the bar, or in the body above the bars
      const seen = b.y >= 0 && b.b <= innerHeight && (inBar || b.b <= cover);
      const mid = seen ? document.elementFromPoint((b.x + b.r) / 2, (b.y + b.b) / 2) : null;
      const moves = el.getAnimations().length + (parseFloat(cs.transitionDuration) > 0 ? 1 : 0) + (cs.animationName !== "none" ? 1 : 0);
      return { text: el.textContent.trim(), size: cs.fontSize, color: cs.color, bg: cs.backgroundColor, moves, ...b, docY: b.y + scrollY, on, inBar, seen, top: !seen || (!!mid && (mid === el || el.contains(mid))) };
    });
    window.scrollTo(0, y0);
    const regions = Array.from(document.querySelectorAll('[role="status"]')).filter((el) => /^Press again to /.test((el.textContent ?? "").trim())).length;
    return { lines: out, regions };
  });
}

/** The accessible name of a paid button, as a pattern source: a string is an exact name. */
const nameSrc = (n) => (typeof n === "string" ? `^${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$` : n.source);

/** The paid button named so (visible, in the body or the bar): its data-paid, whether it is off, its box (page and viewport). */
function paidButton(page, name) {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
    const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return {
      label: label(b),
      dp: b.getAttribute("data-paid"),
      off: b.getAttribute("aria-disabled") === "true",
      fixed: !!b.closest("[data-bar]"),
      x: r.left,
      y: r.top,
      r: r.right,
      b: r.bottom,
      docX: r.left + scrollX,
      docY: r.top + scrollY,
    };
  }, nameSrc(name));
}

/**
 * Puts the paid button in view if it is not (a page in the body scrolls; the bar is always in view) and returns the point a
 * real tap aims at: its middle, where it is the topmost element. null: it is not there, or something covers it.
 */
function aim(page, name) {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
    const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
    if (!b) return null;
    const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
    const cover = b.closest("[data-bar]") ? innerHeight : Math.min(innerHeight, ...tops);
    let r = b.getBoundingClientRect();
    if (r.top < 0 || r.bottom > cover) {
      window.scrollBy(0, r.top - (cover - r.height) / 2);
      r = b.getBoundingClientRect();
    }
    const x = (r.left + r.right) / 2;
    const y = (r.top + r.bottom) / 2;
    const top = document.elementFromPoint(x, y);
    return top && (top === b || b.contains(top)) ? { x, y, dp: b.getAttribute("data-paid") } : null;
  }, nameSrc(name));
}

/** Waits until the paid button says data-paid="ready" (or the timeout). */
const waitReady = (page, name, timeout = 8000) =>
  page
    .waitForFunction(
      (src) => {
        const re = new RegExp(src);
        const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
        return Array.from(document.querySelectorAll("button[data-paid]")).some((b) => b.getClientRects().length && re.test(label(b)) && b.getAttribute("data-paid") === "ready");
      },
      nameSrc(name),
      { timeout, polling: 50 },
    )
    .then(() => true)
    .catch(() => false);

/** The attempts since `from`, and whether each was a POST to this endpoint path (on the API). */
const triedSince = (from) => attempts.slice(from);
const isTo = (a, path) => a === `POST ${API}${path}`;

/**
 * Checks the page with a "Press again" line shown (after a refused press): the line is there and 16 px, not orange, on no
 * control and not covered; the paid button kept its box; a phone bar kept its box; at most one orange control; no sideways
 * scroll; one polite region says each line. `before`: the paid button and the bar before the line showed.
 */
async function checkLineShown(page, tag, want, before) {
  const L = await lines(page);
  const mine = L.lines.filter((l) => !want || l.text === want);
  check(mine.length >= 1, `${tag}: the line shows${want ? ` ("${want}")` : ""} (${L.lines.map((l) => `"${l.text}"`).join(", ") || "none"})`);
  for (const l of L.lines) {
    const where = `${l.inBar ? "in the bar" : "in the page"} at y${Math.round(l.y)}-${Math.round(l.b)}`;
    check(l.size === "16px", `${tag}: the line "${l.text}" is 16 px (${l.size}, ${where})`);
    check(l.color !== ORANGE && l.bg !== ORANGE, `${tag}: the line "${l.text}" is not orange (ink ${l.color}, ground ${l.bg})`);
    check(l.on.length === 0, `${tag}: the line "${l.text}" lies on no control (${l.on.join(" | ") || "none"}, ${where})`);
    check(l.top, `${tag}: nothing covers the line "${l.text}" (${where})`);
    check(l.moves === 0, `${tag}: the line "${l.text}" has no animation and no transition (${l.moves})`);
  }
  check(L.regions >= mine.length, `${tag}: a polite status region says the line (${L.regions} saying "Press again")`);
  const m = await measure(page);
  check(m.orange.length <= 1, `${tag}: with the line, at most one orange control (${m.orange.join(" | ") || "none"})`);
  check(m.scrollW <= m.vw, `${tag}: with the line, no sideways scroll (scrollWidth ${m.scrollW}, viewport ${m.vw})`);
  if (m.bar && m.circle) {
    const covered = m.barItems.filter((it) => overlaps(it, m.circle));
    check(covered.length === 0, `${tag}: with the line, the Make circle covers nothing in the bar`);
  }
  if (before?.bar) {
    const bar = await barBoxOf(page);
    const same = !!bar && ["x", "y", "r", "b"].every((k) => Math.abs(before.bar[k] - bar[k]) < 0.5);
    check(same, `${tag}: with the line, the bottom bar keeps its box (before y${Math.round(before.bar.y)}-${Math.round(before.bar.b)}, after ${bar ? `y${Math.round(bar.y)}-${Math.round(bar.b)}` : "none"})`);
  }
  for (const b of before?.buttons ?? []) {
    const now = await paidButton(page, b.label);
    const size = !!now && Math.abs(now.r - now.x - (b.r - b.x)) < 0.5 && Math.abs(now.b - now.y - (b.b - b.y)) < 0.5;
    const place = !!now && Math.abs(now.docX - b.docX) < 0.5 && Math.abs(now.docY - b.docY) < 0.5;
    // a line never moves its own button; a line ABOVE a button (another button's) may push it down, as anything above may
    const above = !b.fixed && L.lines.some((l) => !l.inBar && l.docY < b.docY - 1);
    if (place || !above) check(size && place, `${tag}: with the line, "${b.label}" keeps its box`);
    else {
      check(size, `${tag}: with the line, "${b.label}" keeps its size`);
      info(`${tag}: "${b.label}" moved ${now ? Math.round(now.docY - b.docY) : "?"} px down: another button's line shows above it (its clock starts again)`);
    }
  }
}

if (transition) {
  const [from, to] = transition.split(":");
  if (!from || !to || !expectFrom) throw new Error("--transition <from>:<to> needs --expect-from <state> and --expect <state>");
  // the proof taps paid buttons (each tap must be refused): only on the fixture
  await assertFixture();
  /** The points where a paid control of the new state took another control's pixels (phones): each is proved guarded. */
  const toProve = [];
  for (const theme of ["light", "dark"]) {
    for (const [w, h] of sizes) {
      const phone = w <= 820;
      // one page per scroll position, all open at once in the old state; ONE change (a reseed, or the toggle pressed in
      // each page without scrolling it) reaches them all, so each is measured at the scroll it had when the state changed
      const offsets = phone ? [0, 150, 300, 450, "actions"] : [0, "actions"];
      if (from !== "-") seed(from);
      const ctxs = [];
      const views = [];
      for (const off of offsets) {
        const tag = `${w}x${h}-${theme}-${off}`;
        const opened = await openPage(theme, w, h);
        ctxs.push(opened.ctx);
        if (!(await load(opened.page, tag))) continue;
        views.push({ ...opened, off, tag });
      }
      for (const v of views) {
        await hideDev(v.page);
        await v.page.waitForFunction((s) => document.querySelector("main")?.getAttribute("data-state") === s, expectFrom, { timeout: 20000 }).catch(() => {});
      }
      await views[0]?.page.waitForTimeout(800);
      for (const v of views) {
        if (beatsOn) {
          await v.page.getByRole("switch", { name: "Show page beats" }).or(v.page.getByLabel("Show page beats")).first().click();
          await v.page.waitForTimeout(400);
        }
        const was = await v.page.evaluate(() => document.querySelector("main")?.getAttribute("data-state"));
        check(was === expectFrom, `${v.tag}: before the change the page shows "${expectFrom}" (${was})`);
        if (v.off === "actions") v.aimed = await scrollToActions(v.page);
        else await v.page.evaluate((y) => window.scrollTo(0, y), v.off);
        await v.page.waitForTimeout(250);
        v.scrollBefore = await v.page.evaluate(() => Math.round(scrollY));
        v.before = (await reachable(v.page)).filter((c) => !c.disabled);
        v.barBefore = await barBoxOf(v.page);
        v.own = await ownership(v.page);
        if (v.off === 0 || v.off === "actions") await v.page.screenshot({ path: `${OUT}${label}-before-${v.tag}.png` });
      }
      if (to === "choose") {
        for (const v of views) await v.page.evaluate(() => Array.from(document.querySelectorAll("main button")).find((b) => b.textContent.trim() === "Draw only part of the book")?.click());
      } else {
        seed(to);
        if (views[0]) await ownerStill(views[0].page, views[0].tag);
      }
      for (const v of views) {
        await v.page.waitForFunction((s) => document.querySelector("main")?.getAttribute("data-state") === s, expect, { timeout: 25000 }).catch(() => {});
      }
      await views[0]?.page.waitForTimeout(1200);
      for (const v of views) {
        const { page, tag } = v;
        const now = await page.evaluate(() => document.querySelector("main")?.getAttribute("data-state"));
        check(now === expect, `${tag}: after the change the page shows "${expect}" (${now})`);
        const scrollAfter = await page.evaluate(() => Math.round(scrollY));
        const after = await reachable(page);
        const barAfter = await barBoxOf(page);
        const ownAfter = await ownership(page);
        if (v.off === 0 || v.off === "actions") await page.screenshot({ path: `${OUT}${label}-after-${tag}.png` });
        const before = v.before;
        const paidAfter = after.filter((c) => c.paid);
        const hits = [];
        for (const pb of paidAfter) {
          for (const ob of before) {
            if (ob.label === pb.label) continue;
            const a = area(pb, ob);
            if (a <= 0) continue;
            // a box overlap counts where a tap went to the other control just before and goes to the paid one now
            const ov = { x: Math.max(pb.x, ob.x), r: Math.min(pb.r, ob.r), y: Math.max(pb.y, ob.y), b: Math.min(pb.b, ob.b) };
            const shared = pb.disabled ? a : sharedTaps(v.own, ownAfter, ov, ob.label, pb.label);
            if (shared > 0) hits.push({ pb, ob, a: shared });
            else info(`${tag}: "${pb.label}"'s box meets "${ob.label}"'s (${Math.round(a)} px²), but no point there went to "${ob.label}" before and goes to "${pb.label}" now (point by point, every ${GRID} px)`);
          }
        }
        // the verdict: the sampled grid itself (every point's owner before and after), not the boxes above, which only inform
        const enabledHits = gridHits(v.own, ownAfter);
        const offHits = hits.filter((x) => x.pb.disabled);
        const where = `scroll ${v.scrollBefore}${scrollAfter !== v.scrollBefore ? `->${scrollAfter}` : ""}${v.aimed ? ` (old action row "${v.aimed.slice(0, 24)}")` : ""}`;
        const summary = `${tag} [${where}]: before ${before.length ? before.filter((c) => !/^(My shelf|You|Make your own manga|PanelSummary|Settings|Feed)/.test(c.label)).map(boxText).join("; ") || "only the shelf / tab links" : "no enabled control"} | paid after ${
          paidAfter.length ? paidAfter.map((p) => `${boxText(p)}${p.disabled ? " (off)" : ""}`).join("; ") : "none in view"
        }`;
        const verdict = enabledHits.length
          ? `a paid control lies on another control's pixels: ${enabledHits.map((x) => `"${x.now}" where "${x.was}" was (${x.px} px²)`).join(", ")}`
          : "no paid control lies on another control's pixels";
        if (phone && enabledHits.length) {
          // such a point fails only if the paid control is not guarded: proved below with a real tap at that point
          info(`${summary} => ${verdict}; the guard is proved below (transition proof)`);
          for (const x of enabledHits) toProve.push({ theme, w, h, tag, scroll: v.scrollBefore, was: x.was, now: x.now, px: x.px, at: hitPoint(v.own, ownAfter, x.was, x.now) });
        } else if (phone) check(true, `${summary} => ${verdict}`);
        else info(`${summary} => ${verdict}`);
        for (const x of offHits) info(`${tag}: turned-off "${x.pb.label}" lies on "${x.ob.label}" (${Math.round(x.a)} px²); a tap on it does nothing`);
        // a bar that is there before and after keeps its box, so it still covers its old band
        if (phone && v.barBefore && barAfter) {
          const same = ["x", "y", "r", "b"].every((k) => Math.abs(v.barBefore[k] - barAfter[k]) < 0.5);
          check(same, `${tag}: the bottom bar keeps its box (before y${Math.round(v.barBefore.y)}-${Math.round(v.barBefore.b)}, after y${Math.round(barAfter.y)}-${Math.round(barAfter.b)})`);
        } else if (phone) {
          info(`${tag}: bottom bar ${v.barBefore ? `y${Math.round(v.barBefore.y)}-${Math.round(v.barBefore.b)}` : "none"} before, ${barAfter ? `y${Math.round(barAfter.y)}-${Math.round(barAfter.b)}` : "none"} after`);
        }
        // any scroll: a body control at page y [docY, docB] sits on a bar control's pixels [A.y, A.b] when the page is
        // scrolled by s with docY - s < A.b and docB - s > A.y, and the spot is not covered after the change
        if (v.off === 0) {
          const anywhere = await paidInBody(page);
          const barCtl = before.filter((c) => c.inBar);
          const risks = [];
          for (const pb of anywhere.paid.filter((c) => !c.disabled)) {
            for (const ob of barCtl) {
              if (ob.label === pb.label) continue;
              if (Math.min(pb.r, ob.r) - Math.max(pb.x, ob.x) < 1 || ob.b > anywhere.cover) continue;
              const lo = Math.max(0, pb.docY - ob.b + 1);
              const hi = Math.min(anywhere.maxScroll, pb.docB - ob.y - 1);
              if (hi >= lo) risks.push(`"${pb.label}" on "${ob.label}" when scrolled ${Math.round(lo)}-${Math.round(hi)} px`);
            }
          }
          info(`${tag}: any scroll: ${barCtl.length ? (risks.length ? risks.join("; ") : "no paid control in the body can be under the bar's old controls at any scroll") : "the bar held no enabled control before"}`);
        }
        check(v.errors.length === 0, `${tag}: no console errors${errorBlock(v.errors)}`);
      }
      for (const c of ctxs) await c.close();
    }
  }

  // The transition proof: each point where a paid control took another control's pixels, again, with a REAL tap there the
  // moment the paid control owns it. It passes only when the guard refuses it: data-paid said "wait" at the change, the tap
  // began within 100 ms of the change, nothing was attempted, and the "Press again" line shows.
  for (const p of toProve) {
    const tag = `${p.tag} proof "${p.now}" where "${p.was}" was`;
    if (!p.at) {
      fail(`${tag}: no sampled point to tap`);
      continue;
    }
    if (from !== "-") seed(from);
    const { ctx, page, errors } = await openPage(p.theme, p.w, p.h);
    try {
      if (!(await load(page, tag))) continue;
      await hideDev(page);
      await page.waitForFunction((s) => document.querySelector("main")?.getAttribute("data-state") === s, expectFrom, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(800);
      if (beatsOn) {
        await page.getByRole("switch", { name: "Show page beats" }).or(page.getByLabel("Show page beats")).first().click();
        await page.waitForTimeout(400);
      }
      await page.evaluate((y) => window.scrollTo(0, y), p.scroll);
      await page.waitForTimeout(250);
      const scrolled = await page.evaluate(() => Math.round(scrollY));
      await assertRoute(page, tag);
      const start = attempts.length;
      await page.evaluate((s) => window.__paid.arm(s), expect);
      const seeding = to === "choose" ? null : seedAsync(to);
      if (to === "choose") await page.evaluate(() => Array.from(document.querySelectorAll("main button")).find((b) => b.textContent.trim() === "Draw only part of the book")?.click());
      // every frame: is the paid control the owner of the point now? Then the tap goes at once.
      const owned = await page
        .waitForFunction(
          ([x, y, now, sel]) => {
            const el = document.elementFromPoint(x, y)?.closest(sel);
            return !!el && (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60) === now;
          },
          [p.at.x, p.at.y, p.now, OWNER],
          { polling: "raf", timeout: 40000 },
        )
        .then(() => true)
        .catch(() => false);
      if (owned) await page.mouse.click(p.at.x, p.at.y);
      if (seeding) {
        await seeding;
        await ownerStill(page, tag);
      }
      await page.waitForTimeout(900);
      const st = await page.evaluate(() => window.__paid.state);
      const tried = triedSince(start);
      const L = await lines(page);
      const down = st.downs[st.downs.length - 1] ?? null;
      const chg = st.change;
      const atChange = chg?.at.find((b) => b.label === p.now) ?? null;
      const nextFrame = chg?.next?.find((b) => b.label === p.now) ?? null;
      const waitAtChange = atChange ? (atChange.existed ? nextFrame?.dp === "wait" : atChange.dp === "wait") : null;
      const ms = down && chg ? Math.round(down.t - chg.t) : null;
      const facts = `scroll ${scrolled}, tap at ${p.at.x},${p.at.y}; change ${chg ? "seen" : "NOT seen"}; "${p.now}" at the change: ${
        atChange ? `${atChange.existed ? "moved" : "new"}, data-paid ${atChange.dp}${atChange.existed ? ` then ${nextFrame?.dp}` : ""}` : "not yet in the DOM"
      }; tap ${ms === null ? "none" : `${ms} ms after the change`} on "${down?.label ?? "-"}" (data-paid ${down?.dp ?? "-"}); attempts ${tried.length}; line ${L.lines.map((l) => `"${l.text}"`).join(", ") || "none"}`;
      const guarded =
        owned &&
        !!chg &&
        !!down &&
        down.label === p.now &&
        down.dp === "wait" &&
        waitAtChange !== false &&
        ms !== null &&
        ms < 100 &&
        tried.length === 0 &&
        L.lines.some((l) => /^Press again to /.test(l.text));
      check(guarded, `${tag}: guarded (a real tap there right after the change is refused): ${facts}`);
      if (p.theme === "light") await page.screenshot({ path: `${OUT}${label}-proof-${p.w}x${p.h}-${p.scroll}.png` });
      check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
    } finally {
      await ctx.close();
    }
  }
}

// ---- --guard: the browser proof of the press guard ---------------------------------------------------------------------------

/** The paid buttons of each state the guard proof presses, by accessible name, and the endpoint a taken press of each calls. */
function guardTargets(editionId) {
  const resume = `/editions/${editionId}/resume`;
  const list =
    {
      before: [{ name: "Generate manga", path: `/books/${bookId}/editions` }],
      reading: [{ name: "Generate manga", path: `/books/${bookId}/editions` }],
      choose: [{ name: "Generate manga", path: `/books/${bookId}/editions` }],
      review: [{ name: "Draw the pages", path: `/editions/${editionId}/approve-plan` }],
      stopped: [{ name: "Resume drawing", path: resume }],
      "run-failed": [{ name: "Try again", path: resume }],
      partial: [{ name: "Retry failed pages", path: resume }],
    }[expect] ?? [];
  if (beatsOn) list.push({ name: "Draw page 1 again", path: `/editions/${editionId}/pages/1/redraw` });
  if (continueMode) list.push({ name: /^Continue with /, path: `/books/${bookId}/editions` });
  return list;
}

/** Seeds the state, opens the book page, and brings it to the state the target lives in (the chooser, the beats). */
async function openGuarded(theme, w, h, tag, { press, hold } = {}) {
  seed(guard);
  const opened = await openPage(theme, w, h);
  const { page } = opened;
  // the probe, before anything is pressed: the abort route covers every page of this context. A press case (c) runs it on a
  // plain page of the app (its robots.txt, any answer), before the book page is opened.
  if (press) {
    await page.goto(`${WEB}/robots.txt`, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    await assertRoute(page, tag);
  }
  if (press && hold) {
    // A button that arrives with the page (the book page draws its top in one step, parts and all) has no moment of its own
    // for a press to be timed from: this script would still be loading the page, and then be late. So the page's first answer
    // (the book's editions) is held until the script is waiting for the button; `release` lets it through, the page draws, and
    // the button's first frame is the moment the press is timed from, as a person's tap is.
    let release = () => {};
    const gate = new Promise((resolve) => (release = resolve));
    await opened.ctx.route(new RegExp(`^${API.replace(/[.]/g, "\\.")}/books/${bookId}/editions(\\?.*)?$`), async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await gate;
      return route.fallback();
    });
    try {
      const resp = await page.goto(`${WEB}/books/${bookId}`, { waitUntil: "commit", timeout: 45000 });
      if (!resp || !resp.ok()) {
        fail(`${tag}: the page did not load: status ${resp ? resp.status() : "none"}`);
        return { ...opened, okLoad: false };
      }
    } catch (e) {
      fail(`${tag}: the page did not load: ${String(e).slice(0, 200)}`);
      return { ...opened, okLoad: false };
    }
    return { ...opened, okLoad: true, release };
  }
  if (!(await load(page, tag))) return { ...opened, okLoad: false };
  await hideDev(page);
  await page.waitForFunction((s) => document.querySelector("main")?.getAttribute("data-state") === s, choose ? "before" : expect, { timeout: 20000 }).catch(() => {});
  if (!press) await assertRoute(page, tag);
  if (choose && !press) {
    await page.getByRole("button", { name: "Draw only part of the book" }).click();
    await page.waitForFunction(() => document.querySelector("main")?.getAttribute("data-state") === "choose", null, { timeout: 10000 }).catch(() => {});
    // the chooser opens with nothing chosen (Generate manga is off): choose the first section
    await page.locator("main input[type=checkbox]").first().check();
    await page.waitForTimeout(300);
  }
  if (beatsOn && !press) {
    await page.getByRole("switch", { name: "Show page beats" }).or(page.getByLabel("Show page beats")).first().click();
    await page.waitForTimeout(300);
  }
  return { ...opened, okLoad: true };
}

/** Where a paid button sits: in a fixed bar, in a sticky box (and where that box sticks), or in the page's flow. */
function placeOf(page, name) {
  return page.evaluate((src) => {
    const re = new RegExp(src);
    const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
    const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
    if (!b) return null;
    let fixed = false;
    let sticky = null;
    for (let el = b; el; el = el.parentElement) {
      const pos = getComputedStyle(el).position;
      if (pos === "fixed") fixed = true;
      if (pos === "sticky" && !sticky) sticky = el;
    }
    const r = b.getBoundingClientRect();
    return {
      kind: fixed ? "fixed" : sticky ? "sticky" : "flow",
      docY: r.top + scrollY,
      stickyDoc: sticky ? sticky.getBoundingClientRect().top + scrollY : null,
      stickyTop: sticky ? parseFloat(getComputedStyle(sticky).top) || 0 : null,
      room: document.documentElement.scrollHeight - innerHeight,
    };
  }, nameSrc(name));
}

/** Waits for the page to scroll and then stand still for two frames; returns the paid button's box and the last scroll time. */
function settleScroll(page, name, y0) {
  return page.evaluate(
    async ([src, y0]) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      for (let i = 0; i < 60 && scrollY === y0; i++) await frame();
      let last = scrollY;
      let still = 0;
      for (let i = 0; i < 120 && still < 2; i++) {
        await frame();
        still = scrollY === last ? still + 1 : 0;
        last = scrollY;
      }
      const re = new RegExp(src);
      const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
      const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
      const r = b?.getBoundingClientRect();
      return r
        ? { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, top: r.top, docY: r.top + scrollY, scrollY, lastScroll: window.__lookScroll.last, scrolls: window.__lookScroll.n, dp: b.getAttribute("data-paid") }
        : null;
    },
    [nameSrc(name), y0],
  );
}

/**
 * --scroll: a scroll is not a move. The page scrolls by the mouse wheel; within 100 ms of its last scrolled frame, one real
 * press on the paid button: exactly ONE attempt (taken), and data-paid never left "ready". In the phone bar (fixed) and in
 * the stuck chooser column (sticky) the button's box on the page moved with the scroll: under the old rule (page coordinates
 * only) its clock restarted on every frame and this press was refused.
 */
async function scrollProof(t, w, h, theme, size) {
  const nm = typeof t.name === "string" ? t.name : t.name.source;
  const tag = `${size} "${nm}" scroll`;
  const g = await openGuarded(theme, w, h, tag);
  try {
    if (!g.okLoad) return;
    const { page } = g;
    await page.evaluate(() => {
      window.__lookScroll = { last: 0, n: 0 };
      addEventListener("scroll", () => {
        window.__lookScroll.last = performance.now();
        window.__lookScroll.n++;
      }, { passive: true, capture: true });
    });
    await waitReady(page, t.name);
    const at = await placeOf(page, t.name);
    if (!at) return fail(`${tag}: the button is not on the page`);
    // put it where a wheel scroll keeps it in view: fixed, anywhere; sticky, just past the point where it sticks; in the flow,
    // low on the screen (the scroll then moves it up)
    const dy = at.kind === "flow" ? 200 : 300;
    const start = at.kind === "fixed" ? 0 : at.kind === "sticky" ? at.stickyDoc - at.stickyTop + 40 : Math.max(0, at.docY - 0.7 * h);
    await page.evaluate((y) => scrollTo(0, y), Math.round(start));
    await page.waitForTimeout(150);
    const ready = await waitReady(page, t.name);
    const b0 = await paidButton(page, t.name);
    const y0 = await page.evaluate(() => scrollY);
    if (at.room < y0 + dy) info(`${tag}: the page has ${Math.round(at.room - y0)} px left to scroll (asked ${dy})`);
    const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
    const downs0 = await page.evaluate(() => window.__paid.state.downs.length);
    const from = attempts.length;
    await page.mouse.move(Math.round(w * 0.3), Math.round(h * 0.35));
    await page.mouse.wheel(0, dy);
    const s1 = await settleScroll(page, t.name, y0);
    if (!s1) return fail(`${tag}: the button went away during the scroll`);
    await page.mouse.click(s1.x, s1.y);
    await page.waitForTimeout(600);
    const tried = triedSince(from);
    if (tried.length === 1) expected.push(tried[0]);
    const down = await page.evaluate((k) => window.__paid.state.downs.slice(k)[0] ?? null, downs0);
    // the changes of data-paid from the scroll to the press (a taken press makes the button busy after it: not counted)
    const flips = await page.evaluate(
      ([k, src, until]) => window.__paid.state.flips.slice(k).filter((f) => new RegExp(src).test(f.label) && f.t <= until),
      [flips0, nameSrc(t.name), down ? down.t : Infinity],
    );
    const gap = down ? Math.round(down.t - s1.lastScroll) : null;
    const scrolled = Math.round(s1.scrollY - y0);
    const viewMoved = b0 ? Math.round(s1.top - b0.y) : null;
    const docMoved = b0 ? Math.round(s1.docY - b0.docY) : null;
    const facts = `${at.kind}; scrolled ${scrolled} px in ${s1.scrolls} scroll events; its box moved ${viewMoved} px on the screen, ${docMoved} px on the page; press ${gap} ms after the last scrolled frame (data-paid ${down?.dp ?? "-"}); data-paid changes ${flips.length}`;
    if (at.kind === "sticky") check(Math.abs(viewMoved ?? 99) <= 0.5 && Math.abs(docMoved ?? 0) >= 100, `${tag}: the column is stuck while the page scrolls (${facts})`);
    if (at.kind === "fixed") check(Math.abs(viewMoved ?? 99) <= 0.5 && Math.abs(docMoved ?? 0) >= 100, `${tag}: the bar stays put while the page scrolls under it (${facts})`);
    check(
      ready && scrolled >= 100 && gap !== null && gap < 100 && down?.dp === "ready" && flips.length === 0 && tried.length === 1 && isTo(tried[0], t.path),
      `${tag}: a real press right after a scroll is taken: exactly one request, to ${t.path} (aborted): ${tried.join(" | ") || "none"} (${facts})`,
    );
    if (at.kind !== "flow") info(`${tag}: under the old rule (page coordinates only) the box moved ${docMoved} px on the page in this scroll, so the clock restarted and this press was refused`);
    await page.screenshot({ path: `${OUT}${label}-scroll-${size}-${nm.replace(/[^A-Za-z0-9]+/g, "-")}.png` });
    check(g.errors.length === 0, `${tag}: no console errors${errorBlock(g.errors)}`);
  } finally {
    await g.ctx.close();
  }
}

/**
 * --scroll, phone review: a phone's address bar comes and goes as the page scrolls, and the screen changes height with it.
 * Here the screen grows by 56 px (as when the bar goes away): the fixed bar moves on the screen and on the page, so the rule
 * counts a move: one restart. A real press right after it is refused (the line); the next one, 450 ms later, is taken.
 */
async function addressBarProof(t, w, h, theme, size) {
  const nm = typeof t.name === "string" ? t.name : t.name.source;
  const tag = `${size} "${nm}" address bar`;
  const g = await openGuarded(theme, w, h, tag);
  try {
    if (!g.okLoad) return;
    const { page } = g;
    await waitReady(page, t.name);
    const b0 = await paidButton(page, t.name);
    const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
    const from = attempts.length;
    await page.setViewportSize({ width: w, height: h + 56 });
    const r = await page.evaluate(async (src) => {
      const re = new RegExp(src);
      const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
      const find = () => Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
      await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      const b = find();
      const rr = b.getBoundingClientRect();
      return { x: (rr.left + rr.right) / 2, y: (rr.top + rr.bottom) / 2, top: rr.top, dp: b.getAttribute("data-paid") };
    }, nameSrc(t.name));
    await page.mouse.click(r.x, r.y);
    await page.waitForTimeout(450);
    const tried1 = triedSince(from);
    const L = await lines(page);
    const from2 = attempts.length;
    await page.mouse.click(r.x, r.y);
    await page.waitForTimeout(600);
    const tried2 = triedSince(from2);
    if (tried2.length === 1) expected.push(tried2[0]);
    const flips = await page.evaluate(([k, src]) => window.__paid.state.flips.slice(k).filter((f) => new RegExp(src).test(f.label)).map((f) => f.dp), [flips0, nameSrc(t.name)]);
    const moved = b0 ? Math.round(r.top - b0.y) : null;
    check(
      tried1.length === 0 && L.lines.length > 0 && tried2.length === 1 && isTo(tried2[0], t.path),
      `${tag}: the screen grows 56 px: the bar moves ${moved} px on the screen, data-paid ${r.dp} then ${flips.join(" -> ") || "no change"}; a real press right after: refused (${tried1.length}, the line: ${L.lines.length > 0}); 450 ms later: exactly one request, to ${t.path} (aborted): ${tried2.join(" | ") || "none"}`,
    );
    check(g.errors.length === 0, `${tag}: no console errors${errorBlock(g.errors)}`);
  } finally {
    await g.ctx.close();
  }
}

/**
 * --scroll --long-chooser, the desktop chooser: the page scrolls on, step by step, past the point where the stuck column
 * lets go and scrolls away. Reports whether the frame that crosses that point restarted the clock (it changes both boxes).
 */
async function letGoProof(t, w, h, theme, size) {
  const nm = typeof t.name === "string" ? t.name : t.name.source;
  const tag = `${size} "${nm}" lets go`;
  const g = await openGuarded(theme, w, h, tag);
  try {
    if (!g.okLoad) return;
    const { page } = g;
    await waitReady(page, t.name);
    const at = await placeOf(page, t.name);
    if (at?.kind !== "sticky") return info(`${tag}: not in a sticky box (${at?.kind ?? "not there"})`);
    // just past the point where it sticks (the jump there may restart the clock: wait for it to settle again)
    await page.evaluate((y) => scrollTo(0, y), Math.round(at.stickyDoc - at.stickyTop + 40));
    await page.waitForTimeout(150);
    await waitReady(page, t.name);
    const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
    const steps = await page.evaluate(async (src) => {
      const re = new RegExp(src);
      const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
      const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const top0 = b.getBoundingClientRect().top;
      const out = [];
      for (let i = 0; i < 80; i++) {
        scrollBy(0, 37);
        await frame();
        const top = b.getBoundingClientRect().top;
        out.push({ y: scrollY, top: Math.round(top * 10) / 10, dp: b.getAttribute("data-paid") });
        if (top < top0 - 150) break;
      }
      return out;
    }, nameSrc(t.name));
    const flips = await page.evaluate(([k, src]) => window.__paid.state.flips.slice(k).filter((f) => new RegExp(src).test(f.label)).map((f) => `${f.dp}@${Math.round(f.t)}`), [flips0, nameSrc(t.name)]);
    const stuck = steps.filter((s, i) => i > 0 && Math.abs(s.top - steps[0].top) <= 0.5).length;
    const crossing = steps.findIndex((s, i) => i > 0 && s.top < steps[i - 1].top - 0.5);
    const cross = crossing >= 0 ? steps[crossing] : null;
    const prev = crossing > 0 ? steps[crossing - 1] : null;
    info(
      `${tag}: scrolled ${steps.length} steps of 37 px; stuck for ${stuck}; the crossing step: screen top ${prev?.top} -> ${cross?.top} (moved ${cross && prev ? Math.round((cross.top - prev.top) * 10) / 10 : "?"} px on the screen, ${cross && prev ? Math.round((cross.top + cross.y - prev.top - prev.y) * 10) / 10 : "?"} px on the page); data-paid changes: ${flips.join(", ") || "none"}`,
    );
    check(steps.length > 2 && crossing > 0, `${tag}: the column stuck, then let go (${steps.length} steps, crossing at step ${crossing})`);
    check(g.errors.length === 0, `${tag}: no console errors${errorBlock(g.errors)}`);
  } finally {
    await g.ctx.close();
  }
}

if (guard) {
  await assertFixture();
  // the book's newest edition in this state (none before a run: Generate manga's endpoint needs none)
  seed(guard);
  // the seed held this process still for longer than the server keeps a connection: let it see that the old one is closed
  await new Promise((r) => setTimeout(r, 100));
  // as the site owner: for a guest a book is not there before its first page is drawn
  const listed = await fetch(`${API}/books/${bookId}/editions`, { headers: ownerHeaders() });
  if (!listed.ok) throw new Error(`the editions of ${bookId} did not come (${listed.status})`);
  const editionId = (await listed.json())[0]?.id ?? null;
  if (continueMode) {
    // the fixture cannot reach "Continue with the next section" (its edition has no part after it): the parts GET says there is one
    rewrites = async (ctx) => {
      await ctx.route(`${API}/books/${bookId}/parts`, untilClosed(async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const resp = await route.fetch();
        const body = await resp.json();
        body.remaining = [{ id: "s5", title: "The Remarkable Rocket", page_start: 60, page_end: 72, word_count: 4200 }];
        body.can_continue = true;
        body.continue_from = editionId;
        return route.fulfill({ response: resp, json: body });
      }));
    };
  }
  if (costMode) {
    // 140 drawn pages (the fixture's six, again and again), so "Show page beats" puts 140 paid buttons on the page
    rewrites = async (ctx) => {
      await ctx.route(new RegExp(`^${API.replace(/[.]/g, "\\.")}/editions/${editionId}(\\?.*)?$`), untilClosed(async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const resp = await route.fetch();
        const e = await resp.json();
        const drawn = e.pages.filter((p) => p.status === "accepted");
        e.pages = Array.from({ length: 140 }, (_, i) => ({ ...drawn[i % drawn.length], page_number: i + 1 }));
        e.page_total = 140;
        e.pages_accepted = 140;
        e.pages_failed = 0;
        e.status = "complete";
        return route.fulfill({ response: resp, json: e });
      }));
      await ctx.route(new RegExp(`^${API.replace(/[.]/g, "\\.")}/editions/${editionId}/pages/(\\d+)$`), (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const n = Number(new URL(route.request().url()).pathname.split("/").pop());
        return route.continue({ url: `${API}/editions/${editionId}/pages/${((n - 1) % 6) + 1}` });
      });
    };
  }
  if (longChooser) {
    // 24 more sections in the book GET: the chooser's list grows past its right column, so that column (sticky) sticks
    rewrites = async (ctx) => {
      await ctx.route(new RegExp(`^${API.replace(/[.]/g, "\\.")}/books/${bookId}(\\?.*)?$`), untilClosed(async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const resp = await route.fetch();
        const b = await resp.json();
        const last = b.sections[b.sections.length - 1];
        for (let i = 1; i <= 24; i++) b.sections.push({ id: `look-extra-${i}`, title: `Extra section ${i}`, page_start: last.page_end, page_end: last.page_end, word_count: 100 });
        return route.fulfill({ response: resp, json: b });
      }));
    };
  }
  const targets = costMode ? [] : guardTargets(editionId);
  if (!costMode && !targets.length) throw new Error(`--guard: no paid button to press in "${expect}"`);
  for (const [w, h, theme] of [
    [1440, 900, "light"],
    [390, 844, "dark"],
  ]) {
    const size = `${w}x${h}-${theme}`;
    if (costMode) {
      const tag = `${size} cost`;
      const g = await openGuarded(theme, w, h, tag);
      if (g.okLoad) {
        const { page } = g;
        const n = await page.evaluate(() => document.querySelectorAll("button[data-paid]").length);
        check(n >= 140, `${tag}: ${n} paid buttons on the page (140 "Draw this page again" and the rest)`);
        const allReady = await page
          .waitForFunction(() => Array.from(document.querySelectorAll("button[data-paid]")).every((b) => b.getAttribute("data-paid") === "ready"), null, { timeout: 10000, polling: 100 })
          .then(() => true)
          .catch(() => false);
        check(allReady, `${tag}: every paid button says ready`);
        const c0 = await page.evaluate(() => window.__paidGuardCost?.() ?? null);
        const flips0 = (await page.evaluate(() => window.__paid.state.flips.length)) ?? 0;
        // scroll through the whole page, a step every 2 frames, and back: no clock may restart
        await page.evaluate(async () => {
          const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const max = document.documentElement.scrollHeight - innerHeight;
          for (let y = 0; y <= max; y += 120) {
            scrollTo(0, y);
            await frame();
          }
          for (let y = max; y >= 0; y -= 300) {
            scrollTo(0, y);
            await frame();
          }
        });
        await page.waitForTimeout(500);
        const c1 = await page.evaluate(() => window.__paidGuardCost?.() ?? null);
        const flips = await page.evaluate((k) => window.__paid.state.flips.slice(k), flips0);
        check(flips.length === 0, `${tag}: scrolling through the page (${await page.evaluate(() => document.documentElement.scrollHeight)} px) restarts no clock (data-paid changes: ${flips.length}${flips.length ? `, first "${flips[0].label}" -> ${flips[0].dp}` : ""})`);
        if (c0 && c1) {
          const frames = c1.frames - c0.frames;
          const mean = frames ? (c1.totalMs - c0.totalMs) / frames : 0;
          info(`${tag}: the sampler's cost per frame with ${c1.buttons} paid buttons: mean ${mean.toFixed(3)} ms over ${frames} frames while scrolling, worst ${c1.maxMs.toFixed(3)} ms (since the page opened, ${c1.frames} frames); last ${c1.lastMs.toFixed(3)} ms`);
          check(c1.buttons >= 140, `${tag}: the sampler measured every paid button every frame (${c1.buttons})`);
        } else fail(`${tag}: no cost read (window.__paidGuardCost needs a dev server)`);
        const frames = () => page.evaluate(() => window.__paidGuardCost?.().frames ?? -1);
        const setShown = (v) =>
          page.evaluate((st) => {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => st });
            document.dispatchEvent(new Event("visibilitychange"));
          }, v);
        // the tab hidden (as the page sees it: visibilityState and its event): the loop stops
        await setShown("hidden");
        await page.waitForTimeout(150);
        const h1 = await frames();
        await page.waitForTimeout(600);
        const h2 = await frames();
        check(h1 === h2, `${tag}: the loop stops while the tab is hidden (frames ${h1} then ${h2}, 600 ms later)`);
        // visible again: every clock starts again (every button says "wait", then "ready" 400 ms later)
        await setShown("visible");
        const waits = await page.evaluate(() => document.querySelectorAll('button[data-paid="wait"]').length);
        const back = await page
          .waitForFunction(() => Array.from(document.querySelectorAll("button[data-paid]")).every((b) => b.getAttribute("data-paid") === "ready"), null, { timeout: 3000, polling: 50 })
          .then(() => true)
          .catch(() => false);
        const h3 = await frames();
        check(waits >= 140 && back && h3 > h2, `${tag}: visible again, the loop runs (frames ${h3}) and every clock starts again (${waits} say "wait" at once, all "ready" again: ${back})`);
        // no paid button on the page (the beats off: the finished book has no other): the loop stops
        await page.getByRole("switch", { name: "Show page beats" }).or(page.getByLabel("Show page beats")).first().click();
        await page.waitForTimeout(300);
        const left = await page.evaluate(() => document.querySelectorAll("button[data-paid]").length);
        const u1 = await frames();
        await page.waitForTimeout(600);
        const u2 = await frames();
        check(left === 0 && u1 === u2, `${tag}: with no paid button on the page the loop stops (${left} paid buttons; frames ${u1} then ${u2}, 600 ms later)`);
        await page.screenshot({ path: `${OUT}${label}-cost-${size}.png` });
        check(g.errors.length === 0, `${tag}: no console errors${errorBlock(g.errors)}`);
      }
      await g.ctx.close();
      continue;
    }
    if (scrollMode) {
      for (const t of targets) {
        await scrollProof(t, w, h, theme, size);
        if (expect === "review" && w <= 820) await addressBarProof(t, w, h, theme, size);
        if (longChooser && w > 820) await letGoProof(t, w, h, theme, size);
      }
      continue;
    }
    for (const t of targets) {
      const nm = typeof t.name === "string" ? t.name : t.name.source;
      const tag = `${size} "${nm}"`;

      // (a) ready, then 6 s across the page's polls: it never says "wait" again, and it is the same button (no remount)
      // (b) one real press while ready: exactly one attempt, to its endpoint
      {
        const g = await openGuarded(theme, w, h, `${tag} (a)`);
        if (g.okLoad) {
          const { page } = g;
          const ready = await waitReady(page, t.name);
          const b0 = await paidButton(page, t.name);
          check(ready && !!b0, `${tag} (a): it says data-paid="ready" (${b0 ? `${b0.dp}${b0.off ? ", off" : ""}${b0.fixed ? ", in the bar" : ""}` : "not on the page"})`);
          if (b0?.off && !steady) fail(`${tag}: the button is off; nothing to press`);
          await page.evaluate((src) => {
            const re = new RegExp(src);
            const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
            const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
            if (b) b.__lookMark = true;
          }, nameSrc(t.name));
          const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
          let polls = 0;
          const onReq = (req) => {
            if (req.method() === "GET" && req.url().startsWith(API)) polls++;
          };
          page.on("request", onReq);
          const seen = [];
          for (let i = 0; i < (steady ? 51 : 31); i++) {
            seen.push(await page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
              return b ? `${b.getAttribute("data-paid")}${b.__lookMark ? "" : "(new element)"}` : "gone";
            }, nameSrc(t.name)));
            await page.waitForTimeout(200);
          }
          page.off("request", onReq);
          const flips = await page.evaluate(([k, src]) => window.__paid.state.flips.slice(k).filter((f) => new RegExp(src).test(f.label)), [flips0, nameSrc(t.name)]);
          const stays = seen.every((s) => s === "ready") && flips.length === 0;
          check(stays, `${tag} (a): stays "ready" for ${steady ? 10 : 6} s, the same element (${seen.length} reads: ${[...new Set(seen)].join(", ")}; data-paid changes ${flips.length}; the page's API GETs meanwhile: ${polls}${polls ? "" : ", this state does not poll"})`);

          const from = attempts.length;
          const pt = steady ? null : await aim(page, t.name);
          if (pt && pt.dp !== "ready") await waitReady(page, t.name);
          const pt2 = pt ? await aim(page, t.name) : null;
          if (steady) info(`${tag}: --steady: no press`);
          else if (!pt2) fail(`${tag} (b): the button is not where a tap can reach it`);
          else {
            // the request is held 1.5 s before it is aborted: the button is busy meanwhile, and a second press does nothing
            holdWrites = 1500;
            // the pressed element, followed by identity (a busy label can be shorter: the button may shrink)
            await page.evaluate(([x, y]) => {
              const b = document.elementFromPoint(x, y)?.closest("button");
              if (b) b.__lookPressed = true;
            }, [pt2.x, pt2.y]);
            await page.mouse.click(pt2.x, pt2.y);
            await page.waitForTimeout(300);
            const now = await page.evaluate(() => {
              const b = Array.from(document.querySelectorAll("button")).find((x) => x.__lookPressed);
              if (!b) return null;
              const r = b.getBoundingClientRect();
              return { busy: b.getAttribute("aria-busy") === "true", x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
            });
            const busy = !!now?.busy;
            await page.mouse.click(now?.x ?? pt2.x, now?.y ?? pt2.y);
            await page.waitForTimeout(2200);
            holdWrites = 0;
            const tried = triedSince(from);
            const okB = tried.length === 1 && isTo(tried[0], t.path);
            if (tried.length === 1) expected.push(tried[0]);
            check(okB, `${tag} (b): one real press while ready sends exactly one request, to ${t.path} (aborted): ${tried.join(" | ") || "none"}`);
            check(busy, `${tag} (b): while its request is out the button is busy (aria-busy), and a second real press then sends nothing more (attempts ${tried.length})`);
          }
          check(g.errors.length === 0, `${tag} (a, b): no console errors${errorBlock(g.errors)}`);
        }
        await g.ctx.close();
      }
      if (steady) continue;

      // (c) a real press within 100 ms of the button's first appearance: refused, the line; 450 ms later: taken
      {
        const needsClick = (beatsOn && /^Draw page/.test(nm)) || choose;
        const g = await openGuarded(theme, w, h, `${tag} (c)`, { press: true, hold: !needsClick });
        if (g.okLoad) {
          const { page } = g;
          const from = attempts.length;
          if (beatsOn && /^Draw page/.test(nm)) {
            // its first appearance is when the beats switch goes on
            await page.getByRole("switch", { name: "Show page beats" }).or(page.getByLabel("Show page beats")).first().click();
          }
          // in the chooser it appears when the chooser opens, turned off until a section is chosen: open it and choose the
          // first section by script (free controls), as fast as the page allows, so the press comes right after it appeared
          if (choose) await page.evaluate(() => Array.from(document.querySelectorAll("main button")).find((b) => b.textContent.trim() === "Draw only part of the book")?.click());
          const atP = page
            .waitForFunction(
              ([src, picking]) => {
                if (picking) {
                  const cb = document.querySelector("main input[type=checkbox]");
                  if (cb && !cb.checked) cb.click();
                }
                const re = new RegExp(src);
                const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
                const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
                if (!b || b.getAttribute("aria-disabled") === "true") return null;
                const bar = document.querySelector("[data-bar]")?.parentElement ?? null;
                const tabbar = document.querySelector('nav[aria-label="Tabs"]');
                const tops = [bar, tabbar].filter((el) => el && el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
                const cover = b.closest("[data-bar]") ? innerHeight : Math.min(innerHeight, ...tops);
                let r = b.getBoundingClientRect();
                if (r.top < 0 || r.bottom > cover) {
                  window.scrollBy(0, r.top - (cover - r.height) / 2);
                  r = b.getBoundingClientRect();
                }
                const x = (r.left + r.right) / 2;
                const y = (r.top + r.bottom) / 2;
                const top = document.elementFromPoint(x, y);
                return top && (top === b || b.contains(top)) ? { x, y } : null;
              },
              [nameSrc(t.name), choose],
              { polling: "raf", timeout: 20000 },
            )
            .then((hnd) => hnd.jsonValue())
            .catch(() => null);
          // the page's held answer goes now, with the script already waiting (see openGuarded)
          if (g.release) g.release();
          const at = await atP;
          if (g.release) await hideDev(page).catch(() => {});
          if (!at) fail(`${tag} (c): the button never came where a tap can reach it`);
          else {
            await page.mouse.click(at.x, at.y);
            const down = await page.evaluate(() => window.__paid.state.downs.at(-1) ?? null);
            await page.waitForTimeout(450);
            const tried1 = triedSince(from);
            const L = await lines(page);
            const want = await page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
              let n = b?.nextElementSibling ?? null;
              while (n && n.getAttribute("role") !== "status") n = n.nextElementSibling;
              return n ? n.textContent : null;
            }, nameSrc(t.name));
            // `ms` runs from when the button first entered the page to the press. It includes this script's wait for the button
            // to be reachable and the browser's own scheduling, so it grows with machine load and is not the product's speed. The
            // proof that the press landed inside the guard is data-paid "wait" with nothing sent and the "Press again" line shown;
            // `ms` is only bounded by the guard itself (100 ms inside it), so that a press that came after the guard cannot pass.
            const ms = down?.born != null ? Math.round(down.t - down.born) : null;
            check(
              !!down && down.dp === "wait" && ms !== null && ms < GUARD_MS - 100 && tried1.length === 0 && !!want && L.lines.some((l) => l.text === want),
              `${tag} (c): a real press ${ms ?? "?"} ms after it appeared (data-paid ${down?.dp ?? "-"}) sends nothing (${tried1.length}) and shows "${want ?? "no line"}"`,
            );
            // 450 ms after the first press (the line's time): the next press is taken. If the button moved since (a layout
            // change after it appeared, such as an estimate arriving above it), the rule asks 400 ms after that move too:
            // the case waits for data-paid="ready" again and says so.
            const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
            const still = await paidButton(page, t.name);
            let waited = "";
            if (still && still.dp !== "ready") {
              const t0 = Date.now();
              await waitReady(page, t.name, 3000);
              waited = `; it had moved after it appeared, so the press waited ${Date.now() - t0} ms more for data-paid="ready"`;
            }
            const pt = await aim(page, t.name);
            if (!pt) fail(`${tag} (c): the button moved out of reach after the line showed`);
            else {
              await page.mouse.click(pt.x, pt.y);
              const down2 = await page.evaluate(() => window.__paid.state.downs.at(-1) ?? null);
              await page.waitForTimeout(1500);
              const tried = triedSince(from);
              if (tried.length === 1) expected.push(tried[0]);
              const flipsSince = await page.evaluate((k) => window.__paid.state.flips.slice(k).map((f) => `${f.dp}@${Math.round(f.t)}`), flips0);
              info(`${tag} (c) timeline (ms since the page opened): appeared ${Math.round(down?.born ?? -1)}, press 1 at ${Math.round(down?.t ?? -1)}, press 2 at ${Math.round(down2?.t ?? -1)}${waited}`);
              check(
                tried.length === 1 && isTo(tried[0], t.path),
                `${tag} (c): the second real press, ${down && down2 ? Math.round(down2.t - down.t) : "?"} ms after the first (data-paid ${down2?.dp ?? "-"}${waited}), sends exactly one request, to ${t.path} (aborted): ${tried.join(" | ") || "none"}${tried.length ? "" : `; data-paid changes before it: ${flipsSince.join(", ") || "none"}`}`,
              );
            }
          }
          check(g.errors.length === 0, `${tag} (c): no console errors${errorBlock(g.errors)}`);
        }
        await g.ctx.close();
      }

      // (d) ready: a bare element.click() from page script is refused, and the line shows (and keeps the layout)
      {
        const g = await openGuarded(theme, w, h, `${tag} (d)`);
        if (g.okLoad) {
          const { page } = g;
          await waitReady(page, t.name);
          await aim(page, t.name);
          await page.waitForTimeout(100);
          const from = attempts.length;
          const b0 = await paidButton(page, t.name);
          const bar0 = await barBoxOf(page);
          check(b0?.dp === "ready", `${tag} (d): ready before the bare click (${b0?.dp ?? "not there"})`);
          const bare = () =>
            page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)))?.click();
              return performance.now();
            }, nameSrc(t.name));
          const t1 = await bare();
          await page.waitForTimeout(600);
          const tried = triedSince(from);
          check(tried.length === 0, `${tag} (d): a bare click (no press began on it) sends nothing: ${tried.join(" | ") || "none"}`);
          await checkLineShown(page, `${tag} (d)`, null, { bar: bar0, buttons: b0 ? [b0] : [] });
          await page.screenshot({ path: `${OUT}${label}-line-${size}-${nm.replace(/[^A-Za-z0-9]+/g, "-")}.png` });
          // as a screen reader presses: a second bare click, with the line up and the button still, is taken
          await waitReady(page, t.name);
          const from2 = attempts.length;
          const t2 = await bare();
          await page.waitForTimeout(600);
          const tried2 = triedSince(from2);
          if (tried2.length === 1) expected.push(tried2[0]);
          check(
            tried2.length === 1 && isTo(tried2[0], t.path),
            `${tag} (d): the second bare click, ${Math.round(t2 - t1)} ms after the first, sends exactly one request, to ${t.path} (aborted): ${tried2.join(" | ") || "none"}`,
          );
          check(g.errors.length === 0, `${tag} (d): no console errors${errorBlock(g.errors)}`);
        }
        await g.ctx.close();
      }

      // (e) the keyboard, on the focused and ready button: a fresh Enter presses once and its repeats while held press
      // nothing; Space presses once, on release. Then: focus that arrives by Tab is not a press (a bare click after it is
      // refused, with the line).
      const focusIt = (page) =>
        page.evaluate((src) => {
          const re = new RegExp(src);
          const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
          const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
          b?.focus();
          return document.activeElement === b;
        }, nameSrc(t.name));
      for (const key of ["Enter", " ", "Tab"]) {
        const kn = key === " " ? "Space" : key;
        const g = await openGuarded(theme, w, h, `${tag} (e ${kn})`);
        if (g.okLoad) {
          const { page } = g;
          await waitReady(page, t.name);
          await aim(page, t.name);
          await waitReady(page, t.name);
          const from = attempts.length;
          if (key === "Tab") {
            // focus the button, step back with Shift+Tab, then Tab onto it again (its keyup lands on the button)
            await focusIt(page);
            await page.keyboard.press("Shift+Tab");
            await page.keyboard.press("Tab");
            const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-paid") ?? null);
            const t1 = await page.evaluate(() => {
              document.activeElement?.click();
              return performance.now();
            });
            await page.waitForTimeout(600);
            const tried = triedSince(from);
            const L = await lines(page);
            check(!!focused && tried.length === 0 && L.lines.length > 0, `${tag} (e Tab): focus by Tab (data-paid ${focused ?? "not focused"}) is no press: the bare click after it sends nothing (${tried.length}) and shows the line (${L.lines.map((l) => `"${l.text}"`).join(", ") || "none"})`);
            // a slow screen reader user: the line goes after 6 s, the refusal is remembered, and the next bare click is taken
            await page.waitForFunction((t) => performance.now() > t + 6300, t1, { timeout: 10000, polling: 100 });
            const gone = await lines(page);
            const saying = await page.evaluate(() => Array.from(document.querySelectorAll('[role="status"]')).filter((el) => /^Press again to /.test((el.textContent ?? "").trim())).length);
            check(gone.lines.length === 0 && saying === 0, `${tag} (e later): 6 s after the refusal the line has gone (shown ${gone.lines.length}, status regions saying it ${saying})`);
            const from2 = attempts.length;
            const t2 = await page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)))?.click();
              return performance.now();
            }, nameSrc(t.name));
            await page.waitForTimeout(600);
            const tried2 = triedSince(from2);
            if (tried2.length === 1) expected.push(tried2[0]);
            check(tried2.length === 1 && isTo(tried2[0], t.path), `${tag} (e later): the next bare click, ${Math.round(t2 - t1)} ms after the refusal (the line gone), is taken: exactly one request, to ${t.path} (aborted): ${tried2.join(" | ") || "none"}`);
          } else {
            const focused = await focusIt(page);
            await page.keyboard.down(key);
            for (let i = 0; i < 6; i++) {
              await page.waitForTimeout(40);
              // a key already down is sent again with repeat set: a held key
              await page.keyboard.down(key);
            }
            await page.keyboard.up(key);
            await page.waitForTimeout(1500);
            const tried = triedSince(from);
            if (tried.length === 1) expected.push(tried[0]);
            check(focused && tried.length === 1 && isTo(tried[0], t.path), `${tag} (e ${kn}): ${kn} on the focused, ready button, held for 6 repeats, sends exactly one request, to ${t.path} (aborted): ${tried.join(" | ") || "none"}`);
          }
          check(g.errors.length === 0, `${tag} (e ${kn}): no console errors${errorBlock(g.errors)}`);
        }
        await g.ctx.close();
      }

      // (f) a remembered refusal vouches for a bare click only while the button has not moved since: a bare click is
      // refused; the button moves (in the page: a layout shift, the top of <main> grows 48 px; in the phone bar: the screen
      // grows 56 px, as when a phone's address bar goes away); 1 s after the move a bare click sends NOTHING and the line
      // shows (round 1 took it); the next bare click, 450 ms later, sends exactly ONE request
      {
        const g = await openGuarded(theme, w, h, `${tag} (f)`);
        if (g.okLoad) {
          const { page } = g;
          await waitReady(page, t.name);
          await aim(page, t.name);
          await waitReady(page, t.name);
          const bare = () =>
            page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)))?.click();
              return performance.now();
            }, nameSrc(t.name));
          const from1 = attempts.length;
          const t1 = await bare();
          await page.waitForTimeout(300);
          const tried1 = triedSince(from1);
          const b0 = await paidButton(page, t.name);
          const flips0 = await page.evaluate(() => window.__paid.state.flips.length);
          if (b0?.fixed) await page.setViewportSize({ width: w, height: h + 56 });
          else
            await page.evaluate(() => {
              const m = document.querySelector("main");
              m.style.paddingTop = `${parseFloat(getComputedStyle(m).paddingTop) + 48}px`;
            });
          const moved = await page
            .waitForFunction(
              ([k, src]) => window.__paid.state.flips.slice(k).find((f) => new RegExp(src).test(f.label) && f.dp === "wait") ?? null,
              [flips0, nameSrc(t.name)],
              { timeout: 3000, polling: "raf" },
            )
            .then((hd) => hd.jsonValue())
            .catch(() => null);
          const b1 = await paidButton(page, t.name);
          const how = b0?.fixed ? "the screen grew 56 px" : "a layout shift (the top of the page grew 48 px)";
          check(
            tried1.length === 0 && !!moved && !!b0 && !!b1 && Math.abs(b1.y - b0.y) > 0.5 && Math.abs(b1.docY - b0.docY) > 0.5,
            `${tag} (f): a bare click is refused (${tried1.length} sent); then ${how}: the button moved ${b0 && b1 ? `${Math.round(b1.y - b0.y)} px on the screen, ${Math.round(b1.docY - b0.docY)} px on the page` : "?"}, data-paid "wait" ${moved ? `${Math.round(moved.t - t1)} ms after the refusal` : "never"}`,
          );
          if (moved) {
            await page.waitForFunction((t) => performance.now() > t + 1000, moved.t, { timeout: 5000, polling: 50 });
            const dp2 = (await paidButton(page, t.name))?.dp ?? "not there";
            // the line from the first refusal still shows: the button's own status region must say it again (new text in it,
            // as a polite live region speaks), not stay as it was
            const watching = await page.evaluate((src) => {
              const re = new RegExp(src);
              const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
              const b = Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)));
              const status = (el) => (el?.nextElementSibling?.getAttribute("role") === "status" ? el.nextElementSibling : null);
              const region = status(b) ?? status(b?.parentElement);
              window.__paidSaid = { before: (region?.textContent ?? "").trim(), added: [] };
              if (!region) return false;
              new MutationObserver((ms) => {
                for (const m of ms) for (const n of m.addedNodes) window.__paidSaid.added.push((n.textContent ?? "").trim());
              }).observe(region, { childList: true, subtree: true });
              return true;
            }, nameSrc(t.name));
            const from2 = attempts.length;
            const t2 = await bare();
            await page.waitForTimeout(450);
            const tried2 = triedSince(from2);
            const L = await lines(page);
            check(
              tried2.length === 0 && L.lines.length > 0,
              `${tag} (f): a bare click ${Math.round(t2 - moved.t)} ms after the move (data-paid ${dp2}), the button having moved since the refusal: sends nothing (${tried2.join(" | ") || "none"}), and the line shows (${L.lines.map((l) => `"${l.text}"`).join(", ") || "none"})`,
            );
            const said = await page.evaluate(() => window.__paidSaid);
            check(
              watching && /^Press again to /.test(said.before) && said.added.some((x) => /^Press again to /.test(x)),
              `${tag} (f): that refusal is said again: the button's status region, which said "${said.before}" before it, got the line again as new text (${said.added.map((x) => `"${x}"`).join(", ") || "nothing new"})`,
            );
            const from3 = attempts.length;
            const t3 = await bare();
            await page.waitForTimeout(600);
            const tried3 = triedSince(from3);
            if (tried3.length === 1) expected.push(tried3[0]);
            check(
              tried3.length === 1 && isTo(tried3[0], t.path),
              `${tag} (f): the next bare click, ${Math.round(t3 - t2)} ms later (the button still), is taken: exactly one request, to ${t.path} (aborted): ${tried3.join(" | ") || "none"}`,
            );
          }
          check(g.errors.length === 0, `${tag} (f): no console errors${errorBlock(g.errors)}`);
        }
        await g.ctx.close();
      }
    }
  }
}

/**
 * The estimate panel's words stay inside its frame: every line of text of each visible estimate (a <dl> in a framed box
 * whose words say "estimate") lies within the box's inner edges. A narrow column (the desktop chooser) once pushed the
 * values past the frame. A panel inside [data-reserve] (the chooser's invisible copy that holds the box's height) is not counted.
 */
async function estimateInBox(page, tag) {
  const r = await page.evaluate(() => {
    const past = [];
    let panels = 0;
    for (const dl of document.querySelectorAll("main dl")) {
      // an invisible copy that only holds the box's height ([data-reserve]) is not an estimate (as shift-check.mjs)
      if (dl.closest("[data-reserve]")) continue;
      const panel = dl.closest("section") ?? dl.parentElement;
      if (!panel || !panel.getClientRects().length || !/estimate/i.test(`${panel.getAttribute("aria-label") ?? ""} ${panel.textContent ?? ""}`)) continue;
      panels++;
      const pr = panel.getBoundingClientRect();
      const cs = getComputedStyle(panel);
      const left = pr.left + parseFloat(cs.borderLeftWidth);
      const right = pr.right - parseFloat(cs.borderRightWidth);
      const walker = document.createTreeWalker(dl, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const b of range.getClientRects()) {
          if (b.width && (b.right > right + 0.5 || b.left < left - 0.5)) past.push(`"${n.textContent.trim().slice(0, 24)}" x${Math.round(b.left)}-${Math.round(b.right)} (frame x${Math.round(left)}-${Math.round(right)})`);
        }
      }
    }
    return { panels, past };
  });
  if (r.panels) check(r.past.length === 0, `${tag}: the estimate's words stay inside its frame (${r.panels} estimate${r.past.length ? `; past it: ${r.past.join("; ")}` : ""})`);
  return r.panels;
}

/**
 * --slide: tick a section, open "How the estimate is made" (it moves what is under it with no render of the page), tick a
 * second section, and follow the block under the estimate box and the page under the hero frame by frame (see the head).
 */
async function slideCheck(page, tag) {
  const boxes = page.locator("main input[type=checkbox]");
  if ((await boxes.count()) < 2) return fail(`${tag} slide: the chooser has fewer than two sections to tick`);
  await boxes.nth(0).evaluate((el) => el.click());
  await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-slot="estimate"] section')).some((x) => !x.closest("[data-reserve]")), null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(900);
  const opened = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[data-slot="estimate"] button')).find((x) => /How the estimate is made/.test(x.textContent ?? "") && !x.closest("[data-reserve]"));
    if (!b) return false;
    b.click();
    return true;
  });
  if (!opened) return fail(`${tag} slide: no "How the estimate is made" to open`);
  await page.waitForTimeout(500);
  const run = await page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const place = () => {
          const slide = document.querySelector('[data-slide="below"]');
          const lower = document.querySelector('main [class*="lower"]');
          const top = (el) => (el ? el.getBoundingClientRect().top + window.scrollY : null);
          return { slide: top(slide), lower: top(lower) };
        };
        const before = place();
        const frames = [];
        const t0 = performance.now();
        let stop = false;
        const tick = () => {
          frames.push({ t: Math.round(performance.now() - t0), ...place() });
          if (!stop) requestAnimationFrame(tick);
        };
        document.querySelectorAll("main input[type=checkbox]")[1].click();
        tick();
        setTimeout(() => {
          stop = true;
          resolve({ before, frames, screen: window.innerHeight });
        }, ms);
      }),
    900,
  );
  const end = run.frames[run.frames.length - 1];
  for (const what of ["slide", "lower"]) {
    const name = what === "slide" ? "the block under the estimate box" : "the page under the hero";
    const p0 = run.before[what];
    const E = end[what];
    if (p0 === null || E === null) {
      fail(`${tag} slide: ${name} was not found`);
      continue;
    }
    const series = [p0, ...run.frames.map((f) => f[what])];
    const way = E - p0;
    const dist = Math.abs(way);
    if (dist < 1) {
      // the second tick moves both (it grows the estimate above them): a run where one stayed put tested no slide at all
      fail(`${tag} slide: ${name} did not move (${p0.toFixed(1)} to ${E.toFixed(1)}), so there was no slide to check`);
      continue;
    }
    const dir = Math.sign(way);
    const lo = Math.min(p0, E) - 0.5;
    const hi = Math.max(p0, E) + 0.5;
    const outside = series.filter((v) => v < lo || v > hi);
    const back = series.some((v, i) => i > 0 && (v - series[i - 1]) * dir < -0.5);
    const steps = series.slice(1).map((v, i) => Math.abs(v - series[i]));
    const biggest = Math.max(...steps);
    const long = dist > run.screen;
    const trace = series.filter((v, i) => i === 0 || Math.abs(v - series[i - 1]) > 0.5).map((v) => v.toFixed(1)).join(" > ");
    check(outside.length === 0, `${tag} slide: ${name} never goes past its end place (from ${p0.toFixed(1)} to ${E.toFixed(1)}; ${outside.length} frame(s) outside; ${trace})`);
    check(!back, `${tag} slide: ${name} goes one way (${trace})`);
    if (long) check(Math.abs(series[1] - E) < 1, `${tag} slide: ${name} moves ${Math.round(dist)} px, more than a screen (${run.screen} px): it is at its end place in the first frame (${series[1].toFixed(1)})`);
    else check(biggest <= 0.7 * dist + 2, `${tag} slide: ${name} never jumps by more than the slide explains (largest frame step ${biggest.toFixed(1)} px of ${Math.round(dist)} px; limit ${(0.7 * dist + 2).toFixed(1)})`);
  }
}

if (lineMode) await assertFixture();

/** The end of the day of the free pages: the next 00:00 UTC. */
const DAY_ENDS = new Date((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000).toISOString();
const cannot = (code, message, resets_at = null) => ({ can_start: false, code, message, resets_at });
/** What a member's answers are in each --member state: `left` pages, `start` (a new manga), `run` (laid over the newest edition), and the words. */
const MEMBER = {
  before: { expect: ["before", "choose"], left: 6, says: [/Draw with\s+Free pages, 6 of 10 left/i, /go to MiniMax, an AI service/] },
  "one-a-day": { expect: ["before"], left: 6, start: cannot("FREE_RUN_TODAY", "You can start one free manga a day, and you started one today.", DAY_ENDS), says: [/You started a free manga today\./] },
  "ink-pages": { expect: ["ink"], left: 0, start: cannot("FREE_PAGES_OUT", "You used your 10 free pages."), says: [/You used your 10 free pages\./], ink: true },
  "ink-day": { expect: ["ink"], left: 6, start: cannot("FREE_DAY_BUDGET", "Free pages are used up for today.", DAY_ENDS), says: [/Free pages are used up for (today|now)\. They come back/], ink: true },
  line: { expect: ["queued"], left: 6, run: { status: "drawing", queue: { ahead: 2, closed: false } }, says: [/In line: 2 books ahead of yours\./] },
  "line-closed": { expect: ["queued"], left: 6, run: { status: "drawing", queue: { ahead: 0, closed: true } }, says: [/Making new manga is closed right now\./] },
  "ran-out": { expect: ["stopped"], left: 0, run: { status: "failed", stop: "FREE_PAGES_OUT", go_on: cannot("FREE_PAGES_OUT", "You used your 10 free pages.") }, says: [/Your free pages ran out after page \d+\./] },
  "day-cap": { expect: ["stopped"], left: 6, run: { status: "failed", stop: "FREE_DAY_CAP", go_on: cannot("FREE_DAY_BUDGET", "Free pages are used up for today.", DAY_ENDS) }, says: [/Free pages are used up for (today|now)\. They come back/], ink: true },
};
const memberIs = memberState === undefined ? null : MEMBER[memberState];
if (memberState !== undefined && (!memberIs || !memberIs.expect.includes(expect) || transition || guard || arrive)) {
  console.error(`book-check: --member knows ${Object.keys(MEMBER).join(", ")}, each with its own --expect${memberIs ? ` (${memberState}: ${memberIs.expect.join(" or ")})` : ""}, and runs with the plain checks only.`);
  process.exit(2);
}
if (memberIs) {
  const api = API.replace(/[.]/g, "\\.");
  /** Rewrites the JSON of one GET, and nothing else. */
  const over = (ctx, path, change) =>
    ctx.route(new RegExp(`^${api}${path}(\\?.*)?$`), untilClosed(async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const resp = await route.fetch();
      return route.fulfill({ response: resp, json: change(await resp.json()) });
    }));
  const { left, start, run } = memberIs;
  const asRun = (e) => {
    if (!run) return e;
    // the last two pages of the fixture's drawn book were not drawn yet when this run stopped, or waits
    const pages = e.pages?.map((p, i, all) => ({ ...p, status: i < all.length - 2 ? "accepted" : "pending", error: null }));
    const accepted = (pages?.length ?? e.page_total) - 2;
    const stop = run.stop ? { code: run.stop, at: e.created_at, stage: "drawing", page: accepted + 1, resets_at: run.go_on.resets_at } : null;
    return { ...e, status: run.status, lane: "free", queue: run.queue ?? null, go_on: run.go_on ?? null, provider_stop: stop, failed_stage: stop ? "drawing" : null, error: null, finished_at: null, pages_accepted: accepted, pages_failed: 0, ...(pages ? { pages } : {}) };
  };
  rewrites = async (ctx) => {
    await over(ctx, "/auth/me", (me) => ({
      ...me, can_make: true, making: "open", signup: "open", can_delete: true, user: { ...me.user, name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" },
      free: { limit: 10, used: 10 - left, left, goes_on_left: 5, resets_at: DAY_ENDS },
    }));
    await over(ctx, `/books/${bookId}`, (b) => ({ ...b, owner_handle: "sample", mine: true, can_edit: true, can_make: true, visibility: "public" }));
    await over(ctx, `/books/${bookId}/preflight`, (p) => ({ ...p, free: { pages: Math.min(left, Math.round(p.estimated_manga_pages.high)), ...(start ?? { can_start: true, code: null, message: null, resets_at: null }) } }));
    await over(ctx, `/books/${bookId}/editions`, (list) => list.map((e, i) => (i === 0 ? asRun(e) : e)));
    await over(ctx, "/editions/[0-9a-f]{24}", asRun);
  };
}
/** The Generate manga of this run: a member who cannot start has none. */
const wantsGenerate = HAS_GENERATE.has(expect) && !memberIs?.start;

if (noLimits) {
  // the GETs that give the page its limits answer 503 (getPreflight and getStatus give null): no live total, no estimate
  const api = API.replace(/[.]/g, "\\.");
  rewrites = async (ctx) => {
    await ctx.route(new RegExp(`^${api}/(books/${bookId}/preflight|status)(\\?.*)?$`), (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "look: no limits" }) })
        : route.fallback(),
    );
  };
}

for (const theme of transition || guard ? [] : ["light", "dark"]) {
  for (const [w, h] of sizes) {
    const tag = `${w}x${h}-${theme}${reduced ? "-reduced" : ""}`;
    if (arrive) seed("drawing-start");
    const { ctx, page, errors } = await openPage(theme, w, h);
    if (!(await load(page, tag))) {
      await ctx.close();
      continue;
    }
    await hideDev(page);
    await page.waitForFunction(() => !["loading"].includes(document.querySelector("main")?.getAttribute("data-state")), null, { timeout: 15000 }).catch(() => {});
    if (arrive) {
      const before = await page.evaluate(() => document.querySelector("main")?.getAttribute("data-state"));
      check(before === "drawing", `${tag}: before page 1 arrives the page shows drawing (${before})`);
      await page.screenshot({ path: `${OUT}${label}-before-arrival-${tag}.png` });
      seed("drawing");
      await ownerStill(page, tag);
      await page.waitForFunction(() => document.querySelector("main")?.getAttribute("data-state") === "ready1", null, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(reduced ? 200 : 600);
    }
    if (choose) {
      const toggle = page.getByRole("button", { name: "Draw only part of the book" });
      if (await toggle.count()) await toggle.click();
      await page.waitForTimeout(900);
    }
    if (beatsOn) {
      // "Show page beats" (free): the "Draw this page again" rows
      await page.getByRole("switch", { name: "Show page beats" }).or(page.getByLabel("Show page beats")).first().click();
      await page.waitForTimeout(400);
    }
    await page.waitForTimeout(800);
    const m = await measure(page);
    check(m.state === expect, `${tag}: the page shows "${expect}" (main[data-state]="${m.state}")`);
    check(m.scrollW <= m.vw, `${tag}: no sideways scroll (scrollWidth ${m.scrollW}, viewport ${m.vw})`);
    if (wantsGenerate) {
      check(m.genDom === 1 && m.genVisible === 1, `${tag}: exactly one Generate manga button (in the DOM ${m.genDom}, visible ${m.genVisible})`);
    } else {
      check(m.genDom === 0, `${tag}: no Generate manga button (${m.genDom})`);
    }
    check(m.orange.length <= 1, `${tag}: at most one orange control (${m.orange.join(" | ") || "none"})`);
    if (memberIs) {
      for (const words of memberIs.says) check(words.test(m.text), `${tag}: a member reads ${words}`);
      check(!/\$\s?\d|not a bill/.test(m.text), `${tag}: no price on a member's page`);
      if (memberIs.ink) {
        check(m.orange.length === 0, `${tag}: OUT OF INK! has nothing to press, so nothing is orange (${m.orange.join(" | ") || "none"})`);
        const burst = await page.evaluate(() => {
          const el = Array.from(document.querySelectorAll('main [aria-hidden="true"]')).find((x) => /OUT OF\s*INK!/.test(x.textContent ?? "") && x.getClientRects().length);
          const r = el?.getBoundingClientRect();
          return r ? { x: r.left, r: r.right } : null;
        });
        check(!!burst && burst.x >= 0 && burst.r <= m.vw, `${tag}: the OUT OF INK! burst is whole on the screen (${burst ? `x${Math.round(burst.x)}-${Math.round(burst.r)} of ${m.vw}` : "not there"})`);
      }
      // the estimate's own words stay in its frame (it has no list of labels and values)
      const past = await page.evaluate(() => Array.from(document.querySelectorAll("[data-free-estimate]")).filter((x) => !x.closest("[data-reserve]") && (x.scrollWidth > x.clientWidth || x.scrollHeight > x.clientHeight)).length);
      check(past === 0, `${tag}: nothing of the estimate is outside its frame`);
    }
    // the Pages section is for drawn pages: drawing, ready1, stopped, partial, finished; not the plan review or a run that
    // failed before any page (the fixture's failed run has no pages)
    if (["review", "run-failed"].includes(expect)) check(!m.pagesSection, `${tag}: no Pages section in ${expect}`);
    if (["queued", "drawing", "ready1", "stopped", "partial", "finished"].includes(expect)) check(m.pagesSection, `${tag}: the Pages section is shown in ${expect}`);
    // one polite live region speaks at a time (the page's own; in choose, the live total of the choice)
    const saying = m.live.filter((t) => t !== "");
    check(saying.length <= 1, `${tag}: at most one polite live region says something (${m.live.length} regions; saying: ${saying.map((t) => `"${t}"`).join(", ") || "none"})`);
    if (expect === "partial") {
      check(m.retry >= 1, `${tag}: a Retry failed pages button (${m.retry})`);
      check(m.text.includes("could not be drawn"), `${tag}: the words "could not be drawn" are on the page`);
    }
    const bad = m.readerLinks.filter((href) => !READER.test(href));
    check(bad.length === 0, `${tag}: every reader link has the shape /books/{id}/read?edition=&page= (${m.readerLinks.length} links${bad.length ? `, bad: ${bad.join(" ")}` : ""})`);
    if (w <= 820 && m.bar) {
      check(!!m.tabbar && m.bar.b <= m.tabbar.y + 0.5, `${tag}: the bottom bar sits above the tab bar (bar bottom ${Math.round(m.bar.b)}, tab bar top ${m.tabbar && Math.round(m.tabbar.y)})`);
      const covered = m.circle ? m.barItems.filter((it) => overlaps(it, m.circle)) : [];
      check(covered.length === 0, `${tag}: the Make circle covers nothing in the bar (circle top ${m.circle && Math.round(m.circle.y)}; lowest item bottom ${Math.round(Math.max(0, ...m.barItems.map((i) => i.b)))})`);
      check(m.barItems.length > 0, `${tag}: the bar holds ${m.barItems.map((i) => `"${i.text}"`).join(", ")}`);
      // before page 1 Stop stays in the page body: the bar's place is where "Draw the pages" appears when a plan is ready
      const texts = m.barItems.map((i) => i.text);
      if (texts.some((t) => t.startsWith("Page 1 not drawn yet"))) {
        check(!texts.some((t) => t.startsWith("Stop")), `${tag}: before page 1 the bar holds no Stop (${texts.join(" | ")})`);
        // ... and Stop drawing is in the page body, in the first screen (above the bar, at the top of the page)
        check(!!m.stopBody && m.stopBody.b <= Math.min(m.bar.y, m.tabbar ? m.tabbar.y : h) + 0.5, `${tag}: before page 1 Stop drawing is in the first screen (${m.stopBody ? `y${Math.round(m.stopBody.y)}-${Math.round(m.stopBody.b)}` : "not shown"}; bar top ${Math.round(m.bar.y)})`);
      }
    }
    if (w <= 820) {
      // the run states: the bar is there (the fixture's runs all have pages to read) and never holds a paid button
      if (["queued", "drawing", "ready1", "stopped", "partial", "finished"].includes(expect)) {
        check(!!m.bar, `${tag}: the bottom bar is there in ${expect}`);
        const paidInBar = m.barCtl.filter((t) => PAID.test(t));
        check(paidInBar.length === 0, `${tag}: the bar holds no paid button (${m.barCtl.join(" | ") || "nothing"})`);
      }
      // after the run: ONE free button in the bar (the read button), and no second read button in the body
      if (["stopped", "partial", "finished"].includes(expect)) {
        check(m.barCtl.length === 1 && /^(Read the|Start reading|Continue from page)/.test(m.barCtl[0] ?? ""), `${tag}: after the run the bar holds one button, the read button (${m.barCtl.join(" | ") || "nothing"})`);
        check(m.bodyRead === 0, `${tag}: no second read button in the body (${m.bodyRead})`);
      }
      if (expect === "stopped") {
        // the bar's line is whole (one line, not cut with "...")
        check(!!m.barLine && m.barLine.sw <= m.barLine.cw, `${tag}: the bar's line is not cut ("${m.barLine?.text}": scrollWidth ${m.barLine?.sw} <= clientWidth ${m.barLine?.cw})`);
        // at 390 by 844 the main Resume drawing button is fully above the phone bar on first view (the page at scroll 0)
        // (a free manga that cannot go on has no Resume drawing: the reason is in its place)
        if (memberIs) check(m.resume === null, `${tag}: no Resume drawing while it would be refused`);
        else if (w === 390 && h === 844) check(!!m.resume && !!m.bar && m.resume.b <= m.bar.y + 0.5, `${tag}: Resume drawing is fully above the phone bar (button bottom ${m.resume && Math.round(m.resume.b)}, bar top ${m.bar && Math.round(m.bar.y)})`);
      }
      if (expect === "run-failed") check(!m.bar, `${tag}: no bar when there is nothing to read (run failed before any page)`);
    }
    if (expect === "ready1") check(m.stars >= 1, `${tag}: the PAGE 1 IS READY! burst is in the page body (${m.stars})`);
    if (reduced && expect === "ready1") check(m.starAnims.length === 0, `${tag}: the PAGE 1 IS READY! burst does not move with reduced motion (${m.starAnims.join(",") || "no animation"})`);
    await page.screenshot({ path: `${OUT}${label}-${tag}.png` });
    await page.screenshot({ path: `${OUT}${label}-${tag}-full.png`, fullPage: true });
    await estimateInBox(page, tag);
    if (slideMode && choose && !reduced) await slideCheck(page, tag);
    if (lineMode) {
      // the line-shown variant: one bare click on every enabled paid button (refused: no press began on it, and no line
      // showed before, so the guard cannot take it), then the line checks
      await assertRoute(page, tag);
      // in the chooser Generate manga is off until a section is chosen: choose the first one (a free control)
      if (choose) {
        await page.locator("main input[type=checkbox]").first().check();
        await page.waitForTimeout(600);
        // with a section chosen the chooser shows its estimate, in the narrow right column on a desktop (with no limits
        // there is none, and on a phone the bar holds Generate manga alone: no live total)
        const panels = await estimateInBox(page, `${tag} chosen`);
        if (noLimits) {
          const total = await page.locator("#choice-total").count();
          check(panels === 0 && total === 0, `${tag} chosen, no limits: no estimate (${panels}) and no live total (${total})`);
        } else if (!panels) fail(`${tag} chosen: no estimate after choosing a section`);
        await page.screenshot({ path: `${OUT}${label}-${tag}-chosen.png` });
      }
      const names = await page.evaluate(() =>
        Array.from(document.querySelectorAll("button[data-paid]"))
          .filter((b) => b.getClientRects().length && b.getAttribute("aria-disabled") !== "true")
          .map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim()),
      );
      if (!names.length) info(`${tag}: no enabled paid button: no line to show`);
      else {
        const bar0 = await barBoxOf(page);
        const buttons = [];
        for (const n of names) buttons.push(await paidButton(page, n));
        const from = attempts.length;
        for (const n of names) {
          await page.evaluate((src) => {
            const re = new RegExp(src);
            const label = (b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").replace(/\s+/g, " ").trim();
            Array.from(document.querySelectorAll("button[data-paid]")).find((x) => x.getClientRects().length && re.test(label(x)))?.click();
          }, nameSrc(n));
        }
        await page.waitForTimeout(400);
        const tried = triedSince(from);
        check(tried.length === 0, `${tag} line: bare clicks on ${names.length} paid button(s) send nothing: ${tried.join(" | ") || "none"}`);
        await checkLineShown(page, `${tag} line`, null, { bar: bar0, buttons: buttons.filter(Boolean) });
        // a screenshot with the first line in view (the bar's is always in view)
        await page.evaluate(() => {
          const el = Array.from(document.querySelectorAll("span, p")).find((x) => !x.children.length && /^Press again to /.test((x.textContent ?? "").trim()) && x.getBoundingClientRect().height > 2);
          if (el && !el.closest("[data-bar]")) el.scrollIntoView({ block: "center" });
        });
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${OUT}${label}-${tag}-line.png` });
      }
    }
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
}
await browser.close();
// every attempt was one a case expected (a taken press of the guard proof), in order, and none reached the network
check(
  attempts.length === expected.length && attempts.every((a, i) => a === expected[i]),
  `requests other than GET / HEAD attempted: ${attempts.length}, exactly the ${expected.length} the cases expect, all aborted${attempts.length ? ` (${attempts.join(" | ")})` : ""}`,
);
check(reached.length === 0, `requests other than GET / HEAD that reached the network: ${reached.length}${reached.length ? ` ${reached.join(" | ")}` : ""}`);
if (pressing) info(`route probes aborted before the first press of each page: ${probes.length}`);
console.log(results.join("\n"));
const failed = results.some((r) => r.startsWith("FAIL"));
console.log(failed ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED");
console.log(`screenshots: ${OUT}`);
process.exitCode = failed ? 1 : 0;
