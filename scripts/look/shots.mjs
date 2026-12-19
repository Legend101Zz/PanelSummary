// Run against a running stack (the fixture stack: README.md in this folder). From the repo root:
//   node scripts/look/shots.mjs --out <dir> [--fixture | --book <id> [--book <id> ...]] [--web <url>] [--api <url>]
// Env (the flags win): LOOK_URL (web, default http://127.0.0.1:3100), LOOK_API (default http://127.0.0.1:8000).
// --fixture uses the two fixture book ids below (the ids the fixture seed writes); --book adds any id.
//
// For every route x width (390, 1440) x theme (light, dark) it takes a full-page PNG named <route-slug>-<width>-<theme>.png.
// Routes: /, /upload, /settings, /nope (the 404), /dev/components (only when this is a dev server: a 404 there is skipped),
// /books/{id} for each book, and /books/{id}/read?edition=...&page=1 for each book with an edition (the edition id comes from the
// API, a GET). After Sources is opened in the reader, one more PNG: reader-<id8>-sources-<width>-<theme>.png.
//
// Checks, printed as PASS / FAIL lines (exit 1 on any FAIL):
//   first paint   with ps-theme stored and the OPPOSITE system scheme emulated, at DOMContentLoaded <html data-theme> is the stored
//                 theme and the ground (the lowest opaque box at the top right corner of the viewport; <html> and <body> on their
//                 own when nothing else paints) is #F4EFE3 (light) or #0E1424 (dark)
//   overflow      at 390, main has no sideways overflow
//   the screens   the book page of a book with no edition has exactly one "Generate manga" button; a partial book has
//                 "Retry failed pages"; /upload has an input[type=file]; the reader has a "Sources" button and, once it is clicked,
//                 #source-drawer
//   orange        at most one button, link or [role=button] with the orange action fill (rgb(242, 107, 29), the --app-action token)
//                 per screen (hidden ones are not counted; decorative shapes are not buttons and are not counted; the component
//                 gallery shows every state of every part on one page and is not held to it)
//   focus         at 390x664 on the shelf and on each book page, every Tab stop (the browser has scrolled it into view) is clear of
//                 the fixed tab bar and of the book page's bottom bar; only Tab is pressed, never Enter or Space
//   console       no page error and no console error (failed loads of a 404 route are let by)
//
// SAFETY. Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the
// run; the route is installed on the browser context before any page exists. The script never clicks a paid control (Generate
// manga, Draw the pages, Resume drawing, Try again, Retry failed pages, Continue with the next section, Draw page N again): the only
// click it makes is on "Sources" in the reader, which is free. It reads the books from the API with GET only.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

// ids of the fixture (seed-fixture.ts): not secrets, stable across reseeds
const FIXTURE_BOOKS = ["1299c0bd0f84fc7722eeb820", "fa51abc2f62e287bf07874c3"];

const PAPER = { light: "rgb(244, 239, 227)", dark: "rgb(14, 20, 36)" }; // #F4EFE3, #0E1424
const ORANGE = "rgb(242, 107, 29)"; // --app-action
const PAID = /generate manga|draw the pages|resume drawing|try again|retry failed pages|continue with the next section|draw page \d+ again/i;

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const opts = (n) => argv.flatMap((a, i) => (a === `--${n}` && argv[i + 1] ? [argv[i + 1]] : []));
const WEB = (opt("web") ?? process.env.LOOK_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const API = (opt("api") ?? process.env.LOOK_API ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const outArg = opt("out");
const bookIds = [...(flag("fixture") ? FIXTURE_BOOKS : []), ...opts("book")].filter((v, i, a) => a.indexOf(v) === i);
if (!outArg || bookIds.some((b) => !/^[0-9a-f]{24}$/.test(b))) {
  console.error("usage: node scripts/look/shots.mjs --out <dir> [--fixture | --book <id> ...] [--web <url>] [--api <url>]");
  process.exit(2);
}
const OUT = resolve(outArg);
mkdirSync(OUT, { recursive: true });

const lines = [];
let fails = 0;
const pass = (m) => {
  lines.push(`PASS ${m}`);
  console.log(`PASS ${m}`);
};
const fail = (m) => {
  fails++;
  lines.push(`FAIL ${m}`);
  console.log(`FAIL ${m}`);
};
const check = (cond, m) => (cond ? pass(m) : fail(m));
const info = (m) => console.log(`info ${m}`);
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];

// ---- what the books are (GET only) ----
const books = new Map();
try {
  const r = await fetch(`${API}/books`);
  if (r.ok) for (const b of await r.json()) books.set(b.id, b);
  else info(`the API answered ${r.status} for GET /books: the kind of each book is unknown`);
} catch (e) {
  info(`the API is not reachable (${String(e).slice(0, 80)}): the kind of each book is unknown`);
}
/** before: no edition; partial: finished with pages missing; reading: has an edition to open in the reader. */
function kindOf(id) {
  const b = books.get(id);
  if (!b) return { before: false, partial: false, edition: null };
  const e = b.latest_edition;
  return { before: !e, partial: !!e && e.status === "completed_with_failures", edition: e ? e.id : null };
}

const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  // software raster on one thread, no LCD text, no font hinting: two runs of the same code give the same pixels
  args: ["--disable-gpu", "--num-raster-threads=1", "--disable-lcd-text", "--font-render-hinting=none", "--disable-partial-raster"],
});

