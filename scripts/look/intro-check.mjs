// The first-visit film over the feed (frontend/components/intro). The browsers of this check have never been here: it is the one check that does NOT start
// with hasSeenIntro (kit.mjs), but where a case says so. From the repo root:
//   node scripts/look/intro-check.mjs [--browser chrome|webkit] [--only <part>,<part>] [--out <dir>] [--built]
//
// Every answer of the API is made here (with the real page art of backend/samples), so it needs only the web server. One part, `stack`, asks the fixture
// stack itself: started as README.md in this folder says, with MAKING=open, and seeded once with the state `done`. It measures time: run it alone.
// `--built` is for a PRODUCTION build, where the bytes and the policy of the site are the true ones. It leaves `stack` out and has `wire` instead:
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build && npx next start -p 3150
//   node scripts/look/intro-check.mjs --built
// WebKit (the engine of Safari) needs PLAYWRIGHT_BROWSERS_PATH, the folder its download was put in (README.md).
// Env: LOOK_URL (default http://localhost:3100, with --built 3150), LOOK_API (default http://localhost:8000, with --built 8150), LOOK_OUT (the folder that
// holds the default picture folder; --out names the picture folder itself).
//
//   play      by itself, on a desktop and on a phone: the paper, then the five scenes, 3, 4, 6 and 4 s long, 17 to 19 s in all, and the last one stays; the
//             words; something moves in every scene; the note is there with the first scene; Close leads to the feed, which goes on
//   gate      who gets it, and where: every rule of lib/intro.ts and IntroGate.tsx in a browser, also reload, Back, a second tab and a sign-in elsewhere;
//             the marks of other sites on the address; and nobody while making or sign-up is closed
//   press     one press is one scene: a tap in the first 300 ms, ten taps in a second (on the place where a button comes), a held key, a press that began on
//             the paper; Skip, Escape and the wheel; the two ways on, with no feed in between; two quick taps on Skip
//   clock     a tab in the background for a minute in scene 3: nothing goes on, and the rest of the scene comes afterwards; a tab that opens in the background
//   late      files and answers that come late or not at all: the feed after 4 s, no half film, no note, and the next visit tries again
//   keys      with the keyboard alone: focus goes in, stays in, can be seen, and is not lost afterwards
//   still     reduced motion: nothing moves and nothing goes on by itself; "Next" by keys and by touch, and what a screen reader hears of it
//   fit       six windows, light and dark, all scenes: no text cut, covered or over another one, contrast, targets, sizes; doubled text; and a very low window
//   settings  "Watch the intro": again and again, for whoever can make a manga or could after signing in; a film that does not come, and the next try
//   stack     over the feed of the real server
//   wire      (--built) what a first visitor loads for it: at most 170 kB, and nothing of it for anybody else
//   strip     (only when it is asked for: no check) pictures of the film while it moves
//
// In every part: no request leaves for another host, none carries the note, nothing is written, no error on the page, no violation of the policy.
// Pictures: scene-<n>-<size>-<browser>.png, for all six windows. Last line: PASSED|FAILED: N ok, M failed.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { HAPPY, INTRO_NOTE, focusInChecks, hasSeenIntro, launchChrome } from "./kit.mjs";
import { signInAs } from "./session.mjs";

const stop = (line) => {
  console.error(line);
  console.log(`FAILED: 0 ok, 1 failed. ${line}`);
  process.exit(2);
};
const argv = process.argv.slice(2);
const said = { "--browser": "chrome", "--only": null, "--out": null, "--built": false };
for (let i = 0; i < argv.length; i++) {
  if (!(argv[i] in said)) stop(`intro-check: I do not know "${argv[i]}". I know --browser, --only, --out and --built.`);
  if (argv[i] === "--built") said["--built"] = true;
  else if (argv[i + 1]) said[argv[i]] = argv[++i];
  else stop(`intro-check: ${argv[i]} needs a word after it.`);
}
const BUILT = said["--built"];
const BROWSER = said["--browser"];
const WEBKIT = BROWSER === "webkit";
if (!["chrome", "webkit"].includes(BROWSER)) stop(`intro-check: --browser knows chrome and webkit, not "${BROWSER}".`);
const PARTS = ["play", "gate", "press", "clock", "late", "keys", "still", "fit", "settings", BUILT ? "wire" : "stack"];
const chosen = said["--only"]?.split(",") ?? PARTS;
const strange = chosen.find((p) => ![...PARTS, "strip"].includes(p));
if (strange !== undefined) stop(`intro-check: --only knows ${PARTS.join(", ")} and strip${BUILT ? "" : " (and wire, with --built)"}, not "${strange}".`);
if (WEBKIT && !process.env.PLAYWRIGHT_BROWSERS_PATH) stop("intro-check: WebKit needs PLAYWRIGHT_BROWSERS_PATH set to the folder that holds its download (README.md).");

const WEB = new URL(process.env.LOOK_URL ?? `http://localhost:${BUILT ? 3150 : 3100}`).origin;
const API = (process.env.LOOK_API ?? `http://localhost:${BUILT ? 8150 : 8000}`).replace(/\/+$/, "");
const OUT = said["--out"] ? resolve(said["--out"]) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "intro");
mkdirSync(OUT, { recursive: true });
const picture = (name) => join(OUT, `${name}-${BROWSER}.png`);

