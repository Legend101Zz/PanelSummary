// The feed (/feed). Run against the fixture stack, started as README.md in this folder says and seeded once with the state `done`.
// From the repo root:
//   node scripts/look/feed-check.mjs [--out <dir>] [--only <case>,<case>] [--browser chrome|webkit]
// WebKit (the engine of the iPhone) needs PLAYWRIGHT_BROWSERS_PATH, the folder its download was put in (README.md). It runs the cases sizes,
// low, turn, long, states, place, reach, motion, save and menu; the others need Chrome's touch input or its layout shift numbers.
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (the folder that holds the default
// screenshot folder; --out names the screenshot folder itself).
//
// The list is made up in the browser (GET /feed and the pages of its manga are answered by the script, with page drawings of the fixture's
// finished book), so it can be fifty long, repeat a book, lose one, or fail. One case at the end asks the server itself.
//   sizes    at 1440x900, 1366x650, 1100x800, 390x844 and 360x640, light and dark: every control of the card, of the end and of the
//            sentences (empty, not loaded, gone) lies inside the box, is at least 44 px, touches no other and is not under the tab bar;
//            the page is 2:3 and at most 507 px wide on a desktop; also with the longest names. The loading view has the page in the same place
//   light    opening asks for one feed answer and at most two pages, and for nothing else; through fifty manga, by finger and by key, at
//            most three slots hold a drawing, no page is asked for before its card is next, and no book shows twice
//   hand     a swipe up or down moves by one manga and leaves the page; a sideways drag turns the page and leaves the list where it is, a
//            short one comes back; one notch of the wheel is one manga; a card always ends exactly in its place, and the card that can be
//            used, its name and the address are the ones of the slot on the screen
//   low      low windows: the page has a size to look at, and the end scrolls where it does not fit; on every turned phone (667 to 932 px wide) each
//            button of the card lies inside the box, with Save and the menu, on one's own manga and with the longest names
//   turn     the same after the phone was turned and turned back on a late card, and when the height changes at rest or under a finger
//   long     after more pages of one manga than the tab keeps, the next manga still has its page; and at the end of the list a window that
//            gets higher does not lead back to the last manga
//   still    nothing moves when a page comes, when the next manga come, and when we learn who this is (layout shift 0)
//   states   gone (404), not loaded, the next ones not loaded, five answers with nothing in them, empty, the end: the words and the way on
//   place    the address follows the card and the page; Read, then Back, comes to the same card and page; "Previous manga" on a card that
//            was opened by its address goes to the top of the feed; the tab Feed on a later card goes there too, however soon the answer comes;
//            Read says that it is at work while the reader does not come; after a press on "Skip to content" Back still leads back
//   reach    Tab never enters a card that is not on the screen; focus is never lost when the card changes; the keys rest while a dialog is open
//   save     Save beside Read, "SAVED!" and the words of a save that did not work: at every size, light and dark, inside the card and off the page,
//            and nothing moves; a guest saves the second card on page 3, signs in, and is back there with it saved, once; nothing is saved after
//            a sign-in that failed, was refused, was left by Back or by closing the dialog, nor for another manga; the same from the reader's end;
//            /feed?book=...&after=1 opens on the manga after that one
//   menu     "More about this manga" beside the other buttons, not on one's own manga: the menu and the report's dialog at every size, light and dark,
//            inside the window and with doubled text; nothing moves; by key, with the focus back on the button; the keys of an open menu turn
//            nothing; one press is one report; a press with nothing chosen, a refusal, a lost answer (after 12 s; until then the dialog stays) and
//            "not here any more"
//   motion   280 ms and 220 ms; with reduced motion a 120 ms fade and no movement
//   server   GET /feed of the real server holds the fixture's finished book, and the screen shows it
//
// Every request that is not a GET or a HEAD is aborted before it leaves the browser and counted. No case expects one. In `save` and `menu` the script
// answers POST /books/<id>/save and POST /books/<id>/report itself, and it stands in for Google: the link to /auth/google/start is answered with the redirect that a sign-in ends with.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HAPPY, focusInChecks, hasSeenIntro, launchChrome, lookChecks as kitLook } from "./kit.mjs";

const argv = process.argv.slice(2);
const outAt = argv.indexOf("--out");
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = (outAt >= 0 && argv[outAt + 1] ? resolve(argv[outAt + 1]) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "feed")) + "/";
mkdirSync(OUT, { recursive: true });
const EDITION = "8bd807c518ebcbba9dc61bee";
const SIZES = [[1440, 900], [1366, 650], [1100, 800], [390, 844], [360, 640]];
const PHONE = [390, 844];
const DESKTOP = [1440, 900];

const results = [];
const check = (cond, msg) => {
  results.push((cond ? "ok   " : "FAIL ") + msg);
  console.log(results.at(-1));
};
const checkAll = (pairs) => pairs.forEach(([cond, msg]) => check(cond, msg));

/** "Book by ..." is a 14 px label in the design, however long the name. */
const lookChecks = (page, tag) => kitLook(page, "main", tag, { labelLines: '[class*="kicker"]' });

