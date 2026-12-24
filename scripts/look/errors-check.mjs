// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh` (README-local.md). From the repo root:
//   node scripts/look/errors-check.mjs [label]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (screenshots; default the temp dir).
//
// At 1440x900, 390x844 and 390x664, light and dark (a fresh browser context each), it opens and checks:
//   1. /nope, the 404, read once the app knows who this is (its button is the person's): HTTP status 404, one h1 "This page is not here.", exactly one orange control and it is a link to /, the
//      shell around it (rail on a desktop, tab bar on a phone), no sideways scroll, targets of 44 px, text of 14 px and more
//      (sentences 16 px and more), the focus ring (3 px solid, offset 3 px), the starburst inside the screen, no console errors, the Content Security Policy.
//   2. /books/000000000000000000000000, a book that does not exist: the not-found state of the book page, in the same look.
//   3. the crash page (error.tsx): reached WITHOUT any code path of its own in the app. The one GET of the book page (/books/{id})
//      is answered with the real response whose "sections" is a number, so the page throws while it renders and Next shows its
//      error boundary. One h1 "Something broke on this page.", one orange button "Reload", a link to /, the error id line.
//   4. the loading views, with the API responses HELD in the script (every GET to the API waits until the script lets it go;
//      nothing is aborted): the shelf, the book page and /settings. For /settings the held answer is /auth/me: the case waits for
//      main[data-skeleton="settings"] (never for the app's neutral loading screen, which shows first under LOOK_SLOW_PAGES=1 and has no
//      heading), measures the contents strip and the first chapter in it, lets the answer go, waits for section#reading, measures the same two
//      in the real page, and fails when either moved or changed height by more than 24 px or when the skeleton does not cover the first screen.
//      And /upload: its loading view is the neutral skeleton of the app group (app/(app)/loading.tsx), which Next shows only while the SERVER
//      is still working on the page. That page renders at once, so a browser cannot hold it: the script looks for the skeleton in the first
//      moments of a load and, when the server was too quick, says so ("info ... not seen") instead of failing. To look at it, slow the page
//      down for a while (a temporary `await new Promise((r) => setTimeout(r, 6000))` at the top of its page.tsx, NOT committed) and run
//      with LOOK_SLOW_PAGES=1: then a missing skeleton fails the run. Each loading view: exactly one role="status" with words,
//      main[aria-busy], no heading and no "My shelf" on the shelf and /upload, and on /settings the one h1 "Settings" (its skeleton keeps the page title and nothing that depends on the person), no link or button inside any skeleton (the shelf's
//      frame holds the room of "Add a book" and of the heading, hidden: a returning link or the words fail the run), every skeleton block hidden from assistive technology, a running sheen (and none with
//      reduced motion: the pseudo-element is gone and no animation runs on a block). Then the held page is let go and the layout
//      jump is measured: the top of the first heading, link, button or block, before and after, and the height of the page.
//      The one control the loading shelf may hold is the night lamp (button[data-lamp]): it is not the skeleton's. It is the theme
//      switch for anyone, it hangs on the stand inside main (its place is drawn from the stand's own box, so it cannot leave main without
//      moving), and it is the SAME element once the shelf has loaded. The case focuses it while the shelf loads and fails unless, once
//      the real shelf is there, the lamp is that same element and still has focus. Any other control in the skeleton fails the run.
//
// global-error.tsx cannot be reached in a running app (it replaces the root layout): it is checked by a static render
// (frontend/components/shelf/errors.test.tsx) and by reading.
//
// Never presses anything that draws. Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the
// browser, counted, and fails the run. The route is on the context before any page exists.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { errorBlock, launchChrome, untilClosed } from "./kit.mjs";
import { signInAs } from "./session.mjs";

const args = process.argv.slice(2);
const label = args[0] ?? "errors";
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
/**
 * The one request of this kind that the app does not make: Next's dev error overlay (it opens when the crash page is reached
 * in `next dev`) asks its own server for the source of a stack frame. It is aborted and counted like any other, and reported
 * as "info", not as a failure. A production build has no overlay. Only that exact request counts (POST, the origin of LOOK_URL, that exact path); any other request of this kind fails the run.
 */
const DEV_OVERLAY = { method: "POST", url: `${new URL(WEB).origin}/__nextjs_original-stack-frames` };
const overlay = [];
const fail = (m) => results.push("FAIL " + m);
const info = (m) => results.push("info " + m);
const ok = (m) => results.push("ok   " + m);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