const results = [];
const check = (good, message) => {
  results.push(!!good);
  console.log(`${good ? "ok  " : "FAIL"} ${message}`);
};
const checkAll = (pairs) => pairs.forEach(([good, message]) => check(good, message));
const info = (message) => console.log(`info ${message}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seconds = (ms) => (ms / 1000).toFixed(2);

// ---------------------------------------------------------------------------- what the film has to be, written out a second time on purpose
const LINES = ["You drop in a book.", "The AI reads the story.", "Then it draws, panel by panel.", "You read it as manga."];
const STEPS = ["Add a PDF.", 'Press "Generate manga".', "Read while it draws."];
const LENGTHS = [3000, 4000, 6000, 4000];
const LIMIT = 4000;
const WIRE = 170_000;
/** The windows: the first two show one page of a manga, the others one scene at a time, the last one with its sentence beside the picture. */
const WIDE = [1440, 900];
const PHONE = [390, 844];
const LOW = [844, 390];
const SIZES = [WIDE, [1000, 700], [768, 1024], PHONE, [320, 568], LOW];
const nameOf = (size) => size.join("x");

// ---------------------------------------------------------------------------- the API's answers, from the sample in the repository
const sample = JSON.parse(gunzipSync(readFileSync(new URL("../../backend/samples/andersen/sample.json.gz", import.meta.url))));
const BOOK = sample.book._id;
const EDITION = sample.edition._id;
const GUEST = { user: null, signup: "open", google: true, making: "open", can_make: false, free: null, own_key: false, own_key_run: null, can_delete: false };
const MEMBER = { ...GUEST, user: { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null } };
const NEW_MEMBER = { ...MEMBER, user: { ...MEMBER.user, welcomed: false } };
/** Two manga of somebody else, as GET /feed gives them, with the pages of the sample. */
const FEED = [BOOK, "e".repeat(24)].map((book_id, i) => ({ book_id, edition_id: EDITION, title: `Manga ${i + 1} of the feed`, author: sample.book.author, owner_handle: "writer", pages: [1, 2, 3], drawing: false, mine: false, saved: false }));
const SAMPLES = [{ id: sample.id, title: sample.book.title, installed: true, book_id: BOOK, edition_id: EDITION }];
const EXAMPLE = `/books/${BOOK}/read?edition=${EDITION}&page=1`;

function answer(path, server) {
  const page = /^\/editions\/[^/]+\/pages\/(\d+)$/.exec(path);
  if (path === "/auth/me") return server.me ?? GUEST;
  if (path === "/feed") return { items: FEED, next_cursor: null, has_newer: false };
  if (path === "/samples") return server.samples ?? SAMPLES;
  if (path === "/books") return [];
  if (path === "/status") return { api: "ok", reduced: true, limits: { max_pdf_size_mb: 60, max_pdf_pages: 75, max_source_words: 17500, page_attempts: 2, page_concurrency: 4 }, plan_review_default: false };
  if (page) {
    const { spec: _spec, receipts: _receipts, warnings: _warnings, _id, edition_id: _edition, units: _units, ...p } = sample.pages.find((p) => p.page_number === Number(page[1])) ?? {};
    return { ...p, claim_details: [], speakers: {}, sources: [] };
  }
  return null;
}

// ---------------------------------------------------------------------------- in the page, before any script of the site
/**
 * What the page looks like to a person, frame by frame, in `window.__log`: a new line whenever one of its words changes. `see` is the scene that is on, "paper"
 * (the cover) or "page" (the feed, or any other page of the site); `half`: what a film lacks, its style (of which the touch-action is a part, that nothing
 * else on the site gives it), its lettering or a picture. `__unstyled` is true when a film came into the page without its style: that is asked before any frame.
 * A tab of a browser that is steered can't be put in the background, so a tab that nobody looks at is played: `__look(false)`.
 * And whoever steers a browser counts as somebody who has pressed something, each time the page is asked something. `honest`: leave the browser's own word.
 */
function watch({ honest, unseen, key }) {
  window.__log = [];
  window.__presses = [];
  const hear = (kind, run) => window.addEventListener(kind, run, true);
  let pressed = false;
  for (const kind of ["pointerdown", "keydown"]) hear(kind, (e) => void (pressed ||= e.isTrusted));
  for (const kind of ["click", "keydown"]) hear(kind, (e) => void window.__presses.push({ kind, at: performance.now(), key: e.key, repeat: !!e.repeat, trusted: e.isTrusted }));
  if (!honest) Object.defineProperty(Navigator.prototype, "userActivation", { configurable: true, get: () => ({ hasBeenActive: pressed, isActive: pressed }) });
  let looked = !unseen;
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (looked ? "visible" : "hidden") });
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => !looked });
  window.__look = (on) => {
    looked = on;
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };
  document.addEventListener("securitypolicyviolation", (e) => console.error(`content security policy: ${e.effectiveDirective} ${e.blockedURI}`));
  // the development server's own button is not a part of the site (a sheet of its own: no element comes into the page)
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("nextjs-portal{display:none!important}");
    document.adoptedStyleSheets = [sheet];
  } catch {}
  // each scene as it comes, also one that is gone again before the next frame
  window.__scenes = [];
  window.__unstyled = null;
  const unstyled = (film) => getComputedStyle(film).touchAction !== "manipulation";
  new MutationObserver(() => {
    const film = document.querySelector("[role=dialog][data-scene]");
    if (film) window.__unstyled ||= unstyled(film);
    const scene = Number(film?.dataset.scene);
    if (scene && scene !== window.__scenes.at(-1)) window.__scenes.push(scene);
  }).observe(document, { subtree: true, childList: true, attributeFilter: ["data-scene"] });
  const note = () => {
    try {
      return localStorage.getItem(key);
    } catch {
      return "no storage";
    }
  };
  let last = "";
  const look = () => {
    requestAnimationFrame(look);
    const film = document.querySelector("[role=dialog][data-scene]");
    const paper = document.querySelector("body > [data-account-modal]:not([role]) > [role=status]:only-child");
    const now = {
      see: film ? Number(film.dataset.scene) : paper ? "paper" : "page",
      half: film
        ? [
            unstyled(film) && "style",
            // (document.fonts.check says yes to a face that nobody has declared)
            ![...document.fonts].some((f) => f.weight === "900" && /^["']?Zen Kaku Gothic New["']?$/.test(f.family) && f.status === "loaded") && "lettering",
            ![...film.querySelectorAll("img")].every((i) => i.complete && i.naturalWidth > 0) && "a picture",
          ]
            .filter(Boolean)
            .join(" and ")
        : "",
      paused: !!film && film.hasAttribute("data-paused"),
      looked,
      note: note(),
      at: location.pathname + location.search,
    };
    const line = JSON.stringify(now);
    if (line !== last) window.__log.push({ t: performance.now(), ...now });
    last = line;
  };
  look();
}

// ---------------------------------------------------------------------------- the browser
const browser = WEBKIT ? await createRequire(new URL("../../package.json", import.meta.url))("playwright-core").webkit.launch({ headless: true }) : await launchChrome();
/** Every file of the site that only the film needs, found once before the parts (below). A development server gives a file another `?v=` with each page. */
const film = { files: new Set(), pictures: [], scripts: [], styles: [], fonts: [] };
const withoutQuery = (url) => url.split("?")[0];
const isOneOf = (files) => (url) => files.includes(withoutQuery(url));

/**
 * A browser that has never been here opens `path`. `server` is read at every request, so a case can change it: `me` and `samples` (their answers), `wait`
 * (path of the API to ms, or "lost"), `file(url)` (ms, or "lost"). `cached`: the page itself answers, no request is held up on its way. As soon as one is,
 * Playwright turns the browser's own store off, and a picture that the film has fetched already is fetched once more when its scene comes. `stack`: the API answers itself. `seen`: with the note. `before`: runs in the page first.
 */
async function visit({ size = WIDE, theme = "light", reduced = false, path = "/feed", server = {}, stack = false, seen = false, honest = false, unseen = false, as = null, before = null, go = true, cached = false } = {}) {
  const touch = size[0] <= 820 || size[1] < 480;
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: touch, isMobile: touch, colorScheme: theme, reducedMotion: reduced ? "reduce" : "no-preference", serviceWorkers: "block" });
  if (as) await signInAs(ctx, as);
  const seenHere = { requests: [], strangers: [], carried: [], writes: [], errors: [], asked: [], sheets: [] };
  ctx.on("request", (req) => {
    const url = req.url();
    if (!/^https?:/.test(url)) return;
    seenHere.requests.push(url);
    if (/\.css$/.test(new URL(url).pathname)) seenHere.sheets.push({ url, at: Date.now() });
    if (![WEB, new URL(API).origin].includes(new URL(url).origin)) seenHere.strangers.push(url);
    if (`${url} ${JSON.stringify(req.headers())} ${req.postData() ?? ""}`.includes(INTRO_NOTE[0])) seenHere.carried.push(url);
    if (writes(req) && !url.includes("/__nextjs_")) seenHere.writes.push(`${req.method()} ${url}`);
  });
  // the rule of this folder (README.md): nothing that writes leaves the browser, to any host
  const writes = (req) => !["GET", "HEAD", "OPTIONS"].includes(req.method());
  if (cached) {
    await ctx.exposeFunction("__api", (path) => (seenHere.asked.push(path), answer(path, server)));
    await ctx.addInitScript((api) => {
      const real = window.fetch.bind(window);
      window.fetch = async (what, how) => {
        const req = new Request(what, how);
        if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) throw new TypeError("The check lets nothing write.");
        if (new URL(req.url).origin !== api) return real(what, how);
        const body = await window.__api(new URL(req.url).pathname);
        return new Response(JSON.stringify(body ?? { detail: "Not here." }), { status: body === null ? 404 : 200, headers: { "content-type": "application/json" } });
      };
      navigator.sendBeacon = () => false;
      const { open } = XMLHttpRequest.prototype;
      XMLHttpRequest.prototype.open = function (method, ...rest) {
        if (!["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase())) throw new TypeError("The check lets nothing write.");
        return open.call(this, method, ...rest);
      };
      const posts = (form, button) => (button?.getAttribute("formmethod") ?? form.method).toLowerCase() === "post";
      window.addEventListener("submit", (e) => posts(e.target, e.submitter) && e.preventDefault(), true);
      const { submit } = HTMLFormElement.prototype;
      HTMLFormElement.prototype.submit = function () {
        if (!posts(this)) submit.call(this);
      };
    }, new URL(API).origin);
  } else await ctx.route("**/*", (route) => (writes(route.request()) ? route.abort() : route.fallback()));
  const cors = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, x-share-link" };
  if (!cached) await ctx.route((url) => url.origin === new URL(API).origin, async (route) => {
    const req = route.request();
    if (writes(req)) return route.abort();
    const path = new URL(req.url()).pathname;
    seenHere.asked.push(path);
    const wait = server.wait?.[path];
    if (wait === "lost") return route.abort();
    if (wait) await sleep(wait);
    if (stack) return route.continue().catch(() => {});
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors }).catch(() => {});
    const body = answer(path, server);
    return route.fulfill({ status: body === null ? 404 : 200, headers: cors, json: body ?? { detail: "Not here." } }).catch(() => {});
  });
  // only where a case holds files back: a request that goes through here is not kept by the browser
  if (server.file) {
    await ctx.route((url) => url.origin === WEB, async (route) => {
      if (writes(route.request())) return route.abort();
      const how = server.file(route.request().url());
      if (how === "lost") return route.abort();
      if (how) await sleep(how);
      return route.continue().catch(() => {});
    });
  }
  if (seen) await hasSeenIntro(ctx);
  await ctx.addInitScript(watch, { honest, unseen, key: INTRO_NOTE[0] });
  if (before) await ctx.addInitScript(before);

  const listen = (page) => {
    page.setDefaultTimeout(15_000);
    // an answer that did not come is no error of the page; WebKit says it in these words, also of one that the person did not wait for
    // (Next fetches pages ahead and drops them when the page is left; WebKit has ended them before it can, and Next takes that for an error: with or without a film)
    const hear = (text) => /Failed to load resource|net::|due to access control checks|^Failed to fetch RSC payload for .*Load failed/.test(text) || seenHere.errors.push(text.slice(0, 300));
    page.on("console", (m) => m.type() === "error" && hear(m.text()));
    page.on("pageerror", (e) => hear(String(e)));
    return page;
  };
  const page = listen(await ctx.newPage());
  const tab = {
    ctx, page, server, size, touch, seen: seenHere,
    log: () => page.evaluate(() => window.__log),
    /** What was to be seen, one after another, since the page was loaded. */
    phases: async () => (await tab.log()).map((l) => l.see).filter((see, i, all) => see !== all[i - 1]),
    /** The scenes that came, one after another. */
    scenes: () => page.evaluate(() => window.__scenes),
    /** What is wrong with the film's style so far: a CSS file that was asked for after `from` (ms, by the page's clock), or a film that was there without it. */
    styleTrouble: async (from) => {
      if (!Number.isFinite(from)) return "the moment from which to look never came";
      const { origin, unstyled } = await page.evaluate(() => ({ origin: performance.timeOrigin, unstyled: window.__unstyled }));
      const sheets = seenHere.sheets.filter((s) => s.at > origin + from).map((s) => s.url.split("/").pop());
      return [sheets.length && `asked for ${sheets.join(", ")}`, unstyled && "a film came into the page without its style"].filter(Boolean).join("; ");
    },
    note: () => page.evaluate((key) => localStorage.getItem(key), INTRO_NOTE[0]),
    now: () => page.evaluate(() => window.__log.at(-1).see),
    sees: (what, timeout = 30_000) => page.waitForFunction((what) => window.__log.some((l) => l.see === what), what, { timeout, polling: 30 }).then(() => true, () => false),
    /** What is to be seen last is `what`. */
    comesTo: (what, timeout = 30_000) => page.waitForFunction((what) => window.__log.at(-1).see === what, what, { timeout, polling: 30 }).then(() => true, () => false),
    /** At a point: a tap on a touch screen, else a click. */
    press: (x, y) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)),
    look: (on) => page.evaluate((on) => window.__look(on), on),
    /** With the arrow, to scene `n`. */
    jump: async (n) => {
      for (let i = 0; i < 6 && (await tab.now()) < n; i++) {
        const from = await tab.now();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction((from) => window.__log.at(-1).see !== from, from, { timeout: 2000, polling: 30 }).catch(() => {});
      }
      return (await tab.now()) === n;
    },
    /** To another address. (The feed writes its manga into its own address, and in WebKit that can stop what Playwright has just begun: then once more.) */
    go: (path, options) => page.goto(WEB + path, options).catch((e) => (/interrupted by another navigation/.test(e) ? page.goto(WEB + path, options) : Promise.reject(e))),
    another: async () => listen(await ctx.newPage()),
    /** Ends the visit, with what holds for every one of them. Only what is wrong is said, for there are many visits. */
    end: async (tag) => {
      const wrong = [
        ...seenHere.strangers.map((u) => `asked a stranger: ${u}`),
        ...seenHere.carried.map((u) => `the note went out: ${u}`),
        ...seenHere.writes.map((w) => `wrote: ${w}`),
        ...seenHere.errors.map((e) => `error: ${e}`),
      ];
      clean.push(...wrong.map((w) => `${tag}: ${w}`));
      visits++;
      await ctx.close();
    },
  };
  if (go) await tab.go(path);
  return tab;
}
/** What was wrong in any visit, and how many there were. */
const clean = [];
let visits = 0;

/** What a visit loaded of the film. Not its lettering: other pages of the site have words in that face too. */
const filmFilesOf = (tab) => tab.seen.requests.filter((u) => film.files.has(withoutQuery(u)) && !isOneOf(film.fonts)(u));
/** When each scene came, by the clock of the page. */
const cameAt = (log, what) => log.find((l) => l.see === what)?.t;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** For the pictures: a blank page of the same browser reads the light of a PNG at the places it is asked for. */
let helper = null;
const reader = async () => {
  helper ??= await browser.newPage();
  return helper;
};

// ---------------------------------------------------------------------------- first: is this the site, and what does the film consist of
const served = await fetch(`${WEB}/feed`, { redirect: "manual" }).catch(() => null);
if (!served?.ok) stop(`intro-check: ${WEB}/feed does not answer: start the web server first (the head of this script).`);
if (BUILT && /'unsafe-eval'/.test(served.headers.get("content-security-policy") ?? "")) stop(`intro-check: ${WEB} is a development server. --built needs a production build: next build, then next start.`);
{
  // A development server builds a page when it is asked for the first time, and that takes longer than the film waits.
  let [first, came] = [null, false];
  for (let i = 0; i < 6 && !came; i++) {
    await first?.end("the first look");
    first = await visit();
    came = await first.sees(1, 20_000);
  }
  if (!came) {
    info(`what was to be seen: ${JSON.stringify(await first.phases())}. Errors: ${first.seen.errors.join(" | ") || "none"}`);
    check(false, "a first visitor gets the film");
    await browser.close();
    console.log("\nFAILED: 0 ok, 1 failed. No film came, so there is nothing to check.");
    process.exit(1);
  }
  await sleep(500);
  const seen = await visit({ seen: true });
  await seen.page.locator("[data-slot] svg").first().waitFor();
  await sleep(2000);
  const plain = new Set(seen.seen.requests.map(withoutQuery));
  for (const url of new Set(first.seen.requests.map(withoutQuery))) {
    const { origin, pathname } = new URL(url);
    if (origin !== WEB || !/^\/(_next\/static|fonts)\//.test(pathname) || plain.has(url)) continue;
    film.files.add(url);
    (/\.webp$/.test(pathname) ? film.pictures : /\.css$/.test(pathname) ? film.styles : /\.js$/.test(pathname) ? film.scripts : film.fonts).push(url);
  }
  info(`the film's own files: ${film.pictures.length} pictures, ${film.scripts.length} scripts, ${film.styles.length} styles, ${film.fonts.length} fonts`);
  await first.end("the first look");
  await seen.end("a look with the note");
  check(film.pictures.length === 4 && film.scripts.length > 0 && film.fonts.length === 1, "the film is made of files of its own: four pictures, its script and one face of its lettering");
  // One that comes by itself can be late or lost by itself: Next does not wait for it, and React holds the whole page back until it is here (`late`).
  check(!film.styles.length, `and its style is in its script, no file of its own${film.styles.length ? ` (${film.styles.join(", ")})` : ""}`);
}

/** After the film: no dialog, the page scrolls, and nothing of it is out of reach, but for the manga of the feed that are not on the screen (FeedCard). */
async function liveChecks(page, tag) {
  const s = await page.evaluate(() => ({ dialogs: document.querySelectorAll("[role=dialog], [data-account-modal]").length, inert: document.querySelectorAll("[inert]:not([data-slot] *)").length, lock: document.documentElement.style.overflow, styles: [...document.querySelectorAll("style")].filter((el) => el.textContent.includes("introfilm-")).length }));
  return [[s.dialogs === 0 && s.inert === 0 && s.lock === "" && s.styles === 0, `${tag}: the film is gone with its style, the page can be reached and scrolls (dialogs ${s.dialogs}, styles ${s.styles}, inert ${s.inert}, overflow "${s.lock}")`]];
}

const part = async (name, run) => {
  if (!chosen.includes(name)) return;
  const [from, before] = [Date.now(), results.length];
  console.log(`\n---- ${name}`);
  try {
    await run();
  } catch (e) {
    check(false, `${name}: the part ended with ${String(e?.stack ?? e).slice(0, 400)}`);
    for (const ctx of browser.contexts()) if (ctx !== helper?.context()) await ctx.close(); // the visit that it was in
  }
  info(`${name}: ${results.length - before} checks in ${Math.round((Date.now() - from) / 1000)} s`);
};