// ---------------------------------------------------------------------------- the made-up feed
const ART = [];
for (const n of [1, 2, 3, 4, 5, 6]) {
  const res = await fetch(`${API}/editions/${EDITION}/pages/${n}`).catch(() => null);
  const page = res?.ok ? await res.json() : null;
  if (!page?.svg) {
    console.log(`feed-check: page ${n} of the fixture's finished book is not there: start the stack and seed the state done (README.md).`);
    process.exit(1);
  }
  ART.push(page);
}
const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);
const manga = (i, over = {}) => ({ book_id: `b${String(i).padStart(3, "0")}`, edition_id: `e${String(i).padStart(3, "0")}`, title: `Manga number ${i}`, author: "Oscar Wilde", owner_handle: "sample", pages: upTo(6), drawing: false, mine: false, saved: false, ...over });
const LONG = { title: "The Extraordinary and Entirely Truthful Adventures of a Very Long Title Indeed, Volume the Second", author: "Hans Christian Andersen and Rudyard Kipling", owner_handle: "a_twenty_letter_name", pages: upTo(60) };
const REAL = manga(1, { book_id: HAPPY, edition_id: EDITION, title: "The Happy Prince and Other Tales" });
const GUEST = { user: null, signup: "open", google: true, making: "open", can_make: false, free: null, can_delete: false };
const MAKER = { ...GUEST, can_make: true, user: { id: "u1", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner", default_visibility: "public", welcomed: true, handle_can_change_on: null } };
const CORS = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WEBKIT = argv[argv.indexOf("--browser") + 1] === "webkit";
if (WEBKIT && !process.env.PLAYWRIGHT_BROWSERS_PATH) {
  console.log("feed-check: WebKit needs PLAYWRIGHT_BROWSERS_PATH set to the folder that holds its download (README.md).");
  process.exit(1);
}
const browser = WEBKIT ? await createRequire(import.meta.url)("playwright-core").webkit.launch({ headless: true }) : await launchChrome();
const writes = [];
/** Open pages are few: each case closes its own. `server` is read at every request, so a case can change it. */
async function open(size, server, { path = "/feed", theme = "light", reduced = false, me = GUEST } = {}) {
  const phone = size[0] <= 820;
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: phone, isMobile: phone, colorScheme: theme, reducedMotion: reduced ? "reduce" : "no-preference" });
  const page = await ctx.newPage();
  const asked = [];
  const errors = [];
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text().slice(0, 200)));
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (server.saving && req.method() === "POST" && /^\/books\/[^/]+\/save$/.test(new URL(req.url()).pathname)) return server.saving(route, new URL(req.url()).pathname.split("/")[2], req.postDataJSON().saved);
    if (server.reporting && req.method() === "POST" && /^\/books\/[^/]+\/report$/.test(new URL(req.url()).pathname)) return server.reporting(route, new URL(req.url()).pathname.split("/")[2], req.postDataJSON());
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method())) {
      writes.push(`${req.method()} ${new URL(req.url()).pathname}`);
      return route.abort();
    }
    if (!req.url().startsWith(API)) {
      if (server.slow?.test(req.url())) await sleep(2500);
      return route.continue().catch(() => {});
    }
    const url = new URL(req.url());
    asked.push(url.pathname + url.search);
    const say = (json, status = 200) => route.fulfill({ status, json, headers: CORS }).catch(() => {});
    if (url.pathname === "/auth/google/start" && !server.google) return route.abort("aborted"); // the page stays
    if (url.pathname === "/auth/me") {
      await sleep(server.meDelay ?? 0);
      return say(server.me ?? me);
    }
    if (url.pathname === "/auth/google/start" && server.google) {
      const to = await server.google(url.searchParams.get("next"));
      if (to === null) return route.fulfill({ contentType: "text/html", body: "<title>Google</title>" });
      // Playwright's WebKit refuses a redirect that is played: there a page that goes on by itself stands in for it
      if (WEBKIT) return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(WEB + to)})</script>` });
      return route.fulfill({ status: 302, headers: { location: WEB + to } });
    }
    if (url.pathname === "/feed") {
      await sleep(server.feedDelay ?? 0);
      if (server.hold) await server.hold;
      if (server.fail) return say({ detail: "broken" }, server.fail === true ? 500 : server.fail);
      const { items, per = 8 } = server;
      const start = url.searchParams.get("start");
      const from = url.searchParams.has("cursor") ? Number(url.searchParams.get("cursor")) : Math.max(0, items.findIndex((i) => i?.book_id === start));
      const some = items.slice(from, from + per).filter(Boolean);
      return say({ items: some, next_cursor: from + per < items.length ? String(from + per) : null, has_newer: from > 0 && !url.searchParams.has("cursor") });
    }
    const m = /^\/editions\/([^/]+)\/pages\/(\d+)$/.exec(url.pathname);
    if (m && (m[1].startsWith("e") || server.items.some((i) => i?.edition_id === m[1]))) {
      await sleep(server.pageDelay ?? 0);
      if (server.gone?.has(m[1])) return say({ detail: "Edition not found" }, 404);
      if (server.lost?.has(`${m[1]}:${m[2]}`)) return say({ detail: "broken" }, 500);
      return say({ ...ART[(Number(m[2]) - 1) % ART.length], page_number: Number(m[2]) });
    }
    return route.continue();
  });
  await hasSeenIntro(page);
  await page.addInitScript((t) => {
    localStorage.setItem("ps-theme", t);
    window.__shift = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__shift.push({ value: e.value, hadRecentInput: e.hadRecentInput, at: Math.round(e.startTime), what: e.sources.map((s) => s.node?.className ?? s.node?.nodeName).join(" ") }))).observe({ type: "layout-shift", buffered: true });
  }, theme);
  await page.goto(WEB + path);
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" }); // the development server's own button lies on the tab Feed of a phone
  return { page, ctx, asked, errors, end: async (tag) => (check(errors.length === 0, `${tag}: no errors on the page${errors.length ? ` (${errors[0]})` : ""}`), ctx.close()) };
}

// ---------------------------------------------------------------------------- reading the screen
/** What is on the screen: the slot, whether it stands exactly in its place, the page, and which slots hold a drawing. */
const look = (page) =>
  page.evaluate(() => {
    const list = document.querySelector("main [data-slot]")?.parentElement;
    if (!list) return null;
    const box = list.getBoundingClientRect();
    const slots = [...list.querySelectorAll("[data-slot]")];
    const top = slots.map((s) => ({ s, off: s.getBoundingClientRect().top - box.top })).sort((a, b) => Math.abs(a.off) - Math.abs(b.off))[0];
    const drawn = (el) => !!el.shadowRoot?.querySelector("svg");
    const card = top.s.firstElementChild;
    return {
      slot: Number(top.s.dataset.slot),
      off: Math.abs(top.off),
      live: !!card && !card.inert,
      title: card?.querySelector("h1")?.textContent ?? null,
      page: /Page \d+ of \d+/.exec(card?.querySelector("[data-focus][aria-label]")?.getAttribute("aria-label") ?? "")?.[0] ?? null,
      art: !!card && [...card.querySelectorAll("[data-focus] *")].some(drawn),
      held: slots.filter((s) => [...s.querySelectorAll("*")].some(drawn)).length,
      slots: slots.length,
      scroll: list.scrollTop,
    };
  });
const until = async (page, test, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const now = await look(page).catch(() => null);
    if (now && test(now)) return now;
    if (Date.now() > end) return now ?? {};
    await sleep(40);
  }
};
const settled = (page, slot) => until(page, (s) => s.slot === slot && s.off < 1 && s.live);
const drawn = (page, slot = 0) => until(page, (s) => s.slot === slot && s.off < 1 && s.live && s.art);
/** "" when the manga that belongs in this slot is there: exactly in its place, the only one that can be used, with its own name, and in the address. */
async function stands(page, slot, of = "b") {
  await settled(page, slot);
  await sleep(450); // the address follows after a rest of 300 ms
  const now = await look(page);
  const live = await page.evaluate(() => [...document.querySelectorAll("main [data-slot] > :not([inert])")].map((e) => Number(e.parentElement.dataset.slot)));
  const at = new URLSearchParams(new URL(page.url()).search).get("book");
  const book = `${of}${String(slot).padStart(3, "0")}`;
  const bad = [now.slot !== slot && `slot ${now.slot} is on the screen`, now.off >= 1 && `${now.off} px off`, live.join() !== String(slot) && `the card that can be used is ${live.join() || "none"}`, now.title !== `Manga number ${slot}` && `it is called ${now.title}`, at !== book && `the address says ${at}`];
  return bad.filter(Boolean).join(", ");
}
const button = (page, name) => page.locator(`main [data-slot] > :not([inert]) button, main header button, main [class*="switcherBox"] button`).and(page.getByRole("button", { name, exact: true })).locator("visible=true").first();
const place = (page) => page.evaluate(() => location.pathname + location.search);
const shifts = (page) => page.evaluate(() => window.__shift.filter((s) => !s.hadRecentInput));
const pagesAsked = (asked) => asked.filter((a) => a.startsWith("/editions/"));

/** The controls of the screen (the feed's own, not the rail's): inside the box, 44 px, clear of each other and of the tab bar; and the page. */
const fits = (page) =>
  page.evaluate(() => {
    const main = document.querySelector("main");
    const box = main.getBoundingClientRect();
    const bar = [...document.querySelectorAll("nav")].map((n) => n.getBoundingClientRect()).find((r) => r.height && r.width >= innerWidth - 1);
    const floor = Math.min(box.bottom, innerHeight, bar ? bar.top : Infinity);
    const shown = [...main.querySelectorAll("a[href],button,[tabindex='0']")].filter((e) => !e.closest("[inert]") && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
    const name = (e) => (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 30);
    const rects = shown.map((e) => ({ e, name: name(e), r: e.getBoundingClientRect() }));
    const bad = [];
    for (const { name, r } of rects) {
      if (Math.min(r.width, r.height) < 43.5) bad.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > floor + 0.5) bad.push(`${name} is not inside the box`);
    }
    rects.forEach((a, i) =>
      rects.slice(i + 1).forEach((b) => {
        if (a.e.contains(b.e) || b.e.contains(a.e)) return;
        if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) bad.push(`${a.name} lies over ${b.name}`);
      }),
    );
    // text too: nothing is cut off at the bottom or beside the box
    for (const e of main.querySelectorAll("h1,p,b,kbd,span")) {
      if (e.closest("[inert],[aria-hidden=true],.sr-only") || !e.getClientRects().length || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = e.getBoundingClientRect();
      if (r.width && (r.right > box.right + 0.5 || r.bottom > floor + 0.5 || r.top < box.top - 0.5)) bad.push(`the text "${e.textContent.trim().slice(0, 30)}" is cut off`);
    }
    const sheet = main.querySelector("[data-slot] > :not([inert]) [data-focus][role=group]")?.getBoundingClientRect();
    return { bad, count: rects.length, names: rects.map((r) => r.name), sheet: sheet ? { x: sheet.x, y: sheet.y, w: sheet.width, h: sheet.height } : null };
  });
async function checkFit(page, tag, size, { sheet = false } = {}) {
  const f = await fits(page);
  check(f.count > 0 && f.bad.length === 0, `${tag}: ${f.count} controls, each inside the box, at least 44 px and clear of the others${f.bad.length ? ` (${f.bad.join("; ")})` : ""}`);
  if (sheet) {
    const s = f.sheet ?? { w: 0, h: 1 };
    check(Math.abs(s.w / s.h - 2 / 3) < 0.005 && s.w >= 200 && (size[0] <= 820 || s.w <= 507.5), `${tag}: the page is 2:3, ${Math.round(s.w)}x${Math.round(s.h)}`);
  }
  return f;
}

// ---------------------------------------------------------------------------- a finger
async function finger(page, from, to, { steps = 20, ms = 16, hold = 0 } = {}) {
  const cdp = await page.context().newCDPSession(page);
  const at = (k) => [{ x: from[0] + ((to[0] - from[0]) * k) / steps, y: from[1] + ((to[1] - from[1]) * k) / steps }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
  for (let k = 1; k <= steps; k++) {
    await sleep(ms);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(k) });
  }
  await sleep(hold);
  const during = hold ? await look(page) : null; // a look takes time, and a finger that stands still before it leaves has no speed any more
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  return during;
}

/** A swipe at an exact speed, by Chrome's own finger: `dy` px, up when it is below 0. 3000 px a second is a hard flick of a person. */
async function swipe(page, dy, speed) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.synthesizeScrollGesture", { x: 190, y: dy < 0 ? 640 : 120, yDistance: dy, speed, preventFling: false, gestureSourceType: "touch" });
  await cdp.detach();
}

// ---------------------------------------------------------------------------- the cases
const fifty = upTo(50).map((i) => manga(i - 1, { pages: upTo(1 + (i % 6)) }));
const onlyAt = argv.indexOf("--only");
const only = onlyAt >= 0 ? (argv[onlyAt + 1] ?? "").split(",") : null;
async function part(name, run) {
  if (only && !only.includes(name)) return;
  if (WEBKIT && !["sizes", "low", "turn", "long", "states", "place", "reach", "motion", "save", "menu"].includes(name)) return;
  const from = Date.now();
  await run().catch((e) => check(false, `${name}: the case broke off: ${String(e).split("\n")[0]}`));
  console.log(`     (${name}: ${Math.round((Date.now() - from) / 1000)} s)`);
}

await part("sizes", async () => {
  for (const size of SIZES) {
    const sz = size.join("x");
    const items = [manga(0, { title: "Four Tales", author: "Hans Christian Andersen", pages: upTo(18) }), manga(1, LONG), manga(2)];
    for (const theme of ["light", "dark"]) {
      const tag = `${sz} ${theme}`;
      const server = { items, pageDelay: 0 };
      const s = await open(size, server, { theme, path: "/feed?book=b000&page=3" });
      await drawn(s.page);
      await checkFit(s.page, `${tag}, a card`, size, { sheet: true });
      checkAll(await lookChecks(s.page, `${tag}, a card`));
      await s.page.screenshot({ path: `${OUT}card-${sz}-${theme}.png` });
      await s.page.keyboard.press("ArrowDown");
      await drawn(s.page, 1);
      await sleep(350);
      await checkFit(s.page, `${tag}, the longest names`, size, { sheet: true });
      await s.page.screenshot({ path: `${OUT}long-${sz}-${theme}.png` });
      await s.page.keyboard.press("ArrowDown");
      await settled(s.page, 2);
      await s.page.keyboard.press("ArrowDown");
      const end = await settled(s.page, 3);
      await sleep(500);
      check(end.title === "You’re caught up.", `${tag}: after the last manga comes the end`);
      await checkFit(s.page, `${tag}, the end`, size);
      checkAll(await lookChecks(s.page, `${tag}, the end`));
      await s.page.screenshot({ path: `${OUT}end-${sz}-${theme}.png` });
      await s.end(tag);
    }
    // the loading view, then the card in its place
    let go;
    const server = { items, hold: new Promise((r) => (go = r)) };
    const s = await open(size, server);
    const block = () => s.page.evaluate(() => {
      const sheet = [...document.querySelectorAll('main [class*="sheet"]')].find((e) => e.getClientRects().length && !e.closest("[inert]"));
      const r = sheet?.getBoundingClientRect();
      return r && { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    await s.page.locator("main[aria-busy=true] [data-slot]").waitFor();
    await sleep(300);
    const before = await block();
    await s.page.screenshot({ path: `${OUT}loading-${sz}.png` });
    go();
    server.hold = null;
    await drawn(s.page);
    const after = await block();
    check(before && after && ["x", "y", "w", "h"].every((k) => Math.abs(before[k] - after[k]) < 0.6), `${sz}: the page takes the very place of its loading view (${JSON.stringify(before)} and ${JSON.stringify(after)})`);
    await s.end(`${sz}, loading`);
    // the sentences
    for (const [name, server, words] of [
      ["empty", { items: [] }, "No manga here yet."],
      ["failed", { items: [], fail: true }, "The feed could not be loaded."],
      ["gone", { items, gone: new Set(["e000"]) }, "This manga is not here any more."],
    ]) {
      const s = await open(size, server);
      const now = await until(s.page, (x) => x.title === words);
      check(now.title === words, `${sz}, ${name}: it says "${words}"`);
      await checkFit(s.page, `${sz}, ${name}`, size);
      await s.page.screenshot({ path: `${OUT}${name}-${sz}.png` });
      await s.end(`${sz}, ${name}`);
    }
  }
});

await part("low", async () => {
  // a phone that was turned, small ones, and a laptop at 200 percent: the end scrolls inside its slot, and nothing of it is out of reach
  for (const size of [[667, 375], [844, 390], [683, 325], [360, 640]]) {
    const sz = size.join("x");
    const s = await open(size, { items: [manga(0, { pages: upTo(18) })] }, { me: MAKER, path: "/feed?book=b000&page=3" });
    const { page } = s;
    await drawn(page);
    const sheet = await page.evaluate(() => [...document.querySelectorAll('main [data-slot="0"] [class*="sheet"]')].map((e) => e.getBoundingClientRect()).find((r) => r.width).toJSON());
    const least = size[0] < 560 ? 200 : 85;
    check(sheet.width >= least, `low, ${sz}: the page is no stamp (${Math.round(sheet.width)} x ${Math.round(sheet.height)}, at least ${least} wide)`);
    await page.screenshot({ path: `${OUT}low-${sz}.png` });
    await page.keyboard.press("ArrowDown");
    await settled(page, 1);
    await sleep(400); // the slide
    const out = await page.evaluate(() => {
      const box = document.querySelector("[data-fill]:not([inert])") ?? document.querySelector('main [data-slot="1"] > *');
      const room = box.getBoundingClientRect();
      const bad = [];
      for (const e of box.querySelectorAll("h1, a, button")) {
        if (!e.getClientRects().length) continue;
        box.scrollTop = 0;
        const r = e.getBoundingClientRect();
        box.scrollTop = r.top - room.top;
        const now = e.getBoundingClientRect();
        if (now.top < room.top - 1 || now.bottom > room.bottom + 1) bad.push(e.textContent.trim());
      }
      box.scrollTop = 0;
      return bad;
    });
    check(!out.length, `low, ${sz}: all of the end can be reached (${out.join(", ") || "nothing is cut"})`);
    if (!WEBKIT && size[1] < 380) {
      // a mouse: a notch of the wheel scrolls the end to its last button first, and at its top the next one goes back to the manga
      const end = () => page.evaluate(() => document.querySelector("[data-fill]:not([inert])")?.scrollTop ?? null);
      await page.mouse.move(size[0] / 2, size[1] / 2);
      await page.mouse.wheel(0, 100);
      await sleep(500);
      const down = [await end(), (await look(page)).slot];
      await page.mouse.wheel(0, -100);
      await sleep(500);
      const up = [await end(), (await look(page)).slot];
      await page.mouse.wheel(0, -100);
      const back = await settled(page, 0);
      check(down[0] > 0 && down[1] === 1 && up[0] === 0 && up[1] === 1 && back.slot === 0, `low, ${sz}: the wheel scrolls the end first, then the list (${down[0]} px down, ${up[0]} px back, slot ${back.slot})`);
    }
    await s.end(`low, ${sz}`);
  }
  // Read, Save and the menu of a turned phone: nothing scrolls there, so what is cut off can't be pressed
  for (const size of [[667, 375], [844, 390], [852, 393], [896, 414], [915, 412], [932, 430]]) {
    const sz = size.join("x");
    const s = await open(size, { items: [manga(0, { saved: true }), manga(1, LONG), manga(2, { mine: true })] }, { me: MAKER });
    for (const [i, what] of ["a card", "the longest names", "one's own manga"].entries()) {
      if (i) await s.page.keyboard.press("ArrowDown");
      await drawn(s.page, i);
      await sleep(350);
      const { names } = await checkFit(s.page, `low, ${sz}, ${what}`, size);
      const missing = [/^Read from page/, ...(i === 2 ? [/^Book page$/] : [/^Save/, /^More about this manga$/])].filter((name) => !names.some((n) => name.test(n)));
      check(!missing.length, `low, ${sz}, ${what}: Read and the buttons beside it are there (${missing.join(", ") || "all"})`);
    }
    await s.page.screenshot({ path: `${OUT}low-buttons-${sz}.png` });
    await s.end(`low, ${sz}, the buttons`);
  }
});

await part("light", async () => {
  for (const [how, size] of [["by finger", PHONE], ["by key", DESKTOP]]) {
    const tag = `fifty manga ${how}`;
    // the second answer also holds two books of the first one
    const list = [...fifty.slice(0, 8), fifty[2], fifty[7], ...fifty.slice(8)];
    const s = await open(size, { items: list });
    await drawn(s.page);
    await sleep(800);
    const first = [...s.asked];
    check(first.filter((a) => a.startsWith("/feed")).length === 1 && pagesAsked(first).length <= 2, `${tag}: opening asks for one feed answer and ${pagesAsked(first).length} pages`);
    check(first.every((a) => /^\/(auth\/me|feed|editions\/[^/]+\/pages\/\d+)(\?|$)/.test(a)), `${tag}: and for nothing else (${first.filter((a) => !/^\/(auth\/me|feed|editions)/.test(a)).join(", ") || "nothing"})`);
    let most = 0;
    let early = 0;
    let wrong = 0;
    const titles = [];
    for (let i = 0; i < 50; i++) {
      const now = await drawn(s.page, i);
      titles.push(now.title);
      most = Math.max(most, now.held);
      if (now.slot !== i || now.off >= 1) wrong++;
      if (wrong) break; // each further step would only wait for nothing
      const furthest = Math.max(...pagesAsked(s.asked).map((a) => Number(/e(\d+)/.exec(a.split("/")[2])[1])));
      if (furthest > i + 1) early++;
      if (how === "by finger") await finger(s.page, [190, 620], [190, 120]); // more than half a card, so it does not hang on how fast this machine moves the finger
      else await s.page.keyboard.press("ArrowDown");
    }
    const end = await settled(s.page, 50);
    check(wrong === 0, `${tag}: every step is one manga, and each ends exactly in its place (${wrong} did not)`);
    check(end.title === "You’re caught up." && end.slots === 51, `${tag}: then the end (${end.title})`);
    check(titles.join() === fifty.map((i) => i.title).join(), `${tag}: each manga once, in order, also those an answer repeats`);
    check(Math.max(most, end.held) <= 3, `${tag}: at most three slots hold a drawing (${Math.max(most, end.held)})`);
    check(early === 0, `${tag}: no page is asked for before its card is the next one (${early})`);
    check(new Set(pagesAsked(s.asked)).size === pagesAsked(s.asked).length && pagesAsked(s.asked).length === 50, `${tag}: ${pagesAsked(s.asked).length} pages asked for, none twice`);
    check(s.asked.filter((a) => a.startsWith("/feed")).length === Math.ceil(list.length / 8), `${tag}: ${s.asked.filter((a) => a.startsWith("/feed")).length} feed answers`);
    const read = await s.page.evaluate(() => [...document.querySelectorAll('main [role="img"]')].map((e) => e.getAttribute("aria-label")));
    check(read.join() === [47, 48, 49].map((i) => `Manga number ${i}, page 1`).join(), `${tag}: the end shows the last three of this visit (${read.join("; ")})`);
    await s.end(tag);
  }
});

await part("hand", async () => {
  {
    const s = await open(PHONE, { items: fifty.slice(0, 6).map((i) => ({ ...i, pages: upTo(6) })) });
    const { page } = s;
    await drawn(page);
    let during = await finger(page, [300, 300], [120, 306], { hold: 60 });
    let now = await until(page, (x) => x.page === "Page 2 of 6");
    check(now.page === "Page 2 of 6" && now.slot === 0 && during.scroll === 0 && now.scroll === 0, `hand: a drag to the left turns to the next page and the list stays (${now.page}, list at ${during.scroll} and ${now.scroll})`);
    await sleep(300);
    await finger(page, [300, 300], [230, 300]);
    await sleep(400);
    now = await look(page);
    const rest = await page.evaluate(() => getComputedStyle(document.querySelector("main [data-slot] > :not([inert]) [data-focus] > *")).transform);
    check(now.page === "Page 2 of 6" && rest === "none", `hand: a short drag comes back to the same page (${now.page}, ${rest})`);
    // sideways first, then far down: the list stays; up first, then sideways: the page stays
    const cdp = await page.context().newCDPSession(page);
    const stroke = async (points) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: points[0][0], y: points[0][1] }] });
      await page.evaluate(() => {
        const box = document.querySelector("main [data-slot]").parentElement;
        window.most = 0;
        box.onscroll = () => (window.most = Math.max(window.most, box.scrollTop));
      });
      // in small steps, like a finger: over steps of 100 px and more Chrome guesses the way ahead, too far, and the list is past a card at the lift
      for (let k = 1; k < points.length; k++) {
        for (const part of [0.25, 0.5, 0.75, 1]) {
          const [x, y] = [0, 1].map((n) => points[k - 1][n] + (points[k][n] - points[k - 1][n]) * part);
          await sleep(14);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
        }
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(100);
      return page.evaluate(() => window.most);
    };
    const most = await stroke([[320, 500], [290, 500], [250, 498], [200, 480], [150, 400], [130, 320], [120, 250]]);
    now = await until(page, (x) => x.page === "Page 3 of 6");
    check(now.page === "Page 3 of 6" && now.slot === 0 && most === 0, `hand: a drag that begins sideways never moves the list, however it goes on (${now.page}, list at most at ${most})`);
    await stroke([[300, 640], [300, 600], [296, 540], [240, 430], [160, 300], [90, 160]]);
    now = await settled(page, 1);
    check(now.slot === 1, `hand: a swipe that begins upwards goes to the next manga, however it goes on (slot ${now.slot})`);
    await finger(page, [190, 140], [194, 640]);
    now = await settled(page, 0);
    check(now.slot === 0 && now.page === "Page 3 of 6", `hand: a swipe down goes back, and the page is where it was left (${now.page})`);
    await finger(page, [120, 300], [320, 300]);
    now = await until(page, (x) => x.page === "Page 2 of 6");
    check(now.page === "Page 2 of 6", `hand: a drag to the right turns back (${now.page})`);
    await finger(page, [190, 640], [190, 420], { hold: 150 });
    now = await settled(page, 0);
    check(now.slot === 0 && now.off < 1, `hand: a finger that goes a third of the card and stops there leaves it where it was (slot ${now.slot}, ${now.off} px off)`);
    await s.end("hand");
  }
  {
    // On a page of its own: right after a finger from Input.dispatchTouchEvent Chrome loses this swipe, on a page without any script too.
    // Each of these from the card where the one before ended.
    const s = await open(PHONE, { items: fifty.slice(0, 6) });
    const { page } = s;
    await drawn(page);
    await sleep(500);
    for (const [what, dy, speed, slot] of [
      ["a slow drag over half the card goes on", -470, 500, 1],
      ["a hard flick is one manga", -470, 3000, 2],
      ["and one more", -470, 3000, 3],
      ["and back", 470, 3000, 2],
      ["a quick swipe is one too", -400, 1200, 3],
    ]) {
      await swipe(page, dy, speed);
      const bad = await stands(page, slot);
      check(!bad, `hand: ${what} (${Math.abs(dy)} px at ${speed} px/s; ${bad || `slot ${slot}`})`);
    }
    await s.end("hand, the speeds");
  }
  {
    const s = await open(DESKTOP, { items: fifty.slice(0, 6).map((i) => ({ ...i, pages: upTo(6) })) });
    const { page } = s;
    await drawn(page);
    for (const [where, x, y] of [["the page", 620, 400], ["the two buttons", 938, 485], ["the words", 1150, 300]]) {
      const from = (await look(page)).slot;
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 120);
      const now = await settled(page, from + 1);
      await sleep(300);
      check((await look(page)).slot === from + 1, `hand: one notch of the wheel over ${where} is one manga (slot ${from} to ${now.slot})`);
    }
    await page.mouse.move(700, 400);
    await page.mouse.down();
    await page.mouse.move(600, 404, { steps: 4 });
    await page.mouse.move(480, 404, { steps: 4 });
    await page.mouse.up();
    const now = await until(page, (x) => x.page === "Page 2 of 6");
    check(now.page === "Page 2 of 6", `hand: the page can be dragged with a mouse too (${now.page})`);
    await s.end("hand, desktop");
  }
});

await part("turn", async () => {
  const six = (n) => fifty.slice(0, n).map((i) => ({ ...i, pages: upTo(6) }));
  const goTo = async (page, slot) => {
    await drawn(page);
    for (let i = 0; i < slot; i++) await page.keyboard.press("ArrowDown").then(() => sleep(40));
    return stands(page, slot);
  };
  for (const [what, of, slot, sizes] of [
    ["the phone is turned and turned back", 10, 7, [[844, 390], [390, 844]]],
    ["the same on the last manga but one", 10, 8, [[844, 390], [390, 844]]],
    ["the same on the last manga", 10, 9, [[844, 390], [390, 844]]],
    ["the window gets lower and higher", 10, 5, [[390, 640], [390, 844], [390, 700]]],
    ["the same far down the list", 50, 40, [[390, 760], [390, 844], [390, 700]]],
  ]) {
    const s = await open(PHONE, { items: six(of), per: 50 });
    const bad = [await goTo(s.page, slot)];
    for (const [width, height] of sizes) {
      await s.page.setViewportSize({ width, height });
      await sleep(500);
      bad.push(await stands(s.page, slot).then((b) => b && `${width}x${height}: ${b}`));
    }
    check(!bad.some(Boolean), `turn: ${what} (manga ${slot} of ${of}; ${bad.filter(Boolean).join("; ") || "it stays"})`);
    await s.end(`turn, ${slot} of ${of}`);
  }
  {
    // the end is the last slot: when the list gets higher again the browser itself takes the place back a little
    const s = await open(PHONE, { items: six(10) });
    await drawn(s.page);
    for (let i = 0; i < 10; i++) await s.page.keyboard.press("ArrowDown").then(() => sleep(40));
    const at = [await settled(s.page, 10)];
    for (const [width, height] of [[844, 390], [390, 844]]) {
      await s.page.setViewportSize({ width, height });
      await sleep(600);
      at.push(await look(s.page));
    }
    check(at.every((x) => x.slot === 10 && x.off < 1), `turn: the phone is turned and turned back at the end (slots ${at.map((x) => `${x.slot}, ${x.off} px off`).join("; ")})`);
    await s.end("turn, the end");
  }
  if (WEBKIT) return; // it takes no finger from a script
  /** The slots are as high as the list, or two cut cards are on the screen. */
  const tall = async (page) => {
    const [slot, list] = await page.evaluate(() => { const e = document.querySelector("main [data-slot]"); return [e, e.parentElement].map((x) => Math.round(x.getBoundingClientRect().height)); });
    return slot !== list && `slots of ${slot} px in a list of ${list} px`;
  };
  {
    // a finger that turned the page lifts from a drawing that is no longer there. From the second page on only the drawing goes, not what holds it
    const s = await open(PHONE, { items: six(10) });
    const { page } = s;
    const bad = [await goTo(page, 6)];
    for (const n of [2, 3]) {
      await finger(page, [300, 300], [120, 300]);
      const turned = await until(page, (x) => x.page === `Page ${n} of 6` && x.art);
      bad.push(turned.page !== `Page ${n} of 6` && `${turned.page} in place of ${n}`);
      await sleep(600);
    }
    for (const [width, height] of [[844, 390], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await sleep(500);
      bad.push(await stands(page, 6), await tall(page));
    }
    await page.keyboard.press("ArrowDown");
    bad.push(await stands(page, 7));
    await page.setViewportSize({ width: 390, height: 640 });
    await sleep(500);
    bad.push(await stands(page, 7), await tall(page));
    check(!bad.some(Boolean), `turn: two pages turned by finger, then the phone turned and turned back, then a key and a lower window (${bad.filter(Boolean).join("; ") || "it stays"})`);
    await s.end("turn, after a finger");
  }
  {
    // a thumb that rests on the tab bar is not on the list
    const s = await open(PHONE, { items: six(10) });
    const { page } = s;
    const bad = [await goTo(page, 6)];
    // the events of the standard, sent by hand: Chrome's protocol lifts all fingers or none
    await page.evaluate(() => {
      const sheet = document.elementFromPoint(190, 300);
      const thumb = new Touch({ identifier: 1, target: document.body, clientX: 30, clientY: 820 });
      const finger = new Touch({ identifier: 2, target: sheet, clientX: 190, clientY: 300 });
      const send = (type, touches) => sheet.dispatchEvent(new TouchEvent(type, { bubbles: true, composed: true, touches, targetTouches: touches.filter((t) => t === finger), changedTouches: [finger] }));
      send("touchstart", [thumb, finger]);
      send("touchend", [thumb]);
    });
    await page.keyboard.press("ArrowDown");
    bad.push(await stands(page, 7));
    await page.setViewportSize({ width: 390, height: 640 });
    await sleep(500);
    bad.push(await stands(page, 7), await tall(page));
    check(!bad.some(Boolean), `turn: the height changes while a thumb rests on the tab bar (${bad.filter(Boolean).join("; ") || "it stays"})`);
    await s.end("turn, a thumb");
  }
  for (const [first, then, low, wait] of [[110, 100, 720, 80], [110, 0, 780, 80], [260, 0, 700, 600], [420, 20, 660, 600]]) {
    const s = await open(PHONE, { items: six(50), per: 50 });
    const { page } = s;
    const before = await goTo(page, 40);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 190, y }] });
    const where = () => page.evaluate(() => { const slot = document.querySelector("main [data-slot]"); return slot.parentElement.scrollTop / slot.getBoundingClientRect().height; });
    await touch("touchStart", 600);
    for (let y = 590; y >= 600 - first; y -= 10) await sleep(16).then(() => touch("touchMove", y));
    const from = await where();
    await page.evaluate((h) => { const main = document.querySelector("main"); main.style.maxHeight = `${h - 40}px`; main.parentElement.style.height = `${h}px`; }, low);
    await sleep(wait);
    const to = await where();
    for (let y = 590 - first; y >= 600 - first - then; y -= 10) await sleep(16).then(() => touch("touchMove", y));
    await touch("touchEnd");
    await sleep(1500);
    const at = (await look(page)).slot;
    const bad = [before, Math.abs(to - from) > 0.02 && `it went from ${from.toFixed(2)} to ${to.toFixed(2)} under the finger`, ![40, 41].includes(at) && `slot ${at} after it`, await stands(page, at)].filter(Boolean).join("; ");
    check(!bad, `turn: the height changes under a finger that went ${first} px and goes ${then} px more after ${wait} ms (from 40, ${bad || `to ${at}`})`);
    await s.end(`turn, under a finger, ${first}`);
  }
});

await part("long", async () => {
  const s = await open(DESKTOP, { items: [manga(0, { pages: upTo(80) }), manga(1), manga(2)] });
  await drawn(s.page);
  for (let n = 2; n <= 72; n++) {
    await s.page.keyboard.press("ArrowRight");
    await until(s.page, (x) => x.page === `Page ${n} of 80` && x.art);
  }
  await s.page.keyboard.press("ArrowDown");
  const next = await drawn(s.page, 1);
  check(next.slot === 1 && next.art, `long: after 72 pages of one manga the next one has its page (${next.art ? "drawn" : "it still loads after 8 s"})`);
  await s.page.keyboard.press("ArrowUp");
  const back = await drawn(s.page, 0);
  check(back.page === "Page 72 of 80" && back.art, `long: and the long one its own (${back.page})`);
  await s.end("long");

  // At the end, the last of the slots: a list that gets higher can no longer be scrolled that far until its slots are higher too. That is no way back.
  for (const [what, size, heights, rest = 600] of [
    ["a window made higher in the very moment of the last key", [1440, 420], [900], 0],
    ["a window pulled higher", [1440, 420], [440, 470, 510, 560, 620, 690, 770, 860, 960]],
    ["a window made low and high again", [1440, 900], [420, 900]],
    ["three quick changes", [1440, 900], [420, 700, 520]],
  ]) {
    const e = await open(size, { items: fifty.slice(0, 5) });
    await drawn(e.page);
    for (let i = 0; i < 5; i++) await sleep(40).then(() => e.page.keyboard.press("ArrowDown"));
    const at = rest ? [await settled(e.page, 5)] : [];
    await sleep(rest);
    for (const height of heights) await e.page.setViewportSize({ width: 1440, height }).then(() => sleep(60));
    await sleep(600);
    at.push(await look(e.page));
    check(at.every((x) => x.slot === 5 && x.off < 1 && x.live), `long: ${what} at the end of the list leaves the end there, and it can be used (${at.map((x) => `slot ${x.slot}, ${Math.round(x.off)} px off${x.live ? "" : ", dead"}`).join("; ")})`);
    await e.end(`long, ${what}`);
  }
});

await part("still", async () => {
  for (const [size, name] of [[PHONE, "phone"], [DESKTOP, "desktop"]]) {
    const server = { items: fifty.slice(0, 12), per: 3, meDelay: 1200, feedDelay: 500, pageDelay: 700 };
    const s = await open(size, server);
    const { page } = s;
    await drawn(page);
    await sleep(1200);
    // faster than the answers, on to the loading view after the last manga that is there; it then becomes a manga under the person's eyes
    server.feedDelay = 2500;
    let waiting = await look(page);
    for (let i = 1; waiting.title !== null && i < 12; i++) {
      await page.keyboard.press("ArrowDown");
      waiting = await settled(page, i);
    }
    const said = await page.locator("main > [role=status]").innerText();
    check(said === "Loading the next manga", `still, ${name}: the wait is announced (${said || "nothing"})`);
    const came = await until(page, (x) => x.title !== null && x.art);
    await sleep(700);
    check(waiting.title === null && came.slot === waiting.slot && came.scroll === waiting.scroll && came.title === `Manga number ${waiting.slot}`, `still, ${name}: the manga that was waited for takes the place of its loading view (slot ${waiting.slot}, then ${came.title})`);
    const all = await shifts(page);
    const sum = all.reduce((n, x) => n + x.value, 0);
    check(sum < 0.001, `still, ${name}: with every answer slow, layout shift ${sum.toFixed(4)}${all.length ? ` (${all.map((x) => `${x.at} ms ${x.value.toFixed(4)} ${x.what}`).join("; ").slice(0, 260)})` : ""}`);
    await s.end(`still, ${name}`);
  }
});

await part("states", async () => {
  {
    const server = { items: fifty.slice(0, 12), gone: new Set(["e001"]), lost: new Set(["e000:2"]) };
    const s = await open(DESKTOP, server);
    const { page } = s;
    await drawn(page);
    await page.keyboard.press("ArrowRight"); // manga 0 has two pages; the second one does not load
    await page.getByText("This page could not be loaded.").waitFor();
    server.lost.clear();
    await button(page, "Try again").click();
    check(await page.evaluate(() => document.activeElement?.matches("[data-focus]")), "states: after Try again the focus is on the page, for the button is gone");
    let now = await until(page, (x) => x.page === "Page 2 of 2" && x.art);
    check(now.art, "states: a page that did not load says so in its place, and Try again draws it");
    await button(page, "Next manga").focus();
    await page.keyboard.press("Enter");
    now = await until(page, (x) => x.slot === 1 && x.live && x.title === "This manga is not here any more.");
    check(now.title === "This manga is not here any more.", `states: a 404 shows the sentence in the place of the card (${now.title})`);
    await sleep(50);
    check(await page.evaluate(() => document.activeElement?.tagName === "H1" && !document.activeElement.closest("[inert]")), "states: the focus goes to the sentence when its button is gone");
    await button(page, "Next manga").click();
    now = await drawn(page, 2);
    check(now.title === "Manga number 2", `states: and Next manga goes on (${now.title})`);
    // the next ones do not load
    server.fail = true;
    for (let i = 3; i <= 8; i++) {
      await page.keyboard.press("ArrowDown");
      await settled(page, i);
    }
    now = await until(page, (x) => x.title === "The next manga could not be loaded.");
    check(now.title === "The next manga could not be loaded." && now.slot === 8, `states: after the last one that is there: "${now.title}"`);
    await page.screenshot({ path: `${OUT}next-failed-1440x900.png` });
    await page.keyboard.press("ArrowUp");
    now = await drawn(page, 7);
    check(now.title === "Manga number 7", "states: the ones that are there stay");
    await page.keyboard.press("ArrowDown");
    await settled(page, 8);
    server.fail = false;
    await button(page, "Try again").click();
    now = await drawn(page, 8);
    check(now.title === "Manga number 8" && now.slot === 8, `states: Try again brings the next one in that very place (${now.title})`);
    await s.end("states");
  }
  {
    // `null` stands for a manga that the answer leaves out: answers with nothing in them
    const holes = (n) => [...fifty.slice(0, 2), ...Array(n * 2).fill(null), ...fifty.slice(2, 4)];
    const few = await open(DESKTOP, { items: holes(3), per: 2 });
    await drawn(few.page);
    let now = await until(few.page, (x) => x.slots === 5);
    check(now.slots === 5, "states: three empty answers are passed over without a word");
    await few.end("states, a few empty answers");
    const s = await open(DESKTOP, { items: holes(6), per: 2 });
    await drawn(s.page);
    await s.page.keyboard.press("ArrowDown");
    await settled(s.page, 1);
    await s.page.keyboard.press("ArrowDown");
    now = await until(s.page, (x) => x.title === "The next manga could not be loaded.");
    check(now.title === "The next manga could not be loaded." && s.asked.filter((a) => a.startsWith("/feed")).length === 6, `states: after five empty answers it stops and says so (${s.asked.filter((a) => a.startsWith("/feed")).length} asked)`);
    await button(s.page, "Try again").click();
    now = await drawn(s.page, 2);
    check(now.title === "Manga number 2", `states: and Try again goes on from there (${now.title})`);
    await s.end("states, empty answers");
  }
  // opened anew from a later card, as the tab Feed and Back do: the list is empty until the answer comes, and what stands there is the first slot
  for (const [what, size, from, inside] of [["card 4 on a phone", PHONE, 4], ["card 4 with the focus in it", DESKTOP, 4, true], ["card 1 on a phone", PHONE, 1]]) {
    const server = { items: fifty.slice(0, 8) };
    const s = await open(size, server);
    const { page } = s;
    const anew = async () => {
      await drawn(page);
      for (let i = 0; i < from; i++) await page.keyboard.press("ArrowDown").then(() => sleep(40));
      await stands(page, from);
      if (inside) await page.locator(`[data-slot="${from}"] a`).first().focus();
      await page.evaluate(() => window.next.router.push("/feed"));
    };
    server.feedDelay = 2500;
    await anew();
    await sleep(1000);
    const waits = await page.evaluate(() => {
      const sheet = document.querySelector('main[aria-busy=true] [data-slot="0"] [class*="sheet"]')?.getBoundingClientRect();
      return sheet ? Math.round(sheet.height) : 0;
    });
    check(waits > 200, `states: opened anew from ${what}, slow answer: the loading view is there (${waits ? `a sheet of ${waits} px` : "nothing is on the screen"})`);
    let now = await drawn(page, 0);
    check(now.slot === 0 && now.live && now.title === "Manga number 0", `states: and then the first manga (${now.title})`);
    Object.assign(server, { feedDelay: 0, fail: 503 });
    await anew();
    now = await until(page, (x) => x.title === "The feed could not be loaded.", 4000);
    check(now?.title === "The feed could not be loaded." && now.live, `states: opened anew from ${what}, answer 503: it says so (${now?.title ?? "nothing is on the screen"})`);
    server.fail = false;
    const pressed = await button(page, "Try again").click({ timeout: 3000 }).then(() => true, () => false);
    now = pressed ? await drawn(page, 0) : null;
    check(now?.title === "Manga number 0" && now.live, `states: and Try again brings the feed (${now?.title ?? "there is no such button"})`);
    await s.end(`states, anew from ${what}`);
  }
  for (const [who, me, ways] of [
    ["a guest while making is open", GUEST, ["Make your own manga"]],
    ["a guest while making is closed", { ...GUEST, making: "owner" }, ["Go to the shelf"]],
    ["the maker", MAKER, ["Make your own manga"]],
  ]) {
    const server = { items: [], fail: true };
    const s = await open(PHONE, server, { me });
    await until(s.page, (x) => x.title === "The feed could not be loaded.");
    server.fail = false;
    await button(s.page, "Try again").click();
    const now = await until(s.page, (x) => x.title === "No manga here yet.");
    const links = (await s.page.locator("main [data-slot] a").allInnerTexts()).map((t) => t.trim());
    check(now.title === "No manga here yet." && links.join() === ways.join(), `states: ${who} on the empty feed: ${links.join(", ")}`);
    await s.end(`states, empty, ${who}`);
  }
});

await part("place", async () => {
  {
    const items = [manga(0), REAL, ...fifty.slice(2, 5)];
    const s = await open(DESKTOP, { items });
    const { page } = s;
    await drawn(page);
    await sleep(500);
    check((await place(page)) === "/feed?book=b000&page=1", `place: the address names the card (${await place(page)})`);
    await page.keyboard.press("ArrowDown");
    await drawn(page, 1);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await until(page, (x) => x.page === "Page 3 of 6");
    await sleep(500);
    check((await place(page)) === `/feed?book=${HAPPY}&page=3`, `place: and follows card and page (${await place(page)})`);
    check((await page.evaluate(() => history.length)) === 2, "place: without a step in the history for each");
    // one more page, and Read at once: Back must know the newest page
    await page.keyboard.press("ArrowRight");
    await page.getByRole("link", { name: "Read from page 4", exact: true }).click();
    await page.waitForURL(/\/read/);
    check((await place(page)) === `/books/${HAPPY}/read?edition=${EDITION}&page=4`, `place: Read opens the reader on this page (${await place(page)})`);
    await page.waitForTimeout(1500);
    await page.goBack();
    await page.waitForURL(/\/feed/);
    let now = await until(page, (x) => x.page === "Page 4 of 6" && x.art);
    check(now.title === REAL.title && now.page === "Page 4 of 6", `place: Back comes to the same card and page (${now.title}, ${now.page})`);
    await sleep(600);
    check((await place(page)) === `/feed?book=${HAPPY}&page=4`, `place: with the same address (${await place(page)})`);
    await button(page, "Next manga").click();
    now = await drawn(page, 1);
    check(now.title === "Manga number 2", `place: and the feed goes on from there (${now.title})`);
    await page.keyboard.press("ArrowUp");
    await drawn(page, 0);
    await button(page, "Previous manga").focus();
    await page.keyboard.press("Enter");
    now = await until(page, (x) => x.title === "Manga number 0" && x.art);
    check(now.title === "Manga number 0" && now.slot === 0, `place: Previous manga on the first card goes to the top of the feed (${now.title})`);
    await sleep(500);
    check((await place(page)) === "/feed?book=b000&page=1", `place: with its address (${await place(page)})`);
    check(await page.evaluate(() => document.activeElement !== document.body), "place: and the focus is not lost");
    check((await button(page, "Previous manga").getAttribute("aria-disabled")) === "true", "place: where Previous manga is off");
    await s.end("place");

    const odd = await open(PHONE, { items }, { path: "/feed?book=nothing&page=99" });
    now = await drawn(odd.page);
    check(now.title === "Manga number 0" && now.page === "Page 1 of 6", `place: a book that is not in the feed opens the top (${now.title}, ${now.page})`);
    await odd.end("place, unknown book");

    // past the last manga the address names that one, so that Back and a new load don't open an older one
    const last = await open(DESKTOP, { items });
    await drawn(last.page);
    for (let i = 0; i < items.length; i++) await last.page.keyboard.press("ArrowDown").then(() => sleep(40));
    await settled(last.page, items.length);
    await sleep(500);
    check((await place(last.page)) === "/feed?book=b004&page=1", `place: at the end the address names the last manga (${await place(last.page)})`);
    await last.end("place, the end");

    // a slow line: the feed must not take a navigation back that is on its way
    const slow = await open(DESKTOP, { items, slow: /\/settings/ }, { me: MAKER });
    await drawn(slow.page);
    await slow.page.keyboard.press("ArrowDown");
    await settled(slow.page, 1);
    await slow.page.getByRole("link", { name: "Settings", exact: true }).first().click();
    await sleep(200);
    await slow.page.keyboard.press("ArrowDown");
    const left = await slow.page.waitForURL(/\/settings/, { timeout: 12000 }).then(() => true, () => false);
    check(left, `place: Settings opens on a slow line, also when the list still moves (${await place(slow.page)})`);
    if (left) {
      await slow.page.goBack();
      await slow.page.waitForURL(/\/feed/);
      now = await drawn(slow.page);
      check(now.title === REAL.title, `place: and Back comes to the card where it was pressed (${now.title})`);
    }
    await slow.end("place, slow line");

    // Back from Google: the browser may bring this page back as it was left (`pageshow`). No page is kept here, so the way there is cut off and the
    // event is sent by hand. The address must follow the list again.
    const away = await open(DESKTOP, { items });
    await drawn(away.page);
    await sleep(500);
    await away.page.getByRole("button", { name: "Sign in", exact: true }).first().click();
    await away.page.locator('[data-account-modal] a[href*="/auth/google/start"]').click();
    await sleep(300);
    await away.page.keyboard.press("Escape");
    await away.page.locator("[data-account-modal]").waitFor({ state: "detached" }); // until then the keys rest
    await away.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await away.page.keyboard.press("ArrowDown");
    const again = await settled(away.page, 1);
    await sleep(600);
    check(again.slot === 1 && (await place(away.page)) === `/feed?book=${HAPPY}&page=1`, `place: back from Google the address follows the list again (slot ${again.slot}, ${await place(away.page)})`);
    await away.end("place, back from Google");
  }
  // the tab Feed on a later card, with an answer that is there before the browser draws again (the list is never seen empty then)
  for (const size of [PHONE, DESKTOP]) {
    const s = await open(size, { items: fifty.slice(0, 8) });
    const { page } = s;
    await drawn(page);
    await page.evaluate(async (feed) => {
      const answer = await (await fetch(feed)).text();
      const real = window.fetch;
      window.fetch = (url, how) => (url === feed ? Promise.resolve(new Response(answer)) : real(url, how));
    }, `${API}/feed`);
    const blank = [];
    for (let n = 1; n <= 5; n++) {
      for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown").then(() => sleep(40));
      await stands(page, 3);
      await page.locator('nav a[href="/feed"]').locator("visible=true").first().click();
      const now = await until(page, (x) => x.slot === 0 && x.off < 1 && x.live && x.art, 2000);
      if (now.title !== "Manga number 0" || !now.art) blank.push(`${n}: slot ${now.slot}, ${now.title ?? "nothing is on the screen"}`);
      await page.evaluate(() => (document.querySelector("main [data-slot]").parentElement.scrollTop = 0));
      await stands(page, 0);
    }
    check(!blank.length, `place, ${size.join("x")}: the tab Feed on a later card leads to the first manga, also when the answer comes at once (${blank.join("; ") || "5 of 5"})`);
    await s.end(`place, the tab Feed, ${size.join("x")}`);
  }
  {
    // the reader takes its time: the button says so, in its place and size
    const s = await open(PHONE, { items: [REAL], slow: /\/read\?/ });
    const { page } = s;
    await drawn(page);
    await sleep(500);
    const read = page.getByRole("link", { name: "Read from page 1", exact: true });
    const icon = () => read.evaluate((e) => ({ svg: e.querySelector("svg").innerHTML, box: JSON.stringify(e.getBoundingClientRect()) }));
    const before = await icon();
    await read.click();
    await sleep(400);
    const during = await icon();
    check((await place(page)).startsWith("/feed") && during.svg !== before.svg && during.box === before.box, `place: Read shows that it is at work while the reader is on its way, and nothing moves (${during.svg === before.svg ? "it looks as before" : "three dots"})`);
    await page.screenshot({ path: `${OUT}read-waits-390x844.png` });
    const there = await page.waitForURL(/\/read/, { timeout: 12000 }).then(() => true, () => false);
    check(there, "place: and then the reader is there");
    await s.end("place, a slow reader");
  }
  {
    // a plain link within the page ("Skip to content") makes a step in the history too: Back must lead back to it from the next page
    const s = await open(DESKTOP, { items: [manga(0), REAL] }, { path: `/feed?book=${HAPPY}&page=2` });
    const { page } = s;
    await drawn(page, 0).catch(() => {});
    await sleep(500);
    const skip = page.getByRole("link", { name: "Skip to content" });
    await skip.focus();
    await page.keyboard.press("Enter");
    await sleep(600);
    check(await page.evaluate(() => document.activeElement?.id === "main"), "place: after Skip to content the focus is in the page");
    await page.getByRole("link", { name: "Read from page 2", exact: true }).click();
    await page.waitForURL(/\/read/);
    await sleep(800);
    await page.goBack();
    const now = await until(page, (x) => x.title === REAL.title && x.art, 5000);
    check(now.title === REAL.title && (await place(page)) === `/feed?book=${HAPPY}&page=2`, `place: and Back from the reader comes to the feed (${now.title ?? "the feed is not there"}, ${await place(page)})`);
    await s.end("place, Skip to content");
  }
});

await part("reach", async () => {
  {
    const s = await open(DESKTOP, { items: fifty.slice(0, 5).map((i) => ({ ...i, pages: upTo(6) })) });
    const { page } = s;
    await drawn(page);
    await page.keyboard.press("ArrowDown");
    await drawn(page, 1);
    const reached = [];
    await page.evaluate(() => document.activeElement?.blur());
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press("Tab");
      reached.push(await page.evaluate(() => {
        const e = document.activeElement;
        return { name: (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 60), slot: e.closest("[data-slot]")?.dataset.slot ?? null, inert: !!e.closest("[inert]") };
      }));
    }
    const inFeed = reached.filter((r) => r.slot !== null);
    check(inFeed.length > 0 && inFeed.every((r) => r.slot === "1" && !r.inert), `reach: Tab goes through the card on the screen only (${[...new Set(inFeed.map((r) => r.name))].join(", ")})`);
    check((await look(page)).slot === 1, "reach: and never moves the list");
    // Tab into a card that is still sliding in: the browser must not scroll the list after it
    let moved = "";
    for (const slot of [2, 1, 2, 1]) {
      await button(page, "Next manga").focus();
      await page.keyboard.press(slot === 2 ? "ArrowDown" : "ArrowUp");
      await page.keyboard.press("Tab");
      await sleep(600);
      const now = await look(page);
      if (now.slot !== slot || now.off >= 1) moved ||= `slot ${now.slot} in place of ${slot}`;
    }
    check(!moved, `reach: Tab into a card that still slides leaves the list where it is (${moved || "4 times"})`);
    // the focus stays on the button between manga; from inside a card it goes to the page of the next card
    await button(page, "Next manga").focus();
    await page.keyboard.press("Enter");
    await drawn(page, 2);
    check((await page.evaluate(() => document.activeElement.getAttribute("aria-label"))) === "Next manga", "reach: Next manga keeps the focus, to be pressed again");
    // once the slide is over: focus() on a card that still slides scrolls the list after it (Tab, the way of a person, ends the slide first)
    await page.waitForFunction(() => !document.querySelector('[data-slot="2"] > *').getAnimations().length);
    await page.locator('[data-slot="2"] a').first().focus();
    await page.keyboard.press("ArrowDown");
    await drawn(page, 3);
    const on = await page.evaluate(() => ({ slot: document.activeElement.closest("[data-slot]")?.dataset.slot, label: document.activeElement.getAttribute("aria-label") }));
    check(on.slot === "3" && /^Page 1 of 6\./.test(on.label ?? ""), `reach: focus inside a card moves on to the page of the next one (${on.label})`);
    check((await page.locator("main > [role=status]").innerText()) === "Manga number 3, made by @sample", "reach: the next manga is announced");
    await page.keyboard.press("ArrowRight");
    await until(page, (x) => x.page === "Page 2 of 6");
    check((await page.locator('[data-slot="3"] [aria-live=polite]').innerText()) === "Page 2 of 6", "reach: and so is the page");
    // a dialog is open: the keys are its own
    await page.getByRole("button", { name: "Sign in", exact: true }).first().click();
    await page.locator("[data-account-modal]").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await sleep(500);
    const now = await look(page);
    check(now.slot === 3 && /Page 2 of 6/.test(now.page), `reach: with the sign-in dialog open the keys do nothing (slot ${now.slot}, ${now.page})`);
    await s.end("reach");
  }
});

/** A server that keeps what is saved, for the one person who can sign in here. `heard`: the saves it was asked for. */
function saving(over = {}) {
  const heard = [];
  const server = {
    items: [manga(0), manga(1, { title: "Four Tales", author: "Hans Christian Andersen", pages: upTo(18) }), manga(2)],
    heard,
    google: (next) => ((server.me = MEMBER), next),
    saving: async (route, book, saved) => {
      heard.push(`${book} ${saved}`);
      await sleep(server.saveDelay ?? 0);
      if (server.refuse) return route.fulfill({ status: server.refuse, json: { detail: "No." }, headers: CORS });
      if (!server.me?.user) return route.fulfill({ status: 401, json: { detail: "Sign in first." }, headers: CORS });
      server.items = server.items.map((i) => (i.book_id === book ? { ...i, saved } : i));
      return route.fulfill({ json: { saved }, headers: CORS });
    },
    ...over,
  };
  return server;
}
const MEMBER = { ...GUEST, can_delete: true, user: { ...MAKER.user, id: "u2", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" } };
const saveButton = (page) => page.locator("main [data-slot] > :not([inert]) button[aria-pressed], section[aria-labelledby=fin-heading] button[aria-pressed]");
const says = (page) => saveButton(page).evaluate((b) => ({ pressed: b.getAttribute("aria-pressed"), text: b.innerText.trim(), told: b.parentElement.parentElement.querySelector("[role=status]").textContent }));
const waits = (page) => page.evaluate(() => sessionStorage.getItem("ps:pending-save"));
const google = (page) => page.locator("[data-account-modal]").getByRole("link", { name: "Continue with Google" });
/** Where Save stands and what opens from it, and whether that lies on the page's drawing or is cut off by the card. */
const opens = (page) =>
  page.evaluate(() => {
    const b = [...document.querySelectorAll("button[aria-pressed]")].find((e) => !e.closest("[inert]") && e.closest("[data-slot],section[aria-labelledby=fin-heading]"));
    const rect = (e) => e && (({ x, y, width, height }) => [x, y, width, height].map((n) => Math.round(n * 10) / 10))(e.getBoundingClientRect());
    const around = b.closest("article,section").getBoundingClientRect();
    const art = b.closest("article")?.querySelector("[data-focus][role=group]").getBoundingClientRect();
    const over = (r, q) => q && Math.min(r.right, q.right) - Math.max(r.left, q.left) > 0.5 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 0.5;
    const open = [b.parentElement.querySelector('[class*="burst"] > *'), b.parentElement.parentElement.querySelector("[role=alert]")].find((e) => e && getComputedStyle(e).visibility === "visible");
    const r = open?.getBoundingClientRect();
    const row = [...b.closest("article,section").querySelectorAll("a,button,h1,p")].filter((e) => e !== open && !e.matches(".sr-only,[role=status]"));
    return {
      button: rect(b),
      icon: rect(b.querySelector("svg")),
      word: rect([...b.querySelectorAll("[class*=words] > *")].find((e) => getComputedStyle(e).visibility === "visible")).slice(0, 2),
      others: JSON.stringify(row.map(rect)),
      what: open?.textContent ?? null,
      cut: !!r && (r.left < around.left || r.right > Math.min(around.right, innerWidth) || r.top < around.top || r.bottom > Math.min(around.bottom, innerHeight)),
      onPage: !!r && over(r, art),
      onControl: r ? [...b.closest("article,section").querySelectorAll("a,button")].filter((e) => e.getClientRects().length && over(r, e.getBoundingClientRect())).map((e) => e.textContent.trim() || e.getAttribute("aria-label")).join(", ") : "",
    };
  });

await part("save", async () => {
  // ---- how it looks, and that nothing moves
  for (const size of SIZES) {
    for (const theme of ["light", "dark"]) {
      const tag = `save, ${size.join("x")} ${theme}`;
      const server = saving({ me: MEMBER });
      const s = await open(size, server, { theme, path: "/feed?book=b001&page=3" });
      const { page } = s;
      await drawn(page);
      await sleep(300);
      const before = await opens(page);
      await saveButton(page).click();
      await page.locator('[class*="burst"] > [aria-hidden]').first().waitFor();
      await sleep(320);
      const now = await opens(page);
      await page.screenshot({ path: `${OUT}saved-${size.join("x")}-${theme}.png` });
      check(now.what === "SAVED!" && !now.cut && !now.onPage, `${tag}: "SAVED!" opens inside the card and not on the page (${now.what}${now.cut ? ", cut off" : ""}${now.onPage ? ", on the page" : ""})`);
      check(["button", "icon", "word"].every((k) => now[k].join() === before[k].join()) && now.others === before.others, `${tag}: Save, Saved: the button, its icon, its word and everything else stay (${before.button} and ${now.button})`);
      check(before.button[3] >= 44 && before.button[2] >= 44, `${tag}: the button is ${before.button[2]}x${before.button[3]}`);
      const said = await says(page);
      check(said.pressed === "true" && said.text === "Saved" && said.told === "Saved to your shelf.", `${tag}: it says ${JSON.stringify(said)}`);
      await sleep(1100);
      check((await opens(page)).what === null, `${tag}: "SAVED!" is gone`);
      await checkFit(page, `${tag}, saved`, size, { sheet: true });
      checkAll(await lookChecks(page, `${tag}, saved`));
      server.refuse = 404;
      await saveButton(page).click();
      await page.locator("main [data-slot] > :not([inert]) [role=alert]").waitFor();
      const no = await opens(page);
      await page.screenshot({ path: `${OUT}save-refused-${size.join("x")}-${theme}.png` });
      check(no.what === "Saving did not work. Try again." && !no.cut && !no.onPage && !no.onControl && no.others === before.others, `${tag}: a refusal says so inside the card, off the page and off every control, and moves nothing (${no.what}${no.cut ? ", cut off" : ""}${no.onPage ? ", on the page" : ""}${no.onControl ? `, on ${no.onControl}` : ""})`);
      check((await says(page)).text === "Saved", `${tag}: and the button is back at Saved`);
      await s.end(tag);
    }
  }
  {
    const server = saving({ me: MEMBER });
    const s = await open(PHONE, server, { reduced: true });
    await drawn(s.page);
    await saveButton(s.page).click();
    await sleep(300);
    check((await opens(s.page)).what === null && (await says(s.page)).text === "Saved", "save: with reduced motion there is no burst, and it says Saved");
    server.saveDelay = 250;
    for (let i = 0; i < 5; i++) await saveButton(s.page).click();
    await sleep(900);
    check((await says(s.page)).text === "Save" && !server.items[0].saved && server.heard.length <= 3, `save: five fast presses end in the last one, here and on the server (${server.heard.join(", ")})`);
    await s.end("save, reduced motion");
  }
  {
    // a phone whose text is set to twice its size: the letters stay in the star, whose box does not grow
    const s = await open(PHONE, saving({ me: MEMBER }));
    await drawn(s.page);
    await s.page.addStyleTag({ content: "html{-webkit-text-size-adjust:200%;text-size-adjust:200%}" });
    await saveButton(s.page).click();
    const star = s.page.locator('[class*="burst"] > [aria-hidden]').first();
    await star.waitFor();
    await sleep(320);
    const [word, box] = await star.evaluate((e) => [e.lastElementChild.offsetWidth, e.offsetWidth]);
    check(word < box * 0.75, `save: with doubled text "SAVED!" stays in its star (${word} of ${box} px)`);
    await s.end("save, doubled text");
  }
  {
    // the session has ended, and the page does not know it yet
    const server = saving({ me: MEMBER });
    const s = await open(DESKTOP, server);
    await drawn(s.page);
    server.me = GUEST;
    await saveButton(s.page).click();
    await google(s.page).waitFor();
    check((await says(s.page)).text === "Save" && (await s.page.locator("main [role=alert]").count()) === 0, `save: after the session has ended the press asks to sign in (${await s.page.locator("[data-account-modal] h2").innerText()})`);
    await s.end("save, the session has ended");
  }

  // ---- through a sign-in
  for (const size of [PHONE, DESKTOP]) {
    const sz = size.join("x");
    const start = async (over) => {
      const server = saving(over);
      const s = await open(size, server);
      await drawn(s.page);
      await s.page.keyboard.press("ArrowDown");
      await drawn(s.page, 1);
      await s.page.keyboard.press("ArrowRight");
      await s.page.keyboard.press("ArrowRight");
      await until(s.page, (x) => x.page === "Page 3 of 18");
      await saveButton(s.page).click();
      await google(s.page).waitFor();
      return { ...s, server };
    };
    const back = async (page, who) => {
      const now = await until(page, (x) => x.title === "Four Tales" && x.page === "Page 3 of 18" && x.art);
      check(now.title === "Four Tales" && now.page === "Page 3 of 18", `save, ${sz}: ${who} is back on the same card and page (${now.title}, ${now.page})`);
    };
    {
      const s = await start();
      const { page, server } = s;
      const title = await page.locator("[data-account-modal] h2").innerText();
      const next = new URL(await google(page).getAttribute("href")).searchParams.get("next");
      check(title === "Sign in to save" && /^\/feed\?book=b001&page=3&back=save[0-9a-z]{8}$/.test(next), `save, ${sz}: a guest is asked to sign in ("${title}"), to come back to ${next}`);
      check((await waits(page)) === null && (await says(page)).text === "Save", `save, ${sz}: nothing is kept yet, and nothing is claimed`);
      await sleep(300);
      await page.screenshot({ path: `${OUT}save-sign-in-${sz}.png` });
      server.meDelay = 400;
      await google(page).click();
      await back(page, "the person");
      await until(page, () => server.heard.length > 0);
      await sleep(400);
      await page.screenshot({ path: `${OUT}save-back-${sz}.png` });
      const said = await says(page);
      check(said.text === "Saved" && said.told === "Saved to your shelf." && server.heard.join() === "b001 true", `save, ${sz}: it is saved, once (${server.heard.join(", ")}; ${JSON.stringify(said)})`);
      check((await waits(page)) === null && (await place(page)) === "/feed?book=b001&page=3", `save, ${sz}: and nothing is kept any more, nor in the address (${await place(page)})`);
      await page.reload();
      await back(page, "after a reload the person");
      await sleep(600);
      check((await says(page)).text === "Saved" && server.heard.length === 1, `save, ${sz}: a reload finds it saved and sends nothing`);
      // off again, then Back over the sign-in and on to the feed: it does not come back by itself
      await saveButton(page).click();
      await until(page, () => server.heard.length === 2);
      await page.goBack();
      await sleep(1200);
      await page.reload();
      await back(page, "after Back the person");
      await sleep(900);
      check((await says(page)).text === "Save" && server.heard.join() === "b001 true,b001 false", `save, ${sz}: taken off, it stays off after Back and a reload (${server.heard.join(", ")})`);
      await s.end(`save, ${sz}, signed in`);
    }
    {
      // loaded again before anybody has said who this is
      const s = await start();
      s.server.meDelay = 1500;
      await google(s.page).click();
      await until(s.page, (x) => x.title === "Four Tales" && x.art);
      const [before, kept, there] = [s.server.heard.length, await waits(s.page), await place(s.page)];
      await s.page.reload();
      await back(s.page, "loaded again in the middle, the person");
      await until(s.page, () => s.server.heard.length > 0, 4000);
      await sleep(500);
      check(before === 0 && there.startsWith("/feed?book=b001&page=3&back=save") && (await place(s.page)) === "/feed?book=b001&page=3" && /^\{"book":"b001","at":\d+,"mark":"back=save[0-9a-z]{8}"\}$/.test(kept ?? "") && s.server.heard.join() === "b001 true" && (await says(s.page)).text === "Saved", `save, ${sz}: a reload in the middle of it: saved, once (${s.server.heard.join(", ")}; it waited as ${kept} at ${there})`);
      await s.end(`save, ${sz}, a reload in the middle`);
    }
    for (const [how, over, words] of [
      ["failed", { google: (next) => `${next}&signin=failed` }, "Sign-in did not work. Try again."],
      ["is closed to them", { google: (next) => `${next}&signin=closed` }, "Sign-in for everyone opens soon."],
      ["was left by Back", { google: () => null }, null],
      ["was left, somebody else signed in in another tab, and the address was typed", { google: () => null }, null],
      ["was left by closing the dialog", {}, null],
    ]) {
      const s = await start(over);
      const { page, server } = s;
      const tag = `save, ${sz}, the sign-in ${how}`;
      if (how.includes("closing")) await page.keyboard.press("Escape");
      else await google(page).click();
      if (how.includes("Back")) {
        await page.waitForURL(/google/);
        await page.goBack();
      }
      if (how.includes("typed")) {
        await page.waitForURL(/google/);
        server.me = MEMBER;
        await page.goto(`${WEB}/feed?book=b001&page=3`);
      }
      if (words) await page.getByText(words).first().waitFor();
      await back(page, "the guest");
      await sleep(500);
      check((await waits(page)) === null && (await says(page)).text === "Save" && server.heard.length === 0, `${tag}: nothing is saved and nothing is kept`);
      // a normal sign-in later, to this very card
      server.google = (next) => ((server.me = MEMBER), next);
      server.me = MEMBER;
      await page.goto(`${WEB}/feed?book=b001&page=3`);
      await back(page, "signed in later, the person");
      await sleep(600);
      check((await says(page)).text === "Save" && server.heard.length === 0, `${tag}: nor after a later sign-in`);
      await s.end(tag);
    }
    {
      // the manga is not there any more when the person is back: another card is on the screen
      const s = await start();
      s.server.google = (next) => ((s.server.me = MEMBER), (s.server.items = [manga(0), manga(2)]), next);
      await google(s.page).click();
      await until(s.page, (x) => x.title === "Manga number 0" && x.art);
      await sleep(600);
      check(s.server.heard.length === 0 && (await waits(s.page)) === null, `save, ${sz}: another manga is on the screen after the sign-in: nothing is saved, nothing waits`);
      await s.end(`save, ${sz}, another manga`);
    }
  }

  // ---- the reader's end, of the fixture's finished book, read by a guest
  for (const [size, theme] of [[PHONE, "light"], [PHONE, "dark"], [DESKTOP, "light"], [DESKTOP, "dark"]]) {
    const tag = `save, FIN, ${size.join("x")} ${theme}`;
    const server = saving({ items: [REAL, manga(1)] });
    const s = await open(size, server, { theme, path: `/books/${HAPPY}/read?edition=${EDITION}&page=8` });
    const { page } = s;
    const fin = page.locator("section[aria-labelledby=fin-heading]");
    const toEnd = async () => {
      const next = page.getByRole("button", { name: /^Next (page|panel)$/ });
      await next.waitFor();
      for (let i = 0; i < 12 && !(await fin.count()); i++) {
        await sleep(250);
        if (await next.isEnabled()) await next.click();
      }
      await sleep(400);
    };
    await toEnd();
    const controls = await fin.locator("a,button").allInnerTexts();
    check(controls.map((t) => t.trim()).slice(0, 2).join() === "Next manga,Save", `${tag}: ${controls.map((t) => t.trim()).join(", ")}`);
    check((await fin.getByRole("link", { name: "Next manga" }).getAttribute("href")) === `/feed?book=${HAPPY}&after=1`, `${tag}: Next manga goes on in the feed after this one`);
    await page.screenshot({ path: `${OUT}fin-${size.join("x")}-${theme}.png` });
    const before = await opens(page);
    await saveButton(page).click();
    await google(page).click();
    await page.waitForURL(/\/read/);
    await page.locator("section[aria-labelledby=fin-heading] [class*=burst] > [aria-hidden]").nth(0).waitFor({ timeout: 15_000 });
    await sleep(350);
    const now = await opens(page);
    await page.screenshot({ path: `${OUT}fin-saved-${size.join("x")}-${theme}.png` });
    check((await says(page)).text === "Saved" && server.heard.join() === `${HAPPY} true`, `${tag}: after the sign-in FIN is there again, with it saved, once (${server.heard.join(", ")})`);
    check(now.what === "SAVED!" && !now.cut && now.button.join() === before.button.join() && now.button[3] >= 44, `${tag}: "SAVED!" is not cut off and the button is where it was (${now.what}, ${before.button} and ${now.button})`);
    server.refuse = 404;
    await saveButton(page).click();
    await fin.locator("[role=alert]").waitFor();
    await page.screenshot({ path: `${OUT}fin-refused-${size.join("x")}-${theme}.png` });
    const no = await opens(page);
    check(no.what && !no.cut && !no.onControl, `${tag}: the words of a refusal are not cut off and cover no control (${no.what}${no.onControl ? `, on ${no.onControl}` : ""})`);
    await fin.getByRole("link", { name: "Next manga" }).click();
    const card = await drawn(page, 1);
    check(card.title === "Manga number 1", `${tag}: Next manga opens the feed on the manga after this one (${card.title})`);
    await sleep(500);
    check((await place(page)) === "/feed?book=b001&page=1", `${tag}: with its address (${await place(page)})`);
    await s.end(tag);
  }
  {
    const s = await open(DESKTOP, saving({ items: [REAL] }), { path: `/feed?book=${HAPPY}&after=1` });
    const now = await until(s.page, (x) => x.title === "You’re caught up.");
    check(now.slot === 1 && now.off < 1, `save: after the last manga comes the end (${now.title})`);
    await s.end("save, after the last");
    const top = await open(DESKTOP, saving(), { path: "/feed?book=nothing&after=1" });
    const first = await drawn(top.page);
    check(first.title === "Manga number 0", `save: after a manga that is not in the feed comes its top (${first.title})`);
    await top.end("save, after an unknown one");
  }
});

/** A server that hears reports. `answer`: a status, or "lost" for an answer that never comes. */
function hearing(over = {}) {
  const heard = [];
  const server = {
    items: [manga(0), manga(1, LONG), manga(2, { owner_handle: "sample_owner", mine: true }), manga(3)],
    heard,
    answer: 200,
    reporting: async (route, book, { reason, note }) => {
      heard.push([book, reason, note].join("|"));
      await sleep(server.reportDelay ?? 0);
      if (server.answer === "lost") return route.abort("failed").catch(() => {}); // the page may have given up
      return route.fulfill({ status: server.answer, json: {}, headers: CORS });
    },
    ...over,
  };
  return server;
}

await part("menu", async () => {
  const dots = (page) => page.locator('main [data-slot] > :not([inert]) button[aria-haspopup="menu"]');
  const menu = (page) => page.getByRole("menu");
  const dialog = (page) => page.getByRole("dialog", { name: "Report this manga" });
  const send = (page) => dialog(page).getByRole("button", { name: "Send report" });
  const focused = (page) => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim().slice(0, 40));
  /** Every control of the card, and where it stands. */
  const card = (page) => page.evaluate(() => JSON.stringify([...document.querySelectorAll("main [data-slot] > :not([inert]) :is(a,button,h1,p)")].filter((e) => !e.closest("[role=menu]") && e.getClientRects().length).map((e) => ["x", "y", "width", "height"].map((k) => Math.round(e.getBoundingClientRect()[k] * 2) / 2))));
  /** Whether the menu can be seen and pressed whole: each corner of its item is its own. */
  const whole = (page) =>
    page.evaluate(() => {
      const item = document.querySelector("[role=menuitem]");
      const r = item.getBoundingClientRect();
      const own = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]].filter(([x, y]) => item.contains(document.elementFromPoint(x, y))).length;
      return { ok: own === 4 && r.height >= 44 && item.scrollWidth <= item.clientWidth, said: `${own} of 4 corners, ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)},${Math.round(r.top)}` };
    });
  /** The dialog lies in the window, or can be scrolled to its end. */
  const boxed = (page) =>
    dialog(page).evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { h: Math.round(r.height), ok: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight + 0.5 && e.scrollWidth <= e.clientWidth + 1 };
    });
  const buttonAt = (page) => send(page).evaluate((e) => Math.round(e.getBoundingClientRect().top));

  for (const size of SIZES) {
    for (const theme of ["light", "dark"]) {
      const tag = `menu, ${size.join("x")} ${theme}`;
      const file = `${size.join("x")}-${theme}`;
      const server = hearing();
      const s = await open(size, server, { theme, path: "/feed?book=b001&page=3" });
      const { page } = s;
      await drawn(page);
      await sleep(300);
      const before = await card(page);
      await dots(page).click();
      await menu(page).waitFor();
      const seen = await whole(page);
      check(seen.ok, `${tag}: the menu is whole (${seen.said})`);
      check((await card(page)) === before, `${tag}: nothing of the card moves`);
      await page.screenshot({ path: `${OUT}menu-${file}.png` });
      await page.getByRole("menuitem", { name: "Report this manga" }).click();
      await dialog(page).waitFor();
      await sleep(400);
      checkAll(await lookChecks(page, `${tag}, behind the dialog`));
      checkAll(await kitLook(page, "[role=dialog]", `${tag}, the dialog`));
      const box = await boxed(page);
      check(box.ok, `${tag}: the dialog lies inside the window (${box.h} px high)`);
      check((await dialog(page).locator("input:checked").count()) === 0, `${tag}: no reason is chosen before the person chooses`);
      await page.screenshot({ path: `${OUT}report-${file}.png` });
      const at = [await buttonAt(page)];
      await send(page).click();
      await dialog(page).getByRole("alert").waitFor();
      check((await dialog(page).getByRole("alert").innerText()) === "First choose what is wrong." && !server.heard.length, `${tag}: nothing is sent while no reason is chosen, and it says so`);
      at.push(await buttonAt(page));
      await page.screenshot({ path: `${OUT}report-choose-${file}.png` });
      await dialog(page).getByText("It copies a book it should not").click();
      await dialog(page).getByRole("textbox").fill("m".repeat(400).replace(/m{7}/g, "words, "));
      check(/^0 letters left$/m.test(await dialog(page).innerText()), `${tag}: the field stops at 300 letters and says that none is left`);
      server.answer = 500;
      await send(page).click();
      await dialog(page).getByRole("alert").waitFor();
      const kept = await dialog(page).getByRole("textbox").inputValue();
      at.push(await buttonAt(page));
      check(kept.length === 300 && (await boxed(page)).ok, `${tag}: a report that did not arrive keeps the words, and says "${await dialog(page).getByRole("alert").innerText()}"`);
      await page.screenshot({ path: `${OUT}report-failed-${file}.png` });
      server.answer = 200;
      server.reportDelay = 700;
      await send(page).dblclick();
      await sleep(250);
      at.push(await dialog(page).getByRole("button", { name: /sending/ }).evaluate((e) => Math.round(e.getBoundingClientRect().top)));
      await page.screenshot({ path: `${OUT}report-sending-${file}.png` });
      const [, high] = [await dialog(page).getByText("Thank you. The site owner will look at it.").waitFor(), await boxed(page)];
      check(new Set(at).size === 1, `${tag}: Send stays where it is through all of it (${at.join(", ")})`);
      check(high.h === box.h, `${tag}: and the dialog as high as it was (${box.h} and ${high.h})`);
      check(server.heard.length === 2 && server.heard[1] === `b001|copyright|${kept.trim()}`, `${tag}: two presses at once are one report`);
      await sleep(400);
      checkAll(await kitLook(page, "[role=dialog]", `${tag}, sent`));
      await page.screenshot({ path: `${OUT}report-sent-${file}.png` });
      await page.keyboard.press("Escape");
      await page.locator("[role=dialog]").waitFor({ state: "detached" });
      check((await focused(page)) === "More about this manga", `${tag}: the focus is back on the button (${await focused(page)})`);
      check((await card(page)) === before, `${tag}: and the card is as it was`);
      await s.end(tag);
    }
  }
  {
    const server = hearing();
    const s = await open(DESKTOP, server);
    const { page } = s;
    await drawn(page);
    const from = await page.evaluate(() => performance.now());
    for (const key of ["Enter", "Space", "ArrowDown"]) {
      await dots(page).focus();
      await page.keyboard.press(key);
      await sleep(150);
      const at = await focused(page);
      for (const k of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "PageDown", "End"]) await page.keyboard.press(k);
      await sleep(500);
      const now = await look(page);
      check(at === "Report this manga" && now.slot === 0 && now.page === "Page 1 of 6" && (await menu(page).count()) === 1, `menu: ${key} opens it with the focus on its item, and the keys of the feed turn nothing (slot ${now.slot}, ${now.page})`);
      await page.keyboard.press("Escape");
      check((await menu(page).count()) === 0 && (await focused(page)) === "More about this manga", `menu: Escape closes it (${key})`);
    }
    await page.keyboard.press("Enter");
    await page.mouse.click(640, 400);
    await sleep(200);
    check((await menu(page).count()) === 0, "menu: a press beside it closes it");
    await dots(page).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await dialog(page).waitFor();
    if (!WEBKIT) checkAll(await focusInChecks(page, "menu, the dialog")); // there Tab leaves out buttons and radios, in every dialog, and goes to the browser itself
    await page.keyboard.press("ArrowDown");
    await sleep(400);
    check((await look(page)).slot === 0, "menu: with the dialog open the arrow keys are the dialog's");
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "detached" });
    await sleep(100);
    check((await settled(page, 0)).live && (await page.evaluate(() => document.documentElement.style.overflow)) === "", "menu: after the dialog the card can be used again");
    check((await focused(page)) === "More about this manga", "menu: and the focus is back on the button");
    const moved = (await shifts(page)).filter((x) => x.at > from);
    check(moved.length === 0, `menu: layout shift 0 (${JSON.stringify(moved[0] ?? null)})`);
    // an answer that is lost, then a manga that is gone
    await dots(page).click();
    await page.getByRole("menuitem").click();
    await dialog(page).getByText("Something else").click();
    await dialog(page).getByRole("textbox").fill("The pages are upside down.");
    server.answer = "lost";
    server.reportDelay = 14_000;
    const sent = Date.now();
    await send(page).click();
    await sleep(300);
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);
    await sleep(400);
    check((await dialog(page).count()) === 1 && (await dialog(page).getByRole("textbox").inputValue()) === "The pages are upside down.", "menu: the dialog does not close while the report is being sent");
    await dialog(page).getByRole("alert").waitFor();
    const waited = Date.now() - sent;
    check(waited > 11_000 && waited < 13_500, `menu: a server that says nothing is given 12 s (${waited} ms)`);
    server.reportDelay = 0;
    await sleep(1500);
    check((await dialog(page).getByRole("alert").innerText()) === "We could not tell if this was sent. Try again." && server.heard.length === 1, `menu: a lost answer is not sent again by itself (${server.heard.length})`);
    server.answer = 404;
    await send(page).click();
    await dialog(page).getByText("This manga is not here any more.").waitFor();
    await page.screenshot({ path: `${OUT}report-gone.png` });
    await page.keyboard.press("Escape");
    const now = await until(page, (x) => x.title === "This manga is not here any more.");
    check(now.title === "This manga is not here any more." && (await button(page, "Next manga").isVisible()), `menu: then its card says so too, with the way on (${now.title})`);
    await s.end("menu, by key");
  }
  {
    // one's own manga has no such button, and the site owner has it on everybody else's
    const s = await open(PHONE, hearing(), { me: MAKER, path: "/feed?book=b002" });
    await drawn(s.page);
    const own = await dots(s.page).count();
    await s.page.keyboard.press("ArrowDown");
    await drawn(s.page, 1);
    check(own === 0 && (await dots(s.page).count()) === 1, "menu: not on one's own manga, and on the next one for the site owner too");
    await s.end("menu, one's own");
  }
  for (const size of [PHONE, [360, 640]]) {
    // a phone whose text is set to twice its size
    const tag = `menu, ${size.join("x")}, doubled text`;
    const s = await open(size, hearing());
    const { page } = s;
    await drawn(page);
    await page.addStyleTag({ content: "html{-webkit-text-size-adjust:200%;text-size-adjust:200%}" });
    await sleep(200);
    await dots(page).click();
    const seen = await whole(page);
    check(seen.ok, `${tag}: the menu is whole (${seen.said})`);
    await page.screenshot({ path: `${OUT}menu-doubled-${size.join("x")}.png` });
    await page.getByRole("menuitem").click();
    await dialog(page).waitFor();
    await sleep(400);
    const reach = await send(page).evaluate((e) => {
      e.scrollIntoView({ block: "nearest" });
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) && r.right <= innerWidth && r.bottom <= innerHeight + 0.5;
    });
    check(reach && (await dialog(page).evaluate((e) => e.scrollWidth <= e.clientWidth + 1)), `${tag}: the dialog scrolls to its button, and not sideways`);
    await page.screenshot({ path: `${OUT}report-doubled-${size.join("x")}.png` });
    await s.end(tag);
  }
});

await part("motion", async () => {
  for (const reduced of [false, true]) {
    const s = await open(DESKTOP, { items: fifty.slice(0, 5).map((i) => ({ ...i, pages: upTo(6) })) }, { reduced });
    const { page } = s;
    await drawn(page);
    const running = () => page.evaluate(() => document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.effect.target.closest("main")).map((a) => ({ ms: a.effect.getTiming().duration, props: Object.keys(a.effect.getKeyframes()[0]).filter((k) => ["transform", "opacity"].includes(k)).join() })));
    await page.keyboard.press("ArrowDown");
    const slide = await running();
    await drawn(page, 1);
    await sleep(400);
    await page.keyboard.press("ArrowRight");
    const turn = await running();
    const said = (list) => [...new Set(list.map((a) => `${a.props} ${a.ms} ms`))].join("; ");
    if (reduced) check(said(slide) === "opacity 120 ms" && said(turn) === "opacity 120 ms", `motion: with reduced motion both are a short fade (${said(slide)}, ${said(turn)})`);
    else {
      check(said(slide) === "transform 280 ms", `motion: the next manga slides in (${said(slide)})`);
      check(said(turn) === "transform,opacity 220 ms" || said(turn) === "opacity,transform 220 ms", `motion: the page turns (${said(turn)})`);
      for (let i = 0; i < 6; i++) await page.keyboard.press(i % 2 ? "ArrowUp" : "ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      const now = await settled(page, 3);
      check(now.slot === 3, `motion: keys pressed fast are all counted (slot ${now.slot})`);
    }
    await s.end(`motion${reduced ? ", reduced" : ""}`);
  }
});

await part("server", async () => {
  {
    const items = (await fetch(`${API}/feed`).then((res) => res.json()).catch(() => null))?.items ?? [];
    const happy = items.find((i) => i.book_id === HAPPY);
    check(!!happy, `server: GET /feed holds the fixture's finished book (${items.length} manga)`);
    const page = await browser.newPage({ viewport: { width: DESKTOP[0], height: DESKTOP[1] } });
    await page.goto(`${WEB}/feed?book=${HAPPY}&page=2`);
    const now = await drawn(page);
    check(now.title === happy?.title && now.page === `Page 2 of ${happy?.pages.length}` && now.art, `server: and the screen shows it (${now.title}, ${now.page})`);
    await page.close();
  }
});

check(writes.length === 0, `no write was attempted (${writes.join(", ") || "none"})`);
await browser.close();
const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${bad.length ? "FAILED" : "PASSED"}: ${results.length - bad.length} ok, ${bad.length} FAIL. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