const ORANGE = "rgb(242, 107, 29)";
const FOCUS = { light: "rgb(21, 96, 184)", dark: "rgb(143, 211, 250)" };
const SLOW = process.env.LOOK_SLOW_PAGES === "1";
const MISSING_ID = "000000000000000000000000";
const SIZES = [
  [1440, 900],
  [390, 844],
  [390, 664],
];

const browser = await launchChrome();

/**
 * A fresh context. The route is on the context before any page exists: it aborts and counts every request that is not a GET or
 * a HEAD, and it can HOLD (never abort) the GETs to the API until `hold.release()`.
 */
async function openContext(w, h, { scheme, reduced = "no-preference" }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: reduced, deviceScaleFactor: 1, serviceWorkers: "block" });
  const hold = { api: false, waiting: 0, gate: null, release: () => {} };
  const arm = () => {
    hold.gate = new Promise((res) => (hold.release = () => ((hold.api = false), res())));
  };
  arm();
  hold.start = ({ api = false }) => {
    arm();
    hold.api = api;
  };
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      const what = `${req.method()} ${req.url()}`;
      if (req.method() === DEV_OVERLAY.method && req.url() === DEV_OVERLAY.url) overlay.push(what);
      else {
        attempts.push(what);
        fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
      }
      return route.abort();
    }
    const url = new URL(req.url());
    if (hold.api && req.method() === "GET" && url.origin === new URL(API).origin) {
      hold.waiting++;
      await hold.gate;
    }
    return route.continue();
  });
  await signInAs(ctx, "owner");
  // the owner is a returning visitor: the browser remembers the maker's view, so the loading views are sized for it (as shift-check.mjs does)
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
      localStorage.setItem("ps-view", "maker");
    } catch {}
  }, scheme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (blocked(m.text()) || (m.type() === "error" && !/Failed to load resource|404/.test(m.text()))) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors, hold };
}

/** Whether a console line is the browser's word that the Content Security Policy (frontend/lib/csp.ts) blocked something. */
const blocked = (line) => /content security policy/i.test(line);

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});

/** What the checks read from a page of the state screens (404, missing book, crash). */
function measureState(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const main = document.querySelector("main#main");
    const controls = Array.from(main?.querySelectorAll("a, button") ?? []).filter(visible);
    const small = controls.filter((el) => { const r = el.getBoundingClientRect(); return r.height < 43.5 || r.width < 43.5; }).map((el) => el.textContent.trim().slice(0, 30));
    // text in main: every text node whose parent is not hidden from assistive technology
    const walker = document.createTreeWalker(main ?? document.body, NodeFilter.SHOW_TEXT);
    const texts = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent.trim();
      const el = n.parentElement;
      if (!t || !el || el.closest('[aria-hidden="true"]') || !visible(el)) continue;
      texts.push({ t: t.slice(0, 40), px: parseFloat(getComputedStyle(el).fontSize) });
    }
    const h1 = document.querySelector("h1");
    const lead = h1?.nextElementSibling;
    const star = main?.querySelector('span[aria-hidden="true"][style*="--star-tilt"]');
    const sr = star?.getBoundingClientRect();
    const rail = document.querySelector('aside');
    const tabs = document.querySelector('nav[aria-label="Tabs"]');
    const orange = controls.filter((el) => getComputedStyle(el).backgroundColor === "rgb(242, 107, 29)");
    const mainBox = main?.getBoundingClientRect();
    return {
      status: null,
      h1: Array.from(document.querySelectorAll("h1")).map((e) => e.textContent.trim()),
      h1Font: h1 ? getComputedStyle(h1).fontFamily : "",
      h1Px: h1 ? parseFloat(getComputedStyle(h1).fontSize) : 0,
      leadText: lead?.textContent.trim() ?? "",
      leadPx: lead ? parseFloat(getComputedStyle(lead).fontSize) : 0,
      mainCount: document.querySelectorAll("main").length,
      orange: orange.map((el) => ({ text: el.textContent.trim(), tag: el.tagName, href: el.getAttribute("href") })),
      links: Array.from(main?.querySelectorAll("a") ?? []).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href") })),
      buttons: Array.from(main?.querySelectorAll("button") ?? []).map((b) => b.textContent.trim()),
      small,
      minPx: Math.min(...texts.map((x) => x.px)),
      minText: texts.sort((a, b) => a.px - b.px)[0]?.t ?? "",
      scrollW: document.documentElement.scrollWidth,
      vw: innerWidth,
      starInside: sr ? sr.left >= 0 && sr.right <= innerWidth + 0.5 : false,
      star: sr ? `${Math.round(sr.left)}..${Math.round(sr.right)} x ${Math.round(sr.top)}..${Math.round(sr.bottom)}` : null,
      railShown: !!rail && visible(rail),
      tabsShown: !!tabs && visible(tabs),
      tabsTop: tabs && visible(tabs) ? tabs.getBoundingClientRect().top : null,
      mainBottom: mainBox ? mainBox.bottom : null,
      lastControlBottom: controls.length ? Math.max(...controls.map((c) => c.getBoundingClientRect().bottom)) : null,
      dela: document.fonts.check('48px "Dela Gothic One"'),
      text: (main?.innerText ?? "").replace(/\s+/g, " ").trim(),
      live: Array.from(document.querySelectorAll('[role="status"]')).length,
    };
  });
}

