// Layout shift while a page loads, per page, person and width, with the API fast and slow. Run against the fixture stack, started as
// README.md in this folder says (sign-up open, test Google values). From the repo root:
//   SEED_BOOKS_DIR=<the folder with the three PDFs> node scripts/look/shift-check.mjs [options]
//
// Options (every value listed is the default):
//   --who guest,member,owner      who looks (the owner is Sample Owner, the member Sample Reader, the guest is signed out)
//   --w 390,1440                  widths, any whole number from 320 to 2000; the height is 844 below 1000 and 900 from 1000 up
//   --delay 0,800                 ms every API GET is held (0 = fast, 800 = a slow API)
//   --pages shelf,welcome,book,reader,upload,settings,404
//   --states finished,partial,stopped,private,not-drawn,drawing,free-ready,free-queued,free-out,free-out-mid,free-day     (the book page's
//                                 states; the free- ones are looked at by one person only, whatever --who says: Sample Writer, a member, on a
//                                 book of their own. They need a stack with MAKING=open: on a closed one each prints a `skipped ...` line)
//   --max 0.1                     a row fails above this score
//   --json <file>                 every row with its value, its three largest moving parts and, on a book row, the height of the hero's .top
//   --jobs 4                      how many rows are measured at once (1 to 8; each in its own browser contexts); the rows print in the order
//                                 below whatever finishes first, and each is measured exactly as with --jobs 1
//   --no-reseed                   do not touch the database: measure what is seeded (a `done --with-visitor-books` seed; only the rows that
//                                 seed holds are measured: partial, not-drawn, private and stopped, and the pages that need no state). Every
//                                 row it does not measure is printed as one `skipped ...` line.
//
// On a book row it also checks the page's own height (nothing is padded to a floor): once settled, the empty space between the bottom of
// the lowest thing the hero's .top holds (text, a control, a drawing, a block, or a painted box such as a panel; the speed lines are decoration) and the bottom of .top is
// at most 24 px, and "Generate manga" moves at most 8 px after it is first drawn (the target is 0; the line prints the number). A row
// fails above either, and its FAIL line names the state, the person, the width and the px. A row where EITHER of its two loads finds no
// .top (or, for the owner's not-drawn book, no "Generate manga") FAILS: only the private book's rows for a guest and a member may have
// neither (they are the not-found screen), and those of the book that has no page drawn, which is not there for others either. An empty box (no text, no control, no drawing, nothing painted) does not count as something the top holds.
//
// The skeletons are checked too (SKELETONS below): each one is held on screen by holding the request that ends it, read, then the request
// is let go and the settled page is read in the same load. A row fails when the two differ by more than 24 px (SK_MAX), or when either was
// not found. `book:skeleton <who> <w>` (the hero's .top against the finished book's, at the widths asked for and always at 390, 1000 and
// 1440; it needs the `complete` seed), `book:skeleton-own writer <w>` (the same on a member's own finished book, with making open),
// `shelf:skeleton` (where the first plank is, under the top of <main>) and `upload:skeleton` (the height of <main>), both at the widths
// asked for and always at 390 and 1440. The not-drawn book's skeleton is printed as info only, and so are Sample Reader's while making is
// open (MEMBER_MAKER says why). The shelf is looked at with its second row, "Saved from the feed": the member's is their only one while making is
// closed, and stands under the first run while it is open; `shelf:both` (with making open) is the owner's with volumes on both.
//
// What a row is: (page, state, who, width, delay). At the start of each seed group, one warm-up load for each page path and person (not
// measured: it keeps the dev server's compile time out of the number; the warm-ups run side by side too). Then, for each row, two measured
// loads, each in a NEW context (nothing cached); up to --jobs rows are measured at the same time. The row's value is the
// worse of the two. A measured load: the person is signed in, localStorage["ps-view"] holds the person's own view (`maker` for the owner
// and, while making is open, for a member; else `member` or `guest`: what the app will remember from the last visit, with what the shelf and a book page were then, see lastSeen), the layout-shift
// observer is installed before the page starts (buffered; it sums the entries that no click or key caused, and keeps the three largest
// moving parts), and every API GET is held `delay`
// ms. The score is read 2500 + 2 x delay ms after the network went idle.
//
// The safety part comes first: as a guest with `ps-view` = `maker` stored and GET /auth/me held for 3 s, /welcome, /upload, /shelf, /feed,
// /settings and a book page show no file input, no visible link to /upload and none of the words "Make your own manga", "Generate manga" or
// "Keep private" until the answer comes. The remembered view only sizes empty space; it must never show a maker control by itself.
//
// Book states come from three seeds that the script runs itself (SEED_BOOKS_DIR must name the folder with the fixture PDFs, else it stops):
//   `done --with-visitor-books --with-saves`  partial (Happy Prince), not drawn (Civil Disobedience), private and stopped (the two visitor books), and
//                                the pages that need no state
//   `complete`                   finished (Happy Prince)
//   `drawing`                    drawing (Happy Prince)
//   `free-ready` and the other four   the writer's book in that state (see frontend/scripts/seed-fixture.ts)
// It ends by seeding plain `done` again. The seed runs with a clean environment: only the variables the seed reads (SEED_BOOKS_DIR, and
// SEED_MONGODB_URL when it is set, with PATH and HOME for the tools), never PANELSUMMARY_*, DB_NAME or MONGODB_URL, which belong to the stack.
// Each seed has a limit of 90 s and is tried once more (a printed line says so); a second failure fails the run with its reason. When
// LOOK_API is not http://localhost:8000 (the second stack) and SEED_MONGODB_URL is not set, the run stops before it seeds anything.
// Seeding never overlaps a measurement: the rows of a group run side by side, and the next seed starts when all of them are done.
//
// Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted. No row expects one.
// Exit 1 when a row fails.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { signInAs } from "./session.mjs";
import { HAPPY, hasSeenIntro, readStack, seedFixture, stackProblem, launchChrome } from "./kit.mjs";
import { SHIFT_PAGES, bookHeightVerdict, orderedPool, parseJobs, seedTargetProblem, skeletonVerdict } from "./lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const EDITION = "8bd807c518ebcbba9dc61bee";
const CIVIL = "fa51abc2f62e287bf07874c3";

