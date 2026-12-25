// Run against the fixture stack, started as README.md in this folder says (sign-up open, test Google values) and seeded once
// (`done` or `complete`; the seed writes the two sample people's sessions). From the repo root:
//   node scripts/look/account-check.mjs [--out <dir>]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (the folder that holds the
// default screenshot folder; --out names the screenshot folder itself).
//
// The account screens, in a real Chrome, at 1440x900 and 390x844, light and dark, for three people: a guest, the owner (Sample
// Owner) and a member (Sample Reader). The session cookie belongs to the host localhost, so the app is opened there.
//   the guest      (the stack as started: sign-up open, Google set up) the rail foot's sentence and Sign in button (1440) or none of it
//                  and the tab bar (390); the sign-in dialog opened from the rail button, then the same dialog at 390 as the sheet
//                  (the window is made narrow while it is open: the phone has no rail, so no button opens it there yet); Settings with
//                  Account and no Privacy; the two notices (?signin=closed, ?signin=failed)
//                  Two more guests, made by answering GET /auth/me in the browser with the same body and one field changed: sign-up
//                  for the owner only (signup "owner"), and Google not set up (google false)
//   the owner      the rail foot with the name and handle, Settings with Privacy and Account (name, handle, email, sign-in method,
//                  Sign out), and what each control does when it is pressed
//   (Settings, as the member and the owner: the member has Delete account… and its dialog, and neither Server status nor Models for each
//   step; the owner has both of those and the line that the owner account can't be deleted here. The danger button is never pressed.)
//   the member     the same screens; the handle dialog (GET /auth/me answered with welcomed false) with Close, Esc, the scrim, Keep it
//                  and Save; and the handle's 30-day wait (handle_can_change_on in the answer)
//   the Back button (the notice's router contract): a full load of /shelf?signin=closed or ?signin=failed, a client move to the book page, then
//                  Back must show the shelf at its clean address with no notice; the same for the reader and the PDF viewer (the owner's)
// Per screen: no sideways scroll, every link, button and field at least 44 px, sentences at least 16 px and labels at least 14 px, and
// in a dialog: focus goes in, Tab and Shift+Tab stay in, Esc closes, the page behind is live again and focus goes back to the
// control that opened the sign-in dialog. (The measuring and the dialog checks are in kit.mjs, shared with visitor-check.mjs.) The
// Google link is never pressed while it is live: its address is read, and its host must be the API's and its path /auth/google/start.
// One pass clicks it while the phone sheet leaves (the click must do nothing); there every request to /auth/google/** is aborted
// before the click and counted, so a failing run never reaches Google, and an attempt fails the check.
//
// Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted. Pressing a control may
// cause one (the handle dialog's Close sends welcomed: true in the background; Keep it, Save, Save handle, a privacy switch and Sign
// out send POSTs): each case lists the attempts it expects (method and path) and the run fails on any other. The route is on the
// context before any page exists. One case presses "Delete my account": there the script answers POST /auth/delete itself (a 504), so
// that request too stays in the browser.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { signInAs } from "./session.mjs";
import { audit, errorBlock, focusInChecks, hasSeenIntro, lookChecks, pageLiveChecks, pageText, visibleCount, launchChrome, untilClosed } from "./kit.mjs";

const argv = process.argv.slice(2);
const outAt = argv.indexOf("--out");
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = (outAt >= 0 && argv[outAt + 1] ? resolve(argv[outAt + 1]) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "account")) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
const fail = (m) => results.push("FAIL " + m);
const ok = (m) => results.push("ok   " + m);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

// ---------------------------------------------------------------------------- the words of the screens (frontend/lib/words.ts)
const W = {
  railGuest: "Read as a guest. Sign in to save manga.",
  signInTitle: "Sign in to keep your shelf",
  signInBody: "Sign in to keep your own shelf of manga.",
  google: "Continue with Google",
  closed: "Sign-in for everyone opens soon.",
  failed: "Sign-in did not work. Try again.",
  ownerOnly: "For now only the owner of this site can sign in.",
  notSetUp: "Sign-in is not set up on this server.",
  // the save got no answer, and the server, asked again, has the old value: a slow one can still save it
  saveUnclear: "We could not tell whether this was saved. Load this page again to see.",
  signOutFailed: "Sign-out did not work. Try again.",
  handleLength: "A handle has 3 to 20 characters: letters a to z, numbers and _.",
  handleTitle: "This is your handle",
  signInToMake: "Sign in to make your own manga.",
  // what a person who cannot make manga reads while the server says making is the site owner's (MAKING=owner, the fixture's stack)
  soon: "Making new manga is closed right now.",
  deleteButton: "Delete account…",
  ownerCantDelete: "The owner account can't be deleted here.",
  deleteTitle: "Delete your account?",
  deleteBody: [
    "This deletes your account: your name, handle, email address, photo address and sign-ins. You can't undo this.",
    "When you press Generate for a book, MiniMax, the AI service, reads it and makes reading notes. Books with reading notes stay with us, private ones too: the PDF, its text, the notes, the plans and the drawn pages. We remove your account from them, and nobody can open them on the site, not even you. Your other books are deleted.",
    "If you used free pages, we also keep a code made from your Google id and how many pages you used. The code can't be turned back into the id.",
  ],
  deleteConfirm: "Delete my account",
  deleteUnclear: "We could not tell whether your account was deleted. Load this page again: if you are still signed in, your account is still there. Some of your books may already be gone.",
};
/** The foot of the rail: who is signed in, or the guest's sentence and button, and the version line. */
const RAIL_FOOT = "aside > div:last-child";
// The sign-in notice's own line comes first in the content; the notice that somebody else is signed in has one after it, and so has the shelf.
const SIGN_IN_NOTICE = "#app-content > [role=status]:first-child";
// Drawing (the plan review choice) is the maker's: a guest and a member are not offered it
const GUEST_CHAPTERS = ["Reading", "Look", "Account", "About"];
const MEMBER_CHAPTERS = ["Reading", "Look", "Privacy", "Account", "About"];
const OWNER_CHAPTERS = ["Reading", "Look", "Privacy", "Drawing", "Account", "About", "Reports"];

const apiUrl = new URL(API);

// ---------------------------------------------------------------------------- the stack must be in the mode this check expects
async function readStack(browser) {
  const seen = {};
  for (const who of ["guest", "owner", "member"]) {
    const ctx = await browser.newContext();
    try {
      await signInAs(ctx, who);
      const r = await ctx.request.get(`${API}/auth/me`);
      seen[who] = r.ok() ? await r.json() : { status: r.status() };
    } finally {
      await ctx.close();
    }
  }
  return seen;
}
function stackProblem(seen) {
  const g = seen.guest;
  if (!g || g.user !== null || g.signup !== "open" || g.google !== true) return "the guest does not see sign-up open and Google set up (GET /auth/me says " + JSON.stringify(g) + ")";
  if (g.making !== "owner") return "making is open, and this check reads what people see while it is closed: start the stack with MAKING=owner";
  if (seen.owner?.user?.handle === "sample_owner" && seen.owner.user.role !== "owner") return "the owner's session is Sample Owner but not the owner: the stack was probably started without OWNER_EMAIL=owner@example.test (see the start line in the README), so restart it with that";
  if (seen.owner?.user?.role !== "owner" || seen.owner.user.handle !== "sample_owner") return "the owner's session is not Sample Owner: seed the fixture again";
  if (seen.member?.user?.role !== "member" || seen.member.user.handle !== "sample") return "the member's session is not Sample Reader: seed the fixture again";
  return null;
}

const browser = await launchChrome();
try {
  const problem = stackProblem(await readStack(browser));
  if (problem) {
    console.error(`The stack is not as this check needs it: ${problem}. Start it as README.md says (sign-up open, test Google values) and seed it.`);
    await browser.close();
    process.exit(1);
  }
} catch (e) {
  console.error(`Could not ask the API at ${API} who is signed in: ${String(e).slice(0, 160)}. Start the stack as README.md says and seed it.`);
  await browser.close();
  process.exit(1);
}

// ---------------------------------------------------------------------------- writes: each case says which it expects
/** Every aborted write of the run, "METHOD /path". */
const attempts = [];
/** Requests the script answers itself in the browser (they reach no server). */
const mocked = new WeakSet();
/** The case that is running: its name, what it expects and what it got. */
let active = null;
const unexpectedOutside = [];
const wherePath = (url) => {
  const u = new URL(url);
  return u.origin === apiUrl.origin ? u.pathname : `${u.origin}${u.pathname}`;
};

/** Runs `fn`, then checks that exactly `expected` (method and path) were attempted while it ran. */
async function expectWrites(page, name, expected, fn) {
  active = { name, expected, got: [] };
  try {
    await fn();
    await page.waitForTimeout(450);
  } finally {
    const got = active.got;
    active = null;
    const a = [...got].sort().join(" | ");
    const e = [...expected].sort().join(" | ");
    check(a === e, `${name}: ${expected.length ? `exactly ${expected.join(" | ")} attempted (aborted)` : "no write attempted"}${a === e ? "" : ` (attempted: ${a || "none"})`}`);
  }
}