/** Focus the orange control with the keyboard model and read its ring. */
async function focusRing(page, selector) {
  await page.keyboard.press("Tab");
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    el.focus();
    const cs = getComputedStyle(el);
    return { match: el.matches(":focus-visible"), width: cs.outlineWidth, style: cs.outlineStyle, offset: cs.outlineOffset, color: cs.outlineColor };
  }, selector);
}

/** The common checks of a state screen. `expect` = { h1, lead?, primary: "link"|"button", primaryText, linkTo, name }. */
async function checkState(page, errors, tag, theme, w, expect, file) {
  await hideDev(page);
  const m = await measureState(page);
  const phone = w <= 820;
  await page.screenshot({ path: `${OUT}${file}.png` });
  await page.screenshot({ path: `${OUT}${file}-full.png`, fullPage: true });
  check(m.h1.length === 1 && m.h1[0] === expect.h1, `${tag}: one h1 "${expect.h1}" (${JSON.stringify(m.h1)})`);
  check(m.mainCount === 1, `${tag}: one main landmark (${m.mainCount})`);
  if (expect.lead) check(m.leadText === expect.lead, `${tag}: the sentence under it is "${expect.lead}" (${m.leadText})`);
  check(m.orange.length === 1, `${tag}: exactly one orange control (${JSON.stringify(m.orange)})`);
  check(m.orange[0]?.text === expect.primaryText, `${tag}: the orange control is "${expect.primaryText}"`);
  if (expect.primary === "link") check(m.orange[0]?.tag === "A" && m.orange[0]?.href === expect.linkTo, `${tag}: the orange control is a link to ${expect.linkTo} (${m.orange[0]?.tag} ${m.orange[0]?.href})`);
  else check(m.orange[0]?.tag === "BUTTON", `${tag}: the orange control is a button (${m.orange[0]?.tag})`);
  check(m.links.some((l) => l.href === "/shelf" && /shelf/i.test(l.text)), `${tag}: a link to the shelf is there (${JSON.stringify(m.links)})`);
  check(m.scrollW <= m.vw, `${tag}: no sideways page scroll (${m.scrollW} <= ${m.vw})`);
  check(m.small.length === 0, `${tag}: every link and button in the page is at least 44 px${m.small.length ? " (" + m.small.join("; ") + ")" : ""}`);
  check(m.minPx >= 14, `${tag}: no text under 14 px (smallest ${m.minPx}px "${m.minText}")`);
  check(m.leadPx >= 16, `${tag}: the sentence is 16 px or more (${m.leadPx}px)`);
  check(m.starInside, `${tag}: the starburst lies inside the screen (${m.star})`);
  check(/Dela Gothic One/.test(m.h1Font) && m.dela, `${tag}: the title is set in Dela Gothic One (${m.h1Font.slice(0, 30)})`);
  check(phone ? m.tabsShown && !m.railShown : m.railShown && !m.tabsShown, `${tag}: the shell is there (${phone ? "tab bar" : "rail"})`);
  if (phone && m.tabsTop !== null) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const end = await page.evaluate(() => {
      const controls = Array.from(document.querySelectorAll("main a, main button")).filter((e) => e.getClientRects().length);
      const tabs = document.querySelector('nav[aria-label="Tabs"]');
      return { last: Math.max(...controls.map((c) => c.getBoundingClientRect().bottom)), tabTop: tabs.getBoundingClientRect().top };
    });
    check(end.last <= end.tabTop, `${tag}: at the end of the page the last control is above the tab bar (${Math.round(end.last)} <= ${Math.round(end.tabTop)})`);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const ring = await focusRing(page, "main a[class*='primary'], main button[class*='primary']");
  check(ring.match && ring.width === "3px" && ring.style === "solid" && ring.offset === "3px" && ring.color === FOCUS[theme], `${tag}: the focus ring of the orange control is 3 px solid, offset 3 px, the focus colour (${ring.width} ${ring.style} ${ring.offset} ${ring.color})`);
  check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  return m;
}