/** A context with the network guard on it before any page exists, the stored theme, and the opposite system scheme. */
async function newContext(width, height, theme, systemScheme) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    colorScheme: systemScheme,
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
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
    // at DOMContentLoaded: the theme attribute and the ground (the lowest opaque box at the top right corner)
    document.addEventListener("DOMContentLoaded", () => {
      const bg = (e) => getComputedStyle(e).backgroundColor;
      const opaque = (s) => !/rgba\(.*, 0\)$|transparent/.test(s);
      const stack = document.elementsFromPoint(innerWidth - 3, 3).filter((e) => e !== document.documentElement && e !== document.body);
      const boxes = stack.filter((e) => opaque(bg(e)));
      const lowest = boxes[boxes.length - 1];
      const ground = lowest ? bg(lowest) : opaque(bg(document.body)) ? bg(document.body) : bg(document.documentElement);
      window.__firstPaint = { theme: document.documentElement.getAttribute("data-theme"), ground };
    });
  }, theme);
  return ctx;
}

const settle = async (page) => {
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
  await page
    .evaluate(async () => {
      await document.fonts.ready;
      const top = window.scrollY;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await new Promise((r) => setTimeout(r, 300));
      window.scrollTo(0, top);
      await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {})));
    })
    .catch(() => {});
  await page.waitForTimeout(600);
};

// the reader draws the manga page inside a shadow root: wait for it
const readerReady = (p) =>
  p
    .waitForFunction(() => Array.from(document.querySelectorAll("div")).some((d) => d.shadowRoot && d.shadowRoot.querySelector("svg")), null, { timeout: 20000 })
    .then(() => p.waitForTimeout(800))
    .catch(() => fail("reader: no drawn page showed"));