/** A context: the abort rule first, then the person, then (for a variant of the answer) GET /auth/me rewritten. */
async function openContext(w, h, theme, who, edit = null, motion = false) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: motion ? "no-preference" : "reduce", deviceScaleFactor: 1, serviceWorkers: "block" });
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD" && !mocked.has(req)) fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      const what = `${req.method()} ${wherePath(req.url())}`;
      attempts.push(what);
      if (active) active.got.push(what);
      else {
        unexpectedOutside.push(what);
        fail(`a ${req.method()} was attempted outside a case that expects it (aborted): ${req.url()}`);
      }
      return route.abort();
    }
    return route.continue();
  });
  await signInAs(ctx, who);
  if (edit) {
    // The same answer as the server's, with the fields `edit` changes. A write to /auth/me falls through to the abort rule above.
    await ctx.route(`${API}/auth/me`, untilClosed(async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      return route.fulfill({ response: res, json: edit(await res.json()) });
    }));
  }
  await hasSeenIntro(ctx);
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errors.push(m.text());
    // a dialog hidden from a screen reader while it still holds focus: any level of message counts
    else if (/aria-hidden|retained focus/i.test(m.text())) errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

/** Opens a page that has no <main> (the reader, the source viewer) and waits for what the caller names and for the answer about who is signed in. */
async function goBare(page, path, selector) {
  const answered = page.waitForResponse((r) => r.url() === `${API}/auth/me` && r.request().method() === "GET", { timeout: 20000 }).catch(() => null);
  const resp = await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 45000 });
  if (!resp) throw new Error(`${path}: no response`);
  await page.waitForSelector(selector, { timeout: 20000 });
  await answered;
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.waitForTimeout(600);
  return resp;
}

/** Opens a page and waits until the browser has been told who is signed in. */
async function go(page, path) {
  const answered = page.waitForResponse((r) => r.url() === `${API}/auth/me` && r.request().method() === "GET", { timeout: 20000 }).catch(() => null);
  const resp = await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 45000 });
  if (!resp || !resp.ok()) throw new Error(`${path}: status ${resp ? resp.status() : "none"}`);
  await page.waitForSelector("main h1, main h2, [data-vol], main", { timeout: 20000 });
  await answered;
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.waitForTimeout(600);
}

const shot = (page, name, opts = {}) => page.screenshot({ path: `${OUT}${name}.png`, ...opts });

/**
 * The delete dialog on a short phone (390x700; the handle is typed, so the danger button can be reached by Tab): the dialog may scroll, and
 * every control must come into view and be uncovered, both by scrolling it (wheel, as a finger would) and by the keyboard. Puts the size back.
 */
async function checkShortPhone(page, dlg, t) {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 700 });
  await page.waitForTimeout(150);
  /** Whether the element is fully on the screen and nothing lies over its middle. */
  const reachable = (el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return r.top >= 0 && r.bottom <= innerHeight && !!at && (el === at || el.contains(at));
  };
  const size = await dlg.evaluate((d) => ({ sh: d.scrollHeight, ch: d.clientHeight, oy: getComputedStyle(d).overflowY, sw: d.scrollWidth, cw: d.clientWidth }));
  check((size.sh <= size.ch || size.oy === "auto") && size.sw <= size.cw, t(`at 390x700 the dialog fits or scrolls up and down, never sideways (${size.sh} in ${size.ch}, ${size.oy})`));
  await dlg.evaluate((d) => (d.scrollTop = 0));
  // the lower edge is shaded while there is more below it, and plain at the end (read right of the text, where nothing stands)
  const edge = () => page.screenshot({ clip: { x: 378, y: 692, width: 5, height: 3 } });
  const atTop = await edge();
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(250);
  const atEnd = await edge();
  const plain = await page.screenshot({ clip: { x: 378, y: 350, width: 5, height: 3 } });
  check(size.sh <= size.ch || (!atTop.equals(plain) && atEnd.equals(plain)), t("at 390x700 a shade on the lower edge shows that the dialog scrolls, and it is gone at the end"));
  const low = [dlg.getByRole("textbox"), dlg.getByRole("button", { name: "Cancel" }), dlg.getByRole("button", { name: W.deleteConfirm })];
  const scrolled = await Promise.all(low.map((l) => l.evaluate(reachable)));
  check(scrolled.every(Boolean), t(`at 390x700, scrolled to the end, the field, Cancel and "${W.deleteConfirm}" are on screen and uncovered (${scrolled.join(", ")})`));
  await shot(page, `delete-dialog-390x700-end-${before.height}`);
  await page.mouse.wheel(0, -2000);
  await page.waitForTimeout(250);
  check(await dlg.locator("h2").evaluate(reachable) && (await dlg.getByRole("button", { name: "Close" }).evaluate(reachable)), t("at 390x700, scrolled back, the title and Close are on screen"));
  // the keyboard: from the dialog itself, Tab goes Close, the field, Cancel, the danger button, and each is brought into view
  await dlg.focus();
  const order = [];
  const seen = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(80);
    order.push(await page.evaluate(() => (document.activeElement.tagName === "INPUT" ? "field" : document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim())));
    seen.push(await page.locator(":focus").evaluate(reachable));
  }
  check(order.join(" | ") === `Close | field | Cancel | ${W.deleteConfirm}` && seen.every(Boolean), t(`at 390x700 Tab reaches ${order.join(", ")}, each on screen (${seen.join(", ")})`));
  await dlg.evaluate((d) => (d.scrollTop = 0));
  await page.setViewportSize(before);
}

// ---------------------------------------------------------------------------- the measuring (shared with visitor-check.mjs: kit.mjs)
const checkAll = (pairs) => pairs.forEach(([cond, msg]) => check(cond, msg));
/** Turns a look at a screen into checks. `tag` names the screen. */
const checkLook = async (page, scope, tag) => checkAll(await lookChecks(page, scope, tag));
/** Focus goes in, Tab and Shift+Tab stay in. */
const checkFocusIn = async (page, tag) => checkAll(await focusInChecks(page, tag));
/** After a dialog closed: nothing inert, the page scrolls again. */
const checkPageLive = async (page, tag) => checkAll(await pageLiveChecks(page, tag));
/**
 * Just after Esc, Close or the scrim on a dialog (the press has returned): the dialog is already leaving (hidden from a screen reader,
 * inert, so it takes no click or key), the page behind is live, focus is on `opener` within 50 ms (where there is one), and the dialog
 * is gone from the page within 300 ms.
 */
async function checkLeaves(page, tag, opener) {
  if (opener) {
    const back = await opener.evaluate((el) => new Promise((resolve) => {
      const t0 = performance.now();
      const look = () => (document.activeElement === el ? resolve(Math.round(performance.now() - t0)) : performance.now() - t0 > 50 ? resolve(-1) : requestAnimationFrame(look));
      look();
    }));
    check(back >= 0, t_(tag, `focus is back on the opener within 50 ms (${back < 0 ? "not by then" : `after ${back} ms`})`));
  }
  const leaving = await page.evaluate(() => {
    const d = document.querySelector("[role=dialog]");
    return d ? { hidden: d.getAttribute("aria-hidden") === "true", inert: d.hasAttribute("inert"), closing: d.hasAttribute("data-closing") } : null;
  });
  // a dialog already gone is fine too (reduced motion unmounts at once)
  check(!leaving || (leaving.hidden && leaving.inert && leaving.closing), t_(tag, `while it leaves, the dialog is hidden from a screen reader and takes no input ${JSON.stringify(leaving)}`));
  check(!(await page.evaluate(() => document.body.querySelector("[inert]:not([role=dialog])"))), t_(tag, "the page behind is live while the dialog leaves"));
  const gone = await page.locator("[role=dialog]").waitFor({ state: "detached", timeout: 300 }).then(() => true, () => false);
  check(gone, t_(tag, "the dialog is gone within 300 ms"));
}
const t_ = (tag, what) => `${tag}: ${what}`;

/** The Google link of `root`: its host must be the API's, its path /auth/google/start, and next a path of this site. Never pressed. */
async function checkGoogleLink(page, root, tag) {
  const link = page.locator(`${root} a`, { hasText: W.google });
  const n = await link.count();
  if (n !== 1) return fail(`${tag}: one "${W.google}" link expected, found ${n}`);
  const href = await link.getAttribute("href");
  let u;
  try {
    u = new URL(href);
  } catch {
    return fail(`${tag}: the Google link's address is not an address: ${href}`);
  }
  check(u.host === apiUrl.host && u.pathname === "/auth/google/start", `${tag}: the Google link goes to ${apiUrl.host}/auth/google/start (is ${u.host}${u.pathname})`);
  const next = u.searchParams.get("next") ?? "";
  check(next.startsWith("/") && !next.startsWith("//") && !next.includes("signin="), `${tag}: the link's next is a path on this site (${next})`);
}

const chapterTitles = (page) => page.locator("main h2").allInnerTexts().then((l) => l.map((t) => t.trim()));
const contentsTitles = (page) => page.locator('nav[aria-label="Contents"] a').allInnerTexts().then((l) => l.map((t) => t.replace(/^\s*\d+\s*/, "").trim()));

async function checkChapters(page, tag, expected) {
  const heads = await chapterTitles(page);
  const toc = await contentsTitles(page);
  check(JSON.stringify(heads) === JSON.stringify(expected), `${tag}: the chapters are ${expected.join(", ")} (${heads.join(", ")})`);
  check(JSON.stringify(toc) === JSON.stringify(expected), `${tag}: the contents lists the same (${toc.join(", ")})`);
}