// ---------------------------------------------------------------------------- arguments
const argv = process.argv.slice(2);
const stop = (line) => {
  console.error(line);
  process.exit(1);
};
const flag = (name) => argv.includes(`--${name}`);
function option(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  if (!argv[i + 1] || argv[i + 1].startsWith("--")) stop(`shift-check: --${name} needs a value.`);
  return argv[i + 1];
}
const list = (name, all, convert = (x) => x) => {
  const given = option(name, null);
  if (given === null) return all;
  const items = given.split(",").map((x) => x.trim()).filter(Boolean);
  if (!items.length) stop(`shift-check: --${name} is empty.`);
  for (const x of items) if (!all.map(String).includes(x)) stop(`shift-check: --${name} knows ${all.join(", ")}, not "${x}".`);
  return items.map(convert);
};
const KNOWN = new Set(["who", "w", "delay", "pages", "states", "max", "json", "no-reseed", "jobs"]);
for (const a of argv) if (a.startsWith("--") && !KNOWN.has(a.slice(2))) stop(`shift-check: I do not know ${a}.`);
const WHO = list("who", ["guest", "member", "owner"]);
// any whole width from 320 to 2000 (the height is 844 below 1000, else 900); the default is the two the gate runs at
const WIDTHS = (() => {
  const given = option("w", "390,1440").split(",").map((x) => x.trim()).filter(Boolean);
  if (!given.length) stop("shift-check: --w is empty.");
  for (const x of given) if (!/^\d+$/.test(x) || Number(x) < 320 || Number(x) > 2000) stop(`shift-check: --w takes whole widths from 320 to 2000, not "${x}".`);
  return given.map(Number);
})();
const DELAYS = list("delay", [0, 800], Number);
const PAGES = list("pages", SHIFT_PAGES);
/** The writer's own book in each state with free pages: which of the two that the seed gives them (their ids are in what the seed prints). */
const ESSAY = "Writer Fixture Essay";
const TALES = "Writer Fixture Tales";
const FREE_STATES = { "free-ready": ESSAY, "free-queued": ESSAY, "free-out": ESSAY, "free-out-mid": TALES, "free-day": TALES };
const STATES = list("states", ["finished", "partial", "stopped", "private", "not-drawn", "drawing", ...Object.keys(FREE_STATES)]);
const SK_MAX = 24; // a skeleton and the settled page it stands for differ by at most this (px)
const MAX = Number(option("max", "0.1"));
if (!Number.isFinite(MAX) || MAX < 0) stop("shift-check: --max is a number such as 0.1.");
const JSON_OUT = option("json", null);
const RESEED = !flag("no-reseed");
const JOBS = parseJobs(option("jobs", null), 4);
if (typeof JOBS === "string") stop(`shift-check: ${JOBS}`);
if (RESEED && !process.env.SEED_BOOKS_DIR) stop("shift-check: set SEED_BOOKS_DIR to the folder that holds the three fixture PDFs (see README.md), or pass --no-reseed.");
if (RESEED && seedTargetProblem(process.env)) stop(seedTargetProblem(process.env));

// ---------------------------------------------------------------------------- the seed
/** Set once any seed has started: from then on the run must end on the plain `done` seed, whatever happens. */
let touched = false;
/** Runs the seed (kit.mjs: 90 s a try, one more try, a plain reason). Throws (never exits) when it fails, so the run can still end on `done`. */
async function seed(label, ...args) {
  touched = true;
  const seconds = await seedFixture(ROOT, args, { label });
  console.log(`seeded ${label} (${Math.round(seconds)} s)`);
}