// ---------------------------------------------------------------------------- play
await part("play", async () => {
  for (const size of [WIDE, PHONE]) {
    const at = `play, ${nameOf(size)}`;
    const tab = await visit({ size, cached: true });
    const { page } = tab;
    const moving = [];
    for (let n = 1; n <= 5; n++) {
      if (!(await tab.sees(n, 9000))) break;
      await sleep(400);
      moving.push(await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.closest("[data-scene]")).length));
      if (n === 1) {
        check(same(await page.locator("[data-scene] > ul li").allTextContents(), [...LINES, ...STEPS]), `${at}: a screen reader gets all seven sentences at once`);
        check((await page.locator("[role=dialog]").getAttribute("aria-label")) === "How PanelSummary works", `${at}: it is a dialog with its name`);
      }
      const words = await page.evaluate(() => {
        const scene = document.querySelector('[data-play="now"].introfilm-scene');
        const line = scene.querySelector('.introfilm-line');
        return {
          line: line?.textContent ?? null,
          title: scene.querySelector('.introfilm-title')?.textContent ?? null,
          steps: [...scene.querySelectorAll("ol li")].map((li) => li.textContent),
          ways: [...scene.querySelectorAll("a, button")].map((a) => a.textContent),
          out: document.querySelector('.introfilm-skip').textContent,
          said: document.querySelector("[data-scene] > [role=status]").textContent,
        };
      });
      const wanted =
        n < 5
          ? { line: LINES[n - 1], title: null, steps: [], ways: [], out: "Skip", said: "" }
          : { line: null, title: "YOUR TURN!", steps: STEPS.map((s, i) => `${i + 1}${s}`), ways: ["Add a PDF", "Read the example first"], out: "Close", said: "The film is over. You can choose: Add a PDF, Read the example first, Close." };
      check(same(words, wanted), `${at}: the words of scene ${n}${same(words, wanted) ? "" : ` (${JSON.stringify(words)})`}`);
    }
    const [firstLog, phases] = [await tab.log(), await tab.phases()];
    check(same(phases, ["page", "paper", 1, 2, 3, 4, 5]), `${at}: first the paper, then the five scenes, each once, with nothing in between (${phases.join(", ")})`);
    const came = [1, 2, 3, 4, 5].map((n) => cameAt(firstLog, n));
    const lengths = came.slice(1).map((t, i) => t - came[i]);
    // the first draw of the film is its largest: its clock runs already when a busy computer shows it, so scene 1 can seem a little shorter
    check(lengths.every((ms, i) => ms > LENGTHS[i] - (i ? 60 : 250) && ms < LENGTHS[i] + 400), `${at}: the scenes are 3, 4, 6 and 4 s long (${lengths.map(seconds).join(", ")})`);
    check(came[4] - came[0] >= 16_700 && came[4] - came[0] <= 19_000, `${at}: it comes to the last scene by itself in 17 to 19 s (${seconds(came[4] - came[0])})`);
    check(moving.length === 5 && moving.every((n) => n > 0), `${at}: something moves in every scene (${moving.join(", ")} movements)`);
    // The film fetches its pictures before it begins, and does not hold on to them: the browser may have to take one out of its store once more when the scene
    // comes. A few frames of that nobody sees, for the scene is still being wiped in. Style and lettering have no such grace.
    const gaps = firstLog.flatMap((l, i) => (l.half ? [{ what: l.half, scene: l.see, ms: Math.round((firstLog[i + 1]?.t ?? Infinity) - l.t) }] : []));
    const told = (list) => list.map((g) => `${g.what} in scene ${g.scene} for ${g.ms} ms`).join("; ");
    const lacks = gaps.filter((g) => g.what !== "a picture" || g.ms > 100);
    if (gaps.length > lacks.length) info(`${at}: for a moment without ${told(gaps.filter((g) => !lacks.includes(g)))}`);
    check(!lacks.length, `${at}: the film is whole from its first moment: style, lettering and pictures${lacks.length ? ` (it lacks ${told(lacks)})` : ""}`);
    const trouble = await tab.styleTrouble(cameAt(firstLog, "paper"));
    check(!trouble, `${at}: once the paper is up no CSS file is asked for, and the film has its style from its first draw${trouble ? ` (${trouble})` : ""}`);
    // it is written just before the film is drawn: the paper of that very moment may have it already (that no film means no note is asked in `late`)
    const noted = firstLog.find((l) => l.note !== null);
    check(noted?.note === INTRO_NOTE[1] && noted.t <= came[0] && came[0] - noted.t < 1000, `${at}: the note is there with the first scene, and not before (${Math.round(came[0] - noted?.t)} ms)`);
    info(`${at}: ${seconds(cameAt(firstLog, "paper"))} s to the paper, ${seconds(came[0] - cameAt(firstLog, "paper"))} s from the paper to the first scene`);
    await sleep(6000);
    check((await tab.now()) === 5, `${at}: the last scene stays`);
    const rest = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.closest("[data-scene]")).length);
    check(rest === 0, `${at}: and comes to rest (${rest} movements left)`);
    const address = (await tab.log()).at(-1).at;
    await page.getByRole("button", { name: "Close" }).click();
    await tab.comesTo("page");
    checkAll(await liveChecks(page, `${at}, after Close`));
    check(await page.locator("[data-slot] svg").first().isVisible(), `${at}: the feed is there, with its manga`);
    await page.keyboard.press("ArrowDown");
    const moved = await page.waitForFunction((was) => location.search.includes("book=") && location.pathname + location.search !== was, address, { timeout: 4000 }).then(() => true, () => false);
    check(moved, `${at}: and goes on: the next manga, and its address (${new URL(page.url()).search})`);
    await tab.end(at);
  }
});

// ---------------------------------------------------------------------------- gate
/** A visit after which there must have been no film. `paper`: it may have been there while the site did not know who this is. */
async function noFilm(tag, { paper = false, note = null, keep = false, ...how }) {
  const tab = await visit(how);
  await tab.page.waitForFunction(() => document.body?.innerText.trim().length > 10); // a link that leads to nothing is a page too
  await sleep(2500);
  const log = await tab.log();
  const seen = [...new Set(log.map((l) => l.see))];
  const files = filmFilesOf(tab).length;
  const kept = log.at(-1).note;
  const good = !seen.some((s) => typeof s === "number") && (paper || !seen.includes("paper")) && seen.includes("page") && log.at(-1).see === "page" && files === 0 && kept === note;
  check(good, `gate: ${tag}: no film${paper ? "" : ", and no paper"}, nothing of it is loaded, ${note === null ? "no note" : `the note is ${JSON.stringify(note)}`}${good ? "" : ` (seen: ${seen.join(", ")}; ${files} files of the film; note ${JSON.stringify(kept)})`}`);
  if (keep) return tab;
  await tab.end(`gate: ${tag}`);
}
await part("gate", async () => {
  // where it plays
  for (const path of ["/", "/feed"]) {
    const tab = await visit({ path });
    const came = await tab.sees(1, 9000);
    check(came && new URL(tab.page.url()).pathname === "/feed", `gate: ${path}: a visitor who has never been here gets it, over the feed`);
    if (path === "/feed") {
      check(same([...new Set(tab.seen.asked)].filter((p) => !p.startsWith("/editions/")).sort(), ["/auth/me", "/feed", "/samples"]), `gate: the only thing that the film asks our server is /samples (${[...new Set(tab.seen.asked)].join(", ")})`);
      // the same browser again: a reload, another page and Back, a second tab
      await tab.page.keyboard.press("Escape");
      await tab.comesTo("page");
      for (const [again, how] of [["after a reload", () => tab.page.reload()], ["when the plain address is opened again", () => tab.go("/feed")]]) {
        await how();
        await sleep(2500);
        check(same(await tab.phases(), ["page"]), `gate: ${again} it does not come a second time`);
      }
      await tab.go("/privacy");
      await tab.page.goBack();
      await sleep(2500);
      check(new URL(tab.page.url()).pathname === "/feed" && !(await tab.phases()).some((p) => p !== "page"), "gate: nor after Back");
      const other = await tab.another();
      await other.goto(`${WEB}/feed`);
      await sleep(2500);
      check(await other.evaluate(() => window.__log.every((l) => l.see === "page")), "gate: nor in another tab");
    }
    await tab.end(`gate: ${path}`);
  }
  {
    // left in the middle by the bar of the browser, and Back: it has been shown
    const tab = await visit();
    const shown = (await tab.sees(1)) && (await tab.jump(2));
    await tab.go("/privacy");
    await tab.page.goBack();
    await sleep(2500);
    const now = await tab.now();
    check(shown && (now === "page" || now === 2), `gate: left in scene 2 and back: no second film from the start (${!shown ? "there was no first one" : now === 2 ? "the browser kept the page as it was" : `now: ${now}`})`);
    await tab.end("gate: left in the middle");
  }
  for (const from of ["/privacy", "/settings"]) {
    const tab = await visit({ path: from });
    await tab.page.locator("main").first().waitFor();
    await sleep(1500);
    check(same(await tab.phases(), ["page"]) && (await tab.note()) === null, `gate: ${from}: no film there, and no note`);
    await tab.page.locator('a[href="/feed"]:visible, a[href="/"]:visible').first().click();
    check(await tab.sees(1, 15_000), `gate: from ${from} by the site's own link to the feed: there it comes`);
    await tab.end(`gate: from ${from}`);
  }
  // from another site, with its marks on the address: they say where somebody comes from, and nothing about what they want to see
  for (const path of ["/feed?utm_source=x&utm_medium=social&utm_campaign=a%20b", "/feed?fbclid=IwAR0x", "/?utm_source=x", "/?ref=x&igsh=1%3D%3D"]) {
    const tab = await visit({ path });
    const came = await tab.sees(1, 9000);
    check(came && new URL(tab.page.url()).pathname === "/feed", `gate: ${path}: it comes too`);
    await tab.end(`gate: ${path}`);
  }
  await noFilm("a manga that was sent on in such an app", { path: `/feed?book=${BOOK}&fbclid=IwAR0x` });
  await noFilm("a sign-in that did not work, with such a mark", { path: "/feed?utm_source=x&signin=failed" });
  // while the site does not let a visitor make a manga: the film ends with "Add a PDF"
  for (const [tag, me] of [["making is closed", { ...GUEST, making: "owner" }], ["making is open and signing up is closed", { ...GUEST, signup: "owner" }]]) {
    const tab = await noFilm(tag, { server: { me, wait: { "/auth/me": 700 } }, paper: true, keep: true });
    const { t } = (await tab.log()).findLast((l, i, all) => l.see === "page" && all[i - 1]?.see === "paper") ?? { t: NaN };
    const paper = t - cameAt(await tab.log(), "paper");
    check(paper < 1700, `gate: ${tag}: our server says so after 0.7 s, and the paper goes (${Math.round(paper)} ms after it came)`);
    checkAll(await liveChecks(tab.page, `gate: ${tag}`));
    tab.server.me = GUEST;
    tab.server.wait = {};
    await tab.go("/feed");
    check(await tab.sees(1, 9000), `gate: ${tag}, and then the site opens: the same browser gets it`);
    await tab.end(`gate: ${tag}`);
  }
  // where it does not
  await noFilm("a link to a manga in the feed", { path: `/feed?book=${BOOK}` });
  await noFilm("and to a page of it", { path: `/feed?book=${BOOK}&page=2` });
  await noFilm("a sign-in that did not work", { path: "/feed?signin=failed" });
  await noFilm("a sign-in that is not open, by way of /", { path: "/?signin=closed" });
  await noFilm("a sign-in that began with Save", { path: "/feed?back=save0a1b2c3d" });
  for (const path of ["/shelf", "/upload", "/welcome", `/m/${BOOK}`, `/s/${"k".repeat(43)}`]) await noFilm(path.split("/").slice(0, 2).join("/"), { path });
  await noFilm("a browser with the note", { seen: true, note: INTRO_NOTE[1] });
  await noFilm("somebody who is signed in, in a browser without the note", { server: { me: MEMBER }, paper: true, note: INTRO_NOTE[1] });
  {
    const tab = await noFilm("a first sign-in", { server: { me: NEW_MEMBER }, paper: true, note: INTRO_NOTE[1], keep: true });
    const field = tab.page.locator("[role=dialog] input").first();
    await field.waitFor();
    await field.fill("another_name");
    const free = await field.evaluate((el) => el.value === "another_name" && document.activeElement === el && !el.closest("[inert]"));
    check(free, "gate: and the site's own question about the name can be answered: nothing of the film lies over it");
    await tab.end("gate: a first sign-in");
  }
  await noFilm("our server does not say who this is", { server: { wait: { "/auth/me": "lost" } }, paper: true });
  await noFilm("a browser that keeps nothing", {
    before: () => {
      Storage.prototype.setItem = () => {
        throw new Error("full");
      };
    },
  });
  await noFilm("a browser that lets nobody look", { note: "no storage", before: () => Object.defineProperty(window, "localStorage", { get: () => { throw new Error("denied"); } }) });

  // The browser's own word for "somebody has pressed something". Nothing is asked of the page before the film has been decided on: that would count as a press.
  for (const pressed of [false, true]) {
    const scripts = 2500;
    const tab = await visit({ honest: true, go: false, server: { file: (url) => (/\/_next\/static\/.*\.js/.test(url) ? scripts : 0) } });
    await tab.go("/feed", { waitUntil: "commit" });
    await sleep(scripts - 700);
    if (pressed) await tab.page.mouse.click(700, 450);
    await sleep(WEBKIT ? 9000 : 7000);
    const phases = await tab.phases();
    if (pressed) check(!phases.includes("paper") && phases.at(-1) === "page", `gate: somebody who pressed something on the server's picture of the feed gets no film over it (${phases.join(", ")})`);
    else check(phases.includes(1), `gate: and with the same slow scripts and no press it comes (${phases.join(", ")})`);
    if (pressed) check((await tab.note()) === null, "gate: and no note: the next visit has it");
    await tab.end(`gate: the browser's own word, ${pressed ? "a press" : "no press"}`);
  }
  {
    // a sign-in in another tab while it plays
    const tab = await visit();
    await tab.sees(1);
    tab.server.me = NEW_MEMBER;
    const other = await tab.another();
    await other.goto(`${WEB}/feed`);
    await other.locator("[role=dialog] input").first().waitFor();
    check(!(await other.evaluate(() => window.__log.some((l) => typeof l.see === "number"))), "gate: a sign-in in another tab while it plays: that tab has no film, and its own question");
    await other.close();
    await tab.jump(5);
    await tab.page.keyboard.press("Escape");
    await tab.comesTo("page");
    await tab.go("/feed");
    await tab.page.locator("[role=dialog] input").first().waitFor();
    check(!(await tab.phases()).some((p) => p !== "page"), "gate: and the next visit in this one has none either");
    await tab.end("gate: a sign-in elsewhere");
  }
});