// ---------------------------------------------------------------------------- the cases
const SIZES = [
  [1440, 900],
  [390, 844],
];
const THEMES = ["light", "dark"];

for (const [w, h] of SIZES) {
  const big = w >= 821;
  for (const theme of THEMES) {
    const sz = `${w}-${theme}`;
    const tag = (who, what) => `${who} ${w}x${h} ${theme}: ${what}`;

    // ===================================================================== the guest, as started (sign-up open, Google set up)
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "guest");
      const t = (what) => tag("guest", what);

      // ---- the shelf: the rail foot (1440) or the tab bar (390)
      await go(page, "/shelf");
      if (big) {
        const foot = await page.locator("aside").innerText();
        check(foot.includes(W.railGuest) && (await page.locator("aside").getByRole("button", { name: "Sign in" }).count()) === 1, t(`the rail foot says "${W.railGuest}" and has one Sign in button`));
        check((await visibleCount(page, 'nav[aria-label="Tabs"]')) === 0, t("no tab bar"));
        await checkLook(page, RAIL_FOOT, t("rail foot"));
      } else {
        check((await visibleCount(page, "aside")) === 0, t("no rail"));
        check((await pageText(page)).includes(W.railGuest) === false && (await page.getByRole("button", { name: "Sign in" }).count()) === 0, t("no sign-in sentence or button on the phone's shelf"));
        check((await visibleCount(page, 'nav[aria-label="Tabs"]')) === 1, t("the tab bar is there"));
        await checkLook(page, 'nav[aria-label="Tabs"]', t("tab bar"));
      }
      check(!(await audit(page, "body")).pageWider, t("the shelf does not scroll sideways"));
      await shot(page, `shelf-guest-${sz}`);

      // ---- the sign-in dialog (from the rail button; the sheet at 390 is the 1440 dialog made narrow)
      if (big) {
        const opener = page.locator("aside").getByRole("button", { name: "Sign in" });
        await opener.focus();
        await opener.click();
        const dlg = page.getByRole("dialog", { name: "Sign in" });
        await dlg.waitFor();
        await page.waitForTimeout(350);
        check((await dlg.locator("h2").innerText()).trim() === W.signInTitle, t(`the dialog is titled "${W.signInTitle}"`));
        await checkGoogleLink(page, "[role=dialog]", t("dialog"));
        await checkLook(page, "[role=dialog]", t("dialog"));
        await checkFocusIn(page, t("dialog"));
        await shot(page, `sign-in-dialog-${sz}`);
        await page.keyboard.press("Escape");
        await checkLeaves(page, t("after Esc"), opener);
        await checkPageLive(page, t("after Esc"));
        check(await opener.evaluate((el) => document.activeElement === el), t("after Esc focus is back on the Sign in button"));
        // opened again while it leaves: the same dialog is live again (one dialog, focus in it, the page behind inert, one Esc closes it)
        await opener.click();
        await dlg.waitFor();
        await page.waitForTimeout(350);
        await page.keyboard.press("Escape");
        await opener.click();
        await page.waitForTimeout(400);
        check((await page.locator("[data-account-modal]").count()) === 1 && (await dlg.count()) === 1, t("opened again during its exit: still one dialog"));
        check(await page.evaluate(() => { const d = document.querySelector("[role=dialog]"); return !!d && !d.hasAttribute("inert") && !d.hasAttribute("data-closing") && d.getAttribute("aria-hidden") !== "true"; }), t("opened again during its exit: the dialog is live (not inert, not leaving)"));
        check(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), t("opened again during its exit: focus is in the dialog"));
        await checkFocusIn(page, t("opened again during its exit"));
        check(await page.evaluate(() => !!document.querySelector("aside")?.closest("[inert]")), t("opened again during its exit: the page behind is inert again"));
        await page.keyboard.press("Escape");
        await checkLeaves(page, t("opened again during its exit, then Esc"), opener);
        await checkPageLive(page, t("opened again during its exit, then Esc"));
        // pressing Esc twice in a row closes it once (no second dialog, nothing doubled)
        await opener.click();
        await dlg.waitFor();
        await page.waitForTimeout(350);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await checkLeaves(page, t("Esc twice"), opener);
        await checkPageLive(page, t("Esc twice"));
        // Close and the scrim
        await opener.click();
        await dlg.waitFor();
        await page.getByRole("button", { name: "Close" }).click();
        await checkLeaves(page, t("after Close"), opener);
        await checkPageLive(page, t("after Close"));
        check(await opener.evaluate((el) => document.activeElement === el), t("after Close focus is back on the Sign in button"));
        await opener.click();
        await dlg.waitFor();
        await page.mouse.click(30, 450);
        await checkLeaves(page, t("after a click on the scrim"), opener);
        await checkPageLive(page, t("after a click on the scrim"));
        check(await opener.evaluate((el) => document.activeElement === el), t("after the scrim focus is back on the Sign in button"));
        // the same dialog as the sheet: the window made narrow while it is open
        await opener.click();
        await dlg.waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(450);
        const sb = await dlg.boundingBox();
        check(!!sb && Math.round(sb.x) === 0 && Math.round(sb.width) === 390 && Math.round(sb.y + sb.height) === 844, `guest ${w}x${h} ${theme}: made narrow, the dialog is the sheet on the bottom edge (${JSON.stringify(sb && { x: Math.round(sb.x), y: Math.round(sb.y), w: Math.round(sb.width), h: Math.round(sb.height) })})`);
        await checkLook(page, "[role=dialog]", `guest 390x844 ${theme} (the dialog made narrow): sheet`);
        await checkFocusIn(page, `guest 390x844 ${theme} (the dialog made narrow): sheet`);
        await shot(page, `sign-in-sheet-390-${theme}`);
        await page.keyboard.press("Escape");
        await checkLeaves(page, `guest 390x844 ${theme} (the dialog made narrow): after Esc on the sheet`, null);
        await checkPageLive(page, `guest 390x844 ${theme} (the dialog made narrow): after Esc on the sheet`);
        await page.setViewportSize({ width: w, height: h });
      }

      // ---- Settings: Account, no Privacy
      await go(page, "/settings");
      await checkChapters(page, t("Settings"), GUEST_CHAPTERS);
      const account = page.locator("#account");
      check((await account.innerText()).includes(W.signInBody), t(`Account says "${W.signInBody}"`));
      await checkGoogleLink(page, "#account", t("Account"));
      check(!(await pageText(page)).includes("New manga are public"), t("no Privacy switch for a guest"));
      await checkLook(page, "main", t("Settings"));
      await shot(page, `settings-guest-${sz}`, { fullPage: true });

      // ---- the two notices, once
      for (const kind of ["closed", "failed"]) {
        await go(page, `/?signin=${kind}`);
        const notice = page.locator(SIGN_IN_NOTICE);
        const said = (await notice.innerText()).replace(/\s+/g, " ");
        check(said.includes(kind === "closed" ? W.closed : W.failed), t(`?signin=${kind}: the notice says "${kind === "closed" ? W.closed : W.failed}"`));
        // the front door keeps the word on the way to the feed, where a guest starts
        check(new URL(page.url()).pathname === "/feed", t(`/?signin=${kind}: it is the feed, at its clean address (${page.url().replace(WEB, "")})`));
        await checkLook(page, SIGN_IN_NOTICE, t(`?signin=${kind} notice`));
        const nb = await notice.locator("> div").boundingBox();
        if (big) {
          // the rail: the feed has an aside of its own, for the manga's facts
          const rb = await page.locator("aside").first().boundingBox();
          check(!!nb && !!rb && nb.x >= rb.x + rb.width - 1, t(`?signin=${kind}: the notice is right of the rail`));
        } else {
          check(!!nb && nb.x >= 0 && nb.x + nb.width <= w, t(`?signin=${kind}: the notice is inside the screen`));
        }
        await shot(page, `notice-${kind}-${sz}`);
        await page.getByRole("button", { name: "Close" }).click();
        await page.waitForTimeout(200);
        check((await notice.innerText()).trim() === "", t(`?signin=${kind}: Close takes the notice away`));
      }
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== two other guests: owner-only sign-up, and Google not set up
    for (const [name, edit, expect] of [
      ["sign-up for the owner only", (b) => ({ ...b, signup: "owner" }), { sentence: W.ownerOnly, link: true }],
      ["Google not set up", (b) => ({ ...b, google: false }), { sentence: W.notSetUp, link: false }],
    ]) {
      const slug = expect.link ? "owner-only" : "no-google";
      const { ctx, page, errors } = await openContext(w, h, theme, "guest", edit);
      const t = (what) => tag(`guest (${name})`, what);
      await go(page, "/shelf");
      if (big) {
        check(!(await page.locator("aside").innerText()).includes(W.railGuest) && (await page.locator("aside").getByRole("button", { name: "Sign in" }).count()) === 0, t("the rail foot has no sentence and no Sign in button"));
        await checkLook(page, RAIL_FOOT, t("rail foot"));
      }
      await go(page, "/settings");
      await checkChapters(page, t("Settings"), GUEST_CHAPTERS);
      check((await page.locator("#account").innerText()).includes(expect.sentence), t(`Account says "${expect.sentence}"`));
      if (expect.link) await checkGoogleLink(page, "#account", t("Account"));
      else check((await page.locator("#account a", { hasText: W.google }).count()) === 0, t("no Google link"));
      await checkLook(page, "main", t("Settings"));
      await page.locator("#account").screenshot({ path: `${OUT}account-guest-${slug}-${sz}.png` });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== the guest reads a public manga: no PDF page links, no source viewer
    // The Sources drawer keeps the lines, the quotes and the marks and drops the "PDF page N" links; /books/{id}/source is the 404 screen
    // for a person who may not see the source, and no PDF page is asked for. (The fixture's Happy Prince book is public and the owner's.)
    {
      const HAPPY = "1299c0bd0f84fc7722eeb820";
      const EDITION = "8bd807c518ebcbba9dc61bee";
      const { ctx, page, errors } = await openContext(w, h, theme, "guest");
      const t = (what) => tag("guest", what);
      const pdfAsked = [];
      page.on("request", (r) => /\/pdf\/(page|info)/.test(r.url()) && pdfAsked.push(r.url()));
      await goBare(page, `/books/${HAPPY}/read?edition=${EDITION}&page=2`, "button");
      await page.getByRole("button", { name: "Sources", exact: true }).first().waitFor({ timeout: 20000 });
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Sources", exact: true }).first().click();
      await page.waitForSelector("#source-drawer", { timeout: 10000 });
      await page.waitForTimeout(500);
      const drawer = (await page.locator("#source-drawer").innerText()).replace(/\s+/g, " ");
      check(!/PDF page/.test(drawer) && (await page.locator('#source-drawer a[href*="/source"]').count()) === 0, t("the Sources drawer has no PDF page links"));
      check(/panel 1/i.test(drawer) && /quoted|paraphrased|dramatized|metaphor/i.test(drawer), t("the drawer keeps the panels, the lines and their marks"));
      check(!/where it comes from in the PDF/.test(drawer), t("the drawer's intro does not promise a PDF"));
      // the drawer's own sizes are looked at by reader-check; here only that dropping the links left nothing that scrolls sideways
      check(!(await audit(page, "body")).pageWider, t("the Sources drawer does not scroll the page sideways"));
      await shot(page, `reader-sources-guest-${sz}`);
      await goBare(page, `/books/${HAPPY}/source?page=3`, "h1");
      await page.waitForTimeout(500);
      check((await page.locator("h1").first().innerText()).trim() === "This page is not here." && (await pageText(page)).includes("The link may be old, or the manga was made private or removed."), t("/books/{id}/source is the 404 screen"));
      check((await page.locator('main img[alt^="Page"]').count()) === 0 && pdfAsked.length === 0, t(`no PDF page was asked for (${pdfAsked.length})`));
      // sizes of the screen's own words and controls (its starburst may reach past main, as on every 404; the page itself must not scroll sideways)
      const look = await audit(page, "main");
      check(!look.pageWider, t("404 screen: the page does not scroll sideways"));
      check(look.small.length === 0 && look.under.length === 0, t(`404 screen: targets and texts big enough ${look.small.concat(look.under).join("; ")}`));
      await shot(page, `source-404-guest-${sz}`);
      // the reader's failed pages (7 and 8 of the public fixture book in state done; it has no undrawn page there, so "Resume drawing"
      // is covered by the PageState unit test): the guest reads the state with neither paid button
      for (const [n, title, button] of [[7, "This page could not be drawn", "Retry failed pages"], [8, "This page could not be drawn", "Retry failed pages"]]) {
        await goBare(page, `/books/${HAPPY}/read?edition=${EDITION}&page=${n}`, '[class*="stateText"]');
        await page.waitForTimeout(600);
        const body = await pageText(page);
        check(body.includes(title), t(`reader page ${n} shows "${title}"`));
        check(!body.includes(button) && !body.includes("Resume drawing") && (await page.getByRole("button", { name: button }).count()) === 0, t(`reader page ${n}: no "${button}" and no "Resume drawing" for a guest`));
      }
      await shot(page, `reader-failed-page-guest-${sz}`);
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
    {
      // the owner (the maker) still has the links and the viewer
      const HAPPY = "1299c0bd0f84fc7722eeb820";
      const EDITION = "8bd807c518ebcbba9dc61bee";
      const { ctx, page, errors } = await openContext(w, h, theme, "owner");
      const t = (what) => tag("owner", what);
      await goBare(page, `/books/${HAPPY}/read?edition=${EDITION}&page=2`, "button");
      await page.getByRole("button", { name: "Sources", exact: true }).first().waitFor({ timeout: 20000 });
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "Sources", exact: true }).first().click();
      await page.waitForSelector("#source-drawer", { timeout: 10000 });
      await page.waitForTimeout(500);
      check((await page.locator('#source-drawer a[href*="/source"]').count()) > 0 && /PDF page \d+/.test(await page.locator("#source-drawer").innerText()), t("the Sources drawer has the PDF page links"));
      // the maker keeps the buttons (and the test hook) on the same pages
      for (const [n, button] of [[7, "Retry failed pages"], [8, "Retry failed pages"]]) {
        await goBare(page, `/books/${HAPPY}/read?edition=${EDITION}&page=${n}`, '[class*="stateText"]');
        await page.waitForTimeout(600);
        check((await page.getByRole("button", { name: button }).count()) === 1, t(`reader page ${n}: the maker has "${button}" (never pressed)`));
      }
      await goBare(page, `/books/${HAPPY}/source?page=3`, "header");
      await page.waitForSelector('img[alt*="3"]', { timeout: 20000 });
      check(!/not here/.test(await pageText(page)), t("/books/{id}/source opens the PDF viewer"));
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== the owner
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "owner");
      const t = (what) => tag("owner", what);
      await go(page, "/shelf");
      if (big) {
        const foot = await page.locator("aside").innerText();
        check(foot.includes("Sample Owner") && foot.includes("@sample_owner") && !/Sign in/.test(foot), t("the rail foot shows Sample Owner and @sample_owner, no Sign in"));
        await checkLook(page, RAIL_FOOT, t("rail foot"));
      } else {
        check((await visibleCount(page, "aside")) === 0 && (await visibleCount(page, 'nav[aria-label="Tabs"]')) === 1, t("the tab bar, no rail"));
        await checkLook(page, 'nav[aria-label="Tabs"]', t("tab bar"));
      }
      check(!(await audit(page, "body")).pageWider, t("the shelf does not scroll sideways"));
      await shot(page, `shelf-owner-${sz}`);

      await go(page, "/settings");
      await checkChapters(page, t("Settings"), OWNER_CHAPTERS);
      const priv = page.locator("#privacy");
      check(await priv.getByRole("switch", { name: "New manga are public" }).isChecked(), t("Privacy: New manga are public is on (the server's default)"));
      const acc = page.locator("#account");
      check((await acc.getByLabel("Display name").inputValue()) === "Sample Owner" && (await acc.getByLabel("Handle", { exact: true }).inputValue()) === "sample_owner", t("Account: the display name and the handle are filled in"));
      const accText = await acc.innerText();
      check(accText.includes("owner@example.test") && accText.includes("Google") && (await acc.getByRole("button", { name: "Sign out" }).count()) === 1, t("Account: the email, Google and Sign out"));
      check((await acc.locator("a", { hasText: W.google }).count()) === 0, t("Account: no Continue with Google for a signed-in person"));
      await checkLook(page, "main", t("Settings"));
      await shot(page, `settings-owner-${sz}`, { fullPage: true });

      // what each control does (every request is aborted)
      await go(page, "/settings");
      const sw = page.locator("#privacy").getByRole("switch", { name: "New manga are public" });
      await expectWrites(page, t("the privacy switch"), ["POST /auth/me"], async () => {
        await sw.click({ force: true });
      });
      check((await page.locator("#privacy [role=alert]").innerText()).trim() === W.saveUnclear && (await sw.isChecked()), t(`Privacy: the switch goes back and says "${W.saveUnclear}"`));
      await page.locator("#privacy").screenshot({ path: `${OUT}privacy-failed-${sz}.png` });

      await go(page, "/settings");
      const handle = page.locator("#account").getByLabel("Handle", { exact: true });
      const saveHandle = page.locator("#account").getByRole("button", { name: "Save handle" });
      await handle.fill("ab");
      await expectWrites(page, t("Save handle with a handle that is too short"), [], async () => {
        await saveHandle.click();
      });
      check((await page.locator("#account [role=alert]").innerText()).trim() === W.handleLength && (await handle.getAttribute("aria-invalid")) === "true", t(`Account: "${W.handleLength}"`));
      await page.locator("#account").screenshot({ path: `${OUT}account-handle-problem-${sz}.png` });
      await handle.fill("sample_owner_2");
      await expectWrites(page, t("Save handle with a good handle"), ["POST /auth/me"], async () => {
        await saveHandle.click();
      });
      check((await page.locator("#account [role=alert]").innerText()).trim() === W.saveUnclear, t(`Account: the failed save says "${W.saveUnclear}"`));

      await go(page, "/settings");
      await expectWrites(page, t("Sign out"), ["POST /auth/signout"], async () => {
        await page.locator("#account").getByRole("button", { name: "Sign out" }).click();
      });
      check((await page.locator("#account [role=alert]").innerText()).trim() === W.signOutFailed, t(`Account: the failed sign-out says "${W.signOutFailed}"`));
      await page.locator("#account").screenshot({ path: `${OUT}account-signout-failed-${sz}.png` });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== the member
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "member");
      const t = (what) => tag("member", what);
      await go(page, "/shelf");
      if (big) {
        const foot = await page.locator("aside").innerText();
        check(foot.includes("Sample Reader") && foot.includes("@sample") && !/Sign in/.test(foot), t("the rail foot shows Sample Reader and @sample, no Sign in"));
        await checkLook(page, RAIL_FOOT, t("rail foot"));
      } else {
        check((await visibleCount(page, "aside")) === 0 && (await visibleCount(page, 'nav[aria-label="Tabs"]')) === 1, t("the tab bar, no rail"));
      }
      check((await page.getByRole("dialog").count()) === 0, t("no handle dialog for a person who was welcomed"));
      await shot(page, `shelf-member-${sz}`);
      await go(page, "/settings");
      await checkChapters(page, t("Settings"), MEMBER_CHAPTERS);
      check((await page.locator("#account").getByLabel("Display name").inputValue()) === "Sample Reader", t("Account: the display name is Sample Reader"));
      await checkLook(page, "main", t("Settings"));
      await shot(page, `settings-member-${sz}`, { fullPage: true });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== Settings: the owner-only chapters, and Delete account
    // The member sees "Delete account…" and none of the server's own facts; the owner sees Server status and Models for each step and,
    // in place of the button, the line that the owner account can't be deleted here. The delete dialog is opened and looked at; the
    // danger button is never pressed (the run expects no write from it, and the abort rule would stop one).
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "member");
      const t = (what) => tag("member", what);
      await go(page, "/settings");
      const text = await pageText(page);
      check(!text.includes("Server status") && !text.includes("Models for each step") && !/Job runner|Change models/.test(text), t("Settings has no Server status and no Models for each step"));
      check(!text.includes("Review the plan before drawing") && (await page.locator("#drawing").count()) === 0, t("Settings has no plan review choice and no Drawing chapter (the maker's alone)"));
      check(text.includes("Your reading settings, your privacy and your account.") && text.includes("On the PanelSummary server.") && !/On your computer|How this copy|MongoDB/.test(text), t("the lede and About speak for the server"));
      const acc = page.locator("#account");
      const del = acc.getByRole("button", { name: W.deleteButton });
      check((await del.count()) === 1 && !(await acc.innerText()).includes(W.ownerCantDelete), t(`Account has "${W.deleteButton}" and not the owner line`));
      await checkLook(page, "main", t("Settings with Delete account…"));

      await expectWrites(page, t("opening the delete dialog, typing in it and closing it"), [], async () => {
        await del.focus();
        await del.click();
        const dlg = page.getByRole("dialog", { name: W.deleteTitle });
        await dlg.waitFor();
        await page.waitForTimeout(350);
        const said = await dlg.evaluate((d) => {
          const parts = Array.from(document.getElementById(d.getAttribute("aria-describedby") ?? "")?.children ?? []);
          /** The element that holds the words: a note has its own boxes around them. */
          const words = (el) => (el.firstElementChild ? words(el.firstElementChild) : el);
          return { texts: parts.map((el) => el.textContent), sizes: parts.map((el) => getComputedStyle(words(el)).fontSize), notes: parts.map((el) => /_note(_|$| )/.test(String(el.className))) };
        });
        check((await dlg.locator("h2").innerText()).trim() === W.deleteTitle && JSON.stringify(said.texts) === JSON.stringify(W.deleteBody), t(`the dialog says "${W.deleteTitle}" and is described by its three paragraphs, word for word ${JSON.stringify(said.texts) === JSON.stringify(W.deleteBody) ? "" : JSON.stringify(said.texts)}`));
        check(said.sizes.every((s) => s === "16px") && said.sizes.length === 3, t(`the three paragraphs are at 16 px (${said.sizes.join(", ")})`));
        check(said.notes.join() === "false,true,false", t(`the paragraph about what stays, and only it, is in a note (${said.notes.join(", ")})`));
        check((await page.getByRole("dialog").count()) === 1, t("one dialog on the page"));
        const field = dlg.getByLabel("Type @sample to confirm");
        const danger = dlg.getByRole("button", { name: W.deleteConfirm });
        const off = async () => (await danger.getAttribute("aria-disabled")) === "true";
        check((await field.count()) === 1 && (await dlg.getByRole("button", { name: "Cancel" }).count()) === 1 && (await danger.count()) === 1, t("a field, Cancel and the danger button"));
        check(await off(), t(`"${W.deleteConfirm}" is off before anything is typed`));
        await shot(page, `settings-member-delete-dialog-${sz}`);
        for (const wrong of ["sampl", "sample2", "other", "@@sample"]) {
          await field.fill(wrong);
          check(await off(), t(`"${W.deleteConfirm}" stays off for "${wrong}"`));
        }
        await checkLook(page, "[role=dialog]", t("delete dialog"));
        await checkFocusIn(page, t("delete dialog"));
        await field.fill("@Sample");
        check(!(await off()), t(`"${W.deleteConfirm}" is on once the handle is typed (not pressed)`));
        await shot(page, `settings-member-delete-dialog-typed-${sz}`);
        if (w < 821) await checkShortPhone(page, dlg, t);
        // Cancel, Esc and the scrim each close it and give focus back to the button that opened it
        await dlg.getByRole("button", { name: "Cancel" }).click();
        await page.waitForTimeout(250);
        await checkPageLive(page, t("after Cancel"));
        check(await del.evaluate((el) => document.activeElement === el), t("after Cancel focus is back on Delete account…"));
        await del.click();
        await dlg.waitFor();
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
        await checkPageLive(page, t("after Esc"));
        check(await del.evaluate((el) => document.activeElement === el), t("after Esc focus is back on Delete account…"));
        await del.click();
        await dlg.waitFor();
        await page.mouse.click(w >= 821 ? 30 : Math.round(w / 2), 30);
        await page.waitForTimeout(250);
        await checkPageLive(page, t("after a click on the scrim"));
      });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "owner");
      const t = (what) => tag("owner", what);
      await go(page, "/settings");
      const text = await pageText(page);
      check(text.includes("Server status") && text.includes("Models for each step"), t("Settings has Server status and Models for each step"));
      const acc = page.locator("#account");
      check((await acc.getByRole("button", { name: W.deleteButton }).count()) === 0 && (await acc.innerText()).includes(W.ownerCantDelete), t(`Account has the line "${W.ownerCantDelete}" and no Delete account… button`));
      await checkLook(page, "main", t("Settings with the owner line"));
      await acc.screenshot({ path: `${OUT}account-owner-line-${sz}.png` });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== the member who may not change the handle yet
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "member", (b) => ({ ...b, user: b.user && { ...b.user, handle_can_change_on: "2027-01-18" } }));
      const t = (what) => tag("member (handle wait)", what);
      await go(page, "/settings");
      const acc = page.locator("#account");
      check(await acc.getByLabel("Handle", { exact: true }).isDisabled() && (await acc.getByRole("button", { name: "Save handle" }).isDisabled()), t("the handle field and Save handle are off"));
      check(/You can change your handle again on \d{1,2} \w+ 20\d\d\./.test(await acc.innerText()), t("Account says when the handle can be changed again"));
      await checkLook(page, "#account", t("Account"));
      await acc.screenshot({ path: `${OUT}account-handle-wait-${sz}.png` });
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }

    // ===================================================================== the handle dialog (a member the server has not welcomed)
    {
      const notWelcomed = (b) => ({ ...b, user: b.user && { ...b.user, welcomed: false } });
      const { ctx, page, errors } = await openContext(w, h, theme, "member", notWelcomed);
      const t = (what) => tag("member (first sign-in)", what);
      const dlg = page.getByRole("dialog", { name: W.handleTitle });
      const open = async () => {
        await go(page, "/shelf");
        await dlg.waitFor({ timeout: 10000 });
        await page.waitForTimeout(350);
      };

      await open();
      check((await dlg.locator("h2").innerText()).trim() === W.handleTitle && (await dlg.getByLabel("Your handle").inputValue()) === "sample", t(`the dialog says "${W.handleTitle}" and holds the handle sample`));
      await checkLook(page, "[role=dialog]", t("dialog"));
      await checkFocusIn(page, t("dialog"));
      await shot(page, `handle-dialog-${sz}`);

      // Save with a handle that cannot be taken: no request, one sentence
      const field = dlg.getByLabel("Your handle");
      await field.fill("ab");
      await expectWrites(page, t("Save with a handle that is too short"), [], async () => {
        await dlg.getByRole("button", { name: "Save", exact: true }).click();
      });
      check((await dlg.locator("[role=alert]").innerText()).trim() === W.handleLength && (await field.getAttribute("aria-invalid")) === "true", t(`the dialog says "${W.handleLength}"`));
      await shot(page, `handle-dialog-problem-${sz}`);

      // Save with a good handle: one POST (aborted), the dialog stays and says so
      await field.fill("reader_2");
      await expectWrites(page, t("Save with a good handle"), ["POST /auth/me"], async () => {
        await dlg.getByRole("button", { name: "Save", exact: true }).click();
      });
      check((await dlg.locator("[role=alert]").innerText()).trim() === W.saveUnclear && (await dlg.count()) === 1, t(`the failed save leaves the dialog open and says "${W.saveUnclear}"`));
      await checkLook(page, "[role=dialog]", t("dialog with the failed save"));
      await shot(page, `handle-dialog-failed-${sz}`);

      // Keep it: one POST (aborted), the dialog stays and says so
      await open();
      await expectWrites(page, t("Keep it"), ["POST /auth/me"], async () => {
        await dlg.getByRole("button", { name: "Keep it" }).click();
      });
      check((await dlg.locator("[role=alert]").innerText()).trim() === W.saveUnclear, t(`the failed Keep it says "${W.saveUnclear}"`));

      // Close, Esc and the scrim: the dialog goes at once, one POST goes out in the background (aborted)
      for (const [how, press] of [
        ["Close", () => dlg.getByRole("button", { name: "Close" }).click()],
        ["Esc", () => page.keyboard.press("Escape")],
        ["a click on the scrim", () => page.mouse.click(w >= 821 ? 30 : Math.round(w / 2), 30)],
      ]) {
        await open();
        await expectWrites(page, t(how), ["POST /auth/me"], async () => {
          await press();
          check((await page.getByRole("dialog").count()) === 0, t(`${how} closes the dialog at once`));
          await checkLeaves(page, t(how), null);
        });
        await checkPageLive(page, t(`after ${how}`));
      }
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
  }
}

