// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh` (README-local.md). From the repo root:
//   node scripts/look/settings-check.mjs [label]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (screenshots; default the temp dir).
//
// Opens /settings at 1440x900, 1024x768, 390x844 and 390x664, light and dark (a fresh browser context each, so nothing stored
// survives the run), takes a viewport and a full-page screenshot of each, and checks: no sideways page scroll; the seven chapters
// "01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About", "07 Reports" (signed in as the owner) in the contents and as headings (one h1, no skipped heading level); each contents
// link goes to an id that exists and brings its heading into view, uncovered, below the sticky panel; no element with the orange
// action fill; the version line says v0.4 and is the same text as the rail foot; every link, button and choice at least 44 px; no text
// under 14 px; on a phone the last controls are not under the tab bar and the strip wraps onto rows with every link inside the screen (a tablet's strip scrolls on its own, not the page); no smooth
// scrolling; no console errors; and zero requests that are not GET or HEAD.
//
// Then, in more contexts: the theme radios (Dark applies at once and is saved; arrow keys move the choice; a reload keeps Dark with
// the attribute on <html> already there when the body appears and at DOMContentLoaded, before hydration; "Use the system setting"
// follows the colour scheme of the browser, both ways, also when it changes while the page is open); a choice, then client moves
// (a link to /, then /upload and /settings by the router), loaded with Dark or Light saved (React takes the head script's meta over at
// hydration, so a removed one broke the page on the next move): no page error, never the crash page, data-theme right, and the
// browser bar right in a light and a dark browser after each move (the first theme-color meta whose media matches: the choice's
// colour, or for "Use the system setting" the browser's own); the reading choice writes the
// reader's own key (ps:pref:reader-mode) and the reader opens in that mode; the plan-review switch writes only to this browser
// (localStorage "ps-review-plan"; it sends no request); a saved change is confirmed in words (a role="status" line); the offline
// state (GET /status aborted) keeps the contents and the chapters. Last, "Model and key" with a key of the person's own
// (model-key-check.mjs, in a browser of its own with every answer made by the script): the key reaches no address of ours.
//
// Then the reports, at every size and theme, with a list that the script makes up: nothing moves when it comes, the open ones stand first,
// the number of them is in the contents and at the chapter's name, strangers' notes are text inside their card, hiding asks once, "Show it
// again" and "Nothing wrong" are one press, after each press the list is asked for again, and what was done has the focus and is in view. While a
// press is under way every other button looks off. A double press closes one report, a newer one is not closed unread, and coming back to the tab
// asks for the list again. There the script answers GET /reports, POST /reports/<id>/close and POST /books/<id>/hidden itself.
//
// Then the contents and Back: from "07 Reports" to a manga and Back, from "02 Look" to the feed and Back, and Forward: the page of the address is
// there, at that chapter. A press in the contents asks no server anything, also hours after the page was opened, and leaves the focus where the
// browser puts it.
//
// Never presses anything that draws. Every other request that is not a GET or a HEAD, to any host, is aborted before it leaves the
// browser, counted, and fails the run. The route is on the context before any page exists.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { errorBlock, launchChrome } from "./kit.mjs";
import { modelKeyChecks } from "./model-key-check.mjs";
import { fixtureBooks, signInAs } from "./session.mjs";

const args = process.argv.slice(2);
const label = args[0] ?? "settings";
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
const fail = (m) => results.push("FAIL " + m);
const info = (m) => results.push("info " + m);
const ok = (m) => results.push("ok   " + m);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

const CHAPTERS = [
  ["01", "Reading", "reading"],
  ["02", "Look", "look"],
  ["03", "Privacy", "privacy"],
  ["04", "Drawing", "drawing"],
  ["05", "Account", "account"],
  ["06", "About", "about"],
  ["07", "Reports", "reports"],
];
// The script is signed in as the owner (session.mjs), so Settings has the chapters of accounts, and the site owner's Reports, as well.
// the colours of tokens.css, as the browser reports them
const ORANGE = "rgb(242, 107, 29)";
const PAPER = { light: "rgb(244, 239, 227)", dark: "rgb(14, 20, 36)" };
const SUN = { light: "rgb(244, 229, 194)", dark: "rgb(43, 38, 24)" };

const browser = await launchChrome();

/**
 * A fresh context. `answers(route, method, path, body)` answers a request in the server's place (true: it did). `theme` is the browser's colour scheme; `store` is a theme saved in localStorage first (null: nothing stored).
 */