/** What the checks that every screen gets read from the page. */
async function readScreen(page) {
  return page.evaluate(
    ({ orange }) => {
      const visible = (e) => {
        if (e.closest("[hidden], [inert], [aria-hidden='true']")) return false;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const orangeControls = Array.from(document.querySelectorAll('button, a, [role="button"]'))
        .filter((e) => visible(e) && getComputedStyle(e).backgroundColor === orange)
        .map((e) => (e.textContent || e.getAttribute("aria-label") || e.tagName).trim().slice(0, 40));
      const probe = document.createElement("i");
      probe.style.cssText = "position:absolute;width:0;height:0;background:var(--app-action)";
      document.body.appendChild(probe);
      const token = getComputedStyle(probe).backgroundColor;
      probe.remove();
      // a main that clips (overflow-x clip or hidden) cannot scroll sideways: a decorative shape that it clips is not overflow
      const main = document.querySelector("main, [role=main]");
      const clips = main ? /^(clip|hidden)$/.test(getComputedStyle(main).overflowX) : false;
      return {
        orangeControls,
        token,
        mainOverflow: main ? (clips ? 0 : main.scrollWidth - main.clientWidth) : null,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        fileInputs: document.querySelectorAll("input[type=file]").length,
        firstPaint: window.__firstPaint ?? null,
        theme: document.documentElement.getAttribute("data-theme"),
      };
    },
    { orange: ORANGE },
  );
}

const visibleButtons = (page, name) => page.getByRole("button", { name }).evaluateAll((els) => els.filter((e) => e.getClientRects().length > 0).length);

/** One screen: open it, check it, take the PNG. `extra(page, tag)` runs after the PNG (may add checks and PNGs of its own). */
async function screen(page, { slug, path, status = 200, ready = "main", prep, checks, extra, tag, theme, gallery = false }) {
  const label = `${slug} ${tag}`;
  let resp = null;
  try {
    resp = await page.goto(WEB + path, { waitUntil: "domcontentloaded", timeout: 30000 });
  } catch (e) {
    fail(`${label}: did not load (${String(e).slice(0, 80)})`);
    return;
  }
  check(resp !== null && resp.status() === status, `${label}: HTTP ${resp ? resp.status() : "none"} (expected ${status})`);
  try {
    await page.waitForSelector(ready, { timeout: 15000 });
  } catch {
    fail(`${label}: "${ready}" never showed`);
  }
  if (prep) await prep(page);
  await settle(page);
  const s = await readScreen(page);
  check(s.firstPaint?.theme === theme && s.firstPaint?.ground === PAPER[theme], `${label}: first paint is the ${theme} paper (data-theme ${s.firstPaint?.theme}, ground ${s.firstPaint?.ground})`);
  if (!tokenChecked) {
    tokenChecked = true;
    check(s.token === ORANGE, `the --app-action token is ${ORANGE} (${s.token})`);
  }
  if (tag.startsWith("390")) check(s.mainOverflow !== null && s.mainOverflow <= 0 && s.pageOverflow <= 0, `${label}: main has no sideways overflow (main ${s.mainOverflow}, page ${s.pageOverflow})`);
  // the component gallery shows every state of every part on one page, by design: it is not a screen with one main action
  if (!gallery) check(s.orangeControls.length <= 1, `${label}: at most one orange control (${s.orangeControls.length}${s.orangeControls.length ? `: ${s.orangeControls.join(" | ")}` : ""})`);
  if (checks) await checks(page, s);
  await page.screenshot({ path: join(OUT, `${slug}-${tag}.png`), fullPage: true, animations: "disabled" });
  if (extra) await extra(page, tag);
}

let tokenChecked = false;
const errorsOf = new WeakMap();
for (const theme of ["light", "dark"]) {
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ]) {
    const tag = `${width}-${theme}`;
    const ctx = await newContext(width, height, theme, theme === "light" ? "dark" : "light");
    const page = await ctx.newPage();
    const errors = [];
    errorsOf.set(page, errors);
    page.on("pageerror", (e) => errors.push(`page error: ${String(e).slice(0, 120)}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource|404/.test(m.text())) errors.push(`console error: ${m.text().slice(0, 120)}`);
    });
    const common = { tag, theme };

    await screen(page, { ...common, slug: "shelf", path: "/" });
    await screen(page, {
      ...common,
      slug: "upload",
      path: "/upload",
      checks: (p, s) => check(s.fileInputs >= 1, `upload ${tag}: has an input[type=file] (${s.fileInputs})`),
    });
    await screen(page, { ...common, slug: "settings", path: "/settings" });
    await screen(page, { ...common, slug: "nope", path: "/nope", status: 404 });
    // the gallery exists only on a dev server: a 404 there means a production build, and the screen is skipped
    const probe = await page.goto(WEB + "/dev/components", { waitUntil: "domcontentloaded" }).catch(() => null);
    if (probe && probe.status() === 200) await screen(page, { ...common, slug: "dev-components", path: "/dev/components", gallery: true });
    else if (tag === "390-light") info("/dev/components is not served here (a production build): skipped");

    for (const id of bookIds) {
      const k = kindOf(id);
      const id8 = id.slice(0, 8);
      await screen(page, {
        ...common,
        slug: `book-${id8}`,
        path: `/books/${id}`,
        ready: "main[data-state], main",
        checks: async (p) => {
          if (k.before) {
            const n = await visibleButtons(p, /Generate manga/i);
            check(n === 1, `book-${id8} ${tag}: no edition, exactly one "Generate manga" button (${n})`);
          }
          if (k.partial) {
            const n = await visibleButtons(p, /Retry failed pages/i);
            check(n === 1, `book-${id8} ${tag}: partial, one "Retry failed pages" button (${n})`);
          }
        },
      });
      if (k.edition) {
        await screen(page, {
          ...common,
          slug: `reader-${id8}`,
          path: `/books/${id}/read?edition=${k.edition}&page=1`,
          ready: '[aria-roledescription="manga page"], main',
          prep: readerReady,
          checks: async (p) => {
            const n = await p.getByRole("button", { name: "Sources", exact: true }).count();
            check(n >= 1, `reader-${id8} ${tag}: has a "Sources" button (${n})`);
          },
          extra: async (p, t) => {
            // Sources is free: it opens a drawer and sends nothing
            const b = p.getByRole("button", { name: "Sources", exact: true }).first();
            if (PAID.test((await b.textContent()) ?? "")) return fail(`reader-${id8} ${t}: the Sources button reads like a paid control: not clicked`);
            await b.click();
            const opened = await p.waitForSelector("#source-drawer", { timeout: 10000 }).then(() => true, () => false);
            check(opened, `reader-${id8} ${t}: Sources opens #source-drawer`);
            await p.waitForTimeout(500);
            const s = await readScreen(p);
            check(s.orangeControls.length <= 1, `reader-${id8} ${t} (Sources open): at most one orange control (${s.orangeControls.length})`);
            await p.screenshot({ path: join(OUT, `reader-${id8}-sources-${t}.png`), fullPage: true, animations: "disabled" });
          },
        });
      }
    }
    for (const e of errorsOf.get(page)) fail(`${tag}: ${e}`);
    await ctx.close();
  }
}