// ===================================================================== the delete dialog leaves as the other dialogs do (motion on)
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const t = (what) => `delete dialog exit ${w}x${h}: ${what}`;
  const { ctx, page, errors } = await openContext(w, h, "light", "member", null, true);
  await go(page, "/settings");
  const del = page.locator("#account").getByRole("button", { name: W.deleteButton });
  await expectWrites(page, t("open and Esc"), [], async () => {
    await del.click();
    await page.getByRole("dialog", { name: W.deleteTitle }).waitFor();
    await page.waitForTimeout(350);
    await page.keyboard.press("Escape");
    check((await page.locator("[role=dialog][data-closing]").count()) === 1, t("after Esc the dialog is still there, leaving"));
    await checkLeaves(page, t("Esc"), del);
  });
  // opened again during its exit (with something typed): the button works at once, and the dialog is a new one
  await expectWrites(page, t("type, Esc, open again during the exit"), [], async () => {
    // held before it is opened: while the dialog is live the page is inert, so a role locator no longer finds the button
    const opener = await del.elementHandle();
    await del.click();
    const dlg = page.getByRole("dialog", { name: W.deleteTitle });
    await dlg.getByRole("textbox").fill("samp");
    const left = await opener.evaluate(async (button) => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const leaving = document.querySelectorAll("[role=dialog][data-closing]").length;
      button.click();
      return leaving;
    });
    check(left === 1, t("the button was pressed while the dialog was leaving"));
    await page.waitForTimeout(400);
    const now = await page.locator("[role=dialog]").evaluateAll((ds) => ds.map((d) => ({ closing: d.hasAttribute("data-closing"), typed: d.querySelector("input")?.value, focus: d.contains(document.activeElement) })));
    check(JSON.stringify(now) === JSON.stringify([{ closing: false, typed: "", focus: true }]), t(`one live dialog, focus in it, the field empty (${JSON.stringify(now)})`));
    await page.keyboard.press("Escape");
  });
  check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
  await ctx.close();
}