async function openContext(w, h, { scheme = "light", store = null, reduced = "no-preference", abortStatus = false, answers = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: reduced, deviceScaleFactor: 1, serviceWorkers: "block" });
  // nothing but GET and HEAD leaves the browser, to any host
  ctx.on("requestfinished", (req) => {
    if (!answers && req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (answers && req.url().startsWith(API) && (await answers(route, req.method(), new URL(req.url()).pathname, req.postDataJSON()))) return;
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${req.url()}`);
      fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
      return route.abort();
    }
    if (abortStatus && req.method() === "GET" && new URL(req.url()).origin === new URL(API).origin && new URL(req.url()).pathname === "/status") return route.abort();
    return route.continue();
  });
  await signInAs(ctx, "owner");
  // What the page showed when its body first existed and at DOMContentLoaded (both before hydration), and the first paint.
  await ctx.addInitScript(() => {
    window.__theme = { atBody: undefined, atDcl: undefined };
    new MutationObserver((_, obs) => {
      if (document.body) {
        window.__theme.atBody = document.documentElement.getAttribute("data-theme");
        obs.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", () => (window.__theme.atDcl = document.documentElement.getAttribute("data-theme")));
  });
  if (store) {
    // written once per context (the first page only): a reload must keep what the page itself saved
    await ctx.addInitScript((t) => {
      try {
        if (!sessionStorage.getItem("__seeded")) {
          sessionStorage.setItem("__seeded", "1");
          localStorage.setItem("ps-theme", t);
        }
      } catch {}
    }, store);
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

async function load(page, tag) {
  try {
    const resp = await page.goto(`${WEB}/settings`, { waitUntil: "load", timeout: 45000 });
    if (!resp || !resp.ok()) throw new Error(`status ${resp ? resp.status() : "none"}`);
    await page.waitForSelector("main h1", { timeout: 20000 });
    await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
    await page.waitForTimeout(250);
    return true;
  } catch (e) {
    fail(`${tag}: the page did not load: ${String(e).slice(0, 200)}`);
    return false;
  }
}

/** Everything the layout checks read, in one pass over the page. */
function measure(page) {
  return page.evaluate(
    ({ ORANGE }) => {
      const visible = (el) => {
        if (!el.getClientRects().length) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
      };
      const main = document.querySelector("main");
      const text = (el) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
      const nav = document.querySelector('nav[aria-label="Contents"]');
      const tocLinks = nav ? Array.from(nav.querySelectorAll("a")) : [];
      const headings = Array.from(main.querySelectorAll("h1,h2,h3,h4")).map((h) => ({ level: Number(h.tagName[1]), text: text(h) }));
      const chapterNums = Array.from(main.querySelectorAll("section h2")).map((h) => `${text(h.previousElementSibling ?? h)} ${text(h)}`);
      const orange = Array.from(document.querySelectorAll("*")).filter((el) => visible(el) && getComputedStyle(el).backgroundColor === ORANGE).map((el) => el.tagName + ":" + text(el).slice(0, 24));
      // a label that only names a text field (Display name, Handle) is not a target: the field is, and it is held to 44 px in account-check.mjs
      const controls = Array.from(main.querySelectorAll("a[href],button,label,input[type=radio],input[role=switch]")).filter((el) => visible(el) && !(el.tagName === "INPUT") && (el.tagName !== "LABEL" || !!el.querySelector("input[type=radio],input[role=switch]")));
      const tab = Array.from(document.querySelectorAll("nav")).find((n) => getComputedStyle(n).position === "fixed" && visible(n));
      const tabTop = tab ? tab.getBoundingClientRect().top : null;
      let minFont = 99;
      let minFontText = "";
      const under16 = [];
      for (const el of main.querySelectorAll("*")) {
        if (!visible(el) || el.closest("[aria-hidden=true],nextjs-portal,script,style")) continue;
        const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim()).map((n) => n.textContent.trim()).join(" ");
        if (!own) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < minFont) {
          minFont = fs;
          minFontText = own.slice(0, 40);
        }
        if (fs < 16) under16.push(`${fs}px ${own.slice(0, 40)}`);
      }
      const rail = Array.from(document.querySelectorAll("aside p")).find((p) => /^PanelSummary v/.test(text(p)));
      const versionEl = document.querySelector('[data-settings="version"]');
      const docH = document.documentElement.scrollHeight;
      return {
        scrollW: document.documentElement.scrollWidth,
        bodyScrollW: document.body.scrollWidth,
        vw: innerWidth,
        h1: Array.from(document.querySelectorAll("h1")).map(text),
        headings,
        chapterNums,
        toc: tocLinks.map((a) => ({ num: text(a.querySelector("span")), text: text(a.lastChild.nodeType === 3 ? a : a.childNodes[1]).replace(/^\d+/, ""), href: a.getAttribute("href"), exists: !!document.getElementById((a.getAttribute("href") ?? "").slice(1)) })),
        tocBg: nav ? getComputedStyle(nav.querySelector("ol")).backgroundColor : null,
        tocScrolls: nav ? nav.querySelector("ol").scrollWidth > nav.querySelector("ol").clientWidth : null,
        tocOverflowX: nav ? getComputedStyle(nav.querySelector("ol")).overflowX : null,
        tocFlexWrap: nav ? getComputedStyle(nav.querySelector("ol")).flexWrap : null,
        tocBoxes: tocLinks.map((a) => {
          const r = a.getBoundingClientRect();
          return { text: text(a), left: r.left, right: r.right, top: r.top };
        }),
        orange,
        small: controls.filter((el) => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < 44).map((el) => `${text(el).slice(0, 24)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`),
        minFont,
        minFontText,
        under16,
        version: versionEl ? text(versionEl) : null,
        railVersion: rail ? text(rail) : null,
        tabTop,
        docH,
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
        sections: Array.from(main.querySelectorAll("section[id]")).map((s) => s.id),
        statuses: Array.from(main.querySelectorAll('[role="status"]')).length,
        radiogroups: Array.from(main.querySelectorAll("fieldset")).map((f) => text(f.querySelector("legend"))),
        switches: Array.from(main.querySelectorAll('input[role="switch"]')).map((i) => ({ checked: i.checked, label: text(i.closest("label")) })),
        forbidden: ["Model and key", "Sign in", "own key", "Delete account"].filter((w) => new RegExp(`\\b${w}\\b`, "i").test(main.innerText)),
      };
    },
    { ORANGE },
  );
}

/** The sticky part at the top and where a heading lands after a contents link: covered or not. */
function landing(page, id) {
  return page.evaluate((id) => {
    const sec = document.getElementById(id);
    const h = sec.querySelector("h2");
    const hr = h.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="Contents"]');
    const head = nav.closest("div"); // the sticky block (a wide screen: the title and the panel are in the grid)
    const sticky = getComputedStyle(head).position === "sticky" ? head : null;
    const stickyBottom = sticky ? sticky.getBoundingClientRect().bottom : 0;
    const cx = hr.left + Math.min(hr.width / 2, 40);
    const cy = hr.top + hr.height / 2;
    const top = document.elementFromPoint(cx, cy);
    return { top: hr.top, bottom: hr.bottom, stickyBottom, inView: hr.top >= 0 && hr.bottom <= innerHeight, uncovered: !!top && (top === h || h.contains(top) || top.contains(h)), scrollY: Math.round(scrollY), maxScroll: document.documentElement.scrollHeight - innerHeight };
  }, id);
}

const SIZES = [
  [1440, 900],
  [1024, 768],
  [390, 844],
  [390, 664],
  [360, 740], // the narrowest phone: the seven chapters need a third row, and the sticky strip must still not cover a heading
  [780, 1024], // a tablet below the 820 px break: the strip wraps here too
];

// ---------------------------------------------------------------------------- 1. the screen at six sizes and two themes
for (const theme of ["light", "dark"]) {
  for (const [w, h] of SIZES) {
    const tag = `${w}x${h} ${theme}`;
    const { ctx, page, errors } = await openContext(w, h, { scheme: theme, store: theme });
    if (!(await load(page, tag))) {
      await ctx.close();
      continue;
    }
    const m = await measure(page);
    const phone = w <= 820;
    await page.screenshot({ path: `${OUT}${w}x${h}-${theme}.png` });
    await page.screenshot({ path: `${OUT}${w}x${h}-${theme}-full.png`, fullPage: true });

    check(m.scrollW <= m.vw && m.bodyScrollW <= m.vw, `${tag}: no sideways page scroll (${m.scrollW} <= ${m.vw})`);
    check(m.h1.length === 1 && m.h1[0] === "Settings", `${tag}: one h1 "Settings" (${JSON.stringify(m.h1)})`);
    check(m.toc.map((t) => `${t.num} ${t.text}`).join("|") === CHAPTERS.map(([n, t]) => `${n} ${t}`).join("|"), `${tag}: the contents list ${CHAPTERS.map(([n, t]) => `${n} ${t}`).join(", ")} (${m.toc.map((t) => t.num + t.text)})`);
    check(m.sections.join(",") === CHAPTERS.map((c) => c[2]).join(","), `${tag}: the chapter ids are ${CHAPTERS.map((c) => c[2])} in order (${m.sections})`);
    check(m.toc.every((t) => t.exists && t.href === "#" + CHAPTERS.find((c) => c[1] === t.text)?.[2]), `${tag}: every contents link goes to an existing id`);
    const h2s = m.headings.filter((x) => x.level === 2).map((x) => x.text);
    check(h2s.join("|") === CHAPTERS.map(([, t]) => t).join("|"), `${tag}: the chapter headings are h2 in order (${h2s})`);
    check(m.chapterNums.join("|") === CHAPTERS.map(([n, t]) => `${n} ${t}`).join("|"), `${tag}: the numbers on the chapter labels are 01..0${CHAPTERS.length} (${m.chapterNums})`);
    check(m.headings[0]?.level === 1 && m.headings.every((x, i) => i === 0 || x.level <= m.headings[i - 1].level + 1), `${tag}: no skipped heading level (${m.headings.map((x) => "h" + x.level).join(" ")})`);
    check(m.orange.length === 0, `${tag}: no orange action fill (${m.orange})`);
    check(m.version === "PanelSummary v0.4", `${tag}: the version line says "PanelSummary v0.4" (${m.version})`);
    check(m.railVersion === m.version, `${tag}: the version line is the rail foot text (${m.railVersion})`);
    check(m.small.length === 0, `${tag}: every link, label and button is at least 44 px${m.small.length ? " (" + m.small.join("; ") + ")" : ""}`);
    check(m.minFont >= 14, `${tag}: no text under 14 px (smallest ${m.minFont}px "${m.minFontText}")`);
    check(m.scrollBehavior !== "smooth", `${tag}: no smooth scrolling (${m.scrollBehavior})`);
    check(m.forbidden.length === 0, `${tag}: nothing of Model and key, a sign-in link or an own key (${m.forbidden})`);
    check(m.radiogroups.join("|") === "In the reader, show|Theme", `${tag}: two radio groups with legends (${m.radiogroups})`);
    check(m.switches.length === 2 && /New manga are public/.test(m.switches[0].label) && /Review the plan before drawing/.test(m.switches[1].label), `${tag}: two switches with their visible labels, Privacy then Drawing (${JSON.stringify(m.switches)})`);
    check(m.tocBg === (phone || w < 1180 ? SUN[theme] : m.tocBg), `${tag}: the strip is the sun tint when it is a strip (${m.tocBg})`);
    if (w < 1180 && !phone) check(m.tocOverflowX === "auto", `${tag}: the strip scrolls sideways on its own (overflow-x ${m.tocOverflowX})`);
    if (phone) {
      // 820 px and below the strip wraps onto rows: every chapter is on the screen, nothing scrolls sideways
      const rows = new Set(m.tocBoxes.map((b) => Math.round(b.top))).size;
      check(m.tocFlexWrap === "wrap" && m.tocOverflowX !== "auto" && m.tocOverflowX !== "scroll", `${tag}: the strip wraps and does not scroll (flex-wrap ${m.tocFlexWrap}, overflow-x ${m.tocOverflowX})`);
      check(m.tocBoxes.every((b) => b.left >= 0 && b.right <= m.vw), `${tag}: every contents link lies inside 0..${m.vw} (${m.tocBoxes.map((b) => `${b.text} ${Math.round(b.left)}-${Math.round(b.right)}`).join("; ")})`);
      check(rows <= (w < 375 ? 3 : 2), `${tag}: the strip takes at most ${w < 375 ? "three" : "two"} rows (${rows})`);
      info(`${tag}: the strip takes ${rows} row${rows === 1 ? "" : "s"}`);
    }
    if (theme === "light" && w === 1440) info(`${tag}: text under 16 px (secondary text): ${[...new Set(m.under16)].join(" | ")}`);

    // contents links: each one brings its heading into view, uncovered, below the sticky panel
    for (const [, title, id] of CHAPTERS) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator(`nav[aria-label="Contents"] a[href="#${id}"]`).click();
      await page.waitForTimeout(120);
      const l = await landing(page, id);
      const reachedEnd = l.scrollY >= l.maxScroll - 2; // the last chapter cannot reach the top of a short page
      check(l.inView && l.uncovered && (reachedEnd || l.top >= l.stickyBottom - 1), `${tag}: "${title}" link: heading in view and uncovered (top ${Math.round(l.top)}, sticky bottom ${Math.round(l.stickyBottom)}, scroll ${l.scrollY}/${l.maxScroll})`);
    }
    await page.screenshot({ path: `${OUT}${w}x${h}-${theme}-about.png` });

    // the end of the page: the last chapter is not under the phone tab bar; what stays at the top stays
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(150);
    const end = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Contents"]');
      const head = nav.closest("div");
      const tab = Array.from(document.querySelectorAll("nav")).find((n) => getComputedStyle(n).position === "fixed" && n.getClientRects().length);
      const tabTop = tab ? tab.getBoundingClientRect().top : innerHeight;
      const sr = Array.from(document.querySelectorAll("main section[id]")).pop().getBoundingClientRect();
      return {
        sectionBottom: sr.bottom,
        tabTop,
        headPos: getComputedStyle(head).position,
        headTop: head.getBoundingClientRect().top,
        navPos: getComputedStyle(nav).position,
        navTop: nav.getBoundingClientRect().top,
      };
    });
    if (phone) check(end.sectionBottom <= end.tabTop + 0.5, `${tag}: the last chapter ends above the tab bar (section bottom ${Math.round(end.sectionBottom)}, tab bar top ${Math.round(end.tabTop)})`);
    check(w >= 1180 ? end.navPos === "sticky" && Math.abs(end.navTop - 24) <= 1 : end.headPos === "sticky" && Math.abs(end.headTop) <= 1, `${tag}: the contents stay in place at the end of the page (${w >= 1180 ? "panel top " + Math.round(end.navTop) : "strip block top " + Math.round(end.headTop)})`);

    // the keyboard: Tab through the screen; no control may be hidden under the sticky part or the tab bar when it takes focus
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    const walked = [];
    const stripRings = [];
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(60);
      const f = await page.evaluate(() => {
        const a = document.activeElement;
        if (!a || !a.closest("main")) return { outside: true };
        const r = a.getBoundingClientRect();
        const tab = Array.from(document.querySelectorAll("nav")).find((n) => getComputedStyle(n).position === "fixed" && n.getClientRects().length);
        const probe = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + Math.min(r.width / 2, 30))), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
        // a contents link in the strip: its whole focus ring (3 px line + 3 px offset = 6 px) must lie inside what the scrolling list shows
        const list = a.closest("nav[aria-label=Contents] ol");
        let ring = null;
        if (list && innerWidth < 1180) {
          const lr = list.getBoundingClientRect();
          const box = { l: lr.left + list.clientLeft, t: lr.top + list.clientTop, r: lr.left + list.clientLeft + list.clientWidth, b: lr.top + list.clientTop + list.clientHeight };
          const cs = getComputedStyle(a);
          ring = { fits: r.left - 6 >= box.l && r.right + 6 <= box.r && r.top - 6 >= box.t && r.bottom + 6 <= box.b, css: `${cs.outlineWidth} ${cs.outlineStyle} offset ${cs.outlineOffset}`, gaps: `L${Math.round(r.left - 6 - box.l)} R${Math.round(box.r - r.right - 6)} T${Math.round(r.top - 6 - box.t)} B${Math.round(box.b - r.bottom - 6)}` };
        }
        return { ring, text: (a.closest("label,a,button")?.textContent ?? a.tagName).trim().slice(0, 28), at: `${Math.round(r.top)}-${Math.round(r.bottom)} scroll ${Math.round(scrollY)} probe ${probe ? probe.tagName + "." + String(probe.className).slice(-14) : null}`, covered: !(probe && (probe === a || a.contains(probe) || probe.contains(a))), inView: r.top >= 0 && r.bottom <= innerHeight && r.height > 0, tabTop: tab ? tab.getBoundingClientRect().top : null, bottom: r.bottom };
      });
      if (f.outside) {
        if (walked.length) break;
        continue;
      }
      walked.push(f);
      if (f.ring) {
        const n = walked.filter((x) => x.ring).length;
        stripRings.push(f);
        if (n === 1 || n === CHAPTERS.length) await page.screenshot({ path: `${OUT}${w}x${h}-${theme}-strip-focus-${n === 1 ? "first" : "last"}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, 170) } });
      }
    }
    if (w < 1180) {
      // a phone's strip wraps instead of scrolling, but its links still take the ring, and the list's padding must still hold it
      check(stripRings.length === CHAPTERS.length && stripRings.every((f) => f.ring.fits && f.ring.css === "3px solid offset 3px"), `${tag}: the focus ring of each contents link (first and last too) is 3 px solid, offset 3 px, and lies inside the ${phone ? "wrapped " : ""}strip (${stripRings.map((f) => f.ring.gaps).join("; ")})`);
    }
    const hidden = walked.filter((f) => f.covered || !f.inView || (f.tabTop !== null && f.bottom > f.tabTop));
    check(walked.length === 20 && walked.some((f) => f.text === "Watch the intro") && hidden.length === 0, `${tag}: Tab reached ${walked.length} controls in main (7 contents links, 2 radio groups, 2 switches, the name and handle fields, Save handle, 2 off buttons, Sign out, the GitHub link, the Privacy link, "Watch the intro") and none was covered by the sticky part or the tab bar${hidden.length ? " (" + hidden.map((f) => f.text + " " + f.at).join("; ") + ")" : ""}`);
    await page.screenshot({ path: `${OUT}${w}x${h}-${theme}-end.png` });

    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- 2. the theme radios
{
  const tag = "theme 1440x900";
  const { ctx, page, errors } = await openContext(1440, 900, { scheme: "light" });
  if (await load(page, tag)) {
    const html = () => page.evaluate(() => ({ attr: document.documentElement.getAttribute("data-theme"), stored: localStorage.getItem("ps-theme"), bg: getComputedStyle(document.body).backgroundColor }));
    const radios = () => page.evaluate(() => Array.from(document.querySelectorAll('input[name="theme"]')).map((r) => `${r.value}${r.checked ? "*" : ""}`).join(" "));
    const status = (chapter) => page.evaluate((id) => (document.querySelector(`#${id} [role="status"]`)?.textContent ?? "").trim(), chapter);
    const labels = await page.evaluate(() => Array.from(document.querySelectorAll('input[name="theme"]')).map((r) => r.closest("label").textContent.trim()));
    check(labels.join("|") === "Light|Dark|Use the system setting", `${tag}: the options are Light, Dark, Use the system setting (${labels})`);
    let s = await html();
    check(s.attr === null && s.stored === null && (await radios()) === "light dark system*", `${tag}: with nothing saved the page follows the system and "system" is chosen (${await radios()})`);
    check(s.bg === PAPER.light, `${tag}: the browser says light: the page is light (${s.bg})`);
    check((await status("look")) === "", `${tag}: nothing is announced before a choice`);

    await page.getByLabel("Dark", { exact: true }).check();
    s = await html();
    check(s.attr === "dark" && s.stored === "dark" && s.bg === PAPER.dark, `${tag}: choosing Dark applies at once and is saved (attr ${s.attr}, stored ${s.stored}, bg ${s.bg})`);
    check((await radios()) === "light dark* system", `${tag}: Dark is the checked option (${await radios()})`);
    check((await status("look")) === "Saved: Dark.", `${tag}: the change is confirmed in words ("${await status("look")}")`);
    await page.screenshot({ path: `${OUT}theme-dark-chosen.png` });

    // a reload keeps Dark with no flash: <html> had the attribute when the body appeared and at DOMContentLoaded
    await page.reload({ waitUntil: "domcontentloaded" });
    const flash = await page.evaluate(() => ({ ...window.__theme, now: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor }));
    check(flash.atBody === "dark" && flash.atDcl === "dark" && flash.now === "dark", `${tag}: a reload keeps Dark with no flash (attribute at body ${flash.atBody}, at DOMContentLoaded ${flash.atDcl}, bg ${flash.bg})`);
    await page.waitForSelector("main h1");
    // the radios follow the saved choice once the page has hydrated: wait for that (up to 5 s) instead of a fixed 250 ms, which a slow
    // machine misses; if Dark is never the checked option the check below still fails
    await page.waitForFunction(() => document.querySelector('input[name="theme"][value="dark"]')?.checked === true, null, { timeout: 5000 }).catch(() => {});
    check((await radios()) === "light dark* system", `${tag}: after the reload Dark is still the checked option (${await radios()})`);

    // arrow keys move between the options as native radios do
    await page.getByLabel("Dark", { exact: true }).focus();
    await page.keyboard.press("ArrowUp");
    s = await html();
    check(s.attr === "light" && (await radios()) === "light* dark system", `${tag}: ArrowUp moves to Light and applies it (attr ${s.attr}, ${await radios()})`);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    s = await html();
    check(s.attr === null && s.stored === null && (await radios()) === "light dark system*", `${tag}: two ArrowDown reach "Use the system setting" (attr ${s.attr}, stored ${s.stored}, ${await radios()})`);
    check(s.bg === PAPER.light, `${tag}: the system setting is light, so the page is light (${s.bg})`);
    // the focus ring of a focused choice
    const ring = await page.evaluate(() => {
      const label = document.activeElement.closest("label");
      const cs = getComputedStyle(label);
      return `${cs.outlineWidth} ${cs.outlineStyle} offset ${cs.outlineOffset}`;
    });
    check(ring === "3px solid offset 3px", `${tag}: the focused choice has the 3 px focus ring with a 3 px offset (${ring})`);

    // the system colour scheme moves the page while "system" is chosen, in both directions
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(150);
    s = await html();
    check(s.attr === null && s.bg === PAPER.dark, `${tag}: "Use the system setting" follows a dark browser (bg ${s.bg})`);
    await page.screenshot({ path: `${OUT}theme-system-dark.png` });
    await page.emulateMedia({ colorScheme: "light" });
    await page.waitForTimeout(150);
    s = await html();
    check(s.attr === null && s.bg === PAPER.light, `${tag}: and a light browser (bg ${s.bg})`);
    // a chosen theme does not follow the system
    await page.getByLabel("Light", { exact: true }).check();
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(150);
    s = await html();
    check(s.attr === "light" && s.bg === PAPER.light, `${tag}: a chosen Light stays light in a dark browser (bg ${s.bg})`);
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  }
  await ctx.close();
}
{
  // a browser that is dark from the start, with nothing saved: the page opens dark and "system" is chosen
  const tag = "system dark 390x844";
  const { ctx, page } = await openContext(390, 844, { scheme: "dark" });
  if (await load(page, tag)) {
    const s = await page.evaluate(() => ({ attr: document.documentElement.getAttribute("data-theme"), bg: getComputedStyle(document.body).backgroundColor, checked: document.querySelector('input[name="theme"]:checked')?.value }));
    check(s.attr === null && s.bg === PAPER.dark && s.checked === "system", `${tag}: a dark browser with nothing saved opens dark with "system" chosen (${JSON.stringify(s)})`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------------------- 2b. a choice, then client moves
// The page loads with a theme saved, so the head script's meta is in the head and React takes it over at hydration. Removing it
// (as "Use the system setting" once did) broke the next client move: "Cannot read properties of null (reading 'removeChild')".
{
  const COLOR = { light: "#F4EFE3", dark: "#0E1424" };
  /** The browser bar's colour in a light and a dark browser: the first theme-color meta whose media matches (null: none). */
  const bars = async (page, scheme) => {
    const r = {};
    for (const s of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: s });
      await page.waitForTimeout(80);
      r[s] = await page.evaluate(() => {
        const m = Array.from(document.head.querySelectorAll('meta[name="theme-color"]')).find((x) => !x.media || matchMedia(x.media).matches);
        return m ? m.getAttribute("content").toUpperCase() : null;
      });
    }
    await page.emulateMedia({ colorScheme: scheme });
    return r;
  };
  for (const { stored, scheme, picks } of [
    { stored: "dark", scheme: "light", picks: [["Use the system setting", "system"], ["Light", "light"], ["Dark", "dark"]] },
    { stored: "light", scheme: "dark", picks: [["Use the system setting", "system"]] },
  ]) {
    const { ctx, page, errors } = await openContext(1440, 900, { scheme, store: stored });
    const base = `theme moves (${stored} saved, ${scheme} browser)`;
    if (await load(page, base)) {
      await page.waitForFunction(() => document.querySelector('input[name="theme"]:checked'), null, { timeout: 10000 }).catch(() => {});
      for (const [label, pref] of picks) {
        const tag = `${base}, ${label}`;
        // each choice is made in Settings: after the moves of the one before, go back there (a client move too)
        if ((await page.evaluate(() => location.pathname)) !== "/settings") {
          await page.evaluate(() => window.next.router.push("/settings"));
          await page.waitForSelector('input[name="theme"]', { timeout: 20000 });
        }
        await page.getByLabel(label, { exact: true }).check();
        await page.waitForTimeout(150);
        for (const [path, how] of [["/shelf", "link"], ["/upload", "router"], ["/settings", "router"]]) {
          if (how === "link") await page.locator(`a[href="${path}"]`).first().click();
          else await page.evaluate((p) => window.next.router.push(p), path);
          await page.waitForFunction((p) => location.pathname === p, path, { timeout: 20000 }).catch(() => {});
          await page.waitForTimeout(1000);
          const at = await page.evaluate(() => ({ path: location.pathname, broke: /Something broke on this page/.test(document.body.innerText), attr: document.documentElement.getAttribute("data-theme") }));
          const b = await bars(page, scheme);
          const want = (s) => COLOR[pref === "system" ? s : pref];
          check(at.path === path && !at.broke, `${tag}: the client move to ${path} (${how}) shows the page, not the crash page (at ${at.path})`);
          check(at.attr === (pref === "system" ? null : pref), `${tag}: after the move to ${path} data-theme is ${at.attr}`);
          check(b.light === want("light") && b.dark === want("dark"), `${tag}: after the move to ${path} the browser bar is ${b.light} in a light browser and ${b.dark} in a dark one (wanted ${want("light")} / ${want("dark")})`);
        }
      }
      check(errors.length === 0, `${base}: no page error and no console error${errorBlock(errors)}`);
    }
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- 3. reading, the plan-review switch, the saved line
{
  const tag = "reading and drawing 1440x900";
  const { ctx, page } = await openContext(1440, 900, { scheme: "light" });
  if (await load(page, tag)) {
    const pref = () => page.evaluate(() => localStorage.getItem("ps:pref:reader-mode"));
    const checked = () => page.evaluate(() => document.querySelector('input[name="layout"]:checked')?.closest("label").textContent.trim() ?? null);
    const labels = await page.evaluate(() => Array.from(document.querySelectorAll('input[name="layout"]')).map((r) => r.closest("label").textContent.trim()));
    check(labels.join("|") === "A whole page|Panel by panel, scrolling", `${tag}: the reading options are "A whole page" and "Panel by panel, scrolling" (${labels})`);
    check((await pref()) === null && (await checked()) === "A whole page", `${tag}: nothing saved: a wide screen shows "A whole page", the reader's default (${await checked()})`);
    await page.getByLabel("Panel by panel, scrolling").check();
    check((await pref()) === "panel" && (await checked()) === "Panel by panel, scrolling", `${tag}: choosing Panel by panel writes ps:pref:reader-mode=panel (${await pref()})`);
    check((await page.locator("#reading [role=status]").textContent()).trim() === "Saved: Panel by panel, scrolling.", `${tag}: the reading change is confirmed in words`);

    // the reader reads that value: open the first drawn book in a new page of the same context
    const books = (await fixtureBooks(API).catch(() => null)) ?? [];
    const withEdition = books.find((b) => b.latest_edition && (b.latest_edition.page_total || b.latest_edition.pages_accepted));
    if (withEdition) {
      const reader = await ctx.newPage();
      await reader.goto(`${WEB}/books/${withEdition.id}/read?edition=${withEdition.latest_edition.id}&page=1`, { waitUntil: "load" });
      await reader.waitForTimeout(1200);
      const pressed = await reader.evaluate(() => Array.from(document.querySelectorAll("button[aria-pressed]")).map((b) => `${(b.getAttribute("aria-label") || b.textContent || "").trim()}=${b.getAttribute("aria-pressed")}`));
      const panelOn = pressed.some((p) => /^Panels?\b.*=true$/i.test(p) || /panel.*=true/i.test(p));
      check(panelOn, `${tag}: the reader opens panel by panel after the choice (${pressed.join(", ")})`);
      await reader.close();
    } else info(`${tag}: no book with an edition in the fixture: the reader was not opened`);

    await page.getByLabel("A whole page").check();
    check((await pref()) === "page", `${tag}: choosing A whole page writes page (${await pref()})`);

    // the plan-review switch writes only to this browser
    const sw = page.getByRole("switch", { name: /Review the plan before drawing/ });
    const key = () => page.evaluate(() => localStorage.getItem("ps-review-plan"));
    check((await sw.isChecked()) === false && (await key()) === null, `${tag}: the switch is off with nothing saved (the server default is off)`);
    const before = attempts.length;
    await sw.focus();
    await page.keyboard.press("Space");
    check((await sw.isChecked()) === true && (await key()) === "1", `${tag}: Space turns the switch on and writes ps-review-plan=1 (${await key()})`);
    check(/Saved: Review the plan before drawing, on\./.test((await page.locator("#drawing [role=status]").textContent()).trim()), `${tag}: the switch change is confirmed in words`);
    const ringSw = await page.evaluate(() => {
      const t = document.activeElement.nextElementSibling;
      const cs = getComputedStyle(t);
      return `${cs.outlineWidth} ${cs.outlineStyle} offset ${cs.outlineOffset}`;
    });
    check(ringSw === "3px solid offset 3px", `${tag}: the focused switch has the 3 px focus ring (${ringSw})`);
    await page.keyboard.press("Space");
    check((await sw.isChecked()) === false && (await key()) === "0", `${tag}: Space turns it off and writes ps-review-plan=0 (${await key()})`);
    check(attempts.length === before, `${tag}: the switch sent no request`);
    await page.screenshot({ path: `${OUT}reading-drawing-chosen.png`, fullPage: true });
  }
  await ctx.close();
}
{
  // a phone with nothing saved: the reader would open panel by panel, so the choice shows that
  const tag = "reading 390x844";
  const { ctx, page } = await openContext(390, 844, { scheme: "light" });
  if (await load(page, tag)) {
    const c = await page.evaluate(() => document.querySelector('input[name="layout"]:checked')?.closest("label").textContent.trim() ?? null);
    check(c === "Panel by panel, scrolling", `${tag}: nothing saved: a narrow screen shows "Panel by panel, scrolling", the reader's default (${c})`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------------------- 4. the server cannot be reached
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const tag = `offline ${w}x${h}`;
  const { ctx, page } = await openContext(w, h, { scheme: "light", abortStatus: true });
  if (await load(page, tag)) {
    const m = await measure(page);
    const text = await page.evaluate(() => document.body.innerText);
    check(m.toc.length === CHAPTERS.length && m.sections.length === CHAPTERS.length, `${tag}: the contents and the chapters stay (${m.toc.length}, ${m.sections.length})`);
    check(/Not reachable/.test(text) && /The models are shown when the server can be reached/.test(text) && /A book can be up to 60 MB/.test(text), `${tag}: the offline words show (Not reachable, models, default limits)`);
    check(m.scrollW <= m.vw, `${tag}: no sideways page scroll`);
    await page.screenshot({ path: `${OUT}offline-${w}x${h}.png`, fullPage: true });
  }
  await ctx.close();
}

// ---------------------------------------------------------------------------- 5. reduced motion
{
  const tag = "reduced motion 390x844";
  const { ctx, page } = await openContext(390, 844, { scheme: "light", reduced: "reduce" });
  if (await load(page, tag)) {
    await page.locator('nav[aria-label="Contents"] a[href="#about"]').click();
    const sb = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    check(sb !== "smooth", `${tag}: a contents link jumps (scroll-behavior ${sb})`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------------------- 6. the reports, with a list of the script's own
const report = (n, over = {}) => ({ book_id: String(n).repeat(24), title: "Four Tales", owner_handle: "writer", hidden: false, reasons: { copyright: 1 }, notes: [], first_at: "2026-12-01T10:00:00+00:00", last_at: "2026-12-20T10:00:00+00:00", open: true, ...over });
const REPORTED = [
  report(1, { reasons: { copyright: 3, harmful: 1 }, notes: ["The oldest one.", "This is a new book, and it is still sold in the shops.", `<img src=x onerror="document.title='bad'"> https://example.test/${"a-long-address-".repeat(8)}`, "x".repeat(300), "Please look at page 4."] }),
  report(2, { title: "The Extraordinary and Entirely Truthful Adventures of a Very Long Title Indeed, Volume the Second", owner_handle: "a_twenty_letter_name", reasons: { other: 12 } }),
  report(3, { title: "Nobody's Tales", owner_handle: null, open: false }),
  report(4, { title: "Hidden Tales", hidden: true, open: false }),
];
/** The server's side of the reports. `heard`: what was asked of it; `answer`: a status other than 200, or "lost". */
function desk() {
  const side = { list: structuredClone(REPORTED), heard: [], answer: 200, hold: null };
  const change = (id, now) => (side.list = side.list.map((r) => (r.book_id === id ? { ...r, ...now } : r)).sort((a, b) => Number(b.open) - Number(a.open) || b.last_at.localeCompare(a.last_at)));
  /** Somebody reports it now. */
  side.news = (n, note) => {
    const { book_id: id, notes, last_at } = side.list.find((r) => r.book_id[0] === String(n));
    change(id, { open: true, notes: [...notes, note], last_at: last_at.replace(/T\d\d/, "T23") });
  };
  side.answers = async (route, method, path, body) => {
    const say = (json, status = 200) => route.fulfill({ status, json, headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" } }).then(() => true);
    if (method === "GET" && path === "/reports") {
      side.heard.push("list");
      await side.hold;
      return say(side.list);
    }
    const [, id, what] = /^\/(?:books|reports)\/(\w+)\/(hidden|close)$/.exec(path) ?? [];
    if (method !== "POST" || !what) return false;
    side.heard.push(what === "close" ? `close ${id[0]}` : `${body.hidden ? "hide" : "show"} ${id[0]}`);
    if (side.answer === "lost") return route.abort("failed").then(() => true);
    if (side.answer !== 200) return say({ detail: "No." }, side.answer);
    await side.slow;
    if (what === "close" && body.last_at !== side.list.find((r) => r.book_id === id).last_at) return say({ detail: "A new report came in." }, 409);
    change(id, what === "close" ? { open: false } : body.hidden ? { hidden: true, open: false } : { hidden: false });
    return say({ ok: true });
  };
  return side;
}
const card = (page, title) => page.locator("#reports li").filter({ has: page.getByRole("heading", { name: title }) });
/** The buttons of the reports: how many there are, look off and are at work, and where each stands. */
const presses = (page) =>
  page.locator("#reports li button:not([aria-expanded])").evaluateAll((all) => ({
    n: all.length,
    off: all.filter((e) => e.getAttribute("aria-disabled") === "true" && getComputedStyle(e).borderTopStyle === "dashed" && getComputedStyle(e).boxShadow === "none").length,
    busy: all.filter((e) => e.getAttribute("aria-busy") === "true").length,
    at: JSON.stringify(all.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height].map(Math.round); })),
  }));
/** The line that says what was done: its words, and whether it has the focus and can be seen. */
const done = (page) =>
  page.locator("#reports [data-said]").evaluate((e) => {
    const b = e.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + 30, b.top + b.height / 2);
    return { text: e.textContent, focus: document.activeElement === e, seen: e.contains(hit) };
  });
for (const [w, h] of SIZES) {
  for (const theme of ["light", "dark"]) {
    const tag = `reports ${w}x${h} ${theme}`;
    const side = desk();
    let go;
    side.hold = new Promise((r) => (go = r));
    const { ctx, page, errors } = await openContext(w, h, { scheme: theme, store: theme, answers: side.answers });
    if (await load(page, tag)) {
      const strip = () => page.locator('nav[aria-label="Contents"] a').evaluateAll((all) => JSON.stringify(all.map((a) => { const r = a.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })));
      const above = () => page.evaluate(() => Array.from(document.querySelectorAll("main section[id]")).map((e) => Math.round(e.getBoundingClientRect().top)).join());
      const [stripBefore, before] = [await strip(), await above()];
      go();
      await card(page, "Hidden Tales").waitFor();
      check((await strip()) === stripBefore && (await above()) === before, `${tag}: when the list comes, no link and no chapter moves`);
      check((await page.locator('nav[aria-label="Contents"] a[href="#reports"]').innerText()).replace(/\s+/g, " ").trim() === "07 Reports 2 2 open" && (await page.locator("#reports").getByText("2 open", { exact: true }).count()) === 1, `${tag}: "2 open" in the contents and at the chapter`);
      const seen = await page.evaluate(() => {
        const box = document.getElementById("reports");
        const cards = Array.from(box.querySelectorAll("h3")).map((e) => e.closest("li"));
        const inside = (e, r) => { const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; };
        return {
          titles: cards.map((c) => c.querySelector("h3").textContent.trim().slice(0, 12)).join("|"),
          rest: cards.map((c) => c.hasAttribute("data-rest")).join(),
          out: cards.flatMap((c) => Array.from(c.querySelectorAll("*")).filter((e) => e.getClientRects().length && !inside(e, c.getBoundingClientRect())).map((e) => e.textContent.slice(0, 20))),
          links: Array.from(box.querySelectorAll("a")).map((a) => a.getAttribute("href")).join(),
          images: box.querySelectorAll("img").length,
          title: document.title,
        };
      });
      check(seen.titles === "Four Tales|The Extraord|Nobody's Tal|Hidden Tales" && seen.rest === "false,false,true,true", `${tag}: the open ones, then those that need nothing more (${seen.titles}; ${seen.rest})`);
      check(seen.out.length === 0, `${tag}: long titles, names and notes stay in their card (${seen.out.join("; ") || "all"})`);
      check(seen.links === REPORTED.map((r) => `/books/${r.book_id}`).join() && seen.images === 0 && !/bad/.test(seen.title), `${tag}: a note is text: the only links are the manga's`);
      const m = await measure(page);
      check(m.scrollW <= m.vw && m.small.length === 0 && m.minFont >= 14, `${tag}: no sideways scroll, targets of 44 px, no small text (${m.small.join("; ")}; ${m.minFont}px)`);
      check(m.under16.every((t) => !/reported|Made by|words/.test(t)) && m.orange.length === 0, `${tag}: sentences at 16 px, and no orange`);
      await page.locator("#reports").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${OUT}reports-${w}x${h}-${theme}.png`, fullPage: true });

      await card(page, "Four Tales").getByRole("button", { name: "Hide this manga" }).click();
      const ask = page.getByRole("dialog", { name: "Hide this manga?" });
      await ask.waitFor();
      await page.waitForTimeout(350);
      const r = await ask.evaluate((e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight + 0.5; });
      check(r && !side.heard.includes("hide 1"), `${tag}: hiding asks first, inside the window`);
      await page.screenshot({ path: `${OUT}reports-ask-${w}x${h}-${theme}.png` });
      if (w === 1440) {
        await page.keyboard.press("Escape");
        await page.locator("[role=dialog]").waitFor({ state: "detached" });
        check(!side.heard.includes("hide 1") && (await page.evaluate(() => document.activeElement.textContent.trim())) === "Hide this manga", `${tag}: Escape hides nothing, and the focus is back on the button`);
        await card(page, "Four Tales").getByRole("button", { name: "Hide this manga" }).click();
        await ask.waitFor();
        // the second press of a double one on Cancel, where a button of the page is
        await ask.getByRole("button", { name: "Cancel" }).click();
        await page.locator("[role=dialog]").waitFor({ state: "detached" });
        const behind = await card(page, "Four Tales").getByRole("button", { name: "Nothing wrong" }).boundingBox();
        await page.mouse.click(behind.x + behind.width / 2, behind.y + behind.height / 2);
        await page.waitForTimeout(700);
        check(side.heard.join() === "list" && (await presses(page)).off === 0, `${tag}: a second press after Cancel does nothing on the page behind (${side.heard.join(", ")})`);
        await card(page, "Four Tales").getByRole("button", { name: "Hide this manga" }).click();
        await ask.waitFor();
      }
      await ask.getByRole("button", { name: "Hide this manga" }).dblclick();
      await page.locator("[role=dialog]").waitFor({ state: "detached" });
      const view = await done(page);
      check(side.heard.filter((x) => x === "hide 1").length === 1 && view.text === "Hidden: Four Tales" && view.focus && view.seen, `${tag}: hidden, once, and it says so with the focus (${JSON.stringify(view)})`);
      await page.waitForTimeout(150);
      await page.screenshot({ path: `${OUT}reports-hidden-${w}x${h}-${theme}.png` });
      await card(page, "Four Tales").getByRole("button", { name: "Show it again" }).click();
      await page.getByText("Shown again: Four Tales").waitFor();
      const wrong = (title) => card(page, title).getByRole("button", { name: "Nothing wrong" });

      // a report that came since: it is not closed unread
      side.news(2, "Page 9 shows a real person.");
      await wrong("The Extraordinary").click();
      await page.getByText("A new report came in. Read it first.").waitFor();
      const newer = await done(page);
      check(newer.focus && newer.seen && (await page.locator("#reports li h3").first().innerText()).startsWith("The Extraordinary") && (await card(page, "The Extraordinary").getByText("Page 9 shows a real person.").isVisible()), `${tag}: a newer report stays open, stands first with its note, and it says so in view (${JSON.stringify(newer)})`);
      check((await wrong("The Extraordinary").count()) === 1 && (await page.locator("[data-open-reports]").getAttribute("data-open-reports")) === "1", `${tag}: and it still counts as open`);
      await page.waitForTimeout(700);
      await page.screenshot({ path: `${OUT}reports-newer-${w}x${h}-${theme}.png` });

      // the site owner comes back to the tab: the list is new, and another card can be under the finger
      side.news(1, "Again.");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await card(page, "Four Tales").getByText("Again.").waitFor();
      check((await page.locator("[data-open-reports]").getAttribute("data-open-reports")) === "2", `${tag}: coming back to the tab brings what is new`);

      // while one press is under way the other buttons look off, and none of them moves
      await page.waitForTimeout(700);
      const free = await presses(page);
      let end;
      side.slow = new Promise((r) => (end = r));
      await wrong("Four Tales").click();
      await page.waitForTimeout(200);
      const waiting = await presses(page);
      check(free.off === 0 && waiting.off === waiting.n && waiting.busy === 1 && waiting.at === free.at, `${tag}: while a press is under way every button looks off, one is at work, and none moves (${free.off}, then ${waiting.off} of ${waiting.n}, ${waiting.busy})`);
      end();
      // the second tap of a double one, on the card that has come up
      await page.getByText("Closed: Four Tales").waitFor();
      const next = await wrong("The Extraordinary").evaluate((e) => {
        e.scrollIntoView({ block: "center" }); // on a phone the tab bar can lie on it
        const r = e.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      });
      await page.mouse.click(...next);
      await page.waitForTimeout(700);
      check(!side.heard.slice(-2).includes("close 2") && (await wrong("The Extraordinary").count()) === 1 && (await presses(page)).off === 0, `${tag}: a second tap does not close the next report, and then its buttons take a press again`);

      await wrong("The Extraordinary").click();
      await page.getByText("Closed: The Extraordinary").waitFor();
      const closed = await done(page);
      check(closed.focus && closed.seen, `${tag}: what was done is said in view, also from a card further down (${JSON.stringify(closed)})`);
      check(side.heard.join() === "list,hide 1,list,show 1,list,close 2,list,list,close 1,list,close 2,list", `${tag}: "Show it again" and "Nothing wrong" are one press, and after each the list is asked for again (${side.heard.join(", ")})`);
      check((await page.locator("[data-open-reports]").getAttribute("data-open-reports")) === "0" && (await page.locator("#reports").getByText(/\d open/).count()) === 0, `${tag}: no number is left when none is open`);
      for (const answer of [500, "lost"]) {
        side.answer = answer;
        const n = side.heard.length;
        await card(page, "Hidden Tales").getByRole("button", { name: "Show it again" }).click();
        const alert = card(page, "Hidden Tales").getByRole("alert");
        await alert.waitFor();
        await page.waitForTimeout(200);
        check((await alert.innerText()) === "That did not work. Try again." && side.heard.length === n + 2, `${tag}: ${answer}: the list shows that nothing changed, and it says so`);
      }
      check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
    }
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- 7. the contents, and Back
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const tag = `contents and Back ${w}x${h}`;
  const { ctx, page, errors } = await openContext(w, h, { answers: desk().answers });
  await page.addInitScript(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + (window.__later ?? 0);
  });
  if (await load(page, tag)) {
    await card(page, "Four Tales").waitFor();
    const asked = [];
    // the tab's icon is Chrome's own question
    page.on("request", (r) => /\/icon\.svg/.test(r.url()) || asked.push(r.url().replace(/^https?:\/\/[^/]+/, "")));
    const at = () => page.evaluate(() => ({ url: location.pathname + location.hash, h1: document.querySelector("main h1")?.textContent ?? null, y: Math.round(scrollY), focus: document.activeElement?.tagName, steps: history.length }));
    const press = (id) => page.locator(`nav[aria-label="Contents"] a[href="#${id}"]`).click();
    /** Whether the page is Settings, with this chapter's heading in view. */
    const shows = async (id) => {
      await page.waitForFunction(() => document.querySelector("main h1")?.textContent === "Settings", null, { timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(400);
      const now = await at();
      const l = now.h1 === "Settings" ? await landing(page, id) : null;
      return { ok: now.url === `/settings#${id}` && !!l?.inView && l.uncovered, now };
    };
    const { steps } = await at();
    await page.evaluate(() => (window.__later = 3 * 3600e3)); // what the browser keeps of the site's pages is old by now
    await press("look");
    const soon = await at();
    await page.waitForTimeout(700);
    const rest = await at();
    check(asked.length === 0, `${tag}: a press in the contents asks nobody anything, hours after the page was opened (${asked.join(", ") || "no request"})`);
    check(rest.url === "/settings#look" && rest.y === soon.y && rest.focus === soon.focus && rest.steps === steps + 1, `${tag}: the place on the page and the focus stay as the browser puts them (${JSON.stringify(rest)})`);
    await page.keyboard.press("Tab");
    check(await page.evaluate(() => !!document.activeElement.closest("#look")), `${tag}: and Tab goes on in that chapter`);

    await press("reports");
    await page.waitForTimeout(300);
    await page.goBack();
    let s = await shows("look");
    check(s.ok, `${tag}: Back within the page leads to the chapter before (${JSON.stringify(s.now)})`);
    await page.goForward();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo(0, 0));
    await press("reports"); // once more, from the address it has already
    await page.waitForTimeout(300);
    await card(page, "Four Tales").getByRole("link", { name: "Four Tales" }).click();
    await page.waitForURL(/\/books\//);
    await page.waitForTimeout(800);
    await page.goBack();
    s = await shows("reports");
    check(s.ok, `${tag}: from Reports to a manga and Back: Settings is there, at Reports (${JSON.stringify(s.now)})`);
    await page.goForward();
    await page.waitForFunction(() => document.querySelector("main h1")?.textContent !== "Settings", null, { timeout: 4000 }).catch(() => {});
    let now = await at();
    check(now.url.startsWith("/books/") && now.h1 !== "Settings", `${tag}: and Forward leads to the manga (${JSON.stringify(now)})`);
    await load(page, tag);
    await press("look");
    await page.waitForTimeout(300);
    await page.locator('nav a[href="/feed"]').locator("visible=true").first().click();
    await page.waitForURL(/\/feed/);
    await page.waitForTimeout(800);
    await page.goBack();
    s = await shows("look");
    check(s.ok, `${tag}: from Look to the feed and Back: Settings is there, at Look (${JSON.stringify(s.now)})`);
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  }
  await ctx.close();
}

check(attempts.length === 0, `the run attempted ${attempts.length} unexpected request(s) that are not GET or HEAD${attempts.length ? ": " + attempts.join("; ") : ""}`);
await browser.close();

// ---------------------------------------------------------------------------- 6. a model key of the person's own
await modelKeyChecks({ web: WEB, api: API, out: join(OUT, "model-key"), check });

const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log(`\n${bad.length ? "FAILED" : "PASSED"}: ${results.filter((r) => r.startsWith("ok")).length} ok, ${bad.length} failed. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