// ---------------------------------------------------------------------------- press
/** When this page got a click, by its own clock. */
const clicksOf = (tab) => tab.page.evaluate(() => window.__presses.filter((p) => p.kind === "click").map((p) => p.at));
/** The middle of a button of the last scene, in a window of this size. */
async function placeOf(size, name) {
  const tab = await visit({ size, reduced: true });
  await tab.sees(1);
  await tab.jump(5);
  await sleep(200);
  const box = await tab.page.getByRole("link", { name }).boundingBox();
  await tab.end(`the place of ${name}`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}
await part("press", async () => {
  for (const size of [WIDE, PHONE]) {
    const at = `press, ${nameOf(size)}`;
    const [x, y] = await placeOf(size, "Add a PDF");

    // This computer has other work: a press that this script could not send in time says nothing about the film, and is tried again.
    let early = null;
    for (let i = 0; i < 5 && !early?.inTime; i++) {
      const tab = await visit({ size });
      await tab.page.waitForFunction(() => window.__log.at(-1).see === 1, null, { polling: "raf" });
      await tab.press(200, 300);
      await sleep(700);
      const after = (await clicksOf(tab))[0] - cameAt(await tab.log(), 1);
      early = { inTime: after < 300, after, scenes: await tab.scenes() };
      await tab.end(`${at}, an early tap`);
    }
    check(early.inTime && same(early.scenes, [1, 2]), `${at}: a tap ${Math.round(early.after)} ms after the film came leads to scene 2, and no further (${early.scenes.join(", ")})`);

    let ten = null;
    for (let i = 0; i < 5 && !ten?.inTime; i++) {
      const tab = await visit({ size });
      await tab.sees(1);
      const address = new URL(tab.page.url()).pathname;
      for (let i = 0; i < 10; i++) {
        const from = Date.now();
        await tab.press(x, y);
        await sleep(Math.max(0, 95 - (Date.now() - from)));
      }
      await sleep(1200);
      const presses = await clicksOf(tab);
      const gaps = presses.slice(1).map((t, i) => t - presses[i]);
      ten = { inTime: presses.length === 10 && Math.max(...gaps) < 330, all: presses.at(-1) - presses[0], count: presses.length, scenes: await tab.scenes(), stays: new URL(tab.page.url()).pathname === address && (await tab.now()) === 5 };
      if (ten.inTime) {
        // the address of the feed follows its manga still: a press on a link that was too early never got to the feed
        await tab.page.getByRole("button", { name: "Close" }).click();
        await tab.comesTo("page");
        await tab.page.keyboard.press("ArrowDown");
        ten.follows = await tab.page.waitForFunction((id) => location.search.includes(id), FEED[1].book_id, { timeout: 4000 }).then(() => true, () => false);
      }
      await tab.end(`${at}, ten taps`);
    }
    check(ten.inTime && same(ten.scenes, [1, 2, 3, 4, 5]) && ten.stays, `${at}: ${ten.count} taps in ${seconds(ten.all)} s where "Add a PDF" comes: one scene each, the last one stays, and no button is pressed (${ten.scenes.join(", ")}${ten.stays ? "" : ", but it left"})`);
    check(ten.follows, `${at}: and afterwards the address of the feed follows its manga`);

    // the ways on, after a press that was too early
    for (const [name, to] of [["Add a PDF", "/upload"], ["Read the example first", EXAMPLE]]) {
      const [x, y] = await placeOf(size, name);
      let tab, after;
      for (let i = 0; i < 5; i++) {
        tab = await visit({ size });
        await tab.sees(1);
        await tab.jump(4);
        await tab.page.keyboard.press("ArrowRight");
        // as soon as the button is under the finger: it comes flying
        await tab.page.waitForFunction(([x, y]) => window.__scenes.at(-1) === 5 && !!document.elementFromPoint(x, y)?.closest("a"), [x, y], { polling: "raf" });
        await tab.press(x, y);
        await sleep(900);
        after = (await clicksOf(tab)).at(-1) - cameAt(await tab.log(), 5);
        if (after < 390) break;
        await tab.end(`${at}, ${name}, a press that this computer sent too late`);
        tab = null;
      }
      if (!tab) {
        check(false, `${at}: this computer never sent a press on "${name}" in time (${Math.round(after)} ms)`);
        continue;
      }
      const still = await tab.now();
      const there = new URL(tab.page.url()).pathname;
const quiet = still === 5 && there === "/feed";
            check(quiet, `${at}: "${name}" is pressed ${Math.round(after)} ms after it came, and that does nothing: scene ${still}, ${there}`);
      if (!quiet) {
        await tab.end(`${at}, ${name}`);
        continue;
      }
      const link = tab.page.getByRole("link", { name });
      const now = await link.boundingBox();
      await tab.press(now.x + now.width / 2, now.y + now.height / 2);
      await tab.page.waitForURL((url) => url.pathname + url.search === to, { timeout: 20_000 }).catch(() => {});
      const log = await tab.log();
      const lastOfFilm = log.findLastIndex((l) => l.see === 5);
      const between = log.slice(lastOfFilm + 1).filter((l) => l.see === "page" && l.at.startsWith("/feed"));
      check(log.at(-1).at === to || new URL(tab.page.url()).pathname + new URL(tab.page.url()).search === to, `${at}: "${name}" leads to ${to.split("?")[0].replace(BOOK, "<the example>")}`);
      check(!between.length, `${at}: and the feed is not to be seen in between`);
      await tab.end(`${at}, ${name}`);
    }
  }

  // Two quick taps on the way out. What stands under it on the feed is "Sign in": the second one must not press that, and a third one, later, does.
  for (const size of [PHONE, [320, 568], [768, 1024], WIDE]) {
    for (const [name, scene] of [["Skip", 2], ["Close", 5]]) {
      for (const pause of [100, 250]) {
        const at = `press, ${nameOf(size)}: two taps on ${name}, ${pause} ms`;
        let [tab, gap, x, y] = [null];
        for (let i = 0; i < 5; i++) {
          tab = await visit({ size });
          await tab.sees(1);
          await tab.jump(scene);
          await sleep(500);
          const box = await tab.page.getByRole("button", { name, exact: true }).boundingBox();
          [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          await tab.press(x, y);
          await sleep(pause);
          await tab.press(x, y);
          await sleep(700);
          const clicks = await clicksOf(tab);
          gap = clicks.at(-1) - clicks.at(-2);
          if (clicks.length > 1 && gap < 390) break;
          await tab.end(`${at}, too late`);
          tab = null;
        }
        if (!tab) {
          check(false, `${at}: this computer never sent the second one in time (${Math.round(gap)} ms)`);
          continue;
        }
        const there = () => tab.page.evaluate(() => ({ dialogs: document.querySelectorAll("[role=dialog]").length, at: location.pathname, focus: document.activeElement?.closest("a, button")?.textContent ?? null }));
        const after = await there();
        check((await tab.now()) === "page" && after.dialogs === 0 && after.at === "/feed" && after.focus === null, `${at}: the film ends, and the second one, ${Math.round(gap)} ms later, reaches nothing (${JSON.stringify(after)})`);
        if (size === PHONE && name === "Skip" && pause === 100) {
          await tab.press(x, y);
          const opens = await tab.page.locator("[role=dialog]:not([data-scene])").waitFor({ timeout: 4000 }).then(() => true, () => false);
          check(opens, `${at}: and there is something to reach: a third one, a second later, opens the sign-in`);
        }
        await tab.end(at);
      }
    }
  }

  // keys that are held, and the way out
  for (const key of [" ", "ArrowRight"]) {
    const tab = await visit();
    await tab.sees(1);
    for (let i = 0; i < 12; i++) {
      await tab.page.keyboard.down(key);
      await sleep(60);
    }
    await tab.page.keyboard.up(key);
    await sleep(300);
    const scenes = await tab.scenes();
    const held = await tab.page.evaluate(() => window.__presses.filter((p) => p.kind === "keydown" && p.repeat).length);
    check(held >= 10 && same(scenes, [1, 2]), `press: ${key === " " ? "Space" : key} held down (${held} repeats) is one scene (${scenes.join(", ")})`);
    await tab.end(`press: ${key} held`);
  }
  for (const [name, act, wanted] of [
    ["Space on Skip", async (tab) => (await tab.page.getByRole("button", { name: "Skip" }).focus(), tab.page.keyboard.press(" ")), "page"],
    ["Enter on Skip", async (tab) => (await tab.page.getByRole("button", { name: "Skip" }).focus(), tab.page.keyboard.press("Enter")), "page"],
    ["a click on Skip", (tab) => tab.page.getByRole("button", { name: "Skip" }).click(), "page"],
    ["Escape", (tab) => tab.page.keyboard.press("Escape"), "page"],
    ["the wheel", async (tab) => (await tab.page.mouse.move(700, 450), tab.page.mouse.wheel(0, 900)), 2],
    ["ArrowDown, a key of the feed", (tab) => tab.page.keyboard.press("ArrowDown"), 2],
  ]) {
    const tab = await visit();
    await tab.sees(1);
    await tab.jump(2);
    const before = await tab.page.evaluate(() => document.querySelector("[data-slot]")?.getBoundingClientRect().top);
    await act(tab);
    await sleep(500);
    const now = await tab.now();
    const scenes = await tab.scenes();
    const after = await tab.page.evaluate(() => document.querySelector("[data-slot]")?.getBoundingClientRect().top);
    check(now === wanted && same(scenes, [1, 2]) && Number.isFinite(before) && before === after, `press: ${name} in scene 2: ${wanted === "page" ? "the film ends at once" : "nothing happens, also not to the feed behind it"} (${now})`);
    if (name === "Escape") {
      await sleep(6000);
      check((await tab.now()) === "page", "press: and it does not come back");
    }
    await tab.end(`press: ${name}`);
  }
  {
    // a press that began on the paper, and ends on the film
    const tab = await visit({ server: { file: (url) => (isOneOf(film.pictures)(url) ? 1500 : 0) } });
    await tab.sees("paper");
    await tab.page.mouse.move(700, 450);
    await tab.page.mouse.down();
    await tab.sees(1);
    await sleep(100);
    await tab.page.mouse.up();
    await sleep(500);
    check((await tab.now()) === 1, "press: a press that began on the paper is not one on the film");
    await tab.page.mouse.click(700, 450);
    await tab.comesTo(2, 1000);
    check((await tab.now()) === 2, "press: the next one is");
    await tab.end("press: begun on the paper");
  }
  {
    // and one that ends on the feed: the paper goes because the person is signed in
    const tab = await visit({ server: { me: MEMBER, wait: { "/auth/me": 2500 } } });
    await tab.sees("paper");
    await tab.page.locator("[data-slot] a").first().waitFor({ state: "attached" });
    const box = await tab.page.locator("[data-slot] a").first().boundingBox();
    await tab.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await tab.page.mouse.down();
    await tab.comesTo("page", 6000);
    await sleep(100);
    await tab.page.mouse.up();
    await sleep(1000);
    check(new URL(tab.page.url()).pathname === "/feed", "press: nor is it one on the feed, when the paper goes under the finger");
    await tab.end("press: begun on the paper, ended on the feed");
  }
});

// ---------------------------------------------------------------------------- clock
await part("clock", async () => {
  const tab = await visit();
  const { page } = tab;
  const times = () => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.closest("[data-scene]")).map((a) => Math.round(a.currentTime)));
  await tab.sees(1);
  await tab.jump(3);
  await sleep(1500);
  await tab.look(false);
  await sleep(200);
  const [away, from] = [await times(), Date.now()];
  await sleep(60_000);
  const back = await times();
  check((await tab.now()) === 3, `clock: ${Math.round((Date.now() - from) / 1000)} s in the background in scene 3, and it is still scene 3`);
  check(away.length > 0 && same(away, back), `clock: and nothing in it has moved (${away.length} movements, held)`);
  check((await tab.log()).at(-1).paused, "clock: the film knows that it waits");
  await tab.look(true);
  await tab.sees(4, 8000);
  const log = await tab.log();
  const shown = cameAt(log, 4) - cameAt(log, 3) - (log.findLast((l) => l.see === 3 && l.looked && !l.paused).t - log.find((l) => l.see === 3 && !l.looked).t);
  check(shown > 5800 && shown < 6500, `clock: the scene had its 6 s in front of somebody (${seconds(shown)}), with no jump`);
  await tab.end("clock: a minute away");

  // a tab that opens in the background, with the middle button of the mouse
  const quiet = await visit({ unseen: true });
  await quiet.sees("paper");
  await sleep(6000);
  check(same(await quiet.phases(), ["page", "paper"]) && filmFilesOf(quiet).length === 0 && (await quiet.note()) === null, "clock: a tab that nobody has looked at yet: the paper waits, nothing of the film is loaded, no note");
  await quiet.look(true);
  check(await quiet.sees(1, 6000), "clock: when somebody looks, the film begins");
  await quiet.sees(2, 6000);
  const begun = await quiet.log();
  const length = cameAt(begun, 2) - cameAt(begun, 1);
  check(length > 2900 && length < 3400, `clock: from its start (scene 1 is ${seconds(length)} s long)`);
  await quiet.end("clock: opened in the background");

  // the same, but another tab has shown it meanwhile
  const later = await visit({ unseen: true });
  await later.sees("paper");
  await later.page.evaluate(([key, value]) => localStorage.setItem(key, value), INTRO_NOTE);
  await later.look(true);
  await sleep(2500);
  check(same(await later.phases(), ["page", "paper", "page"]), "clock: when another tab has shown it meanwhile, this one has the feed");
  await later.end("clock: shown in another tab");
});