// ===================================================================== a deletion nobody can vouch for: the sentence on a short phone
// The one case that presses "Delete my account". The script answers POST /auth/delete itself with a 504, as a proxy would, so the request
// never reaches the API (the context's abort rule stands behind it).
for (const theme of THEMES) {
  const t = (what) => `delete, unclear answer 390x700 ${theme}: ${what}`;
  const { ctx, page, errors } = await openContext(390, 700, theme, "member");
  let answered = 0;
  await page.route(`${API}/auth/delete`, (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    mocked.add(req);
    answered++;
    return route.fulfill({ status: 504, contentType: "text/html", headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" }, body: "<h1>504 Gateway Time-out</h1>" });
  });
  await go(page, "/settings");
  await page.locator("#account").getByRole("button", { name: W.deleteButton }).click();
  const dlg = page.getByRole("dialog", { name: W.deleteTitle });
  await dlg.getByRole("textbox").fill("sample");
  await dlg.getByRole("button", { name: W.deleteConfirm }).click();
  const alert = dlg.getByRole("alert");
  await alert.waitFor();
  check(answered === 1, t("one request, answered by the script"));
  check((await alert.innerText()).trim() === W.deleteUnclear, t(`announced (role=alert): "${W.deleteUnclear}"`));
  check((await dlg.getByRole("textbox").getAttribute("aria-describedby")) === (await alert.getAttribute("id")), t("the field is described by it"));
  /** Whether the whole element is on screen with nothing over its top, middle or bottom line. */
  const whole = (el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && [r.top + 2, r.top + r.height / 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + Math.min(r.width / 2, 60), y)));
  };
  await alert.scrollIntoViewIfNeeded();
  check(await alert.evaluate(whole), t("the whole sentence is on screen"));
  await shot(page, `delete-dialog-unclear-390x700-${theme}`);
  for (const control of [dlg.getByRole("textbox"), dlg.getByRole("button", { name: "Cancel" }), dlg.getByRole("button", { name: W.deleteConfirm })]) {
    await control.scrollIntoViewIfNeeded();
    check(await control.evaluate(whole), t(`${(await control.innerText()) || "the field"} is on screen and uncovered`));
  }
  check((await dlg.getByRole("button", { name: W.deleteConfirm }).getAttribute("aria-disabled")) !== "true", t("the buttons work again"));
  check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
  await ctx.close();
}

