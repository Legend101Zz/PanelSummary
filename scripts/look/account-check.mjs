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
//   the member     the same screens; the handle dialog (GET /auth/me answered with welcomed false) with Close, Esc, the scrim, Keep it
//                  and Save; and the handle's 30-day wait (handle_can_change_on in the answer)
// Per screen: no sideways scroll, every link, button and field at least 44 px, sentences at least 16 px and labels at least 14 px, and
// in a dialog: focus goes in, Tab and Shift+Tab stay in, Esc closes, the page behind is live again and focus goes back to the
// control that opened the sign-in dialog. The Google link is never pressed: its address is read, and its host must be the API's and
// its path /auth/google/start.
//
// Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted. Pressing a control may
// cause one (the handle dialog's Close sends welcomed: true in the background; Keep it, Save, Save handle, a privacy switch and Sign
// out send POSTs): each case lists the attempts it expects (method and path) and the run fails on any other. The route is on the
// context before any page exists.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");
import { signInAs } from "./session.mjs";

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
  railGuest: "Read as a guest. Sign in to keep your own shelf.",
  signInTitle: "Sign in to keep your shelf",
  signInBody: "Sign in to keep your own shelf of manga.",
  google: "Continue with Google",
  closed: "Sign-in for everyone opens soon.",
  failed: "Sign-in did not work. Try again.",
  ownerOnly: "For now only the owner of this site can sign in.",
  notSetUp: "Sign-in is not set up on this server.",
  saveFailed: "Saving did not work. Try again.",
  signOutFailed: "Sign-out did not work. Try again.",
  handleLength: "A handle has 3 to 20 characters: letters a to z, numbers and _.",
  handleTitle: "This is your handle",
  signInToMake: "Sign in to make your own manga.",
  soon: "Making your own manga opens soon.",
};
/** The foot of the rail: who is signed in, or the guest's sentence and button, and the version line. */
const RAIL_FOOT = "aside > div:last-child";
const GUEST_CHAPTERS = ["Reading", "Look", "Drawing", "Account", "About"];
const PEOPLE_CHAPTERS = ["Reading", "Look", "Privacy", "Drawing", "Account", "About"];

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
  if (seen.owner?.user?.handle === "sample_owner" && seen.owner.user.role !== "owner") return "the owner's session is Sample Owner but not the owner: the stack was probably started without OWNER_EMAIL=owner@example.test (see the start line in the README), so restart it with that";
  if (seen.owner?.user?.role !== "owner" || seen.owner.user.handle !== "sample_owner") return "the owner's session is not Sample Owner: seed the fixture again";
  if (seen.member?.user?.role !== "member" || seen.member.user.handle !== "sample") return "the member's session is not Sample Reader: seed the fixture again";
  return null;
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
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
async function openContext(w, h, theme, who, edit = null) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block" });
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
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
    await ctx.route(`${API}/auth/me`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      return route.fulfill({ response: res, json: edit(await res.json()) });
    });
  }
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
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

// ---------------------------------------------------------------------------- the measuring
/** One pass over a part of the page: sideways overflow, small targets, small text. `scope` is a CSS selector. */
function audit(page, scope) {
  return page.evaluate((scope) => {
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
      if (!visible(el) || skip(el)) continue;
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
      if (!own) continue;
      seen++;
      const words = own.split(/\s+/).length;
      const need = /[.!?]$/.test(own) || words >= 5 ? 16 : 14; // a sentence 16 px, a label 14 px
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < need - 0.01) under.push(`${fs}px (needs ${need}) "${own.slice(0, 40)}"`);
    }
    return { missing: false, small, under, seen, targetCount: targets.length, pageWider: document.documentElement.scrollWidth > innerWidth, rootWider: root.scrollWidth > root.clientWidth + 1 };
  }, scope);
}

/** Turns an audit into checks. `tag` names the screen. */
async function checkLook(page, scope, tag) {
  const a = await audit(page, scope);
  if (a.missing) return fail(`${tag}: ${scope} is not on the page`);
  check(!a.pageWider && !a.rootWider, `${tag}: no sideways overflow`);
  check(a.small.length === 0, `${tag}: ${a.targetCount} targets, all at least 44 px${a.small.length ? " (too small: " + a.small.join("; ") + ")" : ""}`);
  check(a.under.length === 0, `${tag}: ${a.seen} texts, sentences at least 16 px and labels at least 14 px${a.under.length ? " (too small: " + a.under.join("; ") + ")" : ""}`);
}