// ---------------------------------------------------------------------------- late
await part("late", async () => {
  /** A visit in which something is late or lost. No film may come, at any time; and the feed is there `within` ms of the paper. */
  const none = async (tag, server, [low, high]) => {
    const tab = await visit({ server });
    await tab.sees("paper");
    await tab.comesTo("page", HELD + 2000);
    await sleep(tag.includes("late") ? HELD - LIMIT + 1500 : 1500);
    const [log, phases] = [await tab.log(), await tab.phases()];
    const stood = log.find((l) => l.see === "page" && l.t > cameAt(log, "paper"))?.t - cameAt(log, "paper");
    const film1 = cameAt(log, 1);
    const half = log.some((l) => l.half) ? `, without ${[...new Set(log.map((l) => l.half).filter(Boolean))].join("; ")}` : "";
    check(same(phases, ["page", "paper", "page"]) && stood >= low && stood <= high, `late: ${tag}: the feed ${stood ? `after ${seconds(stood)} s` : "did not come"}, and never a part of the film (${phases.join(", ")}${film1 ? `; the film came after ${seconds(film1 - cameAt(log, "paper"))} s` : ""}${half})`);
    check((await tab.note()) === null, `late: ${tag}: no note`);
    checkAll(await liveChecks(tab.page, `late: ${tag}`));
    return tab;
  };
  const at = (files, how) => ({ file: (url) => (isOneOf(files)(url) ? how : 0) });
  /** So long comes what is late: well after the film has been given up, and the visit goes on until it is here. */
  const HELD = 12_000;
  const AFTER = [LIMIT - 60, LIMIT + 700];
  const SOON = [0, LIMIT - 500];
  for (const [tag, server, when] of [
    ["one picture is late", at(film.pictures.slice(2, 3), HELD), AFTER],
    ["one picture is lost", at(film.pictures.slice(0, 1), "lost"), SOON],
    ["its script is late", at(film.scripts, HELD), AFTER],
    // only when it has a file of its own again: then the 4 s do not hold, and a film can come without it
    ...(film.styles.length ? [["its style is late", at(film.styles, HELD), AFTER], ["its style is lost", at(film.styles, "lost"), SOON]] : []),
    ["our server is late to say who this is", { wait: { "/auth/me": HELD } }, AFTER],
  ]) {
    const tab = await none(tag, server, when);
    await tab.end(`late: ${tag}`);
  }
  {
    // a style that is no file can be neither: the film has all of it, in its first draw, though every CSS file that is asked for after the page's own is lost
    let own = true;
    const tab = await visit({ server: { file: (url) => (/\.css$/.test(new URL(url).pathname) && !own ? "lost" : 0) }, go: false });
    await tab.go("/feed", { waitUntil: "load" });
    own = false;
    const comes = await tab.sees(1, 9000);
    const ended = await tab.jump(5);
    const [log, trouble] = [await tab.log(), await tab.styleTrouble(cameAt(await tab.log(), "paper"))];
    const lacking = log.some((l) => /style/.test(l.half));
    check(comes && ended && !trouble && !lacking, `late: its style is late or lost: it can't be, for no CSS file is asked for once the paper is up, and the film has it from its first draw to its last scene${trouble || lacking || !comes || !ended ? ` (${trouble || (!comes ? "no film" : ended ? "a scene without it" : "scene 5 was not reached")})` : ""}`);
    await tab.end("late: its style");
  }
  {
    const tab = await none("its script is lost", at(film.scripts, "lost"), SOON);
    tab.server.file = () => 0;
    await tab.go("/feed"); // no reload: by now the address names the manga that was on the screen
    check(await tab.sees(1, 9000), "late: the next visit tries again, and there it is");
    await tab.end("late: its script is lost");
  }
  {
    const tab = await visit({ server: { wait: { "/auth/me": 2000 } } });
    await tab.sees(1, 9000);
    check(same(await tab.phases(), ["page", "paper", 1]), "late: our server says after 2 s that this is a visitor: the paper until then, no feed in between");
    await tab.end("late: 2 s until it is known");
  }
  {
    const tab = await visit({ server: { me: MEMBER, wait: { "/auth/me": 2000 } } });
    await tab.sees("paper");
    const said = await tab.page.waitForFunction(() => document.querySelector("body > [data-account-modal] > [role=status]")?.textContent === "Loading.", null, { timeout: 1500 }).then(() => true, () => false);
    check(said, "late: the paper says to a screen reader that something is loading");
    const over = await tab.page.evaluate(() => {
      const paper = document.querySelector("body > [data-account-modal]");
      const spots = [0.02, 0.5, 0.98].flatMap((x) => [0.02, 0.5, 0.98].map((y) => document.elementFromPoint(innerWidth * x, innerHeight * y)));
      return { all: spots.every((el) => paper.contains(el)), colour: getComputedStyle(paper).backgroundColor };
    });
    check(over.all && over.colour === "rgb(244, 239, 227)", `late: it covers the whole window, in the colour of paper (${over.colour})`);
    await tab.comesTo("page", 5000);
    check(same(await tab.phases(), ["page", "paper", "page"]), "late: our server says after 2 s that somebody is signed in: the feed at once");
    await tab.end("late: 2 s until somebody is known");
  }
  {
    // the lettering: a face that is lost, or late, is no reason for no film
    for (const [how, wait] of [["lost", "lost"], ["late", 12_000]]) {
      let held = 0;
      const tab = await visit({ server: { file: (url) => (isOneOf(film.fonts)(url) ? (held++, wait) : 0) } });
      const comes = await tab.sees(1, 9000);
      const log = await tab.log();
      const waited = cameAt(log, 1) - cameAt(log, "paper");
      // 1.5 s is the most for a face, and what else the film needs is here by then. (Without that limit WebKit had no film in 1 of 15 visits with a lost face.)
      check(comes && held > 0 && log.some((l) => /lettering/.test(l.half)) && waited < 3000, `late: a face of the lettering is ${how}: the film comes in another one${comes ? `, after ${seconds(waited)} s` : " (it did not come)"} (asked for ${held} times)`);
      await tab.end(`late: a ${how} face`);
    }
  }
  for (const [tag, server] of [["late", { wait: { "/samples": 25_000 } }], ["lost", { wait: { "/samples": "lost" } }], ["not there on this site", { samples: [{ ...SAMPLES[0], installed: false, book_id: undefined, edition_id: undefined }] }]]) {
    const tab = await visit({ server });
    await tab.sees(1, 9000);
    await tab.jump(5);
    await sleep(300);
    const ways = await tab.page.locator("[data-scene] a, [data-scene] button").allTextContents();
    check(same(ways, ["Close", "Add a PDF"]), `late: the example is ${tag}: the film waits for nothing, and has no button for it (${ways.join(", ")})`);
    await tab.end(`late: the example is ${tag}`);
  }
  {
    // the example is known only when the last scene stands: no button comes under a finger
    const tab = await visit({ server: { wait: { "/samples": 3000 } } });
    await tab.sees(1, 9000);
    await tab.jump(5);
    const ways = () => tab.page.locator("[data-scene] a").allTextContents();
    const first = await ways();
    await sleep(3500);
    check(same(first, ["Add a PDF"]) && same(await ways(), first), `late: the example is known only when the last scene stands: its buttons stay as they came (${(await ways()).join(", ")})`);
    await tab.end("late: an example that comes later");
  }
});

// ---------------------------------------------------------------------------- keys
/** Where the focus is, and how it shows. */
const focusNow = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    return { text: el.matches("a, button") ? el.textContent : el.matches("[data-scene]") ? "the film" : el.tagName, ring: cs.outlineStyle !== "none" ? parseFloat(cs.outlineWidth) : 0, colour: cs.outlineColor };
  });