// ===================================================================== the exit, with motion on (every other case here runs with reduced motion, where a dialog is unmounted at once)
// A dialog that is leaving takes no click, key or submit, hands the page back at once, and a dialog opened again during its exit is the
// live one: one dialog, focus in it, the page behind inert, and the exit's timer does not take it away afterwards.
{
  const leaving = (page) =>
    page.evaluate(() => {
      const d = document.querySelector("[role=dialog]");
      const sc = document.querySelector("[data-account-modal]")?.previousElementSibling;
      if (!d) return null;
      const link = d.querySelector("a");
      const r = link?.getBoundingClientRect();
      const top = r ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
      return {
        count: document.querySelectorAll("[data-account-modal]").length,
        closing: d.hasAttribute("data-closing"),
        hidden: d.getAttribute("aria-hidden") === "true",
        inert: d.hasAttribute("inert"),
        animated: getComputedStyle(d).animationName !== "none" && getComputedStyle(d).animationName.includes("-out") || getComputedStyle(d).animationName.includes("sink"),
        noClicks: getComputedStyle(d).pointerEvents === "none" && getComputedStyle(sc).pointerEvents === "none",
        linkReachable: !!top && d.contains(top),
        focusIn: !!document.activeElement?.closest("[role=dialog]"),
        pageInert: !!document.querySelector("aside")?.closest("[inert]"),
      };
    });
  /** The phone sheet, at 390 with motion on, opened from the Sign in button of /welcome (the phone has no rail). */
  async function sheetWithMotion(theme) {
    const tg = (what) => `exit with motion 390x844 ${theme}: ${what}`;
    // with making open: while it is closed (the fixture) /welcome has no Sign in button of its own
    const { ctx, page, errors } = await openContext(390, 844, theme, "guest", (b) => ({ ...b, making: "open" }), true);
    const hits = [];
    page.on("request", (r) => {
      if (/\/auth\/google/.test(r.url())) hits.push(r.url());
    });
    // this pass clicks the Google link (while the sheet leaves, when it must do nothing): if it ever did something, the request stops
    // here, before the click can reach Google, and is counted (the check below fails on it)
    const googleTries = [];
    await page.route("**/auth/google/**", (route) => {
      googleTries.push(route.request().url());
      return route.abort();
    });
    await go(page, "/welcome");
    const opener = page.locator("main").getByRole("button", { name: "Sign in" });
    const dlg = page.getByRole("dialog", { name: "Sign in" });
    const openIt = async () => {
      await opener.focus();
      await opener.click();
      await dlg.waitFor();
      await page.waitForTimeout(350);
    };
    const overflow = () => page.evaluate(() => document.documentElement.style.overflow);
    await openIt();
    const sb = await dlg.boundingBox();
    check(!!sb && Math.round(sb.x) === 0 && Math.round(sb.width) === 390 && Math.round(sb.y + sb.height) === 844, tg("it is the sheet on the bottom edge"));
    check((await overflow()) === "hidden", tg("the page does not scroll while the sheet is open"));
    // Esc: leaving at once; the page scrolls again at once; focus is back on the button
    await page.keyboard.press("Escape");
    const a = await leaving(page);
    check(!!a && a.closing && a.hidden && a.inert && a.animated && a.noClicks, tg(`it is leaving at once: marked, hidden, inert, no clicks, the sheet slides down ${JSON.stringify(a)}`));
    check((await overflow()) === "", tg("the page scrolls again while the sheet slides down"));
    // a real click on the Google link and Enter with nothing focused, while it slides: nothing happens
    const url0 = page.url();
    const box = await page.evaluate(() => {
      const r = document.querySelector("[role=dialog] a")?.getBoundingClientRect();
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    });
    if (box) {
      await expectWrites(page, tg("a click on the link while the sheet leaves"), [], async () => {
        await page.mouse.click(box.x, box.y);
      });
    }
    check(!!box, tg("the Google link was there to press"));
    await page.evaluate(() => {
      document.activeElement?.blur();
      document.querySelector("[role=dialog] a")?.focus();
    });
    check(await page.evaluate(() => !document.activeElement?.closest("[role=dialog]")), tg("the link cannot take focus while the sheet leaves"));
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    check(page.url() === url0 && hits.length === 0 && googleTries.length === 0, tg(`the click and Enter on the Google link did nothing: same address, no request to /auth/google (${page.url()}, ${hits.length} seen, ${googleTries.length} stopped)`));
    await checkLeaves(page, tg("Esc"), null);
    // a second run of the same, to measure where focus goes back (the sheet is gone by now, so this is a fresh one)
    await openIt();
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("Esc, focus"), opener);
    await checkPageLive(page, tg("Esc"));
    // Esc twice: one exit
    await openIt();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("Esc twice"), opener);
    await checkPageLive(page, tg("Esc twice"));
    // opened again during its exit: one live sheet
    await openIt();
    await page.keyboard.press("Escape");
    await opener.click();
    for (const wait of [60, 300, 500]) {
      await page.waitForTimeout(wait);
      const b = await leaving(page);
      check(!!b && b.count === 1 && !b.closing && !b.hidden && !b.inert && b.focusIn, tg(`opened again during its exit, ${wait} ms later: one sheet, live, focus in it ${JSON.stringify(b)}`));
      check((await overflow()) === "hidden", tg(`opened again during its exit, ${wait} ms later: the page does not scroll`));
    }
    await shot(page, `exit-sheet-reopened-${theme}`);
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("opened again during its exit, then Esc"), opener);
    // a client move while it is open: the dialog belongs to the page it was opened on, so it leaves, and the first frame that shows it
    // leaving already has the page back (not inert, scrolling again)
    await go(page, "/shelf");
    await page.evaluate(() => window.next.router.push("/welcome"));
    await page.waitForURL("**/welcome");
    await page.locator("main").getByRole("button", { name: "Sign in" }).waitFor();
    await openIt();
    await page.evaluate(() => {
      window.__first = null;
      const look = () => {
        if (document.querySelector("[data-closing]")) {
          window.__first = { overflow: document.documentElement.style.overflow, inert: !!document.body.querySelector(":scope > [inert]"), focusInDialog: !!document.activeElement?.closest("[role=dialog]") };
        } else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
      history.back();
    });
    await page.waitForFunction(() => window.__first !== null, null, { timeout: 2000 });
    const first = await page.evaluate(() => window.__first);
    check(first.overflow === "" && !first.inert && !first.focusInDialog, tg(`a route change closes it: the first frame that shows it leaving has the page back ${JSON.stringify(first)}`));
    await page.locator("[role=dialog]").waitFor({ state: "detached", timeout: 300 });
    await checkPageLive(page, tg("after a route change"));
    // one client move during an exit
    await page.evaluate(() => window.next.router.push("/welcome"));
    await page.locator("main").getByRole("button", { name: "Sign in" }).waitFor();
    await openIt();
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.next.router.push("/shelf"));
    await page.locator("[role=dialog]").waitFor({ state: "detached", timeout: 300 });
    await page.waitForTimeout(400);
    await checkPageLive(page, tg("a client move during the exit"));
    check((await page.locator("[role=dialog]").count()) === 0, tg("a client move during the exit leaves no dialog"));
    await shot(page, `exit-sheet-end-${theme}`);
    check(errors.length === 0, tg(`no console errors or aria-hidden warnings ${errors.join(" | ")}`));
    await ctx.close();
  }
  for (const theme of THEMES) {
    const tg = (what) => `exit with motion 1440x900 ${theme}: ${what}`;
    const { ctx, page, errors } = await openContext(1440, 900, theme, "guest", null, true);
    await go(page, "/shelf");
    const opener = page.locator("aside").getByRole("button", { name: "Sign in" });
    const dlg = page.getByRole("dialog", { name: "Sign in" });
    const openIt = async () => {
      await opener.focus();
      await opener.click();
      await dlg.waitFor();
      await page.waitForTimeout(350);
    };
    // Esc: leaving at once, then gone
    await openIt();
    await page.keyboard.press("Escape");
    const a = await leaving(page);
    check(!!a && a.closing && a.hidden && a.inert && a.animated && a.noClicks, tg(`it is leaving at once: marked, hidden, inert, no clicks, the exit plays ${JSON.stringify(a)}`));
    check(!!a && !a.linkReachable && !a.focusIn && !a.pageInert, tg(`the Google link cannot be reached by the pointer, focus is out of it and the page is live ${JSON.stringify(a)}`));
    await checkLeaves(page, tg("Esc"), opener);
    // Esc twice in a row: one exit, one dialog, nothing doubled
    await openIt();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("Esc twice"), opener);
    await checkPageLive(page, tg("Esc twice"));
    // Tab and Shift+Tab while it leaves go to the page, never into the dialog (what keeps them out is the inert attribute, checked above)
    await openIt();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    check(await page.evaluate(() => !document.activeElement?.closest("[role=dialog]")), tg("Tab while it leaves does not go into it"));
    await page.keyboard.press("Shift+Tab");
    check(await page.evaluate(() => !document.activeElement?.closest("[role=dialog]")), tg("Shift+Tab while it leaves does not go into it"));
    await checkLeaves(page, tg("Tab"), null);
    // opened again straight away
    await openIt();
    await page.keyboard.press("Escape");
    await opener.click();
    for (const wait of [60, 300, 500]) {
      await page.waitForTimeout(wait);
      const b = await leaving(page);
      check(!!b && b.count === 1 && !b.closing && !b.hidden && !b.inert && b.focusIn && b.pageInert, tg(`opened again during its exit, ${wait} ms later: one dialog, live, focus in it, page behind inert ${JSON.stringify(b)}`));
    }
    await checkFocusIn(page, tg("opened again during its exit"));
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("opened again during its exit, then Esc"), opener);
    await checkPageLive(page, tg("opened again during its exit, then Esc"));
    // opened again at the very end of the exit (150 ms of 160), and the same again closed and opened twice in a row
    await openIt();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    await opener.click();
    await page.waitForTimeout(500);
    const c = await leaving(page);
    check(!!c && c.count === 1 && !c.closing && !c.inert && c.focusIn && c.pageInert, tg(`opened again at the end of its exit: one dialog, live ${JSON.stringify(c)}`));
    await page.keyboard.press("Escape");
    await opener.click();
    await page.keyboard.press("Escape");
    await opener.click();
    await page.waitForTimeout(500);
    const d = await leaving(page);
    check(!!d && d.count === 1 && !d.closing && !d.inert && d.focusIn && d.pageInert, tg(`closed and opened twice in a row: one dialog, live ${JSON.stringify(d)}`));
    await shot(page, `exit-sign-in-reopened-${theme}`);
    await page.keyboard.press("Escape");
    await checkLeaves(page, tg("after the double reopen"), opener);
    await checkPageLive(page, tg("after the double reopen"));
    check(errors.length === 0, tg(`no console errors ${errors.join(" | ")}`));
    await ctx.close();

    await sheetWithMotion(theme);

    // the handle dialog: Esc, then gone; its buttons do nothing while it leaves
    {
      const tm = (what) => `exit with motion (first sign-in) 1440x900 ${theme}: ${what}`;
      const notWelcomed = (b) => ({ ...b, user: b.user && { ...b.user, welcomed: false } });
      const m = await openContext(1440, 900, theme, "member", notWelcomed, true);
      const hd = m.page.getByRole("dialog", { name: W.handleTitle });
      await go(m.page, "/shelf");
      await hd.waitFor({ timeout: 10000 });
      await m.page.waitForTimeout(350);
      await expectWrites(m.page, tm("Esc"), ["POST /auth/me"], async () => {
        await m.page.keyboard.press("Escape");
        const e = await leaving(m.page);
        check(!!e && e.closing && e.hidden && e.inert && e.animated && e.noClicks, tm(`it is leaving at once ${JSON.stringify(e)}`));
        // no opener to go back to: focus is on the page (<main>), not left inside the hidden dialog
        check(!e.focusIn && (await m.page.evaluate(() => document.activeElement?.id === "main")), tm("focus is on the page, not inside the dialog that is leaving"));
        await m.page.keyboard.press("Escape");
        await checkLeaves(m.page, tm("Esc"), null);
      });
      await checkPageLive(m.page, tm("after Esc"));
      check(m.errors.length === 0, tm(`no console errors ${m.errors.join(" | ")}`));
      await m.ctx.close();
    }
  }
}