// ---------------------------------------------------------------------------- the browser
/** Every aborted write of the run, "METHOD /path". */
const attempts = [];
/** A write that got to the network anyway (must stay empty). */
const reached = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The layout-shift observer, as the audit made it: buffered, entries without a recent input summed, the sources with their moves. Runs in the page. */
function OBSERVER() {
  window.__ls = [];
  const clean = (c) => c.replace(/__[A-Za-z0-9_-]{5}$/, "").replace(/^[A-Za-z0-9-]+_/, "");
  const part = (n) => {
    const cls = (typeof n.className === "string" ? n.className : (n.className?.baseVal ?? "")).split(/\s+/).filter(Boolean).map(clean)[0];
    return n.tagName.toLowerCase() + (cls ? "." + cls : "");
  };
  const name = (n) => {
    if (!n || n.nodeType !== 1) return n ? n.nodeName : "?";
    const p = n.parentElement;
    const up = p && p !== document.documentElement && p.tagName !== "BODY" ? part(p) + " > " : "";
    return up + part(n);
  };
  try {
    new PerformanceObserver((entries) => {
      for (const e of entries.getEntries()) {
        window.__ls.push({
          t: Math.round(e.startTime),
          v: e.value,
          input: e.hadRecentInput,
          src: (e.sources || []).map((s) => ({
            n: name(s.node),
            dy: Math.round(s.currentRect.y - s.previousRect.y),
            dx: Math.round(s.currentRect.x - s.previousRect.x),
            dh: Math.round(s.currentRect.height - s.previousRect.height),
          })),
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
}

/**
 * A context with the abort rule first, then the person, then the remembered view. `delay`: ms every API GET is held. `hold`: an object
 * { path, ms, seen }: GET `path` on the API is held `ms` ms and `seen` is set when it was asked for.
 */
async function openContext(browser, { w, h, who, view, last = {}, delay = 0, hold = null, observe = true }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: "light", reducedMotion: "no-preference", deviceScaleFactor: 1, serviceWorkers: "block" });
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") reached.push(`${req.method()} ${req.url()}`);
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${new URL(req.url()).pathname}`);
      return route.abort();
    }
    const url = req.url();
    if (url.startsWith(API)) {
      if (hold && new URL(url).pathname === hold.path) {
        hold.seen = true;
        await sleep(hold.ms);
      } else if (delay) await sleep(delay);
    }
    return route.fallback();
  });
  await signInAs(ctx, who);
  await hasSeenIntro(ctx);
  await ctx.addInitScript((seen) => {
    try {
      for (const [key, value] of Object.entries(seen)) localStorage.setItem(key, value);
    } catch {}
  }, { "ps-view": view, ...last });
  if (observe) await ctx.addInitScript(OBSERVER);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error(`pageerror: ${String(e).slice(0, 160)}`));
  return { ctx, page };
}

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
const sizeOf = (w) => ({ w, h: w >= 1000 ? 900 : 844 });
/** What the app will remember of the person (lib/view.ts): the maker's view for whoever can make manga, also a member while making is open. Set below, from the server's answer. */
let membersMake = false;
const viewOf = (who) => (who === "owner" || (who !== "guest" && membersMake) ? "maker" : who === "writer" ? "member" : who);

/** And of what the shelf and this book page were the last time, where that is not the ordinary page (lib/view.ts, LastSeen). */
const lastSeen = (who, { page, own = false, state = null }) => {
  if (page === "shelf" && who === "member") return { "ps-view-shelf": membersMake ? "first" : "saved" };
  return page === "book" && who !== "owner" && !own && !(state in FREE_STATES) ? { "ps-view-book": "other" } : {};
};

// ---------------------------------------------------------------------------- the safety part
const lines = [];
let failed = 0;
const say = (ok, text) => {
  lines.push(ok);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${text}`);
};

/** One look of the safety part. Returns [ok, text]. */
async function safetyLook(browser, [label, path]) {
  const WORDS = ["Make your own manga", "Generate manga", "Keep private"];
  const hold = { path: "/auth/me", ms: 3000, seen: false };
  const { ctx, page } = await openContext(browser, { w: 390, h: 844, who: "guest", view: "maker", hold, observe: false });
  try {
    await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 60000 });
    await hideDev(page);
    // wait until the app asked who this is, then look while the answer is still held (the hold is 3 s; look after 1.2 s)
    const began = Date.now();
    while (!hold.seen && Date.now() - began < 8000) await sleep(100);
    const asked = Date.now();
    await sleep(1200);
    const facts = await page.evaluate((words) => {
      const visible = (el) => {
        if (!el.getClientRects().length) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none";
      };
      const text = document.body.innerText.toLowerCase();
      return {
        files: document.querySelectorAll("input[type=file]").length,
        upload: Array.from(document.querySelectorAll('a[href="/upload"]')).filter(visible).length,
        words: words.filter((w) => text.includes(w.toLowerCase())),
      };
    }, WORDS);
    const stillHeld = Date.now() - asked < 3000;
    let verdict;
    if (!hold.seen) verdict = [false, `safety ${label}: the page never asked GET /auth/me, so the hold was not tested`];
    else if (!stillHeld) verdict = [false, `safety ${label}: the look came after the hold ended, so it proves nothing`];
    else if (facts.files || facts.upload || facts.words.length)
      verdict = [false, `safety ${label}: a maker control shows before /auth/me answers (file inputs ${facts.files}, links to /upload ${facts.upload}, words ${JSON.stringify(facts.words)})`];
    else verdict = [true, `safety ${label}: no maker control before /auth/me answers`];
    await sleep(Math.max(0, 3200 - (Date.now() - asked))); // the answer is released
    return verdict;
  } catch (e) {
    return [false, `safety ${label}: could not look (${String(e).slice(0, 120)})`];
  } finally {
    await ctx.close();
  }
}
/** The safety part: up to JOBS looks at once, printed in the order of `pathOf`. It runs before any group is reseeded. */
const safety = (browser, pathOf) => orderedPool(pathOf, JOBS, (item) => safetyLook(browser, item), ([ok, text]) => say(ok, text));

// ---------------------------------------------------------------------------- the book page's own height
/** The book page's top has no floor: once settled, the empty space under what it holds is at most this many px. */
const GAP_MAX = 24;
/** "Generate manga" may move at most this many px after it is first drawn (the target is 0). */
const GEN_MAX = 8;
/** Watches the visible "Generate manga" button from the first frame: where it first was, and the most it ever moved. */
const GEN_WATCH = `(() => {
  const g = (window.__gen = { first: null, move: 0, seen: 0 });
  const find = () => {
    for (const b of document.querySelectorAll("button")) {
      if (!/^Generate manga/.test((b.innerText || "").trim()) || !b.getClientRects().length) continue;
      const cs = getComputedStyle(b);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      return b;
    }
    return null;
  };
  setInterval(() => {
    const b = find();
    if (!b) return;
    g.seen++;
    const y = b.getBoundingClientRect().top + (b.closest('[data-bar]') ? 0 : scrollY);
    if (g.first === null) g.first = y;
    else g.move = Math.max(g.move, Math.abs(y - g.first));
  }, 16);
})();`;
/** In the page: the empty space between the bottom of the lowest thing the book page's .top holds and the bottom of .top. */
function readGap() {
  const top = Array.from(document.querySelectorAll("main *")).find((n) => typeof n.className === "string" && /(^|\s)book-hero_top__/.test(n.className));
  if (!top) return null;
  const bottom = top.getBoundingClientRect().bottom;
  let lowest = top.getBoundingClientRect().top;
  const painted = (cs) =>
    (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== "none" && cs.borderBottomColor !== "rgba(0, 0, 0, 0)") ||
    (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent");
  const CONTROLS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "IMG", "CANVAS", "VIDEO"]);
  for (const el of top.querySelectorAll("*")) {
    if (typeof el.className === "string" && /burst/i.test(el.className)) continue; // speed lines are decoration
    if (el.closest("[data-reserve]")) continue; // a held place is empty space, not content
    if (el.closest("svg") && el.tagName !== "svg") continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const isLeaf = !el.children.length || el instanceof SVGElement;
    // a thing the top holds: a leaf with text, a control, a drawing, or any box that is painted (a panel's own padding is part of the panel).
    // An empty, unpainted box (a spacer, a hold) is not.
    const content = (isLeaf && ((el.textContent ?? "").trim() !== "" || CONTROLS.has(el.tagName) || el.tagName === "svg")) || painted(cs);
    if (content) lowest = Math.max(lowest, r.bottom);
  }
  return Math.round(bottom - lowest);
}

