// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh` (README-local.md); no seeding needed.
// Then: `node scripts/look/edge-check.mjs` from the repo root. It reseeds the fixture itself (drawing, complete, cancelled)
// and leaves it in "complete". Env: LOOK_URL (default http://127.0.0.1:3100), LOOK_API (http://127.0.0.1:8000), LOOK_OUT.
//
// Edge cases of picking a volume up, at 1440x900 and 390x844:
//  (a) a link out of the dialog leaves the page unlocked and the shell live; Back returns to a live shelf;
//  (b) a poll takes the picked book off the shelf: the volume is put away by itself, focus goes to the stand's tab stop, and
//      it does not reopen when the book comes back; (b2) the shelf empties: the dialog goes, the page is live again;
//  (c) the picked book finishes while it is out (drawing -> complete): focus stays inside the dialog;
//  (d) the picked book stops while it is out (drawing -> cancelled): the first action becomes a button, focus goes to it;
//  (e) a held Enter on a spine opens it but its repeats press nothing (tried on a finished book: its first action is Read).
// Never presses Resume drawing / Generate manga / Retry failed pages: any POST to the API fails the run and is aborted.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WEB = process.env.LOOK_URL ?? "http://127.0.0.1:3100";
const API = process.env.LOOK_API ?? "http://127.0.0.1:8000";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "edge") + "/";
mkdirSync(OUT, { recursive: true });

// the fixture's books (frontend/scripts/seed-fixture.ts)
const PRINCE = "1299c0bd0f84fc7722eeb820";
const CIVIL = "fa51abc2f62e287bf07874c3";

const res = [];
const check = (c, m) => res.push((c ? "ok   " : "FAIL ") + m);

function seed(state) {
  execFileSync(join(ROOT, "apps/agent-worker/node_modules/.bin/tsx"), ["frontend/scripts/seed-fixture.ts", "--storage", join(ROOT, "storage"), "--state", state], {
    cwd: ROOT,
    stdio: "ignore",
  });
}

const browser = await chromium.launch({ channel: "chrome", headless: true });

async function open(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: "light" });
  await ctx.addInitScript(() => localStorage.setItem("ps-theme", "light"));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const filter = { drop: null }; // null, a book id, or "all"
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      check(false, `POST attempted ${req.url()}`);
      return route.abort();
    }
    if (filter.drop && req.method() === "GET" && new URL(req.url()).pathname === "/books") {
      const r = await route.fetch();
      const list = filter.drop === "all" ? [] : (await r.json()).filter((b) => b.id !== filter.drop);
      return route.fulfill({ response: r, json: list });
    }
    return route.continue();
  });
  return { ctx, page, errors, filter };
}

async function shelf(page) {
  await page.goto(WEB + "/", { waitUntil: "networkidle" }).catch(() => {});
  await page.waitForSelector("[data-stop]");
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
}

const state = (page) =>
  page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]');
    const a = document.activeElement;
    return {
      overflow: document.documentElement.style.overflow,
      inert: !!document.querySelector(".app-root")?.hasAttribute("inert"),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      path: location.pathname,
      onBody: a === document.body,
      inDialog: !!(d && a && d.contains(a)),
      active: a ? `${a.tagName.toLowerCase()} "${(a.textContent ?? "").trim().slice(0, 30)}"` : null,
      stop: a?.getAttribute("data-stop") ?? null,
      tab: a?.getAttribute("tabindex") ?? null,
      inStand: !!a?.closest("[data-stand]"),
      inMain: !!a?.closest("#main"),
      actions: d ? Array.from(d.querySelectorAll("[data-actions] a, [data-actions] button")).map((b) => b.textContent.trim()) : [],
    };
  });

/** Pick up a volume and wait for the cover to land (focus on the first action). */
async function pickUp(page, id) {
  await page.locator(`[data-vol="${id}"]`).click();
  await page.waitForSelector('[role="dialog"]');
  await page.waitForTimeout(900);
}

/** Wait (up to 12 s: the shelf polls every 4 s while a book is drawing) until the dialog's actions are `want`. */
async function waitForActions(page, want) {
  for (let i = 0; i < 24; i++) {
    const s = await state(page);
    if (s.actions.join("|") === want.join("|")) return s;
    await page.waitForTimeout(500);
  }
  return state(page);
}