// ===================================================================== the sign-in notice and the Back button
// The notice (?signin=closed or ?signin=failed) takes its words from the address and then cleans the address with a history call after
// Next's own history patch has run. If a Next upgrade ever changes that order, Back would show the page that was left, with the right
// address. So: a full load of the address with the notice, a client move to the book page, then Back must show the SHELF (not the
// book page), the clean address, no notice, and Back from Settings must do the same. The reader (full load, then Sources, then the
// PDF viewer, then Back) must show the READER. Run again at every Next.js upgrade. (The guest has no PDF link any more, so the
// reader case is the owner's.)
{
  const HAPPY = "1299c0bd0f84fc7722eeb820";
  const EDITION = "8bd807c518ebcbba9dc61bee";
  for (const [w, h] of SIZES) {
    for (const kind of ["closed", "failed"]) {
      const tg = (what) => `Back ${w}x${h} ?signin=${kind}: ${what}`;
      {
        const { ctx, page, errors } = await openContext(w, h, "light", "guest");
        const rsc = [];
        page.on("request", (r) => r.url().includes("_rsc") && rsc.push(r.url()));
        await go(page, `/shelf?signin=${kind}`);
        const before = rsc.length;
        await page.waitForTimeout(800);
        check(rsc.length === before, tg(`the clean-up fetched nothing (RSC requests ${before} -> ${rsc.length})`));
        check((await page.locator(SIGN_IN_NOTICE).innerText()).includes("Sign-in"), tg("the notice is shown"));
        const keys = await page.evaluate(() => (history.state ? Object.keys(history.state) : null));
        check(!!keys && keys.includes("__NA"), tg(`history.state keeps Next's own key (${JSON.stringify(keys)})`));
        check(!page.url().includes("signin"), tg("the address is clean"));
        // a client move: pick the volume up, follow its Book page link
        await page.locator(`[data-vol="${HAPPY}"]`).click();
        await page.locator(`[role=dialog] a[href="/books/${HAPPY}"]`).first().click();
        await page.waitForURL(`**/books/${HAPPY}`);
        await page.waitForSelector("#main", { timeout: 20000 });
        check((await page.locator(`[data-vol="${HAPPY}"]`).count()) === 0, tg("the book page is shown"));
        await page.goBack();
        await page.waitForTimeout(1200);
        check(page.url() === `${WEB}/shelf`, tg(`Back goes to the clean shelf address (${page.url().replace(WEB, "")})`));
        check((await page.locator(`[data-vol="${HAPPY}"]`).count()) === 1, tg("after Back the SHELF is shown, not the book page"));
        check((await page.locator(SIGN_IN_NOTICE).innerText()) === "", tg("no notice after Back"));
        // away to Settings and Back once more
        await page.locator('a[href="/settings"]:visible').first().click();
        await page.waitForURL("**/settings");
        await page.goBack();
        await page.waitForTimeout(800);
        check(page.url() === `${WEB}/shelf` && (await page.locator(`[data-vol="${HAPPY}"]`).count()) === 1, tg(`a second Back: the clean address and the shelf (${page.url().replace(WEB, "")})`));
        await page.reload({ waitUntil: "load" });
        await page.waitForTimeout(800);
        check((await page.locator(SIGN_IN_NOTICE).innerText()) === "" && !page.url().includes("signin"), tg("a reload does not repeat the notice"));
        check(errors.length === 0, tg(`no console errors${errorBlock(errors)}`));
        await ctx.close();
      }
      {
        // the reader: a full load with the notice, then Sources, then the PDF viewer (the maker's link), then Back
        const { ctx, page, errors } = await openContext(w, h, "light", "owner");
        const readUrl = `${WEB}/books/${HAPPY}/read?edition=${EDITION}&page=1`;
        await goBare(page, `/books/${HAPPY}/read?edition=${EDITION}&page=1&signin=${kind}`, "button");
        await page.waitForTimeout(900);
        check((await page.locator("body > [role=status]").first().innerText()).includes("Sign-in"), tg("reader: the notice is shown"));
        const keys = await page.evaluate(() => (history.state ? Object.keys(history.state) : null));
        check(!!keys && keys.includes("__NA") && page.url() === readUrl, tg(`reader: the address is clean and history.state keeps Next's key (${page.url().replace(WEB, "")})`));
        await page.getByRole("button", { name: "Sources", exact: true }).first().click();
        await page.waitForSelector("#source-drawer", { timeout: 10000 });
        await page.waitForTimeout(400);
        await page.locator('#source-drawer a[href*="/source"]').first().click();
        await page.waitForURL("**/source**");
        await page.waitForTimeout(800);
        check((await page.getByRole("button", { name: "Sources", exact: true }).count()) === 0, tg("reader: the PDF viewer is shown"));
        await page.goBack();
        await page.waitForTimeout(1500);
        check(page.url().startsWith(readUrl) && !page.url().includes("signin"), tg(`reader: Back goes to the reader's clean address (${page.url().replace(WEB, "")})`));
        check((await page.getByRole("button", { name: "Sources", exact: true }).count()) > 0, tg("reader: after Back the READER is shown (its Sources button)"));
        check((await page.locator("body > [role=status]").first().innerText()) === "", tg("reader: no notice after Back"));
        check(errors.length === 0, tg(`reader: no console errors${errorBlock(errors)}`));
        await ctx.close();
      }
    }
  }
}