// ---------------------------------------------------------------------------- one load
/** Opens `path`, reads the score after the page settled. Returns { value, sources, top } or { error }. */
async function measure(browser, { w, h, who, delay, path, wantTop, last }) {
  const { ctx, page } = await openContext(browser, { w, h, who, view: viewOf(who), last, delay });
  try {
    if (wantTop) await ctx.addInitScript(GEN_WATCH);
    await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 60000 });
    await hideDev(page);
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2500 + 2 * delay);
    const got = await page.evaluate(({ wantTop, readGapSrc }) => {
      const readGap = new Function(`return (${readGapSrc})`)();
      const ls = window.__ls || [];
      const real = ls.filter((e) => !e.input);
      const by = new Map();
      for (const e of real)
        for (const s of e.src) {
          const mag = Math.max(Math.abs(s.dy), Math.abs(s.dx), Math.abs(s.dh));
          const old = by.get(s.n);
          if (!old || mag > old.mag) by.set(s.n, { n: s.n, dy: s.dy, dx: s.dx, dh: s.dh, mag, t: e.t });
        }
      const sources = Array.from(by.values())
        .sort((a, b) => b.mag - a.mag)
        .slice(0, 3)
        .map(({ mag, ...rest }) => rest);
      let top = null;
      if (wantTop) {
        const el = Array.from(document.querySelectorAll("main *")).find((n) => typeof n.className === "string" && /(^|\s)book-hero_top__/.test(n.className));
        top = el ? Math.round(el.getBoundingClientRect().height) : null;
      }
      const gen = wantTop && window.__gen && window.__gen.seen ? { first: Math.round(window.__gen.first), move: Math.round(window.__gen.move * 10) / 10 } : null;
      return { value: real.reduce((a, e) => a + e.v, 0), sources, top, gap: wantTop ? readGap() : null, gen };
    }, { wantTop, readGapSrc: readGap.toString() });
    return { value: Math.round(got.value * 10000) / 10000, sources: got.sources, top: got.top, gap: got.gap, gen: got.gen };
  } catch (e) {
    return { error: String(e).slice(0, 160) };
  } finally {
    await ctx.close();
  }
}

