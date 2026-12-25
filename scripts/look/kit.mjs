// Helpers that account-check.mjs and visitor-check.mjs share: the measuring of a screen, and the checks of a dialog.
// Each check function returns its checks as [passed, message] pairs; the calling script feeds them to its own check().
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { signInAs } from "./session.mjs";
import { seedTargetProblem } from "./lib.mjs";

/** Absolute path of the wrapper that starts Chrome with its stdout and stderr sent to /dev/null (see chrome-quiet.sh for why). */
const CHROME_QUIET = fileURLToPath(new URL("./chrome-quiet.sh", import.meta.url));

/**
 * Launches the installed Chrome through chrome-quiet.sh, headless, so Google's updater cannot hold `browser.close()`. `extra` is passed on
 * to `chromium.launch` (args, handleSIGINT, ...). No `channel`: `executablePath` replaces it. playwright-core is loaded here, not at the
 * top of the file, so the tests that import this file run where it is not installed; they pass a fake `chromium` as the second argument.
 */
export function launchChrome(extra = {}, chromium = createRequire(new URL("../../package.json", import.meta.url))("playwright-core").chromium) {
  return chromium.launch({ executablePath: CHROME_QUIET, headless: true, ...extra });
}

/** Whether the site beside this script has its Share buttons: `FEATURES.share` in frontend/lib/features.ts. */
export const sharingIsOn = () => /\bshare: true\b/.test(readFileSync(new URL("../../frontend/lib/features.ts", import.meta.url), "utf8"));

/** What a browser keeps once it has shown the first-visit film, written out here on purpose: INTRO_KEY and its value in frontend/lib/intro.ts (a test holds them together). */
export const INTRO_NOTE = ["ps-intro", "seen"];

/**
 * A browser that has been here before: no first-visit film, and no paper over the feed while the site learns who this is. For a context or a page, before its
 * first address. Every check that opens the feed for somebody who is not signed in starts with it, or a visitor gets the film where the check looks for the
 * feed. A check whose subject is a browser that has never been here (intro-check.mjs) does without, and says so.
 */
export const hasSeenIntro = (target) =>
  target.addInitScript(([key, value]) => {
    try {
      localStorage.setItem(key, value);
    } catch {} // a page with no storage of its own (about:blank) has no feed either
  }, INTRO_NOTE);

/**
 * Around a route callback that asks the server itself (`route.fetch()`). The app asks again and again, so such a call can still be out when the
 * script closes the page: the library then throws inside the callback, where nothing catches it, and the script ends with no result. Nobody waits
 * for that answer: the callback ends quietly, but only when its page is closed. Any other error, and this one on an open page, is thrown as before.
 */
export const untilClosed = (callback) => async (route, request) => {
  try {
    return await callback(route, request);
  } catch (error) {
    const page = route.request().frame().page();
    // "... has been closed", "Request context disposed." or "Response has been disposed" can come a moment before the page says it is closed
    if (!page.isClosed() && /has been closed|disposed/.test(String(error))) await page.waitForEvent("close", { timeout: 2000 }).catch(() => {});
    if (!page.isClosed()) throw error;
  }
};

const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
export const HAPPY = "1299c0bd0f84fc7722eeb820";
export const PRIVATE_TITLE = "Private Fixture Tales";
export const STOPPED_TITLE = "Stopped Fixture Tales";


/** Text of the page as a reader sees it (hidden things are left out). */
export const pageText = (page) => page.evaluate(() => document.body.innerText);