/**
 * Focus under the fixed bars (WCAG 2.4.11): Tab through the page at 390x664 (a phone with Safari's bars showing) and, at every
 * stop, the focused box must not touch a fixed box in the lower half of the viewport (the tab bar, the bottom bar) that does not
 * contain it. Only Tab is pressed: nothing is activated.
 */
async function focusUnderBars(slug, path) {
  const label = `${slug} 390x664 focus`;
  const ctx = await newContext(390, 664, "light", "dark");
  const page = await ctx.newPage();
  try {
    await page.goto(WEB + path, { waitUntil: "load", timeout: 30000 });
    await page.waitForSelector("main", { timeout: 15000 });
  } catch (e) {
    fail(`${label}: did not load (${String(e).slice(0, 80)})`);
    await ctx.close();
    return;
  }
  await settle(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const seen = new Set();
  const covered = [];
  let stops = 0;
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(60);
    const r = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return { body: true };
      // a control inside a fixed bar is always on screen: nothing scrolls it under a bar (the bars' own layout is book-check's)
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) if (getComputedStyle(e).position === "fixed") return { fixed: true, key: "fixed|" + (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40) };
      const b = el.getBoundingClientRect();
      const name = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
      const key = el.tagName + "|" + name + "|" + Math.round(b.left) + "|" + Math.round(b.top + scrollY);
      const bars = Array.from(document.querySelectorAll("body *"))
        .filter((e) => {
          if (e.contains(el)) return false;
          const cs = getComputedStyle(e);
          if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden") return false;
          const q = e.getBoundingClientRect();
          return q.height > 0 && q.width > 0 && q.top >= innerHeight / 2 && q.bottom <= innerHeight + 1;
        })
        .map((e) => {
          const q = e.getBoundingClientRect();
          return { name: String(e.className).split(" ")[0].slice(0, 30) || e.tagName, top: q.top, bottom: q.bottom, left: q.left, right: q.right };
        });
      return { key, name, tag: el.tagName, top: b.top, bottom: b.bottom, left: b.left, right: b.right, empty: b.width === 0 || b.height === 0, bars };
    });
    if (r.body) {
      if (stops > 0) break; // focus left the page: the cycle is done
      continue;
    }
    if (seen.has(r.key)) break;
    seen.add(r.key);
    if (r.fixed || r.empty) continue;
    stops++;
    for (const bar of r.bars) {
      const overlapY = Math.min(r.bottom, bar.bottom) - Math.max(r.top, bar.top);
      const overlapX = Math.min(r.right, bar.right) - Math.max(r.left, bar.left);
      if (overlapY > 1 && overlapX > 0) covered.push(`"${r.name}" (${r.tag}, ${Math.round(r.top)}..${Math.round(r.bottom)}) under ${bar.name} (${Math.round(bar.top)}..${Math.round(bar.bottom)}), ${Math.round(overlapY)} px`);
    }
  }
  check(stops >= 3, `${label}: Tab reached ${stops} controls`);
  check(covered.length === 0, `${label}: no focused control is under a fixed bar${covered.length ? ": " + covered.slice(0, 6).join("; ") : ""}`);
  await ctx.close();
}

await focusUnderBars("shelf", "/");
for (const id of bookIds) await focusUnderBars(`book-${id.slice(0, 8)}`, `/books/${id}`);

await browser.close();
console.log(`\nscreens written to ${OUT}`);
console.log(`requests other than GET / HEAD attempted: ${attempts.length}`);
check(attempts.length === 0, "zero requests other than GET / HEAD were attempted");
console.log(`${lines.filter((l) => l.startsWith("PASS")).length} PASS, ${fails} FAIL`);
process.exit(fails ? 1 : 0);