/**
 * The skeletons, each against the page it stands for (rows `<name> <who> <w>`). `hold`: the API GET whose answer ends the skeleton; `read`:
 * what is compared (readPart); `widths`: always measured, beside the widths asked for. `info`: measured and printed, not judged.
 *   book:skeleton            the height of the hero's .top: the skeleton's against the finished Happy Prince's (the `complete` seed)
 *   book:skeleton-not-drawn  the same against the not-drawn Civil Disobedience: info only. One skeleton stands for both books (it shows before
 *                            the book has answered), and the not-drawn top is not the finished one's (the owner's has the estimate card and
 *                            Generate manga), so this row cannot pass with the finished row; it prints how far apart they are
 *   shelf:skeleton           how far under the top of <main> the first plank is (the line the volumes stand on; more books only add lines under it)
 *   upload:skeleton          the height of <main>
 */
const SKELETONS = [
  { name: "book:skeleton", page: "book", state: "finished", group: "complete", path: `/books/${HAPPY}`, hold: `/books/${HAPPY}`, read: "top", what: "top", widths: [390, 1000, 1440] },
  // the maker's skeleton stands for a book of one's own: for a member who can make manga that is theirs, not Sample Owner's (see skInfo)
  { name: "book:skeleton-own", page: "book", state: "free-out", group: "free-out", own: TALES, who: ["writer"], read: "top", what: "top", widths: [390, 1000, 1440] },
  { name: "book:skeleton-not-drawn", page: "book", state: "not-drawn", group: "done", path: `/books/${CIVIL}`, hold: `/books/${CIVIL}`, who: ["owner"], read: "top", what: "top", widths: [390, 1440], info: "one skeleton stands for this book and the finished one" },
  { name: "shelf:skeleton", page: "shelf", group: "done", path: "/shelf", hold: "/auth/me", read: "plank", what: "first plank", widths: [390, 1000, 1440] },
  { name: "shelf:skeleton-both", page: "shelf", group: "free-out", path: "/shelf", hold: "/auth/me", who: ["owner", "writer"], read: "plank", what: "first plank", widths: [390, 1000, 1440] },
  { name: "upload:skeleton", page: "upload", group: "done", path: "/upload", hold: "/auth/me", read: "main", what: "main", widths: [390, 1440] },
];
const skWidths = (sk) => [...new Set([...WIDTHS, ...sk.widths])].sort((a, b) => a - b);

/**
 * Why a skeleton row is printed and not judged, or null. A member who can make manga is remembered as a maker, so the skeleton of their upload
 * page is the one of Sample Owner's, without the member's lines. How much it jumps is judged all the same, by the layout-shift rows.
 */
const MEMBER_MAKER = {
  "upload:skeleton": "a member's page has more lines under the place for the PDF",
};
const skInfo = (sk, who) => sk.info ?? (who === "member" && membersMake ? MEMBER_MAKER[sk.name] ?? null : null);

/** In the page: what a skeleton row compares (`read`), on the skeleton (phase "skeleton": the <main> that is aria-busy) or on the settled page. px, or null when not found. */
function readPart({ read, phase }) {
  const main = document.querySelector(phase === "skeleton" ? 'main[aria-busy="true"]' : "main:not([aria-busy])");
  if (!main) return null;
  const cls = (re) => Array.from(main.querySelectorAll("*")).filter((n) => typeof n.className === "string" && re.test(n.className));
  if (read === "main") return Math.round(main.getBoundingClientRect().height);
  if (read === "top") {
    const el = phase === "skeleton" ? main.querySelector('[data-reserve="book-top"]') : cls(/(^|\s)book-hero_top__/).find((n) => !n.hasAttribute("aria-hidden"));
    return el ? Math.round(el.getBoundingClientRect().height) : null;
  }
  // read === "plank": the top of the stand's first plank that is shown (the planks layer under the rows, or the one plank of a single row), under
  // main's top. The loading view holds a row for each person and hides those that are not for this one.
  const planks = cls(/(^|\s)stand_planks?__/).filter((n) => n.closest("[data-stand]") && n.getClientRects().length);
  if (!planks.length) return null;
  return Math.round(Math.min(...planks.map((n) => n.getBoundingClientRect().top)) - main.getBoundingClientRect().top);
}