for (const [w, h] of [
  [1440, 900],
  [390, 844],
]) {
  seed("drawing");
  const { ctx, page, errors, filter } = await open(w, h);

  // (a) a link out of the dialog
  await shelf(page);
  await pickUp(page, PRINCE);
  await page.getByRole("link", { name: "See progress" }).click();
  await page.waitForURL(`**/books/${PRINCE}`);
  await page.waitForTimeout(800);
  let s = await state(page);
  check(s.path === `/books/${PRINCE}` && s.dialogs === 0, `${w} (a) See progress opens the book page, the dialog is gone (${s.path})`);
  check(s.overflow === "" && !s.inert, `${w} (a) after the route change the page is unlocked and the shell live`);
  await page.goBack();
  await page.waitForSelector("[data-stop]");
  await page.waitForTimeout(500);
  s = await state(page);
  check(s.path === "/" && s.dialogs === 0 && s.overflow === "" && !s.inert, `${w} (a) Back returns to a live shelf with no dialog`);

  // (b) the poll takes the picked book off the shelf, then brings it back
  await shelf(page);
  await pickUp(page, CIVIL);
  filter.drop = CIVIL;
  await page.waitForFunction((id) => !document.querySelector(`[data-vol="${id}"]`), CIVIL, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(300);
  s = await state(page);
  check(s.dialogs === 0, `${w} (b) the book left the shelf: the volume is put away by itself`);
  check(s.overflow === "" && !s.inert, `${w} (b) unlocked, shell live`);
  check(s.inStand && s.tab === "0", `${w} (b) focus went to the stand's tab stop (${s.active})`);
  await page.screenshot({ path: `${OUT}b-gone-${w}.png` });
  filter.drop = null;
  await page.waitForFunction((id) => !!document.querySelector(`[data-vol="${id}"]`), CIVIL, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(600);
  s = await state(page);
  const back = await page.evaluate((id) => !!document.querySelector(`[data-vol="${id}"]`), CIVIL);
  check(back && s.dialogs === 0, `${w} (b) the book came back on the next poll; the dialog did not reopen uninvited`);

  // (b2) the shelf empties while a volume is out
  await shelf(page);
  await pickUp(page, CIVIL);
  filter.drop = "all";
  await page.waitForFunction(() => !document.querySelector("[data-stand] [data-stop]"), null, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(300);
  s = await state(page);
  check(s.dialogs === 0 && s.overflow === "" && !s.inert, `${w} (b2) an empty shelf: the dialog is gone, the page live`);
  check(!s.onBody && s.inMain, `${w} (b2) focus is on the empty shelf (${s.active})`);
  await page.screenshot({ path: `${OUT}b2-empty-${w}.png` });
  filter.drop = null;

  // (c) the picked book finishes while it is out: the links update in place, focus stays inside
  await shelf(page);
  await pickUp(page, PRINCE);
  s = await state(page);
  check(s.inDialog && s.actions.join("|") === "See progress|Read page 1", `${w} (c) drawing: focus on the first action (${s.active})`);
  seed("complete");
  s = await waitForActions(page, ["Read", "Book page"]);
  check(s.actions.join("|") === "Read|Book page", `${w} (c) after the poll the actions are the finished ones (${s.actions.join(", ")})`);
  check(s.inDialog && !s.onBody, `${w} (c) focus stayed inside the dialog (${s.active})`);
  await page.screenshot({ path: `${OUT}c-finished-while-out-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  s = await state(page);
  check(s.dialogs === 0 && s.stop === PRINCE, `${w} (c) Esc still puts it back onto its spine`);

  // (d) the picked book stops while it is out: the first action becomes a button, focus moves to it (nothing is pressed)
  seed("drawing");
  await shelf(page);
  await pickUp(page, PRINCE);
  seed("cancelled");
  s = await waitForActions(page, ["Resume drawing", "Read the drawn pages"]);
  check(s.actions.join("|") === "Resume drawing|Read the drawn pages", `${w} (d) after the poll the actions are the stopped ones`);
  check(s.inDialog && !s.onBody, `${w} (d) focus did not fall to <body>: it is on the first action (${s.active})`);
  await page.screenshot({ path: `${OUT}d-stopped-while-out-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  s = await state(page);
  check(s.dialogs === 0 && s.stop === PRINCE, `${w} (d) Esc puts it back onto its spine`);

  // (e) a held Enter: the first press picks the volume up, the repeats press nothing
  seed("complete");
  await shelf(page);
  await page.evaluate((id) => document.querySelector(`[data-vol="${id}"]`).focus(), PRINCE);
  await page.keyboard.down("Enter");
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(50);
    await page.keyboard.down("Enter"); // repeat: true, like a held key
  }
  await page.keyboard.up("Enter");
  await page.waitForTimeout(400);
  s = await state(page);
  check(s.dialogs === 1 && s.path === "/", `${w} (e) held Enter for 1.5 s: the volume is out and no action ran (${s.path})`);
  check(s.inDialog && s.active?.includes("Read"), `${w} (e) focus landed on the first action (${s.active})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  check(errors.length === 0, `${w} no page errors ${errors.join(" | ")}`);
  await ctx.close();
}
await browser.close();
console.log(res.join("\n"));
const failed = res.some((r) => r.startsWith("FAIL"));
console.log(failed ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED");
console.log(`screenshots: ${OUT}`);
process.exitCode = failed ? 1 : 0;
