// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, seeded once (README-local.md).
// Then: `node scripts/look/edge-check.mjs` from the repo root. Before it reseeds anything it asks the API for the books and
// stops unless every one is a fixture book (and the fixture's always-there book is among them): it never reseeds a real
// shelf. It reseeds the fixture itself (drawing, complete, cancelled) and leaves it in "complete".
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (http://localhost:8000), LOOK_OUT.
//
// Edge cases of picking a volume up, at 1440x900 and 390x844:
//  (a) a link out of the dialog leaves the page unlocked and the shell live; Back returns to a live shelf;
//  (b) a poll takes the picked book off the shelf: the volume is put away by itself, focus goes to the stand's tab stop, and
//      it does not reopen when the book comes back; (b2) the shelf empties: the dialog goes, the page is live again;
//  (c) the picked book finishes while it is out (drawing -> complete): focus stays inside the dialog;
//  (d) the picked book stops while it is out (drawing -> cancelled): Resume drawing (a paid run) takes the place of See
//      progress; focus goes to the dialog itself, never onto Resume drawing;
//  (e) a held Enter on a spine opens it but its repeats press nothing (tried on a finished book: its first action is Read);
//  (f) swap then press: right after Resume drawing replaces See progress, an Enter and a click where See progress was;
//  (g) Esc then Enter on a stopped book (focus on Resume drawing), and Put back then a click where it was;
//  (h) a held Enter on a stopped book's spine;
//  (j) a click on Resume drawing with no press begun on it (element.click() from the page, after the time window): refused,
//      and the status line says "Press again to resume drawing.";
//  (k) the deliberate second press: 500 ms after (j)'s line, a second element.click() is taken (as a screen reader's would
//      be). Its POST is aborted in the browser by the route below and never reaches the API; the case expects exactly that
//      one attempt, to the fixture edition's resume URL, and the dialog's notice (the aborted request got no answer, so the notice
//      says that we could not confirm that the drawing resumed, not that it did not);
//  (l) a real press that began inside the time window and ended after it (mouse down at ~720 ms, up at ~1120 ms): refused;
//  (m) two quick real taps across the window (~780 ms, then ~1040 ms, under 400 ms apart): both refused;
//  and in (j) and (l): the Resume drawing button does not move when the status line appears.
// The timing of (l) and (m) is measured in the page (from when the dialog appeared) and checked, so a run that misses it
// fails instead of passing for the wrong reason.
//  (i) a double click on a spine (the second click lands on the scrim) and a click on the panel before it shows.
// (f), (g), (h), (j), (l) and (m) deliberately try to press Resume drawing at moments it must refuse: each asserts that no request was
// attempted. Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted (the
// route is on the browser context before any page exists; service workers are blocked). The run passes only if the attempts
// are exactly the ones (k) expects, and none of them finished on the network.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");
import { signInAs } from "./session.mjs";
import { errorBlock } from "./kit.mjs";
import { seedTargetProblem } from "./lib.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const API = process.env.LOOK_API ?? "http://localhost:8000";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "edge") + "/";
mkdirSync(OUT, { recursive: true });

// the fixture's books (frontend/scripts/seed-fixture.ts): stable ids
const PRINCE = "1299c0bd0f84fc7722eeb820";
const CIVIL = "fa51abc2f62e287bf07874c3";
const UNREADABLE = "8b43e0e8120d99d1aed9105b";
const PRINCE_EDITION = "8bd807c518ebcbba9dc61bee";
const FIXTURE_IDS = new Set([PRINCE, CIVIL, UNREADABLE]);

const res = [];
const check = (c, m) => res.push((c ? "ok   " : "FAIL ") + m);
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
/** The attempts the run expects: one per (k), the deliberate second press. */
const expected = [];
/** Requests other than GET / HEAD that finished on the network (must stay empty: an aborted request only fails). */
const reached = [];

// aimed at another stack without its database: stop before the first reseed (a seed would write the first stack's data)
if (seedTargetProblem(process.env)) {
  console.error(seedTargetProblem(process.env));
  process.exit(2);
}

// Is this the fixture stack? Only its books, by their stable ids, and its always-there book among them. Anything else (a
// real shelf, an empty database, no answer) stops the run before the first reseed.
{
  let ids = null;
  try {
    const r = await fetch(`${API}/books`, { headers: { accept: "application/json" } });
    const list = r.ok ? await r.json() : null;
    ids = Array.isArray(list) ? list.map((b) => b?.id) : null;
  } catch {
    ids = null;
  }
  const strangers = ids ? ids.filter((id) => !FIXTURE_IDS.has(id)) : [];
  if (!ids || strangers.length > 0 || !ids.includes(CIVIL)) {
    console.error(
      !ids
        ? `edge-check: no book list from ${API}/books; start the fixture stack and seed it first. Nothing was reseeded.`
        : strangers.length > 0
          ? `edge-check: ${API} has books that are not the fixture's (${strangers.length}); refusing to reseed it.`
          : `edge-check: ${API} does not hold the fixture (its always-there book is missing); refusing to reseed it.`,
    );
    process.exit(1);
  }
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

/** The fixture seed: seed-run.mjs gives it a 90 s limit and one more try (a plain line, and exit 1, when it fails twice). */
function seed(state) {
  execFileSync(process.execPath, [join(ROOT, "scripts/look/seed-run.mjs"), "--state", state], { cwd: ROOT, env: process.env, stdio: ["ignore", "inherit", "inherit"], timeout: 400000 });
}

const browser = await chromium.launch({ channel: "chrome", headless: true });

async function open(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: "light", serviceWorkers: "block" });
  const filter = { drop: null }; // null, a book id, or "all"
  // nothing but GET and HEAD leaves the browser, to any host: the route is on the context before any page exists, so it
  // covers every page and frame from the first request
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") reached.push(`${req.method()} ${req.url()}`);
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${req.url()}`);
      return route.abort();
    }
    if (filter.drop && req.url().startsWith(API) && new URL(req.url()).pathname === "/books") {
      const r = await route.fetch();
      const list = filter.drop === "all" ? [] : (await r.json()).filter((b) => b.id !== filter.drop);
      return route.fulfill({ response: r, json: list });
    }
    return route.continue();
  });
  await signInAs(ctx, "owner");
  await ctx.addInitScript(() => localStorage.setItem("ps-theme", "light"));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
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
      onDialog: !!(d && a === d),
      onResume: !!(a && a.closest("[data-actions]") && /Resum/.test(a.textContent ?? "")),
      active: a ? `${a.tagName.toLowerCase()} "${(a.textContent ?? "").trim().slice(0, 30)}"` : null,
      stop: a?.getAttribute("data-stop") ?? null,
      tab: a?.getAttribute("tabindex") ?? null,
      inStand: !!a?.closest("[data-stand]"),
      inMain: !!a?.closest("#main"),
      actions: d ? Array.from(d.querySelectorAll("[data-actions] a, [data-actions] button")).map((b) => b.textContent.trim()) : [],
      status: d?.querySelector('[role="status"][data-status]')?.textContent?.trim() ?? null,
      alert: d?.querySelector('[role="alert"]')?.textContent?.trim() ?? null,
    };
  });

/** Pick up a volume and wait for the cover to land (focus on the first action). */
async function pickUp(page, id) {
  await page.locator(`[data-vol="${id}"]`).click();
  await page.waitForSelector('[role="dialog"]');
  await page.waitForTimeout(900);
}

/** Record, in the page, when the dialog appears and every pointerdown / pointerup (performance.now()). */
const armProbe = (page) =>
  page.evaluate(() => {
    const p = (window.__probe = { dialogAt: null, downs: [], ups: [] });
    new MutationObserver((_, obs) => {
      if (!document.querySelector('[role="dialog"]')) return;
      p.dialogAt = performance.now();
      obs.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener("pointerdown", () => p.downs.push(performance.now()), true);
    document.addEventListener("pointerup", () => p.ups.push(performance.now()), true);
  });

/** Wait until `ms` after the dialog appeared (no wait if that is past). */
async function until(page, ms) {
  const elapsed = await page.evaluate(() => performance.now() - window.__probe.dialogAt);
  if (ms > elapsed) await page.waitForTimeout(ms - elapsed);
}

/** The pointer downs and ups since the dialog appeared, in ms after it. */
const presses = (page) =>
  page.evaluate(() => {
    const p = window.__probe;
    const after = (list) => list.filter((x) => x > p.dialogAt).map((x) => Math.round(x - p.dialogAt));
    return { downs: after(p.downs), ups: after(p.ups) };
  });

const sameBox = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const LINE = "Press again to resume drawing.";

/** The number of attempted requests since `from` (each was aborted). */
const tried = (from) => attempts.length - from;

/** Wait until the dialog offers Resume drawing (checked every frame, so the next step runs right after the swap). */
const waitForResume = (page) =>
  page
    .waitForFunction(() => Array.from(document.querySelectorAll('[role="dialog"] [data-actions] button')).some((b) => /Resume drawing/.test(b.textContent ?? "")), null, {
      polling: "raf",
      timeout: 12000,
    })
    .then(() => true)
    .catch(() => false);

/** Hold Enter on what has focus for about 1.5 s (the repeats come with repeat: true, like a held key). */
async function holdEnter(page) {
  await page.keyboard.down("Enter");
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(50);
    await page.keyboard.down("Enter");
  }
  await page.keyboard.up("Enter");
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
  await ownerStill(page, `${w} (c)`);
  s = await waitForActions(page, ["Read", "Book page"]);
  check(s.actions.join("|") === "Read|Book page", `${w} (c) after the poll the actions are the finished ones (${s.actions.join(", ")})`);
  check(s.inDialog && !s.onBody, `${w} (c) focus stayed inside the dialog (${s.active})`);
  await page.screenshot({ path: `${OUT}c-finished-while-out-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  s = await state(page);
  check(s.dialogs === 0 && s.stop === PRINCE, `${w} (c) Esc still puts it back onto its spine`);

  // (d) the picked book stops while it is out: Resume drawing takes See progress's place; focus goes to the dialog itself
  seed("drawing");
  await ownerStill(page, `${w} (d) before`);
  await shelf(page);
  await pickUp(page, PRINCE);
  seed("cancelled");
  await ownerStill(page, `${w} (d)`);
  s = await waitForActions(page, ["Resume drawing", "Read the drawn pages"]);
  check(s.actions.join("|") === "Resume drawing|Read the drawn pages", `${w} (d) after the poll the actions are the stopped ones`);
  check(s.inDialog && !s.onBody, `${w} (d) focus did not fall to <body>: it is in the dialog (${s.active})`);
  check(s.onDialog && !s.onResume, `${w} (d) focus is on the dialog itself, not on Resume drawing (${s.active})`);
  await page.screenshot({ path: `${OUT}d-stopped-while-out-${w}.png` });
  let from = attempts.length;
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter"); // long after the swap: focus is on the dialog, so Enter presses nothing
  await page.waitForTimeout(300);
  s = await state(page);
  check(tried(from) === 0 && s.dialogs === 1 && s.path === "/", `${w} (d) a later Enter on the dialog presses nothing (${tried(from)})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  s = await state(page);
  check(s.dialogs === 0 && s.stop === PRINCE, `${w} (d) Esc puts it back onto its spine`);

  // (f) swap then press: an Enter, then a click on the spot where See progress was, right after Resume drawing appears
  seed("drawing");
  await ownerStill(page, `${w} (f) before`);
  await shelf(page);
  await pickUp(page, PRINCE);
  s = await state(page);
  check(s.active?.includes("See progress"), `${w} (f) before: focus on See progress (${s.active})`);
  const spot = await page.locator('[role="dialog"] [data-actions] > *').first().boundingBox();
  from = attempts.length;
  seed("cancelled");
  await ownerStill(page, `${w} (f)`);
  const swapped = await waitForResume(page);
  const t0 = Date.now();
  s = await state(page);
  check(swapped && s.onDialog && !s.onResume, `${w} (f) at the swap focus went to the dialog, not to Resume drawing (${s.active})`);
  await page.keyboard.press("Enter"); // meant for See progress
  if (spot) await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2); // a click meant for it
  const within = Date.now() - t0;
  await page.waitForTimeout(150);
  s = await state(page);
  check(within < 400, `${w} (f) both presses came within 400 ms of the swap (${within} ms)`);
  check(tried(from) === 0, `${w} (f) Enter and a click right after the swap: no request attempted (${tried(from)})`);
  check(s.status === "Press again to resume drawing.", `${w} (f) the refused click says so in the status line ("${s.status}")`);
  check(s.dialogs === 1 && s.path === "/" && !s.active?.includes("Resuming"), `${w} (f) the volume is still out, not resuming (${s.active})`);
  await page.screenshot({ path: `${OUT}f-swap-then-press-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (g) Esc then Enter on a stopped book, with focus on Resume drawing (the guard long open)
  await shelf(page);
  await pickUp(page, PRINCE);
  await page.waitForTimeout(400);
  s = await state(page);
  check(s.onResume, `${w} (g) before: focus on Resume drawing (${s.active})`);
  from = attempts.length;
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  s = await state(page);
  check(tried(from) === 0, `${w} (g) Esc then Enter: no request attempted (${tried(from)})`);
  check(s.dialogs === 0 && s.stop === PRINCE && s.path === "/", `${w} (g) the volume is back, focus on its spine (${s.active})`);
  // Put back, then a click on the spot where Resume drawing was, during the flight back
  await pickUp(page, PRINCE);
  await page.waitForTimeout(400);
  const resumeSpot = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  from = attempts.length;
  await page.getByRole("button", { name: "Put back" }).click();
  if (resumeSpot) await page.mouse.click(resumeSpot.x + resumeSpot.width / 2, resumeSpot.y + resumeSpot.height / 2);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  s = await state(page);
  check(tried(from) === 0, `${w} (g) Put back, then a click where Resume drawing was and Enter: no request attempted (${tried(from)})`);
  check(s.dialogs === 0 && s.path === "/", `${w} (g) the volume is back on the shelf`);

  // (h) a held Enter on a stopped book's spine: it comes out, Resume drawing is not pressed
  await shelf(page);
  await page.evaluate((id) => document.querySelector(`[data-vol="${id}"]`).focus(), PRINCE);
  from = attempts.length;
  await holdEnter(page);
  await page.waitForTimeout(400);
  s = await state(page);
  check(tried(from) === 0, `${w} (h) held Enter for 1.5 s on a stopped spine: no request attempted (${tried(from)})`);
  check(s.dialogs === 1 && s.path === "/" && !s.active?.includes("Resuming"), `${w} (h) the volume is out and not resuming (${s.active})`);
  await page.screenshot({ path: `${OUT}h-held-enter-stopped-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (j) a click with no press begun on the button (a synthetic click), long after the time window: refused, and said so
  await shelf(page);
  await pickUp(page, PRINCE);
  await page.waitForTimeout(600);
  s = await state(page);
  check(s.status === "", `${w} (j) before: the status line is empty ("${s.status}")`);
  const boxBefore = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  from = attempts.length;
  const clicked = await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('[role="dialog"] [data-actions] button')).find((x) => /Resume drawing/.test(x.textContent ?? ""));
    b?.click();
    return !!b;
  });
  await page.waitForTimeout(300);
  s = await state(page);
  check(clicked, `${w} (j) element.click() was dispatched on Resume drawing`);
  check(tried(from) === 0, `${w} (j) a click with no press begun on the button: no request attempted (${tried(from)})`);
  check(s.status === "Press again to resume drawing.", `${w} (j) the status line says "Press again to resume drawing." ("${s.status}")`);
  const boxAfter = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  check(sameBox(boxBefore, boxAfter), `${w} (j) the line did not move Resume drawing (${JSON.stringify(boxBefore)} -> ${JSON.stringify(boxAfter)})`);
  check(s.dialogs === 1 && s.path === "/" && !s.active?.includes("Resuming"), `${w} (j) the volume is still out, not resuming (${s.active})`);
  await page.screenshot({ path: `${OUT}j-synthetic-click-${w}.png` });

  // (k) the deliberate second press, 500 ms after the line: taken. Its POST is aborted in the browser (never reaches the API)
  await page.waitForTimeout(500);
  from = attempts.length;
  const resumeUrl = `POST ${API}/editions/${PRINCE_EDITION}/resume`;
  expected.push(resumeUrl);
  await page.evaluate(() => {
    Array.from(document.querySelectorAll('[role="dialog"] [data-actions] button'))
      .find((x) => /Resume drawing/.test(x.textContent ?? ""))
      ?.click();
  });
  await page.waitForFunction(() => !!document.querySelector('[role="dialog"] [role="alert"]'), null, { timeout: 5000 }).catch(() => {});
  s = await state(page);
  check(tried(from) === 1, `${w} (k) the second press 500 ms after the line was taken: exactly one request attempted (${tried(from)})`);
  check(attempts[attempts.length - 1] === resumeUrl, `${w} (k) it was the fixture edition's resume (${attempts[attempts.length - 1]})`);
  // an aborted request got no answer: the notice must not claim the outcome (the server could have taken it)
  check(s.alert === "We could not confirm that the drawing resumed. Open the book to see.", `${w} (k) the aborted request shows the notice that does not claim the outcome ("${s.alert}")`);
  check(s.dialogs === 1 && s.path === "/" && s.status === "", `${w} (k) the dialog stays open; the line has gone (${s.path}, "${s.status}")`);
  const books = await fetch(`${API}/books`).then((r) => r.json());
  const prince = books.find((b) => b.id === PRINCE);
  check(prince?.latest_edition?.status === "cancelled", `${w} (k) the API still has the edition stopped (${prince?.latest_edition?.status})`);
  await page.screenshot({ path: `${OUT}k-second-press-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (l) a real press that began inside the time window and ended after it: judged by when it began, refused, and said so
  await shelf(page);
  await armProbe(page);
  await page.locator(`[data-vol="${PRINCE}"]`).click();
  await page.waitForSelector('[role="dialog"]');
  await until(page, 620); // landed (540 ms); the window runs to about 940 ms
  const lBox = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  await page.mouse.move(lBox.x + lBox.width / 2, lBox.y + lBox.height / 2);
  from = attempts.length;
  await until(page, 720);
  await page.mouse.down();
  await until(page, 1120);
  await page.mouse.up();
  await page.waitForTimeout(200);
  let p = await presses(page);
  s = await state(page);
  check(p.downs.length === 1 && p.downs[0] < 900 && p.ups.length === 1 && p.ups[0] > 1000, `${w} (l) timing: down inside the window, up after it (down ${p.downs}, up ${p.ups} ms)`);
  check(tried(from) === 0, `${w} (l) a press begun inside the window, released after it: no request attempted (${tried(from)})`);
  check(s.status === LINE && s.dialogs === 1 && s.path === "/", `${w} (l) refused, and the line says so ("${s.status}")`);
  const lAfter = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  check(sameBox(lBox, lAfter), `${w} (l) the line did not move Resume drawing (${JSON.stringify(lBox)} -> ${JSON.stringify(lAfter)})`);
  await page.screenshot({ path: `${OUT}l-press-across-window-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (m) two quick real taps across the window, under 400 ms apart: the first (inside it) shows the line, the second (past
  // the window, but too soon after the line) is refused too
  await shelf(page);
  await armProbe(page);
  await page.locator(`[data-vol="${PRINCE}"]`).click();
  await page.waitForSelector('[role="dialog"]');
  await until(page, 620);
  const mBox = await page.getByRole("button", { name: "Resume drawing" }).boundingBox();
  await page.mouse.move(mBox.x + mBox.width / 2, mBox.y + mBox.height / 2);
  from = attempts.length;
  await until(page, 780);
  await page.mouse.down();
  await page.mouse.up();
  await until(page, 1040);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(150);
  p = await presses(page);
  s = await state(page);
  check(
    p.downs.length === 2 && p.downs[0] < 900 && p.downs[1] > 1000 && p.ups.length === 2 && p.ups[1] - p.ups[0] < 380,
    `${w} (m) timing: first tap inside the window, second past it, under 400 ms apart (downs ${p.downs}, ups ${p.ups} ms)`,
  );
  check(tried(from) === 0, `${w} (m) a double tap across the window: no request attempted (${tried(from)})`);
  check(s.status === LINE && s.dialogs === 1 && s.path === "/", `${w} (m) both refused, the line shows ("${s.status}")`);
  await page.screenshot({ path: `${OUT}m-double-tap-${w}.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (e) a held Enter: the first press picks the volume up, the repeats press nothing
  seed("complete");
  await ownerStill(page, `${w} (e)`);
  await shelf(page);
  await page.evaluate((id) => document.querySelector(`[data-vol="${id}"]`).focus(), PRINCE);
  await holdEnter(page);
  await page.waitForTimeout(400);
  s = await state(page);
  check(s.dialogs === 1 && s.path === "/", `${w} (e) held Enter for 1.5 s: the volume is out and no action ran (${s.path})`);
  check(s.inDialog && s.active?.includes("Read"), `${w} (e) focus landed on the first action (${s.active})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  // (i) a double click on a spine: the second click lands on the scrim before the cover has landed, and is ignored
  await shelf(page);
  await page.locator(`[data-vol="${PRINCE}"]`).dblclick();
  await page.waitForTimeout(900);
  s = await state(page);
  check(s.dialogs === 1 && s.path === "/", `${w} (i) a double click on a spine: the volume is out and stays out`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  // a click on the panel's first link (Read) at once, while the panel is still invisible: nothing happens
  await page.locator(`[data-vol="${PRINCE}"]`).click();
  const read = await page.locator('[role="dialog"] [data-actions] > *').first().boundingBox();
  if (read) await page.mouse.click(read.x + read.width / 2, read.y + read.height / 2);
  await page.waitForTimeout(900);
  s = await state(page);
  check(!!read && s.dialogs === 1 && s.path === "/", `${w} (i) a click on Read before the panel shows does nothing (${s.path})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);

  check(errors.length === 0, `${w} no page errors${errorBlock(errors)}`);
  await ctx.close();
}
await browser.close();
check(
  attempts.length === expected.length && attempts.every((a, i) => a === expected[i]),
  `requests other than GET / HEAD attempted in the whole run: ${attempts.length}, exactly the ${expected.length} (k) expects, all aborted (${attempts.join(" | ")})`,
);
check(reached.length === 0, `requests other than GET / HEAD that reached the network: ${reached.length} ${reached.join(" | ")}`);
console.log(res.join("\n"));
const failed = res.some((r) => r.startsWith("FAIL"));
console.log(failed ? "SOME CHECKS FAILED" : "ALL CHECKS PASSED");
console.log(`screenshots: ${OUT}`);
process.exitCode = failed ? 1 : 0;