/** How many of the elements `sel` names are on screen. */
export const visibleCount = (page, sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").length);

/**
 * One pass over a part of the page: sideways overflow, small targets, small text. `scope` is a CSS selector. `opts.labelLines` is a CSS
 * selector for lines that the design sets as 14 px labels although they run to five words or more (a byline, a spine's title): their text size is
 * not measured.
 */
export function audit(page, scope, opts = {}) {
  return page.evaluate(([scope, labelLines]) => {
    const root = document.querySelector(scope);
    if (!root) return { missing: true };
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const skip = (el) => !!el.closest("[aria-hidden=true],nextjs-portal,script,style");
    const text = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const targets = Array.from(root.querySelectorAll("a[href],button,[role=button],input:not([type=hidden]):not([type=radio]):not([type=checkbox]),label")).filter(
      (el) => visible(el) && !skip(el) && (el.tagName !== "LABEL" || !!el.querySelector("input[type=radio],input[type=checkbox]")),
    );
    const small = targets
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => Math.min(r.width, r.height) < 43.5)
      .map(({ el, r }) => `${(text(el) || el.getAttribute("aria-label") || el.tagName).slice(0, 28)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    const under = [];
    let seen = 0;
    for (const el of root.querySelectorAll("*")) {
      if (!visible(el) || skip(el) || (labelLines && el.closest(labelLines))) continue;
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (!own) continue;
      seen++;
      const words = own.split(/\s+/).length;
      const need = /[.!?]$/.test(own) || words >= 5 ? 16 : 14; // a sentence 16 px, a label 14 px
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < need - 0.01) under.push(`${fs}px (needs ${need}) "${own.slice(0, 40)}"`);
    }
    // A root that clips its sideways overflow (overflow-x: clip, as the book page, the 404 and the "opens soon" page do) hides what
    // lies beyond its box, so its scrollWidth proves nothing: decorative speed lines (aria-hidden) may run past it. What must
    // still fail is visible text or a control that is cut off, so for a clip root look at those: a descendant that is not
    // aria-hidden, has text of its own or is a control, and ends past the root's right edge (or starts before its left edge).
    // Two kinds are left out because the root's clip does not cut them: a fixed element (or one inside a fixed element), and one
    // inside a nested scroller (overflow-x auto or scroll) below the root, which scrolls what it holds. `rootWider` is the first
    // offender as "tag text" (the first 40 characters of its text), or false.
    let rootWider = false;
    if (getComputedStyle(root).overflowX === "clip") {
      const rr = root.getBoundingClientRect();
      const left = rr.left + root.clientLeft;
      const right = left + root.clientWidth;
      const isControl = (el) => el.matches("a[href],button,[role=button],input:not([type=hidden]),select,textarea,label");
      const hasText = (el) => Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
      const notCut = (el) => {
        for (let n = el; n && n !== root; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.position === "fixed") return true;
          if (n !== el && (cs.overflowX === "auto" || cs.overflowX === "scroll")) return true;
        }
        return false;
      };
      const offender = Array.from(root.querySelectorAll("*")).find((el) => {
        if (!visible(el) || skip(el) || !(isControl(el) || hasText(el)) || notCut(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > right + 1 || r.left < left - 1);
      });
      if (offender) rootWider = `${offender.tagName.toLowerCase()} ${(offender.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}`.trim();
    } else rootWider = root.scrollWidth > root.clientWidth + 1;
    return { missing: false, small, under, seen, targetCount: targets.length, pageWider: document.documentElement.scrollWidth > innerWidth, rootWider };
  }, [scope, opts.labelLines ?? null]);
}


/** The checks of one look at a screen: no sideways overflow, targets of 44 px, texts of 16 px (sentences) and 14 px (labels). `tag` names the screen. */
export async function lookChecks(page, scope, tag, opts = {}) {
  const a = await audit(page, scope, opts);
  if (a.missing) return [[false, `${tag}: ${scope} is not on the page`]];
  return [
    [!a.pageWider && !a.rootWider, `${tag}: no sideways overflow${a.rootWider ? ` (cut off: ${a.rootWider})` : ""}`],
    [a.small.length === 0, `${tag}: ${a.targetCount} targets, all at least 44 px${a.small.length ? " (too small: " + a.small.join("; ") + ")" : ""}`],
    [a.under.length === 0, `${tag}: ${a.seen} texts, sentences at least 16 px and labels at least 14 px${a.under.length ? " (too small: " + a.under.join("; ") + ")" : ""}`],
  ];
}

/** A dialog is open: focus went in, Tab and Shift+Tab stay in. `tab`: the key that goes to every control; in Safari that is "Alt+Tab", unless its person has asked for all. */
export async function focusInChecks(page, tag, { tab = "Tab" } = {}) {
  const inside = () => page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
  const out = [[await inside(), `${tag}: focus went into the dialog`]];
  const count = await page.evaluate(() => document.querySelectorAll("[role=dialog] :is(a[href],button:not([disabled]),input:not([disabled]))").length);
  let stays = true;
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press(tab);
    if (!(await inside())) stays = false;
  }
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press(`Shift+${tab}`);
    if (!(await inside())) stays = false;
  }
  out.push([stays, `${tag}: Tab and Shift+Tab stay inside the dialog (${count} controls)`]);
  return out;
}

/** After a dialog closed: nothing inert, the page scrolls again. */
export async function pageLiveChecks(page, tag) {
  const s = await page.evaluate(() => ({ dialogs: document.querySelectorAll("[role=dialog]").length, inert: document.querySelectorAll("[inert]").length, lock: document.documentElement.style.overflow }));
  return [[s.dialogs === 0 && s.inert === 0 && s.lock === "", `${tag}: the dialog is gone, nothing is inert, the page scrolls (dialogs ${s.dialogs}, inert ${s.inert}, overflow "${s.lock}")`]];
}

/**
 * The shelf's spines and its "Room for more" box. Returns the problems found (an empty list is a pass); `tag` names the screen.
 * Every visible spine title (`[data-part="title"]`) shows all its lines inside its box (no text is hidden past the end of it) and
 * either ends in "…" or is the volume's whole title (the start of the volume's accessible name, which holds the title first);
 * a "Room for more" box that is on screen is 120 to 260 px wide.
 */
export async function shelfChecks(page, tag) {
  return page.evaluate(async ([tag]) => {
    await document.fonts.ready;
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    const problems = [];
    let titles = 0;
    for (const el of document.querySelectorAll('[data-part="title"]')) {
      if (!visible(el)) continue;
      titles++;
      const text = (el.textContent ?? "").trim();
      const name = el.closest("[aria-label]")?.getAttribute("aria-label") ?? "";
      const whole = name.startsWith(text) && /^[,.]/.test(name.slice(text.length));
      const shown = `"${text}" (${el.clientWidth}x${el.clientHeight}, content ${el.scrollWidth}x${el.scrollHeight})`;
      if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) problems.push(`${tag}: a spine title is cut by its box: ${shown}`);
      if (!text.endsWith("…") && !whole) problems.push(`${tag}: a spine title is neither whole nor ends in "…": ${shown}`);
    }
    let rooms = 0;
    for (const el of document.querySelectorAll("*")) {
      if (el.children.length || (el.textContent ?? "").trim() !== "Room for more" || !visible(el)) continue;
      rooms++;
      const w = Math.round(el.getBoundingClientRect().width);
      if (w < 120 || w > 260) problems.push(`${tag}: the "Room for more" box is ${w} px wide (it should be 120 to 260)`);
    }
    return problems;
  }, [tag]);
}

// ---------------------------------------------------------------------------- the stack, and the ids of the two visitor books
export async function readStack(browser) {
  const seen = {};
  for (const who of ["guest", "owner", "member"]) {
    const ctx = await browser.newContext();
    try {
      await signInAs(ctx, who);
      const me = await ctx.request.get(`${API}/auth/me`);
      seen[who] = me.ok() ? await me.json() : { status: me.status() };
      if (who === "owner") {
        const books = await ctx.request.get(`${API}/books`);
        seen.books = books.ok() ? await books.json() : [];
        const found = (title) => seen.books.find((b) => b.title === title);
        const priv = found(PRIVATE_TITLE);
        const stopped = found(STOPPED_TITLE);
        seen.ids = { priv: priv?.id ?? null, privEdition: priv?.latest_edition?.id ?? null, stopped: stopped?.id ?? null, stoppedEdition: stopped?.latest_edition?.id ?? null, privJob: null };
        if (seen.ids.privEdition) {
          const e = await ctx.request.get(`${API}/editions/${seen.ids.privEdition}`);
          seen.ids.privJob = e.ok() ? ((await e.json()).job_id ?? null) : null;
        }
      }
    } finally {
      await ctx.close();
    }
  }
  return seen;
}
/** One plain line about what is wrong with the stack for a check that needs the visitor books, or null. */
export function stackProblem(seen) {
  const g = seen.guest;
  if (!g || g.user !== null || g.signup !== "open" || g.google !== true) return "the guest does not see sign-up open and Google set up (GET /auth/me says " + JSON.stringify(g) + ")";
  if (seen.owner?.user?.role !== "owner" || seen.owner.user.handle !== "sample_owner") return "the owner's session is not Sample Owner as the site owner: start the stack as README.md says (with OWNER_EMAIL=owner@example.test) and seed the fixture";
  if (seen.member?.user?.role !== "member" || seen.member.user.handle !== "sample") return "the member's session is not Sample Reader: seed the fixture again";
  const { priv, privEdition, privJob, stopped, stoppedEdition } = seen.ids ?? {};
  if (!priv || !privEdition || !privJob || !stopped || !stoppedEdition) return `the two visitor books are not there (${PRIVATE_TITLE}, ${STOPPED_TITLE}): seed again with --with-visitor-books`;
  const happy = seen.books.find((b) => b.id === HAPPY);
  if (!happy?.latest_edition || !["completed_with_failures", "complete"].includes(happy.latest_edition.status)) return "the Happy Prince book is not finished: seed the state done or complete";
  if (happy.visibility !== "public") return "the Happy Prince book is not public";
  if (happy.undrawn !== false) return "the Happy Prince book is not in the feed, so a guest and a member cannot see it (undrawn): seed the fixture again";
  return null;
}


// ---------------------------------------------------------------------------- the fixture seed
/** One seed may take this long (it takes 3 to 9 s when the Mac is busy). A seed that is still running then is killed. */
export const SEED_LIMIT_MS = 90_000;

/**
 * The environment a seed gets: only what it reads (SEED_BOOKS_DIR, and SEED_MONGODB_URL when it is set, so a second stack's database is the
 * one that is seeded), plus PATH and HOME for the tools. Never the stack's own PANELSUMMARY_*, DB_NAME or MONGODB_URL.
 */
export function cleanSeedEnv(env = process.env) {
  const out = { PATH: env.PATH ?? "", HOME: env.HOME ?? "", SEED_BOOKS_DIR: env.SEED_BOOKS_DIR, _ZO_DOCTOR: "0" };
  if (env.TMPDIR) out.TMPDIR = env.TMPDIR;
  if (env.SEED_MONGODB_URL) out.SEED_MONGODB_URL = env.SEED_MONGODB_URL;
  return out;
}

// Every seed this process has in flight, by process-group id. A seed is in a group of its own, so a script that is killed or stopped would
// leave it running: the group is ended when this process exits and on SIGINT, SIGTERM and SIGHUP, and `endSeeds()` ends them by hand.
const liveSeeds = new Map(); // pid -> { ended: boolean, closed: Promise<void> }
const killSeedGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
};
const endSeedsNow = () => {
  for (const [pid, seed] of liveSeeds) {
    seed.ended = true;
    killSeedGroup(pid);
  }
};
let guardsOn = false;
function guardSeeds() {
  if (guardsOn) return;
  guardsOn = true;
  process.on("exit", endSeedsNow);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      endSeedsNow();
      // a script with a handler of its own keeps its way of ending; without one the signal ends the script as it would have
      if (process.listenerCount(signal) <= 1) process.exit(code);
    });
  }
}

/** Ends every seed this process has in flight, with everything each started, and resolves when they are gone. The seed in flight fails as "stopped" and is not tried again. */
export async function endSeeds() {
  const waits = [...liveSeeds.values()].map((s) => s.closed);
  endSeedsNow();
  await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, 3000))]);
}

const STOPPED = "the seed was stopped";

/** One try of the seed, in a process group of its own so that a hung seed is killed with everything it started. Resolves to null, or to why it failed. */
function seedOnce(root, args, env, limitMs) {
  guardSeeds();
  return new Promise((resolve) => {
    const child = spawn(join(root, "apps/agent-worker/node_modules/.bin/tsx"), ["frontend/scripts/seed-fixture.ts", "--storage", join(root, "storage"), ...args], {
      cwd: root,
      env,
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
    const seed = { ended: false, closed: null };
    seed.closed = new Promise((r) => child.once("close", r));
    if (child.pid) liveSeeds.set(child.pid, seed);
    let err = "";
    let timedOut = false;
    child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, limitMs);
    const forget = () => {
      clearTimeout(timer);
      if (child.pid) liveSeeds.delete(child.pid);
    };
    child.on("error", (e) => {
      forget();
      resolve(`could not start: ${e.message}`);
    });
    child.on("close", (code, signal) => {
      forget();
      if (seed.ended) resolve(STOPPED);
      else if (timedOut) resolve(`no answer in ${Math.round(limitMs / 1000)} s (killed)`);
      else if (code === 0) resolve(null);
      else resolve(`${signal ? `signal ${signal}` : `exit ${code}`}: ${err.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
    });
  });
}

/**
 * Seeds the fixture database with `args` (for example ["--state", "done"]). Each try has a limit of `limitMs` (90 s); a failed try is
 * printed and tried once more; a second failure throws with both reasons. Stops first, before any database is touched, when the script is aimed
 * at another stack and SEED_MONGODB_URL is not set. Resolves to the seconds the seed took.
 */
export async function seedFixture(root, args, { label = args.filter((a) => !a.startsWith("--storage")).join(" "), env = process.env, limitMs = SEED_LIMIT_MS, log = console.log } = {}) {
  const problem = seedTargetProblem(env);
  if (problem) throw new Error(problem);
  const seedEnv = cleanSeedEnv(env);
  const started = Date.now();
  const first = await seedOnce(root, args, seedEnv, limitMs);
  if (first === null) return (Date.now() - started) / 1000;
  if (first === STOPPED) throw new Error(`the seed (${label}) was stopped`);
  log(`seed (${label}) failed: ${first}; trying once more`);
  const second = await seedOnce(root, args, seedEnv, limitMs);
  if (second === null) return (Date.now() - started) / 1000;
  if (second === STOPPED) throw new Error(`the seed (${label}) was stopped`);
  throw new Error(`the seed (${label}) failed twice: first ${first}; then ${second}`);
}

// ---------------------------------------------------------------------------- console errors in a result line
/** The longest console error the look scripts print. */
export const CONSOLE_ERROR_LIMIT = 2000;

/** One console error or page error as text: whole, up to 2000 characters, and a note when it was cut (so a hydration error keeps the attribute's name). */
export function errorText(e, limit = CONSOLE_ERROR_LIMIT) {
  const text = String(e);
  return text.length <= limit ? text : `${text.slice(0, limit)} ... (${text.length - limit} more characters not shown)`;
}

/**
 * The errors of a page for the end of a check's message, each on its own lines and indented (so no result line is mistaken for one):
 * "" when there are none, else a newline and the first `max` errors, then a count of the rest.
 */
export function errorBlock(errors, max = 5) {
  if (!errors.length) return "";
  const lines = errors.slice(0, max).flatMap((e, i) => errorText(e).split("\n").map((l, j) => `${j === 0 ? `    ${i + 1}) ` : "       "}${l}`));
  if (errors.length > max) lines.push(`    ${errors.length - max} more console errors`);
  return `\n${lines.join("\n")}`;
}