const visibleCount = (page, sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden").length);
const pageText = (page) => page.evaluate(() => document.body.innerText);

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

/** Focus goes in, Tab and Shift+Tab stay in. */
async function checkFocusIn(page, tag) {
  const inside = () => page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));
  check(await inside(), `${tag}: focus went into the dialog`);
  const count = await page.evaluate(() => document.querySelectorAll("[role=dialog] :is(a[href],button:not([disabled]),input:not([disabled]))").length);
  let stays = true;
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press("Tab");
    if (!(await inside())) stays = false;
  }
  for (let i = 0; i < count + 2; i++) {
    await page.keyboard.press("Shift+Tab");
    if (!(await inside())) stays = false;
  }
  check(stays, `${tag}: Tab and Shift+Tab stay inside the dialog (${count} controls)`);
}

/** After a dialog closed: nothing inert, the page scrolls again. */
async function checkPageLive(page, tag) {
  const s = await page.evaluate(() => ({ dialogs: document.querySelectorAll("[role=dialog]").length, inert: document.querySelectorAll("[inert]").length, lock: document.documentElement.style.overflow }));
  check(s.dialogs === 0 && s.inert === 0 && s.lock === "", `${tag}: the dialog is gone, nothing is inert, the page scrolls (dialogs ${s.dialogs}, inert ${s.inert}, overflow "${s.lock}")`);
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
      await go(page, "/");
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
        await page.waitForTimeout(250);
        await checkPageLive(page, t("after Esc"));
        check(await opener.evaluate((el) => document.activeElement === el), t("after Esc focus is back on the Sign in button"));
        // Close and the scrim
        await opener.click();
        await dlg.waitFor();
        await page.getByRole("button", { name: "Close" }).click();
        await page.waitForTimeout(250);
        await checkPageLive(page, t("after Close"));
        check(await opener.evaluate((el) => document.activeElement === el), t("after Close focus is back on the Sign in button"));
        await opener.click();
        await dlg.waitFor();
        await page.mouse.click(30, 450);
        await page.waitForTimeout(250);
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
        await page.waitForTimeout(250);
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
        const notice = page.locator("#app-content > [role=status]");
        const said = (await notice.innerText()).replace(/\s+/g, " ");
        check(said.includes(kind === "closed" ? W.closed : W.failed), t(`?signin=${kind}: the notice says "${kind === "closed" ? W.closed : W.failed}"`));
        check(!page.url().includes("signin"), t(`?signin=${kind}: the address is clean afterwards (${page.url().replace(WEB, "")})`));
        await checkLook(page, "#app-content > [role=status]", t(`?signin=${kind} notice`));
        const nb = await notice.locator("> div").boundingBox();
        if (big) {
          const rb = await page.locator("aside").boundingBox();
          check(!!nb && !!rb && nb.x >= rb.x + rb.width - 1, t(`?signin=${kind}: the notice is right of the rail`));
        } else {
          check(!!nb && nb.x >= 0 && nb.x + nb.width <= w, t(`?signin=${kind}: the notice is inside the screen`));
        }
        await shot(page, `notice-${kind}-${sz}`);
        await page.getByRole("button", { name: "Close" }).click();
        await page.waitForTimeout(200);
        check((await notice.innerText()).trim() === "", t(`?signin=${kind}: Close takes the notice away`));
      }
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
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
      await go(page, "/");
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
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
      await ctx.close();
    }

    // ===================================================================== the owner
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "owner");
      const t = (what) => tag("owner", what);
      await go(page, "/");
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
      await checkChapters(page, t("Settings"), PEOPLE_CHAPTERS);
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
      check((await page.locator("#privacy [role=alert]").innerText()).trim() === W.saveFailed && (await sw.isChecked()), t(`Privacy: the switch goes back and says "${W.saveFailed}"`));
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
      check((await page.locator("#account [role=alert]").innerText()).trim() === W.saveFailed, t(`Account: the failed save says "${W.saveFailed}"`));

      await go(page, "/settings");
      await expectWrites(page, t("Sign out"), ["POST /auth/signout"], async () => {
        await page.locator("#account").getByRole("button", { name: "Sign out" }).click();
      });
      check((await page.locator("#account [role=alert]").innerText()).trim() === W.signOutFailed, t(`Account: the failed sign-out says "${W.signOutFailed}"`));
      await page.locator("#account").screenshot({ path: `${OUT}account-signout-failed-${sz}.png` });
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
      await ctx.close();
    }

    // ===================================================================== the member
    {
      const { ctx, page, errors } = await openContext(w, h, theme, "member");
      const t = (what) => tag("member", what);
      await go(page, "/");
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
      await checkChapters(page, t("Settings"), PEOPLE_CHAPTERS);
      check((await page.locator("#account").getByLabel("Display name").inputValue()) === "Sample Reader", t("Account: the display name is Sample Reader"));
      await checkLook(page, "main", t("Settings"));
      await shot(page, `settings-member-${sz}`, { fullPage: true });
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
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
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
      await ctx.close();
    }

    // ===================================================================== the handle dialog (a member the server has not welcomed)
    {
      const notWelcomed = (b) => ({ ...b, user: b.user && { ...b.user, welcomed: false } });
      const { ctx, page, errors } = await openContext(w, h, theme, "member", notWelcomed);
      const t = (what) => tag("member (first sign-in)", what);
      const dlg = page.getByRole("dialog", { name: W.handleTitle });
      const open = async () => {
        await go(page, "/");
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
      check((await dlg.locator("[role=alert]").innerText()).trim() === W.saveFailed && (await dlg.count()) === 1, t(`the failed save leaves the dialog open and says "${W.saveFailed}"`));
      await checkLook(page, "[role=dialog]", t("dialog with the failed save"));
      await shot(page, `handle-dialog-failed-${sz}`);

      // Keep it: one POST (aborted), the dialog stays and says so
      await open();
      await expectWrites(page, t("Keep it"), ["POST /auth/me"], async () => {
        await dlg.getByRole("button", { name: "Keep it" }).click();
      });
      check((await dlg.locator("[role=alert]").innerText()).trim() === W.saveFailed, t(`the failed Keep it says "${W.saveFailed}"`));

      // Close, Esc and the scrim: the dialog goes at once, one POST goes out in the background (aborted)
      for (const [how, press] of [
        ["Close", () => dlg.getByRole("button", { name: "Close" }).click()],
        ["Esc", () => page.keyboard.press("Escape")],
        ["a click on the scrim", () => page.mouse.click(w >= 821 ? 30 : Math.round(w / 2), 30)],
      ]) {
        await open();
        await expectWrites(page, t(how), ["POST /auth/me"], async () => {
          await press();
          await page.waitForTimeout(250);
          check((await page.getByRole("dialog").count()) === 0, t(`${how} closes the dialog at once`));
        });
        await checkPageLive(page, t(`after ${how}`));
      }
      check(errors.length === 0, t(`no console errors ${errors.join(" | ")}`));
      await ctx.close();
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
          const line = who === "guest" ? W.signInToMake : W.soon;
          check((await page.locator("main", { hasText: line }).count()) >= 1, tg(`/welcome says "${line}" where the drop zone was`));
          check((await page.getByRole("button", { name: /read (a|the) sample/i }).count()) === 0 && (await page.getByRole("link", { name: /^read a sample$/i }).count()) === 0, tg('/welcome has no "Read a sample" control when no public copy is installed'));
          await expectWrites(page, tg("clicking around /welcome (nothing to press)"), [], async () => {});
          await go(page, "/");
          check((await page.getByRole("button", { name: /read the sample/i }).count()) === 0 && (await page.getByRole("link", { name: /read the sample/i }).count()) === 0, tg("the shelf has no sample card"));
          check(errors.length === 0, tg(`no console errors ${errors.join(" | ")}`));
          await ctx.close();
        }
        // ---- a public copy is installed: "Read a sample" is a link to its reader, never a button, and a click sends no write
        {
          const { ctx, page, errors } = await openContext(w, h, theme, who);
          await ctx.route(`${API}/samples`, async (route) => {
            if (route.request().method() !== "GET") return route.fallback();
            const res = await route.fetch();
            const list = await res.json();
            return route.fulfill({ response: res, json: list.map((x) => (x.id === "andersen" ? { ...x, installed: true, book_id: HAPPY, edition_id: EDITION } : x)) });
          });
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
          check(errors.length === 0, tg(`no console errors ${errors.join(" | ")}`));
          await ctx.close();
        }
      }
      // ---- the member's line on the shelf stays on a phone (it was hidden at 820 px and below)
      {
        const { ctx, page } = await openContext(w, h, theme, "member");
        await go(page, "/");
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
