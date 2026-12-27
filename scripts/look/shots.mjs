// Run against a running stack (the fixture stack: README.md in this folder). From the repo root:
//   node scripts/look/shots.mjs --out <dir> [--fixture | --book <id> [--book <id> ...]] [--web <url>] [--api <url>]
// Env (the flags win): LOOK_URL (web, default http://localhost:3100), LOOK_API (default http://localhost:8000).
// --fixture uses the two fixture book ids below (the ids the fixture seed writes); --book adds any id.
//
// For every route x width (390, 1440) x theme (light, dark) it takes a full-page PNG named <route-slug>-<width>-<theme>.png.
// Routes: /, /upload, /settings, /nope (the 404), /dev/components (only when this is a dev server: a 404 there is skipped),
// /books/{id} for each book, and /books/{id}/read?edition=...&page=1 for each book with an edition (the edition id comes from the
// API, a GET). After Sources is opened in the reader, one more PNG: reader-<id8>-sources-<width>-<theme>.png.
//
// Checks, printed as PASS / FAIL lines (exit 1 on any FAIL):
//   first paint   with ps-theme stored and the OPPOSITE system scheme emulated, on the FIRST FRAME (sampled from the start of the
//                 document) and at DOMContentLoaded, <html data-theme> is the stored theme and the ground (the lowest opaque box at
//                 the top right corner of the viewport; <html> and <body> on their own when nothing else paints) is #F4EFE3 (light)
//                 or #0E1424 (dark); on the screens of the app frame, <body> itself is that paper too
//   overflow      nothing in main goes past the viewport sideways: every visible element in main is measured against both edges
//                 (not aria-hidden, not in a box meant to scroll sideways), as is the page itself; it does not trust scrollWidth
//                 alone, which is blind where main clips
//   the API       GET /books must answer and list every book asked for; with --fixture the "before drawing" book must have no edition
//                 and the Happy Prince book must be finished: status completed_with_failures (seed --state done) or complete (seed
//                 --state complete). Any other status FAILs with a line that names those two states. The number of hook checks
//                 that ran (listed next) must equal the number expected, so a check cannot pass by being skipped
//   the screens   the book page of a book with no edition has exactly one "Generate manga" button; a partial book has
//                 "Retry failed pages"; /upload has an input[type=file]; the reader has a "Sources" button and, once it is clicked,
//                 #source-drawer
//   orange        at most one button, link or [role=button] with the orange action fill (rgb(242, 107, 29), the --app-action token)
//                 per screen (hidden ones are not counted; decorative shapes are not buttons and are not counted; the component
//                 gallery shows every state of every part on one page and is not held to it)
//   focus         at 390x664 on the shelf and on each book page, every Tab stop (the browser has scrolled it into view) is clear of
//                 the fixed tab bar and of the book page's bottom bar; only Tab is pressed, never Enter or Space
//   the shelf     (shelfChecks in kit.mjs) every spine title shows all its lines and is whole or ends in "…"; a "Room for more" box on screen is 120 to 260 px wide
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
import { fixtureBooks, signInAs } from "./session.mjs";
import { errorBlock, shelfChecks, launchChrome } from "./kit.mjs";

// ids of the fixture (seed-fixture.ts): not secrets, stable across reseeds
const HAPPY = "1299c0bd0f84fc7722eeb820"; // the Happy Prince book: has an edition (seed --state done or complete)
const CIVIL = "fa51abc2f62e287bf07874c3"; // Civil Disobedience: parsed, never has an edition (the "before drawing" book)
const FIXTURE_BOOKS = [HAPPY, CIVIL];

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
const WEB = (opt("web") ?? process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/$/, "");
const API = (opt("api") ?? process.env.LOOK_API ?? "http://localhost:8000").replace(/\/$/, "");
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
// The hook checks below depend on this list, so a list that cannot be read, or a book that is not in it, is a FAIL: a run can
// never end with 0 FAIL by skipping a check.
const books = new Map();
let apiOk = false;
try {
  const list = await fixtureBooks(API);
  if (list) {
    apiOk = true;
    for (const b of list) books.set(b.id, b);
  } else fail(`GET ${API}/books did not give a list: the kind of each book is unknown, so the hook checks cannot run`);
} catch (e) {
  fail(`the API is not reachable at ${API} (${String(e).slice(0, 80)}): the kind of each book is unknown, so the hook checks cannot run`);
}
if (apiOk) {
  for (const id of bookIds) if (!books.has(id)) fail(`book ${id} is not in GET /books: its checks cannot run`);
  if (flag("fixture")) {
    const civil = books.get(CIVIL);
    const happy = books.get(HAPPY);
    check(!!civil && !civil.latest_edition, `fixture: the "before drawing" book (Civil Disobedience) has no edition${civil?.latest_edition ? " (it has one: reseed the fixture)" : ""}`);
    // --fixture needs the finished book: "done" (status completed_with_failures: the partial book, with "Retry failed pages") or
    // "complete". Any other state (cancelled, drawing, provider-stop, failed, review ...) would skip the "Retry failed pages" check
    // without a word, so it is a FAIL.
    const st = happy?.latest_edition?.status;
    check(
      st === "completed_with_failures" || st === "complete",
      `fixture: the Happy Prince book must be finished, but its status is ${st ? `"${st}"` : "no edition"}: seed --state done (the partial book) or --state complete`,
    );
  }
}
/** before: no edition; partial: finished with pages missing; edition: has one to open in the reader. */
function kindOf(id) {
  const b = books.get(id);
  if (!b) return { before: false, partial: false, edition: null };
  const e = b.latest_edition;
  return { before: !e, partial: !!e && e.status === "completed_with_failures", edition: e ? e.id : null };
}
// The hook checks (the screens' test hooks): how many must run per width x theme, from what the API says, and how many did.
const hooks = { ran: 0, perRun: 1 }; // 1: the file input of /upload
for (const id of bookIds) {
  const k = kindOf(id);
  hooks.perRun += (k.before ? 1 : 0) + (k.partial ? 1 : 0) + (k.edition ? 2 : 0); // Generate manga; Retry failed pages; Sources + its drawer
}
const hook = (cond, m) => {
  hooks.ran++;
  check(cond, m);
};