// ===================================================================== the making controls and "Read a sample", for a guest and a member
// A person who cannot make manga never gets a control that makes: no drop zone on /welcome, and "Read a sample" never sends a POST
// (it is a link to the installed public copy, or there is no control at all). The fixture has no installed sample, so the "installed"
// case answers GET /samples with the fixture's own Happy Prince book and edition (a GET answered by the script, never a write).
{
  const HAPPY = "1299c0bd0f84fc7722eeb820";
  const EDITION = "8bd807c518ebcbba9dc61bee";
  const reader = `/books/${HAPPY}/read?edition=${EDITION}&page=1`;
  for (const [w, h] of SIZES) {
    for (const theme of THEMES) {
      for (const who of ["guest", "member"]) {
        const tg = (what) => `${who} ${w}x${h} ${theme}: ${what}`;
        // ---- no copy installed (the stack as seeded): no control at all
        {
          const { ctx, page, errors } = await openContext(w, h, theme, who);
          await go(page, "/welcome");
          await page.waitForTimeout(500);
          check((await page.locator('main input[type="file"]').count()) === 0, tg("/welcome has no file input (no drop zone)"));
          check(!(await pageText(page)).includes("Choose a PDF"), tg('/welcome has no "Choose a PDF"'));
          // the fixture's stack is closed: a guest is not asked to sign in for what they could not do then
          check((await page.locator("main", { hasText: W.soon }).count()) >= 1, tg(`/welcome says "${W.soon}" where the drop zone was`));
          check(!(await page.locator("main").innerText()).includes(W.signInToMake), tg(`/welcome does not say "${W.signInToMake}" while making is closed`));
          check((await page.getByRole("button", { name: /read (a|the) sample/i }).count()) === 0 && (await page.getByRole("link", { name: /^read a sample$/i }).count()) === 0, tg('/welcome has no "Read a sample" control when no public copy is installed'));
          await expectWrites(page, tg("clicking around /welcome (nothing to press)"), [], async () => {});
          await go(page, "/shelf");
          check((await page.getByRole("button", { name: /read the sample/i }).count()) === 0 && (await page.getByRole("link", { name: /read the sample/i }).count()) === 0, tg("the shelf has no sample card"));
          check(errors.length === 0, tg(`no console errors${errorBlock(errors)}`));
          await ctx.close();
        }
        // ---- a public copy is installed: "Read a sample" is a link to its reader, never a button, and a click sends no write
        {
          const { ctx, page, errors } = await openContext(w, h, theme, who);
          await ctx.route(`${API}/samples`, untilClosed(async (route) => {
            if (route.request().method() !== "GET") return route.fallback();
            const res = await route.fetch();
            const list = await res.json();
            return route.fulfill({ response: res, json: list.map((x) => (x.id === "andersen" ? { ...x, installed: true, book_id: HAPPY, edition_id: EDITION } : x)) });
          }));
          await go(page, "/welcome");
          await page.waitForTimeout(800);
          const link = page.getByRole("link", { name: /^read a sample$/i });
          check((await link.count()) === 1, tg('/welcome has one "Read a sample" link'));
          check((await page.getByRole("button", { name: /read (a|the) sample/i }).count()) === 0, tg('/welcome has no "Read a sample" button'));
          const href = (await link.count()) ? await link.first().getAttribute("href") : null;
          check(href === reader, tg(`the link goes to the installed copy's reader (${href})`));
          await shot(page, `welcome-${who}-${w}-${theme}`);
          await expectWrites(page, tg('clicking "Read a sample"'), [], async () => {
            await link.first().click();
            await page.waitForURL(/\/books\/[0-9a-f]+\/read\?/, { timeout: 20000 });
          });
          check(errors.length === 0, tg(`no console errors${errorBlock(errors)}`));
          await ctx.close();
        }
      }
      // ---- the member's line on the shelf (where the limits of a PDF would be) stays on a phone
      {
        const { ctx, page } = await openContext(w, h, theme, "member");
        await go(page, "/shelf");
        const line = page.getByText(W.soon, { exact: true });
        check((await line.count()) === 1 && (await line.first().isVisible()), `member ${w}x${h} ${theme}: the shelf says "${W.soon}" and it is visible`);
        const fs = (await line.count()) ? await line.first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize)) : 0;
        check(fs >= 16, `member ${w}x${h} ${theme}: the line is a sentence of at least 16 px (${fs})`);
        await shot(page, `shelf-member-${w}-${theme}`);
        await ctx.close();
      }
    }
  }
}

check(unexpectedOutside.length === 0, `no write was attempted outside a case that expects it (${unexpectedOutside.length})`);
await browser.close();

const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log(`\nwrites attempted in the whole run: ${attempts.length}, all aborted in the browser, all expected by a case (${unexpectedOutside.length} unexpected)`);
console.log(`${bad.length ? "FAILED" : "PASSED"}: ${results.filter((r) => r.startsWith("ok")).length} ok, ${bad.length} FAIL. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