// ---------------------------------------------------------------------------- 1, 2, 3: the state screens
for (const theme of ["light", "dark"]) {
  for (const [w, h] of SIZES) {
    const size = `${w}x${h}-${theme}`;

    // 1. the 404
    {
      const tag = `404 ${w}x${h} ${theme}`;
      const { ctx, page, errors } = await openContext(w, h, { scheme: theme });
      const resp = await page.goto(`${WEB}/nope`, { waitUntil: "load", timeout: 60000 });
      check(resp?.status() === 404, `${tag}: HTTP status 404 (${resp?.status()})`);
      check(/^default-src 'none'; script-src 'self' 'nonce-/.test(resp?.headers()["content-security-policy"] ?? ""), `${tag}: it has the Content Security Policy`);
      await page.waitForSelector("h1", { timeout: 20000 });
      // the page's words and its second button depend on who this is ("Go to my shelf" is a signed-in person's): read it only once the app knows.
      // Until /auth/me has answered, the rail holds the room of its foot (data-reserve="foot"; in the page at every width)
      const known = await page.waitForFunction(() => !!document.querySelector("aside") && !document.querySelector('[data-reserve="foot"]'), null, { timeout: 20000 }).then(() => true, () => false);
      check(known, `${tag}: the app knew who this is before the page was read (the rail's foot room went)`);
      await checkState(page, errors, tag, theme, w, { h1: "This page is not here.", lead: "The link may be old, or the manga was made private or removed.", primary: "link", primaryText: "Go to the feed", linkTo: "/feed" }, `404-${size}`);
      await ctx.close();
    }

    // 2. a book that does not exist
    {
      const tag = `missing book ${w}x${h} ${theme}`;
      const { ctx, page, errors } = await openContext(w, h, { scheme: theme });
      await page.goto(`${WEB}/books/${MISSING_ID}`, { waitUntil: "load", timeout: 60000 });
      try {
        await page.waitForSelector("h1", { timeout: 20000 });
      } catch {
        fail(`${tag}: no heading appeared`);
      }
      await page.waitForTimeout(300);
      const m = await checkState(page, errors, tag, theme, w, { h1: "This manga is not here.", lead: "Check the link, or go to your shelf.", primary: "link", primaryText: "Go to my shelf", linkTo: "/shelf" }, `missing-book-${size}`);
      check(!/Loading/.test(m.text), `${tag}: no loading words are left (${m.text.slice(0, 80)})`);
      await ctx.close();
    }

    // 3. the crash page, by an answer that makes the book page throw while it renders
    {
      const tag = `crash ${w}x${h} ${theme}`;
      const { ctx, page, errors } = await openContext(w, h, { scheme: theme });
      let bent = 0;
      await ctx.route(new RegExp(`^${API.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/books/[0-9a-f]{24}$`), untilClosed(async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const real = await route.fetch();
        const body = await real.json();
        bent++;
        return route.fulfill({ response: real, json: { ...body, sections: 5 } });
      }));
      await page.goto(`${WEB}/books/1299c0bd0f84fc7722eeb820`, { waitUntil: "load", timeout: 60000 });
      let reached = true;
      try {
        await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Something broke on this page.", null, { timeout: 25000 });
      } catch {
        reached = false;
      }
      check(bent >= 1 && reached, `${tag}: the error boundary showed (the book answer was bent ${bent} time(s))`);
      if (reached) {
        // the errors on the console are the point of this page: only the count is reported
        const m = await checkState(page, [], tag, theme, w, { h1: "Something broke on this page.", lead: "Your books and pages are safe. Reload to try again.", primary: "button", primaryText: "Reload" }, `crash-${size}`);
        check(/If it keeps happening, it’s on our side\./.test(m.text) && !/TypeError|\bat \w+ \(|sections/.test(m.text), `${tag}: the quiet line is there and no error text or stack is on the page (${m.text.slice(-120)})`);
        check(m.links.some((l) => /issues\/new/.test(l.href)), `${tag}: the report link is kept`);
        info(`${tag}: console errors while it crashed: ${errors.length}`);
        check(!errors.some(blocked), `${tag}: the policy blocked nothing on it${errorBlock(errors.filter(blocked))}`);
      }
      await ctx.close();
    }
  }
}

// ---------------------------------------------------------------------------- 4: the loading views

/** The top of the first heading, link, button or skeleton block of main, and the height of the page. */
function layout(page) {
  return page.evaluate(() => {
    const main = document.querySelector("main#main");
    const busy = main?.getAttribute("aria-busy") === "true";
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none";
    };
    const cands = Array.from(main.querySelectorAll(busy ? "h1, h2, a, button, span[aria-hidden='true']" : "h1, h2, a, button"))
      .filter(visible)
      .filter((el) => {
        const r = el.getBoundingClientRect();
        // the speed lines and other decoration are hidden and wider than the screen; a skeleton block is a real box
        return r.width > 0 && r.height > 0 && r.width <= innerWidth;
      })
      // the speed lines behind the book's volume (in the skeleton and in the page) are decoration, not a block
      .filter((el) => !/burst/i.test(typeof el.className === "string" ? el.className : ""))
      // the back link of the book page is 44 px tall; its skeleton is a line in the middle of a 44 px box: the box is what stands for the link
      .map((el) => ({ el, r: (el.closest('[class*="skBack"]') ?? el).getBoundingClientRect() }))
      .sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
    const first = cands[0];
    const mr = main.getBoundingClientRect();
    // the biggest box, by area, that is a skeleton block (while loading) or a panel, stand, zone or cover (loaded): its place
    return {
      busy,
      mainTop: mr.top + scrollY,
      mainLeft: mr.left,
      mainWidth: mr.width,
      firstTop: first ? first.r.top + scrollY : null,
      firstLeft: first ? first.r.left : null,
      firstText: first ? (first.el.textContent || first.el.tagName).trim().slice(0, 24) : null,
      pageHeight: document.documentElement.scrollHeight,
    };
  });
}