await part("keys", async () => {
  // Safari goes to buttons and links only with the Option key, unless its person has asked for all of them
  const step = WEBKIT ? "Alt+Tab" : "Tab";
  for (const size of [WIDE, PHONE]) {
    const at = `keys, ${nameOf(size)}`;
    const tab = await visit({ size, reduced: true });
    const { page } = tab;
    await tab.sees(1);
    check((await focusNow(page)).text === "the film", `${at}: the focus is on the film when it comes`);
    for (const n of [1, 4]) {
      const there = await tab.jump(n);
      await page.evaluate(() => document.querySelector("[data-scene]").focus());
      for (const name of ["Next", "Skip"]) {
        await page.keyboard.press(step);
        const { text, ring, colour } = await focusNow(page);
        check(there && text === name && ring >= 2, `${at}: Tab leads to ${name}, and in scene ${n} that can be seen (${text}, a ring of ${ring} px, ${colour})`);
        await page.screenshot({ path: picture(`focus-${name.toLowerCase()}-scene-${n}-${nameOf(size)}`) });
      }
    }
    checkAll(await focusInChecks(page, at, { tab: step }));
    check(await tab.jump(5), `${at}: the arrow leads to the last scene`);
    const stops = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press(step);
      stops.push(await focusNow(page));
    }
    check(same(stops.map((s) => s.text).sort(), ["Add a PDF", "Close", "Read the example first"]) && stops.every((s) => s.ring >= 2), `${at}: on the last scene the keyboard comes to all three buttons, and each shows it (${stops.map((s) => `${s.text} ${s.ring}`).join(", ")})`);
    await page.getByRole("link", { name: "Read the example first" }).focus();
    await sleep(500);
    await page.keyboard.press("Enter");
    const there = await page.waitForURL((url) => url.pathname + url.search === EXAMPLE, { timeout: 20_000 }).then(() => true, () => false);
    check(there, `${at}: Enter on the example leads into the reader`);
    await tab.end(at);
  }
  const tab = await visit();
  await tab.sees(1);
  await tab.page.keyboard.press("Escape");
  await tab.comesTo("page");
  await sleep(200);
  const where = await tab.page.evaluate(() => ({ tag: document.activeElement?.tagName, inPage: !!document.activeElement?.closest("main") }));
  await tab.page.keyboard.press("Tab");
  const next = await focusNow(tab.page);
  check(where.inPage && !["BODY", "HTML"].includes(next.text), `keys: after Escape the focus is in the page (${where.tag}), and Tab goes on from there (${next.text.slice(0, 40)})`);
  await tab.end("keys: after Escape");
});

// ---------------------------------------------------------------------------- still
await part("still", async () => {
  const tab = await visit({ size: PHONE, reduced: true });
  const { page } = tab;
  await tab.sees(1);
  // (the site's own rule leaves a transition a thousandth of a millisecond, so that whoever waits for its end is not left waiting)
  const moves = () => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.closest("[data-scene]") && a.effect.getComputedTiming().activeDuration > 1).length);
  const moving = [await moves()];
  await sleep(8000);
  check((await tab.now()) === 1, "still: with reduced motion scene 1 is still there after 8 s: nothing goes on by itself");
  for (let n = 2; n <= 5; n++) {
    const [before] = [await page.screenshot()];
    await tab.press(200, 500);
    await tab.comesTo(n, 2000);
    moving.push(await moves());
    if (n === 2) check(!before.equals(await page.screenshot()), "still: a tap shows the next scene");
  }
  check(same((await tab.phases()).slice(2), [1, 2, 3, 4, 5]), "still: four taps, four scenes");
  check(moving.every((n) => n === 0), `still: nothing moves in any of them (${moving.join(", ")})`);
  await tab.press(200, 140);
  await sleep(600);
  check((await tab.now()) === 5, "still: a tap beside the buttons of the last scene does nothing");
  await tab.end("still");

  // "Next", for nothing else on the screen says how the film goes on. A screen reader hears the new scene, once.
  const OVER = "The film is over. You can choose: Add a PDF, Read the example first, Close.";
  for (const [how, size] of [["Enter", WIDE], ["Space", PHONE], ["taps", PHONE], ["clicks", WIDE]]) {
    const at = `still: "Next" with ${how}, ${nameOf(size)}`;
    const keys = how === "Enter" || how === "Space";
    const tab = await visit({ size, reduced: true });
    const { page } = tab;
    await tab.sees(1);
    const button = page.getByRole("button", { name: "Next", exact: true });
    if (keys) await page.keyboard.press("Tab");
    const box = await button.boundingBox();
    const act = () => (keys ? page.keyboard.press(how === "Space" ? " " : how) : tab.press(box.x + box.width / 2, box.y + box.height / 2));
    const [said, seen] = [[], []];
    await page.evaluate(() => {
      const status = document.querySelector("[data-scene] > [role=status]");
      window.__said = [status.textContent];
      new MutationObserver(() => status.textContent !== window.__said.at(-1) && window.__said.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
    });
    for (let n = 2; n <= 5; n++) {
      await act();
      await sleep(250);
      seen.push(await tab.now());
    }
    said.push(...(await page.evaluate(() => window.__said)));
    check(same(seen, [2, 3, 4, 5]), `${at}: one scene each (${seen.join(", ")})`);
    check(same(said, ["", ...LINES.slice(1), OVER]), `${at}: and each is said once (${JSON.stringify(said)})`);
    check((await button.count()) === 0, `${at}: the last scene has no such button`);
    if (keys) {
      const focus = (await focusNow(page)).text;
      const told = await page.locator("[data-scene]").getAttribute("aria-describedby");
      check(focus === "the film" && told === null, `${at}: the focus is on the film then, which does not read out all of its text again (${focus})`);
    }
    await act();
    await sleep(700);
    const there = new URL(page.url()).pathname; // (what stands after ? is the feed's: the manga that it shows)
    check((await tab.now()) === 5 && there === "/feed", `${at}: one more does nothing (scene ${await tab.now()}, ${there})`);
    if (keys) {
      await page.keyboard.press("Tab");
      check((await focusNow(page)).text === "Close", `${at}: and Tab goes on from there (${(await focusNow(page)).text})`);
    }
    await tab.end(at);
  }
  const plain = await visit({ size: PHONE });
  await plain.sees(1);
  check((await plain.page.getByRole("button", { name: "Next", exact: true }).count()) === 0 && (await plain.page.locator("[data-scene] > [role=status]").textContent()) === "", "still: with motion there is no such button, and nothing is said while it plays");
  await plain.end("still: with motion");
});

// ---------------------------------------------------------------------------- fit
/**
 * Every text of the film that is to be seen now: its corners (a word can be turned), the panel it lies in, its colour and size, and what lies over it.
 * `words`: a sentence, a step or a button, which somebody has to read, with its box; the others are drawn lettering. `ink` is where the letters stand.
 */
const textsNow = (page) =>
  page.evaluate(() => {
    const film = document.querySelector("[data-scene]");
    const part = (name) => `.introfilm-${name}`;
    const of = (root, name) => [...root.querySelectorAll(part(name))];
    const shown = (el) => el.getClientRects().length > 0;
    const turn = (el) => {
      let m = new DOMMatrix();
      for (let at = el; at && at !== film; at = at.parentElement) {
        const { transform } = getComputedStyle(at);
        if (transform !== "none") m = new DOMMatrix(transform).multiply(m);
      }
      return [m.a, m.b, m.c, m.d];
    };
    const out = [];
    const add = (el, what, words, panel) => {
      if (!shown(el)) return;
      const box = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const size = parseFloat(cs.fontSize);
      const [a, b, c, d] = turn(el);
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      // of lettering without a box only the letters count, not the empty room of its line
      const rows = Math.max(1, Math.round(el.offsetHeight / parseFloat(cs.lineHeight === "normal" ? size * 1.2 : cs.lineHeight)));
      const [w, h] = [el.offsetWidth / 2, words || what === "PDF" ? el.offsetHeight / 2 : Math.min(el.offsetHeight / 2, (parseFloat(cs.lineHeight) * (rows - 1) + size * 0.84) / 2)];
      const corners = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([p, q]) => [x + a * p + c * q, y + b * p + d * q]);
      let clip = [[0, 0], [innerWidth, 0], [innerWidth, innerHeight], [0, innerHeight]];
      if (panel) {
        const r = panel.getBoundingClientRect();
        const points = /polygon\((.*)\)/.exec(getComputedStyle(panel).clipPath)?.[1];
        if (points) clip = points.split(",").map((p) => p.trim().split(/\s+/).map(parseFloat)).map(([px, py]) => [r.x + (r.width * px) / 100, r.y + (r.height * py) / 100]);
      }
      // the letters themselves, without the number in front of a step
      const letters = [];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        if (el.matches("li") && walk.currentNode.parentElement !== el) continue;
        const range = document.createRange();
        range.selectNodeContents(walk.currentNode);
        letters.push(...range.getClientRects());
      }
      const ink = { left: Math.min(...letters.map((r) => r.left)), right: Math.max(...letters.map((r) => r.right)), top: Math.min(...letters.map((r) => r.top)), bottom: Math.max(...letters.map((r) => r.bottom)) };
      ink.width = ink.right - ink.left;
      const tall = new Set(letters.map((r) => Math.round(r.top))).size * parseFloat(cs.lineHeight);
      const spills = words && (ink.left < box.left - 1 || ink.right > box.right + 1 || (!el.matches("li") && tall > el.clientHeight + 1));
      // what is painted over the middle of its line: a box or a shape, not the empty room of another part of the picture
      const paints = (hit) => (hit instanceof SVGElement ? !(hit instanceof SVGSVGElement) : hit.tagName === "IMG" || !/^rgba\(.*, 0\)$|^transparent$/.test(getComputedStyle(hit).backgroundColor));
      const over = [-0.8, -0.4, 0, 0.4, 0.8].flatMap((k) => {
        const at = [x + (words ? ink.width / 2 / w || 1 : 1) * a * w * k, y + b * w * k];
        if (at[0] < 0 || at[1] < 0 || at[0] >= innerWidth || at[1] >= innerHeight) return ["the edge of the window"];
        const hits = document.elementsFromPoint(...at);
        const mine = hits.findIndex((hit) => el.contains(hit));
        return hits.slice(0, mine < 0 ? 0 : mine).filter((hit) => !hit.contains(el) && paints(hit)).map((hit) => `${hit.tagName.toLowerCase()} ${String(hit.className?.baseVal ?? hit.className).slice(0, 30)}`);
      });
      const quad = (r) => [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]];
      const inner = corners.map(([px, py]) => [x + (px - x) * 0.75, y + (py - y) * 0.75]);
      out.push({ what, words, corners: what === "PanelSummary" ? quad(ink) : corners, ink: words ? quad(ink) : what === "PDF" ? inner : corners, clip, spills, size, weight: Number(cs.fontWeight), colour: cs.color, covered: over, target: el.closest("a, button") === el ? [box.width, box.height] : null });
    };
    for (const el of film.querySelectorAll(`${part("top")} button`)) add(el, el.textContent, true, null);
    for (const el of of(film, "name")) add(el, "PanelSummary", false, null);
    // on a page of panels all scenes that have been are to be seen; else the one that is on lies over the others
    const scenes = of(film, "scene");
    const page = scenes[0].getBoundingClientRect().width < film.clientWidth - 1;
    for (const scene of scenes) {
      if (scene.dataset.play === "none" || (!page && scene.dataset.play !== "now")) continue;
      const panel = scene.querySelector(part("panel"));
      for (const el of of(scene, "line")) add(el, el.textContent, true, panel);
      for (const el of of(scene, "pdf")) add(el.querySelector("b"), "the title of the book", false, panel);
      for (const el of of(scene, "tag")) add(el, "PDF", false, panel);
      for (const name of ["word", "sfx"]) for (const el of of(scene, name)) add(el, el.textContent, false, panel);
      for (const el of of(scene, "title")) add(el, el.textContent, false, panel);
      for (const el of scene.querySelectorAll("ol li")) add(el, el.textContent.slice(1), true, panel);
      for (const el of of(scene, "action")) add(el, el.textContent, true, panel);
    }
    return { texts: out, page, wider: document.documentElement.scrollWidth > innerWidth };
  });
/** How far the corner that is furthest out lies outside of the panel, in px. */
const outside = ({ corners, clip }) =>
  Math.max(
    ...corners.flatMap(([x, y]) =>
      clip.map(([ax, ay], i) => {
        const [bx, by] = clip[(i + 1) % clip.length];
        const length = Math.hypot(bx - ax, by - ay);
        return length < 0.5 ? -Infinity : ((ay - y) * (bx - ax) + (x - ax) * (by - ay)) / length; // the corners go clockwise
      }),
    ),
  );
