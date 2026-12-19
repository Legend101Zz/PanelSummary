// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md).
// Then, from the repo root: `node scripts/look/book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced]`.
// Env: LOOK_URL (default http://127.0.0.1:3100), LOOK_OUT (screenshots; default the temp dir), SEED_BOOKS_DIR (REQUIRED with
// --arrive and --transition, which reseed the fixture: the folder of the three PDFs frontend/scripts/seed-fixture.ts parses;
// it is passed to the seed, and the script stops with one line when it is not set).
//
// Opens the book page at 1440x900 and three phones (390x844, 390x664 = an iPhone with Safari's bars showing, 360x740), light
// and dark, takes a viewport and a full-page screenshot of each, and checks: the page shows the expected state
// (main[data-state]); no sideways scroll; exactly one visible button with "Generate manga" in the states that have it (before,
// choose, and reading, where it is off) and none in the others; at most one orange control; "Retry failed pages" and the words
// "could not be drawn" when pages are missing (partial); on a phone the bottom bar sits above the tab bar and the raised Make
// circle covers none of its buttons or its status line; on a phone the bar is there in drawing, ready1, stopped, partial and
// finished and holds no paid button, after a run it holds one button (the read button) and the body no second one, before
// page 1 it holds no Stop and Stop drawing is in the first screen; every link to the reader has the shape
// /books/{id}/read?edition=...&page=...; no console errors.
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
// Draw this page again) owns ANY sampled point that a DIFFERENT enabled control owned just before (a tap there went to the
// other control before and goes to the paid one now); the loop is over the sampled points themselves, so an input or a label
// counts as the old owner too. Box overlaps are printed as "info" lines. On a phone (<= 820 px) such a point fails the run, and
// a bottom bar that is there before and after must keep its box; on a desktop it is "info".
// It also reports ("info", "any scroll") every paid control in the page body that some other scroll position would put on
// the pixels of a control the phone bar held just before. --beats switches "Show page beats" on first (its "Draw this page
// again" buttons appear when a run ends).
// KNOWN FINDING: `--transition drawing:cancelled --expect-from drawing --expect stopped --beats` at 360x740 FAILS on purpose today:
// when the run stops, the paid "Draw page 1 again" lands where the "Show page beats" switch was. The app fix (a press guard on the
// book page's paid buttons) is waiting for the owner's decision. Do not turn the failure into an exception.
// Never presses Generate manga / Resume drawing / Keep drawing / Retry failed pages / Draw the pages / Stop drawing / Delete:
// every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the run.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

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
const WEB = process.env.LOOK_URL ?? "http://127.0.0.1:3100";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });
if (!/^[0-9a-f]{24}$/.test(bookId)) throw new Error("usage: book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced]");
if (!expect) throw new Error("--expect <state> is required");
// --arrive and --transition reseed the fixture; the seed parses three PDFs from SEED_BOOKS_DIR (frontend/scripts/seed-fixture.ts)
const reseeds = arrive || (!!transition && !(transition.split(":")[0] === "-" && transition.split(":")[1] === "choose"));
if (reseeds && !process.env.SEED_BOOKS_DIR) {
  console.error("book-check: --arrive and --transition reseed the fixture: set SEED_BOOKS_DIR to the folder of the seed's three PDFs (see frontend/scripts/seed-fixture.ts)");
  process.exit(2);
}

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
const fail = (msg) => results.push("FAIL " + msg);
const info = (msg) => results.push("info " + msg);
const ok = (msg) => results.push("ok   " + msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

/** The fixture seed (it only ever writes the fixture database; its Python side refuses any other). */
function seed(state) {
  const r = spawnSync(join(REPO, "apps/agent-worker/node_modules/.bin/tsx"), ["frontend/scripts/seed-fixture.ts", "--storage", join(REPO, "storage"), "--state", state], {
    cwd: REPO,
    // SEED_BOOKS_DIR goes through to the seed with the rest of the environment
    env: { ...process.env, _ZO_DOCTOR: "0", SEED_BOOKS_DIR: process.env.SEED_BOOKS_DIR },
    encoding: "utf8",
    // a seed takes a few seconds; one that hangs (seen once: its database helper waited on its input) fails the run instead
    timeout: 120000,
  });
  if (r.error || r.status !== 0) throw new Error(`seed ${state} failed: ${r.error ? String(r.error) : r.stderr.slice(0, 400)}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
// a desktop and three phones: 390x844, 390x664 (an iPhone with Safari's bars showing) and 360x740
const sizes = [
  [1440, 900],
  [390, 844],
  [390, 664],
  [360, 740],
];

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
    if (req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${req.url()}`);
      fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
      return route.abort();
    }
    return route.continue();
  });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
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