/**
 * A skeleton against the page it stands for: the GET that ends it is held (HOLD_MS), the skeleton is read, then the request goes through and
 * the settled page is read in the same load. { skeleton, real } in px (null when not found), or { error }.
 */
const HOLD_MS = 5000;
async function skeletonVsPage(browser, { w, h, who, sk }) {
  const hold = { path: sk.hold, ms: HOLD_MS, seen: false };
  const { ctx, page } = await openContext(browser, { w, h, who, view: viewOf(who), last: lastSeen(who, { ...sk, own: !!sk.own }), hold, observe: false });
  try {
    await page.goto(`${WEB}${sk.path}`, { waitUntil: "commit", timeout: 60000 });
    await hideDev(page);
    await page.waitForTimeout(2000);
    const skeleton = await page.evaluate(readPart, { read: sk.read, phase: "skeleton" });
    await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const real = await page.evaluate(readPart, { read: sk.read, phase: "page" });
    if (!hold.seen) return { error: `the request that ends the skeleton was never held (no GET ${sk.hold} was seen)` };
    return { skeleton, real };
  } catch (e) {
    return { error: String(e).slice(0, 160) };
  } finally {
    await ctx.close();
  }
}

/** Prints one skeleton row (a FAIL, an ok, or for an `info` skeleton an info line) and keeps it for --json. One that could not be measured is a FAIL, also an `info` one: it informs of nothing. */
function skeletonRow(sk, who, w, got) {
  const tag = `${sk.name} ${who} ${w}`;
  const record = { row: tag, page: sk.page, state: "skeleton", who, w };
  const info = skInfo(sk, who);
  if (got.error) {
    say(false, `${tag} could not be measured (${got.error})`);
    results.push({ ...record, error: got.error, ok: false });
    return;
  }
  const v = skeletonVerdict(got, SK_MAX);
  const nums = `[skeleton ${got.skeleton ?? "-"} px, page ${got.real ?? "-"} px, ${v.diff === null ? "-" : `${v.diff > 0 ? "+" : ""}${v.diff}`} px]`;
  results.push({ ...record, skeleton: got.skeleton, real: got.real, diff: v.diff, ok: info ? null : v.ok });
  if (info) {
    console.log(`info ${tag} ${nums} (not judged: ${info})`);
    return;
  }
  const why = v.missing
    ? `${tag}: ${v.missing === "skeleton" ? `no skeleton ${sk.what} was found while GET ${sk.hold} was held` : `no ${sk.what} was found on the settled page`}`
    : `${tag}: the skeleton's ${sk.what} is ${got.skeleton} px, the settled page's ${got.real} px: ${Math.abs(v.diff)} px apart, the limit is ${SK_MAX}`;
  say(v.ok, `${tag} ${nums}${v.ok ? "" : ` (${why})`}`);
}

/** The warm-up load: not measured; it only has to make the dev server compile the page. */
async function warmUp(browser, { w, h, who, path }) {
  const { ctx, page } = await openContext(browser, { w, h, who, view: viewOf(who), observe: false });
  try {
    await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 90000 });
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  } catch {
    // a warm-up that fails is not a result: the measured loads say what happened
  } finally {
    await ctx.close();
  }
}

/**
 * One row: two measured loads (the worse counts), then what the book page's own height asks. Returns { ok, text, record }; it prints
 * nothing, so rows measured side by side can be printed in order.
 */