/** What the loading view must be (read while it is on the screen). */
function measureLoading(page, keeps = null) {
  return page.evaluate((keeps) => {
    const main = document.querySelector("main#main");
    const controls = Array.from(main.querySelectorAll("a, button, input, select, textarea, [tabindex]"));
    const kept = keeps ? controls.filter((e) => e.matches(keeps)) : [];
    const status = Array.from(document.querySelectorAll('[role="status"]'));
    const blocks = Array.from(main.querySelectorAll("span[aria-hidden='true']")).filter((el) => {
      const a = getComputedStyle(el, "::after");
      return a.content !== "none" && a.content !== "normal";
    });
    const anim = document.getAnimations().filter((a) => {
      const t = a.effect && a.effect.target;
      return t && main.contains(t) && a.playState === "running";
    });
    return {
      busy: main.getAttribute("aria-busy") === "true",
      // the app frame's sign-in notice is a live region that is always there and empty (components/account/SignInNotice.tsx): not a loading status
      status: status.filter((e) => main.contains(e) || e.textContent.trim() !== "").map((e) => ({ text: e.textContent.trim(), inMain: main.contains(e) })),
      h1: Array.from(main.querySelectorAll("h1")).map((e) => e.textContent.trim()),
      mainText: main.innerText.replace(/\s+/g, " ").trim(),
      // the controls of the skeleton: every one in main but the kept control (the lamp), which is checked on its own
      interactive: controls.filter((e) => !kept.includes(e)).map((e) => `${e.tagName} ${e.getAttribute("href") ?? ""} ${e.textContent.trim().slice(0, 20)}`),
      kept: kept.length,
      blocks: blocks.length,
      blocksExposed: blocks.filter((el) => el.closest('[aria-hidden="true"]') !== el && !el.hasAttribute("aria-hidden")).length,
      afterHidden: blocks.filter((el) => getComputedStyle(el, "::after").display === "none").length,
      afterAnimated: blocks.filter((el) => getComputedStyle(el, "::after").animationName !== "none" && getComputedStyle(el, "::after").display !== "none").length,
      running: anim.length,
      vw: innerWidth,
      scrollW: document.documentElement.scrollWidth,
    };
  }, keeps);
}