const browser = await launchChrome({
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
  await signInAs(ctx, "owner");
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
    // the theme attribute and the ground (the lowest opaque box at the top right corner), sampled on the FIRST FRAME (from the
    // start of the document) and at DOMContentLoaded
    const sample = () => {
      if (!document.documentElement) return null; // nothing to read yet: the check then FAILs, it cannot pass by being skipped
      const bg = (e) => getComputedStyle(e).backgroundColor;
      const opaque = (s) => !/rgba\(.*, 0\)$|transparent/.test(s);
      const stack = document.elementsFromPoint(innerWidth - 3, 3).filter((e) => e !== document.documentElement && e !== document.body);
      const boxes = stack.filter((e) => opaque(bg(e)));
      const lowest = boxes[boxes.length - 1];
      const ground = lowest ? bg(lowest) : document.body && opaque(bg(document.body)) ? bg(document.body) : bg(document.documentElement);
      return { theme: document.documentElement.getAttribute("data-theme"), ground, body: !!document.body };
    };
    requestAnimationFrame(() => {
      window.__firstFrame = sample();
    });
    document.addEventListener("DOMContentLoaded", () => {
      window.__firstPaint = sample();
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
      // Sideways overflow. scrollWidth alone is blind where main clips (overflow-x clip or hidden: the book page, /upload, the 404),
      // so every visible element in main is measured against the viewport: one that goes past either edge by more than 1 px is
      // listed, unless it is aria-hidden (decoration), inside an aria-hidden box, fixed (a bar), inside an SVG, or inside a box that
      // is meant to scroll sideways (overflow-x auto or scroll, such as the contents strip of Settings).
      const main = document.querySelector("main, [role=main]");
      const vw = document.documentElement.clientWidth;
      const cutOff = [];
      if (main) {
        for (const el of main.querySelectorAll("*")) {
          if (el.ownerSVGElement || el.closest("[aria-hidden='true']") || el.closest("[hidden]")) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden" || cs.position === "fixed") continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 1 || r.height <= 1) continue; // screen-reader-only text is 1 px
          if (r.right <= vw + 1 && r.left >= -1) continue;
          let scrolls = false;
          for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
            if (/^(auto|scroll)$/.test(getComputedStyle(a).overflowX)) scrolls = true;
          }
          if (scrolls) continue;
          cutOff.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/)[0] : ""} [${Math.round(r.left)}..${Math.round(r.right)}] in ${vw}`);
        }
      }
      return {
        orangeControls,
        token,
        cutOff: cutOff.slice(0, 6),
        cutOffCount: cutOff.length,
        shell: !!document.querySelector(".app-root"),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        hasMain: !!main,
        firstFrame: window.__firstFrame ?? null,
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

/** The page itself: the loading shape that stands before it is a <main> too, with aria-busy. A page that stays on it is a FAIL. */
const LOADED = 'main:not([aria-busy="true"])';

/** One screen: open it, check it, take the PNG. `extra(page, tag)` runs after the PNG (may add checks and PNGs of its own). */
async function screen(page, { slug, path, status = 200, ready = LOADED, prep, checks, extra, tag, theme, gallery = false }) {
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
  check(s.firstPaint?.theme === theme && s.firstPaint?.ground === PAPER[theme], `${label}: at DOMContentLoaded the ${theme} paper (data-theme ${s.firstPaint?.theme}, ground ${s.firstPaint?.ground})`);
  check(s.firstFrame?.theme === theme && s.firstFrame?.ground === PAPER[theme], `${label}: on the first frame the ${theme} paper (data-theme ${s.firstFrame?.theme}, ground ${s.firstFrame?.ground}, body there ${s.firstFrame?.body})`);
  if (s.shell) check(s.bodyBg === PAPER[theme], `${label}: <body> is the ${theme} paper (${s.bodyBg})`);
  if (!tokenChecked) {
    tokenChecked = true;
    check(s.token === ORANGE, `the --app-action token is ${ORANGE} (${s.token})`);
  }
  check(s.hasMain && s.cutOffCount === 0 && s.pageOverflow <= 0, `${label}: nothing in main goes past the viewport sideways (page ${s.pageOverflow}${s.cutOffCount ? `; ${s.cutOffCount} cut off: ${s.cutOff.join("; ")}` : ""})`);
  // the component gallery shows every state of every part on one page, by design: it is not a screen with one main action
  if (!gallery) check(s.orangeControls.length <= 1, `${label}: at most one orange control (${s.orangeControls.length}${s.orangeControls.length ? `: ${s.orangeControls.join(" | ")}` : ""})`);
  if (checks) await checks(page, s);
  // caret "initial": the default hides the caret with a style put into the page, which can land before hydration and make React report a
  // mismatch that is the script's own. Hydration is not certain here, so the page is left as it is
  await page.screenshot({ path: join(OUT, `${slug}-${tag}.png`), fullPage: true, animations: "disabled", caret: "initial" });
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
    page.on("pageerror", (e) => errors.push(`page error: ${e}`));
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource|404/.test(m.text())) errors.push(`console error: ${m.text()}`);
    });
    const common = { tag, theme };

    await screen(page, {
      ...common,
      slug: "shelf",
      path: "/shelf",
      ready: "[data-vol]",
      checks: async (p) => {
        const problems = await shelfChecks(p, `shelf ${tag}`);
        check(problems.length === 0, `shelf ${tag}: spine titles are whole or end in "…", Room for more is 120 to 260 px${problems.length ? ` (${problems.join("; ")})` : ""}`);
      },
    });
    await screen(page, {
      ...common,
      slug: "upload",
      path: "/upload",
      checks: (p, s) => hook(s.fileInputs >= 1, `upload ${tag}: has an input[type=file] (${s.fileInputs})`),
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
        checks: async (p) => {
          if (k.before) {
            const n = await visibleButtons(p, /Generate manga/i);
            hook(n === 1, `book-${id8} ${tag}: no edition, exactly one "Generate manga" button (${n})`);
          }
          if (k.partial) {
            const n = await visibleButtons(p, /Retry failed pages/i);
            hook(n === 1, `book-${id8} ${tag}: partial, one "Retry failed pages" button (${n})`);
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
            hook(n >= 1, `reader-${id8} ${tag}: has a "Sources" button (${n})`);
          },
          extra: async (p, t) => {
            // Sources is free: it opens a drawer and sends nothing
            const b = p.getByRole("button", { name: "Sources", exact: true }).first();
            if ((await b.count()) === 0) return hook(false, `reader-${id8} ${t}: no "Sources" button to open the drawer with`);
            if (PAID.test((await b.textContent()) ?? "")) return fail(`reader-${id8} ${t}: the Sources button reads like a paid control: not clicked`);
            await b.click();
            const opened = await p.waitForSelector("#source-drawer", { timeout: 10000 }).then(() => true, () => false);
            hook(opened, `reader-${id8} ${t}: Sources opens #source-drawer`);
            await p.waitForTimeout(500);
            const s = await readScreen(p);
            check(s.orangeControls.length <= 1, `reader-${id8} ${t} (Sources open): at most one orange control (${s.orangeControls.length})`);
            await p.screenshot({ path: join(OUT, `reader-${id8}-sources-${t}.png`), fullPage: true, animations: "disabled", caret: "initial" });
          },
        });
      }
    }
    for (const e of errorsOf.get(page)) fail(`${tag}:${errorBlock([e])}`);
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

await focusUnderBars("shelf", "/shelf");
for (const id of bookIds) await focusUnderBars(`book-${id.slice(0, 8)}`, `/books/${id}`);

await browser.close();
console.log(`\nscreens written to ${OUT}`);
console.log(`requests other than GET / HEAD attempted: ${attempts.length}`);
check(attempts.length === 0, "zero requests other than GET / HEAD were attempted");
const hooksExpected = hooks.perRun * 4; // 2 widths x 2 themes
check(hooks.ran === hooksExpected, `hook checks run: ${hooks.ran} of ${hooksExpected} expected (${hooks.perRun} per width and theme)`);
console.log(`${lines.filter((l) => l.startsWith("PASS")).length} PASS, ${fails} FAIL`);
process.exit(fails ? 1 : 0);