async function measureRow(browser, { r, who, w, delay }) {
  const { h } = sizeOf(w);
  const loads = [];
  for (let i = 0; i < 2; i++) loads.push(await measure(browser, { w, h, who, delay, path: r.path, wantTop: r.page === "book", last: lastSeen(who, r) }));
  const tag = `${r.name} ${who} ${w} ${delay}ms`;
  const bad = loads.find((l) => l.error);
  if (bad) return { ok: false, text: `${tag} could not be measured (${bad.error})`, record: { row: tag, page: r.page, state: r.state, who, w, delay, error: bad.error, ok: false } };
  const worse = loads[0].value >= loads[1].value ? loads[0] : loads[1];
  // the book page's own height (book rows only): no empty space under the top's last child, and "Generate manga" stays put. A check that
  // finds nothing is not a pass, in either load (lib.mjs bookHeightVerdict)
  const v = r.page === "book" ? bookHeightVerdict(loads, { state: r.state, who, gapMax: GAP_MAX, genMax: GEN_MAX }) : null;
  const { gap = null, genMove = null, gapMissing = false, genMissing = false, gapBad = false, genBad = false } = v ?? {};
  const lacking = (has) => `${loads.filter((l) => !has(l)).length} of the ${loads.length} loads`;
  const ok = worse.value <= MAX && !gapBad && !genBad;
  const top = worse.sources[0];
  const why = top ? (Math.abs(top.dy) >= Math.abs(top.dh) && Math.abs(top.dy) >= Math.abs(top.dx) ? `${top.n} moved ${Math.abs(top.dy)} px` : Math.abs(top.dx) >= Math.abs(top.dh) ? `${top.n} moved ${Math.abs(top.dx)} px sideways` : `${top.n} changed height by ${Math.abs(top.dh)} px`) : "";
  const notes = [];
  if (worse.value > MAX && why) notes.push(why);
  if (gapMissing) notes.push(`${r.name} ${who} ${w}: no .top was found in ${lacking((l) => l.gap !== null && l.gap !== undefined)}, so the empty space could not be measured`);
  else if (gapBad) notes.push(`${r.name} ${who} ${w}: ${gap} px of empty space under the top's last child, the limit is ${GAP_MAX}`);
  if (genMissing) notes.push(`${r.name} ${who} ${w}: no "Generate manga" was found in ${lacking((l) => l.gen?.move !== null && l.gen?.move !== undefined)}, so its move could not be measured`);
  else if (genBad) notes.push(`${r.name} ${who} ${w}: Generate manga moved ${genMove} px after it was first drawn, the limit is ${GEN_MAX}`);
  const info = r.page === "book" ? ` [top ${worse.top ?? "-"} px, gap ${gap ?? "-"} px${genMove !== null ? `, Generate moved ${genMove} px` : ""}]` : "";
  return {
    ok,
    text: `${tag} ${worse.value.toFixed(3)}${info}${notes.length ? ` (${notes.join("; ")})` : ""}`,
    record: { row: tag, page: r.page, state: r.state, who, w, delay, value: worse.value, loads: loads.map((l) => l.value), max: MAX, ok, sources: worse.sources, ...(r.page === "book" ? { top: worse.top, gap, genMove } : {}) },
  };
}

