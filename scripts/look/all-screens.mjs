// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed `--state done` (README-local.md).
// From the repo root: `node scripts/look/all-screens.mjs <outDir>` (the folder is made when it is not there).
// Env: LOOK_URL (default http://localhost:3100); LOOK_ONLY (a regular expression: only the screens whose name matches).
//
// Takes one screenshot of every screen at 1440x900 and 390x844, light and dark, with animations disabled and reduced motion on,
// so two runs of the same code give the same pixels (compare them with compare-shots.mjs). Screens: the shelf, the shelf with a volume
// picked up (the click only opens the dialog), /upload, /settings, /welcome, /nope (the 404), the book page of the Happy Prince book
// (seeded `done`: the partial state) and of Civil Disobedience (before drawing), the reader on a middle page and with Sources open,
// the PDF source viewer, and /dev/components. Fixed ids are the fixture's (README-local.md); they are not secrets.
// Never clicks a paid control. Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser,
// counted, and fails the run.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");
import { errorText } from "./kit.mjs";
import { signInAs } from "./session.mjs";

const out = process.argv[2];
if (!out) throw new Error("usage: all-screens.mjs <outDir>");
const OUT = resolve(out);
mkdirSync(OUT, { recursive: true });
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const ONLY = process.env.LOOK_ONLY ? new RegExp(process.env.LOOK_ONLY) : null;
const HAPPY = "1299c0bd0f84fc7722eeb820";
const CIVIL = "fa51abc2f62e287bf07874c3";
const EDITION = "8bd807c518ebcbba9dc61bee";

const attempts = [];
const problems = [];
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  // software raster on one thread, no LCD text, no font hinting: two runs of the same code give the same pixels
  args: ["--disable-gpu", "--num-raster-threads=1", "--disable-lcd-text", "--font-render-hinting=none", "--disable-partial-raster"],
});
const sizes = [
  ["1440", 1440, 900],
  ["390", 390, 844],
];

const settle = async (page) => {
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
  // fonts loaded, lazy images asked for by a scroll to the bottom and back, every image decoded: a tall page is then rastered once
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
  await page.waitForTimeout(700);
};

// the reader draws the manga page inside a shadow root; wait for it, then let the camera settle
const READER = '[aria-roledescription="manga page"]';
const readerSettle = async (p) => {
  await p
    .waitForFunction(() => Array.from(document.querySelectorAll("div")).some((d) => d.shadowRoot && d.shadowRoot.querySelector("svg")), null, { timeout: 20000 })
    .catch(() => problems.push("reader: no drawn page showed"));
  await p.waitForTimeout(1000);
};

/** One screen: open the url, wait for `ready` (a selector), run `prep`, take the shot. */
async function shot(page, name, tag, url, { ready = "main", full = true, prep } = {}) {
  if (ONLY && !ONLY.test(name)) return;
  const resp = await page.goto(WEB + url, { waitUntil: "load", timeout: 30000 });
  if (!resp) problems.push(`${name}: no response`);
  try {
    await page.waitForSelector(ready, { timeout: 15000 });
  } catch {
    problems.push(`${name} ${tag}: "${ready}" never showed`);
  }
  await settle(page);
  if (prep) await prep(page);
  await settle(page);
  await page.screenshot({ path: join(OUT, `${name}-${tag}.png`), fullPage: full, animations: "disabled" });
}

for (const theme of ["light", "dark"]) {
  for (const [wl, w, h] of sizes) {
    const tag = `${wl}-${theme}`;
    const ctx = await browser.newContext({
      viewport: { width: w, height: h },
      colorScheme: theme,
      reducedMotion: "reduce",
      deviceScaleFactor: 1,
      serviceWorkers: "block",
    });
    // before any page exists: nothing but GET and HEAD leaves the browser, to any host
    ctx.on("requestfinished", (req) => {
      if (req.method() !== "GET" && req.method() !== "HEAD") problems.push(`a ${req.method()} reached the network: ${req.url()}`);
    });
    await ctx.route("**/*", (route) => {
      const req = route.request();
      if (req.method() !== "GET" && req.method() !== "HEAD") {
        attempts.push(`${req.method()} ${req.url()}`);
        problems.push(`a ${req.method()} was attempted (aborted): ${req.url()}`);
        return route.abort();
      }
      return route.continue();
    });
    await signInAs(ctx, "owner");
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem("ps-theme", t);
      } catch {}
    }, theme);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => problems.push(`${tag}: page error ${errorText(e)}`));

    await shot(page, "shelf", tag, "/", { ready: "[data-vol]" });
    // a click that only opens the dialog (no request); never any button inside it
    await shot(page, "shelf-picked", tag, "/", {
      ready: "[data-vol]",
      full: false,
      prep: async (p) => {
        await p.locator(`[data-vol="${HAPPY}"]`).click();
        await p.waitForSelector('[role="dialog"]', { timeout: 10000 });
        await p.waitForTimeout(800);
      },
    });
    await shot(page, "upload", tag, "/upload");
    await shot(page, "settings", tag, "/settings");
    await shot(page, "welcome", tag, "/welcome");
    await shot(page, "nope", tag, "/nope");
    await shot(page, "book-partial", tag, `/books/${HAPPY}`);
    await shot(page, "book-before", tag, `/books/${CIVIL}`);
    await shot(page, "reader-page3", tag, `/books/${HAPPY}/read?edition=${EDITION}&page=3`, { ready: READER, full: false, prep: readerSettle });
    await shot(page, "reader-sources", tag, `/books/${HAPPY}/read?edition=${EDITION}&page=3`, {
      ready: READER,
      full: false,
      prep: async (p) => {
        await readerSettle(p);
        await p.getByRole("button", { name: "Sources", exact: true }).first().click();
        await p.waitForSelector("#source-drawer", { timeout: 10000 });
        await p.waitForTimeout(500);
      },
    });
    await shot(page, "source-viewer", tag, `/books/${HAPPY}/source?page=3`, {
      full: false,
      prep: async (p) => {
        await p.waitForSelector("img", { timeout: 15000 }).catch(() => {});
        await p.waitForTimeout(800);
      },
    });
    await shot(page, "dev-components", tag, "/dev/components");
    await ctx.close();
  }
}
await browser.close();
console.log(`screens written to ${OUT}`);
console.log(`requests other than GET / HEAD attempted: ${attempts.length}`);
for (const p of problems) console.log("PROBLEM " + p);
process.exit(problems.length || attempts.length ? 1 : 0);