const jumps = [];

/** The most the contents strip or the first chapter may move, or change in height, when the real Settings page takes the skeleton's place. */
const PART_JUMP = 24;

/**
 * Where Settings keeps its contents strip and its first chapter, in the skeleton and in the real page (the maker's view here). `kind` says
 * which of the two the script is looking at, so a case that measured the same thing twice cannot pass.
 */
const settingsParts = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round((r.top + scrollY) * 10) / 10, h: Math.round(r.height * 10) / 10 };
    };
    const skeleton = document.querySelector('main#main[data-skeleton="settings"]');
    const kind = skeleton ? "skeleton" : document.querySelector("section#reading") ? "page" : "neither";
    return {
      kind,
      strip: box(skeleton ? skeleton.querySelector("[data-skeleton-strip] > span") : document.querySelector('nav[aria-label="Contents"] ol')),
      chapter: box(skeleton ? skeleton.querySelector('[data-skeleton-chapter="reading"]') : document.querySelector("section#reading")),
      docH: document.documentElement.scrollHeight,
      vh: innerHeight,
    };
  });

/** One loading view: `show` puts the page in its loading state (and returns), `done` waits until the real screen is there. */
async function loadingCase({ name, w, h, theme, reduced, show, done, expectH1, allowLinks, keeps = null, optional = false, busySelector = 'main#main[aria-busy="true"]', parts = null }) {
  const tag = `loading ${name} ${w}x${h} ${theme}${reduced ? " reduced" : ""}`;
  const { ctx, page, errors, hold } = await openContext(w, h, { scheme: theme, reduced: reduced ? "reduce" : "no-preference" });
  try {
    await show(page, hold);
    try {
      await page.waitForSelector(busySelector, { timeout: optional && !SLOW ? 4000 : 20000 });
    } catch (e) {
      if (optional && !SLOW) {
        info(`${tag}: the loading view was not seen (the server answered at once; see the header to slow the page down)`);
        return;
      }
      throw e;
    }
    await hideDev(page);
    await page.waitForTimeout(250);
    const m = await measureLoading(page, keeps);
    const before = await layout(page);
    const partsBefore = parts ? await parts(page) : null;
    if (optional && !SLOW && !(m.busy && before.busy)) {
      // the quick server swapped the real screen in between the two reads: there is nothing steady to look at
      info(`${tag}: the loading view was not seen (the server answered at once; see the header to slow the page down)`);
      return;
    }
    if (!reduced) await page.screenshot({ path: `${OUT}loading-${name}-${w}x${h}-${theme}.png` });
    if (!reduced) await page.screenshot({ path: `${OUT}loading-${name}-${w}x${h}-${theme}-full.png`, fullPage: true });
    check(m.busy, `${tag}: main is aria-busy`);
    check(m.status.length === 1 && m.status[0].inMain && m.status[0].text.length >= 4, `${tag}: exactly one role=status, in main, with words (${JSON.stringify(m.status)})`);
    check(m.blocks >= 3, `${tag}: skeleton blocks are there (${m.blocks})`);
    check(m.blocksExposed === 0, `${tag}: every skeleton block is aria-hidden (${m.blocksExposed} exposed)`);
    if (expectH1 === null) {
      check(m.h1.length === 0 && !/My shelf/.test(m.mainText), `${tag}: no heading and no "My shelf" in the page while loading (${JSON.stringify(m.h1)})`);
    } else {
      check(m.h1.length === 1 && m.h1[0] === expectH1, `${tag}: the one h1 is "${expectH1}" (${JSON.stringify(m.h1)})`);
    }
    const bad = m.interactive.filter((x) => !(allowLinks ?? []).some((a) => x.startsWith(a)));
    check(bad.length === 0, `${tag}: no link or button inside the skeleton${allowLinks ? " but " + allowLinks.join(", ") : ""}${keeps ? ` (${keeps} is not the skeleton's: checked below)` : ""} (${JSON.stringify(m.interactive)})`);
    if (keeps) check(m.kept === 1, `${tag}: one ${keeps} while it loads (${m.kept})`);
    check(m.scrollW <= m.vw, `${tag}: no sideways page scroll`);
    if (reduced) {
      check(m.afterHidden === m.blocks && m.running === 0, `${tag}: with reduced motion the sheen is gone (${m.afterHidden}/${m.blocks} hidden, ${m.running} animations running)`);
    } else {
      check(m.afterAnimated === m.blocks && m.running >= 1, `${tag}: the sheen runs on every block (${m.afterAnimated}/${m.blocks}, ${m.running} animations running)`);
    }
    if (!reduced) {
      // the kept control (the lamp) gets focus while the page loads: it must be the same element, still focused, once the page is there
      if (keeps) await page.evaluate((keeps) => {
        window.__psKept = document.querySelector(`main#main ${keeps}`);
        window.__psKept?.focus({ preventScroll: true });
      }, keeps);
      hold.release();
      await done(page);
      await page.waitForFunction(() => document.querySelector('main#main[aria-busy="true"]') === null, null, { timeout: 25000 });
      await page.waitForTimeout(500);
      if (keeps) {
        const k = await page.evaluate((keeps) => {
          const now = document.querySelectorAll(`main#main ${keeps}`);
          const same = now.length === 1 && now[0] === window.__psKept && !!window.__psKept?.isConnected;
          const focused = same && document.activeElement === window.__psKept;
          const active = document.activeElement === document.body ? "body" : document.activeElement?.tagName;
          window.__psKept?.blur();
          return { same, focused, count: now.length, active };
        }, keeps);
        check(k.same, `${tag}: ${keeps} is the same element once the page has loaded (${k.count} now)`);
        check(k.focused, `${tag}: ${keeps} keeps focus when the page loads (focus is on ${k.active})`);
      }
      await hideDev(page);
      const after = await layout(page);
      const partsAfter = parts ? await parts(page) : null;
      await page.screenshot({ path: `${OUT}loaded-${name}-${w}x${h}-${theme}.png` });
      const dTop = after.firstTop - before.firstTop;
      const dLeft = after.firstLeft - before.firstLeft;
      jumps.push({ name, size: `${w}x${h}`, theme, before, after, dTop, dLeft });
      check(!before.busy || !after.busy, `${tag}: the real screen arrived`);
      if (parts) {
        check(partsBefore.kind === "skeleton" && partsAfter.kind === "page", `${tag}: the skeleton was measured, then the real chapters (${partsBefore.kind} -> ${partsAfter.kind})`);
        const d = (a, b) => (a === null || b === null ? Infinity : Math.round(Math.abs(a - b) * 10) / 10);
        for (const [what, a, b] of [
          ["the contents strip's top", partsBefore.strip?.top ?? null, partsAfter.strip?.top ?? null],
          ["the contents strip's height", partsBefore.strip?.h ?? null, partsAfter.strip?.h ?? null],
          ["the first chapter's top", partsBefore.chapter?.top ?? null, partsAfter.chapter?.top ?? null],
          ["the first chapter's height", partsBefore.chapter?.h ?? null, partsAfter.chapter?.h ?? null],
        ]) check(d(a, b) <= PART_JUMP, `${tag}: ${what} moves ${PART_JUMP} px or less when the real page arrives (${a} -> ${b})`);
        // the page is taller once its chapters are there: the skeleton must cover the first screen (no blank band under it), and never be taller than the page
        check(partsBefore.docH >= Math.min(partsBefore.vh, partsAfter.docH) - PART_JUMP && partsBefore.docH <= partsAfter.docH + PART_JUMP, `${tag}: the skeleton page (${partsBefore.docH} px) covers the first screen (${partsBefore.vh} px) and is not taller than the real page (${partsAfter.docH} px)`);
      }
      info(`${tag}: layout jump: first block "${before.firstText}" top ${Math.round(before.firstTop)} -> "${after.firstText}" ${Math.round(after.firstTop)} (${dTop >= 0 ? "+" : ""}${Math.round(dTop)} px), left ${Math.round(before.firstLeft)} -> ${Math.round(after.firstLeft)}; main top ${Math.round(before.mainTop)} -> ${Math.round(after.mainTop)}, main width ${Math.round(before.mainWidth)} -> ${Math.round(after.mainWidth)}; page height ${before.pageHeight} -> ${after.pageHeight}`);
    }
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  } catch (e) {
    fail(`${tag}: ${String(e).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
}

const BOOK = "1299c0bd0f84fc7722eeb820";
/** A hard load of the page: the neutral skeleton shows while the server works on it (see the header). */
const loadPage = (path) => async (page) => {
  await page.goto(`${WEB}${path}`, { waitUntil: "commit", timeout: 60000 });
};
const untilHeading = (heading) => async (page) => {
  await page.waitForFunction((t) => document.querySelector("main h1")?.textContent?.trim() === t, heading, { timeout: 30000 });
};

for (const theme of ["light", "dark"]) {
  for (const [w, h] of SIZES) {
    const reducedAlso = theme === "light" && w !== 390 ? [false, true] : theme === "light" ? [false, true] : [false];
    for (const reduced of reducedAlso) {
      await loadingCase({
        name: "shelf", w, h, theme, reduced, expectH1: null, keeps: "button[data-lamp]",
        show: async (page, hold) => {
          hold.start({ api: true });
          await page.goto(`${WEB}/shelf`, { waitUntil: "domcontentloaded", timeout: 60000 });
        },
        done: async (page) => page.waitForFunction(() => document.querySelector("main h1") && !document.querySelector('main[aria-busy="true"]'), null, { timeout: 25000 }),
      });
      await loadingCase({
        name: "book", w, h, theme, reduced, expectH1: null,
        show: async (page, hold) => {
          hold.start({ api: true });
          await page.goto(`${WEB}/books/${BOOK}`, { waitUntil: "domcontentloaded", timeout: 60000 });
        },
        done: async (page) => page.waitForSelector("main[data-state]", { timeout: 25000 }),
      });
      await loadingCase({ name: "upload", w, h, theme, reduced, expectH1: null, optional: true, show: loadPage("/upload"), done: untilHeading("Add a book") });
      // /auth/me is held (as the shelf and the book hold their data), so the client skeleton is always there to be seen; only the Settings skeleton
      // counts (with LOOK_SLOW_PAGES=1 the app's neutral loading screen shows first, has no heading, and is waited out). Done is a real chapter.
      await loadingCase({
        name: "settings", w, h, theme, reduced, expectH1: "Settings",
        busySelector: 'main#main[aria-busy="true"][data-skeleton="settings"]',
        parts: settingsParts,
        show: async (page, hold) => {
          hold.start({ api: true });
          await page.goto(`${WEB}/settings`, { waitUntil: "domcontentloaded", timeout: 60000 });
        },
        done: async (page) => page.waitForSelector("section#reading", { timeout: 25000 }),
      });
    }
  }
}

// the biggest jump of each loading view, over every size and theme
for (const name of ["shelf", "book", "upload", "settings"]) {
  const mine = jumps.filter((j) => j.name === name);
  if (!mine.length) {
    if (SLOW || name === "shelf" || name === "book" || name === "settings") fail(`layout jump ${name}: not measured`);
    else info(`layout jump ${name}: not measured (its loading view was not seen)`);
    continue;
  }
  const worst = mine.reduce((a, b) => (Math.abs(b.dTop) > Math.abs(a.dTop) ? b : a));
  const worstH = mine.reduce((a, b) => (Math.abs(b.after.pageHeight - b.before.pageHeight) > Math.abs(a.after.pageHeight - a.before.pageHeight) ? b : a));
  info(`layout jump ${name}: biggest change of the first block's top ${Math.round(worst.dTop)} px (${worst.size} ${worst.theme}); biggest change of the page height ${worstH.after.pageHeight - worstH.before.pageHeight} px (${worstH.size} ${worstH.theme}); ${mine.length} measures`);
  check(Math.abs(worst.dTop) <= 12, `layout jump ${name}: the first block moves by 12 px or less (${Math.round(worst.dTop)} px)`);
}

await browser.close();
check(attempts.length === 0, `no request that is not a GET or a HEAD left the browser (${attempts.length} besides the dev overlay's)`);
info(`aborted POSTs of Next's dev error overlay (its own stack-frame lookup, only when the crash page opens in next dev): ${overlay.length}`);
console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.filter((r) => r.startsWith("ok")).length} ok, ${failed} FAIL, ${results.filter((r) => r.startsWith("info")).length} info; screenshots in ${OUT}`);
process.exit(failed ? 1 : 0);