if (transition) {
  const [from, to] = transition.split(":");
  if (!from || !to || !expectFrom) throw new Error("--transition <from>:<to> needs --expect-from <state> and --expect <state>");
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
        if (phone) check(enabledHits.length === 0, `${summary} => ${verdict}`);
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
        check(v.errors.length === 0, `${tag}: no console errors ${v.errors.join(" | ").slice(0, 400)}`);
      }
      for (const c of ctxs) await c.close();
    }
  }
}

for (const theme of transition ? [] : ["light", "dark"]) {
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
      await page.waitForFunction(() => document.querySelector("main")?.getAttribute("data-state") === "ready1", null, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(reduced ? 200 : 600);
    }
    if (choose) {
      const toggle = page.getByRole("button", { name: "Draw only part of the book" });
      if (await toggle.count()) await toggle.click();
      await page.waitForTimeout(900);
    }
    await page.waitForTimeout(800);
    const m = await measure(page);
    check(m.state === expect, `${tag}: the page shows "${expect}" (main[data-state]="${m.state}")`);
    check(m.scrollW <= m.vw, `${tag}: no sideways scroll (scrollWidth ${m.scrollW}, viewport ${m.vw})`);
    if (HAS_GENERATE.has(expect)) {
      check(m.genDom === 1 && m.genVisible === 1, `${tag}: exactly one Generate manga button (in the DOM ${m.genDom}, visible ${m.genVisible})`);
    } else {
      check(m.genDom === 0, `${tag}: no Generate manga button (${m.genDom})`);
    }
    check(m.orange.length <= 1, `${tag}: at most one orange control (${m.orange.join(" | ") || "none"})`);
    // the Pages section is for drawn pages: drawing, ready1, stopped, partial, finished; not the plan review or a run that
    // failed before any page (the fixture's failed run has no pages)
    if (["review", "run-failed"].includes(expect)) check(!m.pagesSection, `${tag}: no Pages section in ${expect}`);
    if (["drawing", "ready1", "stopped", "partial", "finished"].includes(expect)) check(m.pagesSection, `${tag}: the Pages section is shown in ${expect}`);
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
      if (["drawing", "ready1", "stopped", "partial", "finished"].includes(expect)) {
        check(!!m.bar, `${tag}: the bottom bar is there in ${expect}`);
        const paidInBar = m.barCtl.filter((t) => PAID.test(t));
        check(paidInBar.length === 0, `${tag}: the bar holds no paid button (${m.barCtl.join(" | ") || "nothing"})`);
      }
      // after the run: ONE free button in the bar (the read button), and no second read button in the body
      if (["stopped", "partial", "finished"].includes(expect)) {
        check(m.barCtl.length === 1 && /^(Read the|Start reading|Continue from page)/.test(m.barCtl[0] ?? ""), `${tag}: after the run the bar holds one button, the read button (${m.barCtl.join(" | ") || "nothing"})`);
        check(m.bodyRead === 0, `${tag}: no second read button in the body (${m.bodyRead})`);
      }
      if (expect === "run-failed") check(!m.bar, `${tag}: no bar when there is nothing to read (run failed before any page)`);
    }
    if (expect === "ready1") check(m.stars >= 1, `${tag}: the PAGE 1 IS READY! burst is in the page body (${m.stars})`);
    if (reduced && expect === "ready1") check(m.starAnims.length === 0, `${tag}: the PAGE 1 IS READY! burst does not move with reduced motion (${m.starAnims.join(",") || "no animation"})`);
    await page.screenshot({ path: `${OUT}${label}-${tag}.png` });
    await page.screenshot({ path: `${OUT}${label}-${tag}-full.png`, fullPage: true });
    check(errors.length === 0, `${tag}: no console errors ${errors.join(" | ").slice(0, 400)}`);
    await ctx.close();
  }
}
await browser.close();
check(attempts.length === 0, `requests other than GET / HEAD attempted: ${attempts.length}`);
console.log(results.join("\n"));
const failed = results.some((r) => r.startsWith("FAIL"));
console.log(failed ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED");
console.log(`screenshots: ${OUT}`);
process.exitCode = failed ? 1 : 0;
