// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md).
// Then, from the repo root: `node scripts/look/book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced]`.
// Env: LOOK_URL (default http://127.0.0.1:3100), LOOK_OUT (screenshots; default the temp dir).
//
// Opens the book page at 1440x900 and 390x844, light and dark, takes a viewport and a full-page screenshot of each, and
// checks: the page shows the expected state (main[data-state]); no sideways scroll; exactly one visible button with
// "Generate manga" in the states that have it (before, choose, and reading, where it is off) and none in the others; at most one orange control;
// "Retry failed pages" and the words "could not be drawn" when pages are missing (partial); on a phone the bottom bar sits
// above the tab bar and the raised Make circle covers none of its buttons or its status line; every link to the reader has
// the shape /books/{id}/read?edition=...&page=...; no console errors.
// --choose presses the quiet "Draw only part of the book" first (it opens the chooser: no request is made).
// --arrive seeds --state drawing-start, opens the page, then seeds --state drawing: page 1 arrives while the page is open
// (the PAGE 1 IS READY! moment). It reseeds before every page it opens. With --reduced the burst must not move.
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
const WEB = process.env.LOOK_URL ?? "http://127.0.0.1:3100";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });
if (!/^[0-9a-f]{24}$/.test(bookId)) throw new Error("usage: book-check.mjs <label> <bookId> --expect <state> [--choose] [--arrive] [--reduced]");
if (!expect) throw new Error("--expect <state> is required");

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
const fail = (msg) => results.push("FAIL " + msg);
const ok = (msg) => results.push("ok   " + msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

/** The fixture seed (it only ever writes the fixture database; its Python side refuses any other). */
function seed(state) {
  const r = spawnSync(join(REPO, "apps/agent-worker/node_modules/.bin/tsx"), ["frontend/scripts/seed-fixture.ts", "--storage", join(REPO, "storage"), "--state", state], {
    cwd: REPO,
    env: { ...process.env, _ZO_DOCTOR: "0" },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`seed ${state} failed: ${r.stderr.slice(0, 400)}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const sizes = [
  [1440, 900],
  [390, 844],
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
    const barItems = bar ? Array.from(bar.querySelectorAll("a, button, [role=status]")).filter(visible).map((el) => ({ text: el.textContent.trim().slice(0, 40), ...rect(el) })) : [];
    return {
      state: document.querySelector("main")?.getAttribute("data-state") ?? null,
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

for (const theme of ["light", "dark"]) {
  for (const [w, h] of sizes) {
    const tag = `${w}-${theme}${reduced ? "-reduced" : ""}`;
    if (arrive) seed("drawing-start");
    const { ctx, page, errors } = await openPage(theme, w, h);
    await page.goto(`${WEB}/books/${bookId}`, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForSelector("main[data-state]");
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