/** How deep two texts lie in each other, in px: the way that one would have to go to be free of the other. 0 or less: they do not touch. */
const overlap = (one, two) => {
  let least = Infinity;
  for (const shape of [one, two]) {
    for (let i = 0; i < 4; i++) {
      const [[ax, ay], [bx, by]] = [shape[i], shape[(i + 1) % 4]];
      const length = Math.hypot(bx - ax, by - ay) || 1;
      const [nx, ny] = [(by - ay) / length, (ax - bx) / length];
      const spread = (quad) => quad.map(([x, y]) => x * nx + y * ny);
      const [p, q] = [spread(one), spread(two)];
      least = Math.min(least, Math.min(Math.max(...p), Math.max(...q)) - Math.max(Math.min(...p), Math.min(...q)));
    }
  }
  return least;
};
/** How many dots of two pictures of one size are not of the same colour. An edge that is drawn a little softer does not count: WebKit does that from time to time. */
const differing = async (one, two) =>
  one.equals(two)
    ? 0
    : (await reader()).evaluate(async (shots) => {
        const [a, b] = await Promise.all(
          shots.map(async (shot) => {
            const img = Object.assign(new Image(), { src: `data:image/png;base64,${shot}` });
            await img.decode();
            const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
            const x = c.getContext("2d", { willReadFrequently: true });
            x.drawImage(img, 0, 0);
            return x.getImageData(0, 0, c.width, c.height).data;
          }),
        );
        let n = a.length === b.length ? 0 : Infinity;
        for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 40) n++;
        return n;
      }, [one.toString("base64"), two.toString("base64")]);
/**
 * For each text, the part of the ground under it (in %) against which its colour has too little contrast: 4.5, or 3 for large letters. The ground is the
 * picture of the same moment without the letters.
 */
async function weakGround(page, texts) {
  await page.evaluate(() => {
    // The first one stays: with reduced motion each change of a colour is a transition of a thousandth of a millisecond, and WebKit does not end all of
    // those when the letters come back, so that the next picture would lack some of them.
    for (const rule of ["[data-scene] *{transition:none!important}", "[data-scene] *{color:transparent!important;text-shadow:none!important}"]) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(rule);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      void document.body.offsetHeight;
    }
  });
  await sleep(60);
  const shot = (await page.screenshot({ scale: "css" })).toString("base64");
  await page.evaluate(() => void (document.adoptedStyleSheets = document.adoptedStyleSheets.slice(0, -1)));
  return (await reader()).evaluate(
    async ([shot, texts]) => {
      const img = Object.assign(new Image(), { src: `data:image/png;base64,${shot}` });
      await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: img.naturalWidth, height: img.naturalHeight });
      const x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(img, 0, 0);
      const { data, width, height } = x.getImageData(0, 0, c.width, c.height);
      const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      const light = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      return texts.map(({ ink, colour, size, weight }) => {
        const mine = light(...colour.match(/[\d.]+/g).slice(0, 3).map(Number));
        const limit = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
        let [all, weak, worst] = [0, 0, 21];
        const [[ax, ay], [bx, by], , [dx, dy]] = ink;
        for (let i = 0; i <= 60; i++) {
          for (let j = 1; j < 12; j++) {
            const [p, q] = [i / 60, j / 12];
            const [px, py] = [Math.round(ax + (bx - ax) * p + (dx - ax) * q), Math.round(ay + (by - ay) * p + (dy - ay) * q)];
            if (px < 0 || py < 0 || px >= width || py >= height) continue;
            const at = (py * width + px) * 4;
            const its = light(data[at], data[at + 1], data[at + 2]);
            const contrast = (Math.max(its, mine) + 0.05) / (Math.min(its, mine) + 0.05);
            all++;
            worst = Math.min(worst, contrast);
            if (contrast < limit) weak++;
          }
        }
        return { weak: all ? Math.round((weak / all) * 100) : 0, worst: Math.round(worst * 10) / 10, limit };
      });
    },
    [shot, texts],
  );
}
/** What somebody has to read in scene `n`, with its buttons (here without motion), and how many texts it has at least, the drawn ones too. */
const wordsOf = (n) => (n < 5 ? [LINES[n - 1], "Next", "Skip"] : [...STEPS, "Add a PDF", "Read the example first", "Close"]);
const LEAST = [6, 14, 4, 4, 7];
await part("fit", async () => {
  for (const size of SIZES) {
    const light = [];
    for (const theme of ["light", "dark"]) {
      const tab = await visit({ size, theme, reduced: true });
      const { page } = tab;
      await tab.sees(1);
      const wrong = { panels: [], cut: [], over: [], covered: [], ground: [], small: [], differs: [], scrolls: [] };
      let [count, drawn] = [0, Infinity];
      for (let n = 1; n <= 5; n++) {
        const at = `scene ${n}`;
        if (!(await tab.jump(n))) wrong.cut.push(`${at}: not reached`);
        await sleep(150);
        const shot = await page.screenshot({ path: theme === "light" ? picture(`scene-${n}-${nameOf(size)}`) : undefined });
        if (theme === "light") light.push(shot);
        else {
          const dots = await differing(shot, light[n - 1]);
          if (dots > 20) wrong.differs.push(`${at}: ${dots} dots`);
        }
        const { texts, page: ofPanels, wider } = await textsNow(page);
        if (ofPanels !== (size[0] >= 821 && size[1] >= 560)) wrong.panels.push(`${at}: ${ofPanels ? "a page of five panels" : "one scene"}`);
        if (wider) wrong.cut.push(`${at}: the page is wider than the window`);
        count += texts.length;
        const [has, least] = [texts.map((t) => t.what), wordsOf(n)];
        for (const what of least) if (!has.includes(what)) wrong.cut.push(`${at}: no "${what}"`);
        if (texts.length < LEAST[n - 1]) wrong.cut.push(`${at}: only ${texts.length} texts`);
        for (const t of texts) {
          const out = outside(t);
          if (out > 0.5 || t.spills) wrong.cut.push(`${at}: "${t.what}" ${t.spills ? "is larger than its box" : `reaches ${out.toFixed(1)} px out`}`);
          if (t.covered.length) wrong.covered.push(`${at}: "${t.what}" lies under ${[...new Set(t.covered)].join(" and ")}`);
          if (t.words && t.size < 16) wrong.small.push(`${at}: "${t.what}" ${t.size} px`);
          if (t.target && Math.min(...t.target) < 43.5) wrong.small.push(`${at}: the button "${t.what}" ${t.target.map(Math.round).join("x")}`);
          if (!t.words) drawn = Math.min(drawn, t.size);
        }
        for (let i = 0; i < texts.length; i++) {
          for (let j = i + 1; j < texts.length; j++) {
            const deep = overlap(texts[i].corners, texts[j].corners);
            if (deep > 1) wrong.over.push(`${at}: "${texts[i].what}" and "${texts[j].what}", ${deep.toFixed(1)} px`);
          }
        }
        if (theme === "light") {
          (await weakGround(page, texts)).forEach(({ weak, worst, limit }, i) => {
            // a drawn sound may lie across a line of the drawing; a sentence may not
            if (weak > (texts[i].words ? 0 : 15)) wrong.ground.push(`${at}: "${texts[i].what}": ${weak} % of its ground under ${limit}, worst ${worst}`);
          });
        }
        if (n === 5) {
          const scrolls = await page.locator('[data-scene] [data-play="now"] .introfilm-view').evaluate((el) => el.scrollHeight - el.clientHeight);
          if (scrolls > 1) wrong.scrolls.push(`${scrolls} px`);
        }
      }
      const tag = `fit, ${nameOf(size)}, ${theme}`;
      const say = (list, good) => check(!list.length, `${tag}: ${good}${list.length ? ` (${[...new Set(list)].slice(0, 6).join("; ")})` : ""}`);
      if (theme === "dark") say(wrong.differs, "at night the same pictures as by day");
      say(wrong.panels, size[0] >= 821 && size[1] >= 560 ? "one page of five panels" : "one scene fills the window");
      say(wrong.cut, `no text is cut (${count} texts)`);
      say(wrong.over, "no two texts lie over each other");
      say(wrong.covered, "and nothing lies over a text");
      if (theme === "light") say(wrong.ground, "every text stands out from its ground");
      say(wrong.small, "words of 16 px and more, buttons of 44 px and more");
      say(wrong.scrolls, "the last scene needs no scrolling");
      if (theme === "light") info(`${tag}: the smallest drawn lettering has ${drawn.toFixed(1)} px`);
      await tab.end(tag);
    }
  }
  // doubled text: the setting of a phone's browser
  for (const size of [PHONE, [320, 568], LOW]) {
    const tag = `fit, ${nameOf(size)}, doubled text`;
    const tab = await visit({ size, reduced: true });
    const { page } = tab;
    await tab.sees(1);
    const heightOf = () => page.locator('[data-play="now"] .introfilm-line').evaluate((el) => el.getBoundingClientRect().height);
    const was = await heightOf();
    await page.addStyleTag({ content: "html{-webkit-text-size-adjust:200%;text-size-adjust:200%}" });
    await sleep(300);
    const is = await heightOf();
    if (WEBKIT && is === was) {
      info(`${tag}: the WebKit of a computer does not know this setting of a phone: Chrome has to do for it`);
      await tab.end(tag);
      continue;
    }
    check(is > was * 1.3, `${tag}: the sentence grows (${Math.round(was)} to ${Math.round(is)} px high)`);
    const [cut, over] = [[], []];
    for (let n = 1; n <= 5; n++) {
      if (!(await tab.jump(n))) cut.push(`scene ${n}: not reached`);
      await sleep(150);
      await page.screenshot({ path: picture(`doubled-${n}-${nameOf(size)}`) });
      const judge = async (texts) => {
        for (const t of texts) if (outside(t) > 1 || t.spills || t.covered.length) cut.push(`scene ${n}: "${t.what}" ${t.spills ? "is larger than its box" : t.covered.length ? `lies under ${t.covered[0]}` : `reaches ${outside(t).toFixed(1)} px out`}`);
        for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) if (overlap(texts[i].corners, texts[j].corners) > 1) over.push(`scene ${n}: "${texts[i].what}" and "${texts[j].what}"`);
      };
      if (n < 5) {
        const words = (await textsNow(page)).texts.filter((t) => t.words);
        for (const what of wordsOf(n)) if (!words.some((t) => t.what === what)) cut.push(`scene ${n}: no "${what}"`);
        await judge(words);
        continue;
      }
      // the last scene may scroll: each of its words and buttons can be brought to where it is whole
      const parts = page.locator('[data-play="now"] :is(.introfilm-title, ol li, .introfilm-action)');
      const count = await parts.count();
      if (count !== 6) cut.push(`scene 5: ${count} parts, not a title, three steps and two buttons`);
      for (let i = 0; i < count; i++) {
        const what = await parts.nth(i).evaluate((el) => (el.scrollIntoView({ block: "center" }), el.textContent));
        const { texts } = await textsNow(page);
        const these = texts.filter((t) => t.what === what || t.what === what.slice(1));
        if (!these.length) cut.push(`scene 5: "${what}" is not to be found`);
        await judge(these);
        if (i === 0) for (let a = 0; a < texts.length; a++) for (let b = a + 1; b < texts.length; b++) if (texts[a].words && texts[b].words && texts[a].what !== "Close" && overlap(texts[a].corners, texts[b].corners) > 1) over.push(`scene 5: "${texts[a].what}" and "${texts[b].what}"`);
      }
      await page.screenshot({ path: picture(`doubled-5-end-${nameOf(size)}`) });
    }
    check(!cut.length, `${tag}: every sentence, step and button is whole${cut.length ? ` (${cut.slice(0, 5).join("; ")})` : ""}`);
    check(!over.length, `${tag}: and none lies over another${over.length ? ` (${over.slice(0, 5).join("; ")})` : ""}`);
    await tab.end(tag);
  }
  // a small phone on its side, under the bars of its browser: the sentence is whole, and so are the buttons (the last scene scrolls there)
  for (const size of [[568, 232], [320, 180]]) {
    const tag = `fit, ${nameOf(size)}`;
    const tab = await visit({ size, reduced: true });
    await tab.sees(1);
    const cut = [];
    for (let n = 1; n < 5; n++) {
      if (!(await tab.jump(n))) cut.push(`scene ${n}: not reached`);
      await sleep(150);
      await tab.page.screenshot({ path: picture(`very-low-${n}-${nameOf(size)}`) });
      const words = (await textsNow(tab.page)).texts.filter((t) => t.words);
      for (const what of wordsOf(n)) if (!words.some((t) => t.what === what)) cut.push(`scene ${n}: no "${what}"`);
      for (const t of words) if (outside(t) > 0.5 || t.spills || t.covered.length || t.size < 16) cut.push(`scene ${n}: "${t.what}" ${t.covered.length ? `lies under ${t.covered[0]}` : `reaches ${outside(t).toFixed(1)} px out, ${t.size} px`}`);
      for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) if (overlap(words[i].corners, words[j].corners) > 1) cut.push(`scene ${n}: "${words[i].what}" and "${words[j].what}"`);
    }
    check(!cut.length, `${tag}: the sentence and the buttons of scenes 1 to 4 are whole${cut.length ? ` (${cut.slice(0, 5).join("; ")})` : ""}`);
    await tab.end(tag);
  }
});