/** The id of the writer's own book of this title, as the server lists it for them. */
async function writersBook(browser, title) {
  const ctx = await browser.newContext();
  try {
    await signInAs(ctx, "writer");
    const books = await (await ctx.request.get(`${API}/books`)).json();
    const book = books.find((b) => b.mine && b.title === title);
    if (!book) throw new Error(`shift-check: the writer has no "${title}" after the seed`);
    return book.id;
  } finally {
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- the rows
const started = Date.now();
// Playwright would exit on SIGINT/SIGTERM by itself, before the run could end on the done seed: the run handles both signals itself.
const browser = await launchChrome({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
const results = [];
let fatal = null;
let ending = null;
let signalCode = 0;
/** The end of every run, however it ends (done, a failed seed, a stop line, SIGINT, SIGTERM): close the browser, then seed plain `done`. Runs once; a second caller waits for the first. */
function end() {
  ending ??= finish();
  return ending;
}
async function finish() {
  await browser.close().catch(() => {});
  if (RESEED && touched) {
    try {
      await seed("done", "--state", "done");
    } catch (e) {
      fatal = fatal ?? e;
      console.error(`${e.message} (the fixture database may not be on the plain done seed: seed it by hand)`);
    }
  }
}
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, async () => {
    console.error(`shift-check: ${signal}: ending on the plain done seed`);
    signalCode = code;
    await end();
    process.exit(code);
  });
}
try {
  // the stack must be the fixture stack: its owner session is Sample Owner (the seed keeps those sessions across reseeds)
  let mine;
  try {
    mine = await readStack(browser);
  } catch (e) {
    throw new Error(`shift-check: could not ask the API at ${API}: ${String(e).slice(0, 120)}. Start the stack as README.md says.`);
  }
  if (mine.owner?.user?.handle !== "sample_owner") throw new Error("shift-check: the stack is not the fixture stack (the owner's session is not Sample Owner). Start it as README.md says and seed it.");

  const DONE = ["done --with-visitor-books --with-saves", "--state", "done", "--with-visitor-books", "--with-saves"];
  if (RESEED) await seed(...DONE);
  const seen = await readStack(browser);
  const problem = stackProblem(seen);
  if (problem) throw new Error(`The stack is not as this check needs it: ${problem}.`);
  const ids = seen.ids;
  membersMake = seen.member.can_make === true;

  await safety(browser, [
    ["/welcome", "/welcome"],
    ["/upload", "/upload"],
    ["/shelf", "/shelf"],
    ["/feed", "/feed"],
    ["/settings", "/settings"],
    [`/books/${HAPPY}`, `/books/${HAPPY}`],
  ]);

  // the rows, in the seed group that holds their state
  const BOOK = {
    finished: { group: "complete", id: HAPPY },
    partial: { group: "done", id: HAPPY },
    "not-drawn": { group: "done", id: CIVIL },
    private: { group: "done", id: ids.priv },
    stopped: { group: "done", id: ids.stopped },
    drawing: { group: "drawing", id: HAPPY },
  };
  const SIMPLE = { shelf: "/shelf", welcome: "/welcome", reader: `/books/${HAPPY}/read?edition=${EDITION}&page=1`, upload: "/upload", settings: "/settings", 404: "/no-such-page" };
  const rows = [];
  for (const p of PAGES) {
    if (p === "book") for (const s of STATES.filter((s) => BOOK[s])) rows.push({ name: `book:${s}`, page: "book", state: s, group: BOOK[s].group, path: `/books/${BOOK[s].id}` });
    else rows.push({ name: p, page: p, state: null, group: "done", path: SIMPLE[p] });
  }
  const groups = [
    { id: "done", seed: DONE, seeded: true },
    { id: "complete", seed: ["complete", "--state", "complete"] },
    { id: "drawing", seed: ["drawing", "--state", "drawing"] },
  ];
  // a member who can make manga, on a book of their own: each state is a seed, and its one row has the book's address once it is seeded
  for (const s of PAGES.includes("book") ? STATES.filter((s) => FREE_STATES[s]) : []) {
    groups.push({ id: s, seed: [s, "--state", s], free: FREE_STATES[s] });
    rows.push({ name: `book:${s}`, page: "book", state: s, group: s, who: ["writer"], path: null });
  }
  // volumes on both rows: in this state the writer has a manga of their own, so the owner has something to save too
  if (PAGES.includes("shelf")) {
    rows.push({ name: "shelf:both", page: "shelf", state: null, group: "free-out", who: ["owner", "writer"], path: "/shelf" });
    const seedArgs = ["free-out --with-saves", "--state", "free-out", "--with-saves"];
    const there = groups.find((g) => g.id === "free-out");
    if (there) there.seed = seedArgs;
    else groups.push({ id: "free-out", seed: seedArgs, free: TALES });
  }
  /** Who looks at a row. */
  const lookers = (r) => r.who ?? WHO;
  for (const g of groups) {
    const mine = rows.filter((r) => r.group === g.id);
    // the skeletons of the pages (and book states) asked for, in the seed that holds their page
    const sks = SKELETONS.filter((sk) => sk.group === g.id && PAGES.includes(sk.page) && (!sk.state || STATES.includes(sk.state)));
    if (!mine.length && !sks.length) continue;
    if ((!RESEED && !g.seeded) || (g.free && !membersMake)) {
      // one line for every row that is not measured, so the run says what it did not measure
      const why = g.free && !membersMake ? "making is closed on this stack: start it with MAKING=open" : `--no-reseed: it needs the ${g.id} seed, and the database holds the done seed`;
      for (const r of mine) for (const who of lookers(r)) for (const w of WIDTHS) for (const delay of DELAYS) console.log(`skipped ${r.name} ${who} ${w} ${delay}ms (${why})`);
      for (const sk of sks) for (const who of lookers(sk)) for (const w of skWidths(sk)) console.log(`skipped ${sk.name} ${who} ${w} (${why})`);
      continue;
    }
    if (RESEED && !g.seeded) await seed(...g.seed);
    if (g.free) for (const r of mine.filter((r) => r.page === "book")) r.path = `/books/${await writersBook(browser, g.free)}`;
    for (const sk of sks) if (sk.own) sk.path = sk.hold = `/books/${await writersBook(browser, sk.own)}`;
    // one warm-up for each page path and person at the start of the group (side by side); then the rows, then the skeletons
    const warm = [];
    for (const x of [...mine, ...sks]) for (const who of lookers(x)) if (!warm.some((y) => y.path === x.path && y.who === who)) warm.push({ path: x.path, who });
    await orderedPool(warm, JOBS, (x) => warmUp(browser, { ...sizeOf(WIDTHS[0]), who: x.who, path: x.path }));
    const units = [];
    for (const r of mine) for (const who of lookers(r)) for (const w of WIDTHS) for (const delay of DELAYS) units.push({ r, who, w, delay });
    await orderedPool(units, JOBS, (u) => measureRow(browser, u), ({ ok, text, record }) => {
      say(ok, text);
      results.push(record);
    });
    const skUnits = [];
    for (const sk of sks) for (const who of lookers(sk)) for (const w of skWidths(sk)) skUnits.push({ sk, who, w });
    await orderedPool(
      skUnits,
      JOBS,
      async ({ sk, who, w }) => ({ sk, who, w, got: await skeletonVsPage(browser, { w, h: sizeOf(w).h, who, sk }) }),
      ({ sk, who, w, got }) => skeletonRow(sk, who, w, got),
    );
  }
} catch (e) {
  fatal = e;
  console.error(e.message ?? String(e));
} finally {
  await end();
}

console.log(`writes attempted: ${attempts.length} (all aborted)`);
if (reached.length) {
  failed++;
  console.log(`FAIL ${reached.length} write(s) reached the network: ${reached.slice(0, 3).join(", ")}`);
}
console.log(`${lines.length} rows, ${failed} failed (${Math.round((Date.now() - started) / 60000)} min)`);
if (JSON_OUT) {
  mkdirSync(dirname(resolve(JSON_OUT)), { recursive: true });
  writeFileSync(resolve(JSON_OUT), JSON.stringify({ max: MAX, rows: results, writes: attempts.length, failed }, null, 1));
}
process.exit(signalCode || (failed || fatal ? 1 : 0));