// ---------------------------------------------------------------------------- settings
await part("settings", async () => {
  for (const [who, me] of [["a visitor", GUEST], ["somebody who is signed in", { ...MEMBER, can_make: true }]]) {
    const tab = await visit({ path: "/settings", server: { me } });
    const { page } = tab;
    const button = page.getByRole("button", { name: "Watch the intro" });
    await button.waitFor();
    const pressed = await page.evaluate(() => performance.now());
    for (const time of ["", " and a second time"]) {
      await button.click();
      check(await tab.comesTo(1, 9000), `settings: "Watch the intro" shows it to ${who}${time}`);
      await tab.jump(5);
      await page.getByRole("button", { name: "Close" }).click();
      await tab.comesTo("page");
      await sleep(600); // (a click in the first 400 ms is not for the page: below)
      check((await focusNow(page)).text === "Watch the intro", `settings: afterwards the focus is on the button again`);
    }
    const trouble = await tab.styleTrouble(pressed);
    check(!trouble, `settings: for that no CSS file is asked for, and the film has its style from its first draw${trouble ? ` (${trouble})` : ""}`);
    check((await tab.note()) === INTRO_NOTE[1], "settings: the note is there: it does not come over the feed as well");
    checkAll(await liveChecks(page, `settings, ${who}`));
    await tab.go("/feed");
    await sleep(2000);
    check(same(await tab.phases(), ["page"]), `settings: and the feed of ${who} has none`);
    await tab.end(`settings, ${who}`);
  }
  {
    // there the film goes back to its button: a press in the first moment does not open it again, a key does
    const tab = await visit({ path: "/settings" });
    const { page } = tab;
    const button = page.getByRole("button", { name: "Watch the intro" });
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    let gap = Infinity;
    for (let i = 0; i < 5 && gap > 390; i++) {
      if ((await tab.now()) === "page") await button.click();
      await tab.comesTo(1, 9000);
      await page.evaluate(() => window.addEventListener("keydown", (e) => e.key === "Escape" && (window.__escaped = performance.now()), { capture: true, once: true }));
      await page.keyboard.press("Escape");
      await sleep(80);
      await tab.press(box.x + box.width / 2, box.y + box.height / 2);
      gap = (await clicksOf(tab)).at(-1) - (await page.evaluate(() => window.__escaped));
      await sleep(1200);
    }
    check(gap < 390 && (await tab.now()) === "page", `settings: a click on the button ${Math.round(gap)} ms after Escape is not for it`);
    await button.click();
    check(await tab.comesTo(1, 9000), "settings: a later one is");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await sleep(1500);
    check((await tab.now()) === 1, "settings: and Enter is at once: the focus is on the button");
    await tab.end("settings: a quick press");
  }
  for (const [who, me] of [["a visitor while making is closed", { ...GUEST, making: "owner" }], ["a visitor while signing up is closed", { ...GUEST, signup: "owner" }], ["somebody who is signed in, while making is closed", { ...MEMBER, making: "owner" }]]) {
    const tab = await visit({ path: "/settings", server: { me } });
    await tab.page.locator("#about").waitFor();
    await sleep(1500);
    const about = await tab.page.locator("#about").textContent();
    check(about.length > 20 && !about.includes("Watch the intro") && !filmFilesOf(tab).length, `settings: ${who}: the film is not offered`);
    await tab.end(`settings: ${who}`);
  }
  const tab = await visit({ path: "/settings", server: { file: (url) => (isOneOf(film.pictures)(url) ? "lost" : 0) } });
  const { page } = tab;
  const button = page.getByRole("button", { name: "Watch the intro" });
  await button.click();
  const problem = page.getByRole("alert").filter({ hasText: "The intro could not be loaded. Try again." });
  const told = await problem.waitFor({ timeout: 9000 }).then(() => true, () => false);
  check(told && !(await tab.phases()).some((p) => typeof p === "number"), "settings: a film that does not come: the page says so, and shows no part of it");
  check((await tab.note()) === null, "settings: and there is no note");
  tab.server.file = () => 0;
  await button.click();
  check(await tab.sees(1, 9000), "settings: the next press tries again, and there it is");
  await tab.end("settings: a lost film");
});

// ---------------------------------------------------------------------------- stack
await part("stack", async () => {
  const live = await fetch(`${API}/feed`).then((r) => r.json(), () => null);
  if (!live?.items?.length) return check(false, `stack: ${API}/feed has no manga: start the stack and seed the state done (README.md)`);
  const me = await fetch(`${API}/auth/me`).then((r) => r.json());
  if (me.making !== "open" || me.signup !== "open") return check(false, "stack: a visitor cannot make a manga on this server, so there is no film: start it with MAKING=open and open sign-up (README.md)");
  for (const size of [WIDE, PHONE]) {
    const at = `stack, ${nameOf(size)}`;
    const tab = await visit({ size, path: "/", stack: true });
    const { page } = tab;
    await tab.sees(5, 40_000);
    const phases = await tab.phases();
    const log = await tab.log();
    check(same(phases, ["page", "paper", 1, 2, 3, 4, 5]), `${at}: a visitor opens / and the film plays over the real feed to its end, in ${seconds(cameAt(log, 5) - cameAt(log, 1))} s (${phases.join(", ")})`);
    const behind = await page.evaluate(() => ({ art: !!document.querySelector("[data-slot] article svg"), inert: !!document.querySelector("main").closest("[inert]") || !!document.querySelector("main[inert]") }));
    check(behind.art && behind.inert, `${at}: the feed behind it is loaded already, and out of reach`);
    const ways = await page.locator("[data-scene] a").allTextContents();
    const samples = await fetch(`${API}/samples`).then((r) => r.json());
    const wanted = ["Add a PDF", samples.some((s) => s.id === sample.id && s.installed) && "Read the example first"].filter(Boolean);
    check(same(ways, wanted), `${at}: its buttons are the ones that this server has a way for (${ways.join(", ") || "none"})`);
    await page.getByRole("button", { name: "Close" }).click();
    await tab.comesTo("page");
    const card = page.locator("[data-slot] article:not([inert])").first();
    check((await card.textContent()).includes(live.items[0].title), `${at}: the feed is there, with ${live.items[0].title}`);
    checkAll(await liveChecks(page, at));
    await page.keyboard.press("ArrowRight");
    const follows = await page.waitForFunction((id) => location.search.includes(`book=${id}`) && location.search.includes("page=2"), live.items[0].book_id, { timeout: 5000 }).then(() => true, () => false);
    check(follows, `${at}: and goes on: its page turns, and the address follows (${new URL(page.url()).search})`);
    await tab.go("/");
    await sleep(2500);
    check(same(await tab.phases(), ["page"]), `${at}: the next visit has no film`);
    await tab.end(at);
  }
  {
    // a manga that somebody was sent, and from there to the feed
    const tab = await visit({ path: `/m/${HAPPY}`, stack: true });
    const link = tab.page.getByRole("link", { name: "Go to the feed" });
    await link.waitFor();
    await sleep(2500);
    check(same(await tab.phases(), ["page"]) && (await tab.note()) === null, "stack: a link to a manga (/m/...): no film over it, and no note");
    await link.click();
    check(await tab.sees(1, 15_000), "stack: from there to the feed: there it comes");
    await tab.end("stack: a manga that was sent");
  }
  {
    const tab = await visit({ stack: true, as: "member" });
    await tab.page.locator("[data-slot] svg").first().waitFor();
    await sleep(2500);
    check(!(await tab.phases()).some((p) => typeof p === "number") && (await tab.note()) === INTRO_NOTE[1] && !filmFilesOf(tab).length, "stack: somebody who is signed in: no film, nothing of it is loaded, and the note is there");
    await tab.end("stack: signed in");
  }
});

// ---------------------------------------------------------------------------- wire
await part("wire", async () => {
  if (WEBKIT) return info("wire: only Chrome says how many bytes came: run it there");
  /** Every file and answer of our site in one visit, with what came over the wire for it. */
  const weigh = async (how) => {
    const tab = await visit({ ...how, go: false });
    const cdp = await tab.ctx.newCDPSession(tab.page);
    await cdp.send("Network.enable");
    const [urls, bytes] = [new Map(), new Map()];
    cdp.on("Network.requestWillBeSent", (e) => urls.set(e.requestId, e.request.url));
    cdp.on("Network.loadingFinished", (e) => {
      const url = urls.get(e.requestId);
      // a file that is asked for twice comes once from the wire: only here, where the requests go through this script, the browser keeps none
      if (url?.startsWith(WEB)) bytes.set(url, Math.max(bytes.get(url) ?? 0, e.encodedDataLength));
    });
    await tab.go("/feed");
    if (how.seen) await tab.page.locator("[data-slot] svg").first().waitFor();
    else await tab.sees(5, 30_000);
    await sleep(3000);
    await tab.end("wire");
    return bytes;
  };
  const [first, seen] = [await weigh({}), await weigh({ seen: true })];
  const kindOf = (url) => {
    const { pathname } = new URL(url);
    return /\.webp$/.test(pathname) ? "pictures" : /\/fonts\//.test(pathname) ? "lettering" : /\.css$/.test(pathname) ? "style" : /\.js$/.test(pathname) ? "script" : "pages";
  };
  const more = [...first].filter(([url]) => !seen.has(url));
  const kinds = {};
  for (const [url, n] of more) kinds[kindOf(url)] = (kinds[kindOf(url)] ?? 0) + n;
  const sum = more.reduce((all, [, n]) => all + n, 0);
  check(kinds.pictures > 0 && kinds.script > 0 && !kinds.style, `wire: the pictures and the script of the film were weighed, and no style came for it${kinds.style ? ` (${kinds.style} bytes)` : ""}`);
  check(sum <= WIRE, `wire: a first visitor loads ${(sum / 1000).toFixed(1)} kB for the film, at most ${WIRE / 1000} (${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${kind} ${(n / 1000).toFixed(1)}`).join(", ")})`);
  const others = [...seen.keys()].filter((url) => film.files.has(withoutQuery(url)));
  check(!others.length, `wire: whoever has the note loads nothing of it${others.length ? ` (${others.join(", ")})` : ""}`);
});

// ---------------------------------------------------------------------------- strip: no check
await part("strip", async () => {
  for (const size of [WIDE, PHONE, LOW]) {
    const tab = await visit({ size });
    await tab.sees(1);
    const shots = [];
    while (shots.length < 80) {
      const now = await tab.page.evaluate(() => ({ t: performance.now(), log: window.__log }));
      const scene = now.log.at(-1).see;
      const since = now.t - cameAt(now.log, scene);
      if (scene === 5 && since > 1500) break;
      shots.push({ scene, since, png: (await tab.page.screenshot({ scale: "css" })).toString("base64") });
      await sleep(120);
    }
    await tab.end("strip");
    const sheet = await browser.newPage({ viewport: { width: size[0] < 500 ? 1800 : 2000, height: 600 } });
    for (let n = 1; n <= 5; n++) {
      const some = shots.filter((s) => s.scene === n);
      await sheet.setContent(`<body style="margin:8px;background:#888;display:flex;flex-wrap:wrap;gap:8px;font:14px sans-serif">${some.map((s) => `<div>${Math.round(s.since)} ms<br><img style="width:${size[0] < 500 ? 210 : 480}px;display:block" src="data:image/png;base64,${s.png}"></div>`).join("")}`);
      writeFileSync(picture(`strip-${n}-${nameOf(size)}`), await sheet.screenshot({ fullPage: true }));
    }
    await sheet.close();
    info(`strip, ${nameOf(size)}: ${shots.length} pictures`);
  }
});

// ---------------------------------------------------------------------------- the end
console.log("");
check(!clean.length, `${visits} visits: nothing is asked of another host, nothing is written, the note stays in the browser, no error on a page, no violation of the policy${clean.length ? ` (${clean.length}: ${[...new Set(clean)].slice(0, 6).join(" | ")})` : ""}`);
await helper?.close();
await browser.close();
const bad = results.filter((good) => !good).length;
const passed = results.length - bad;
console.log(`\n${bad || passed < 2 ? "FAILED" : "PASSED"}: ${passed} ok, ${bad} failed. Pictures: ${OUT}`);
process.exit(bad || passed < 2 ? 1 : 0);
