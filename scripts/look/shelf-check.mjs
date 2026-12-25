// The shelf, in Chrome and in WebKit: the lamp, the plate, the light, the empty wall and the key hints. Run against the fixture stack
// (README.md in this folder, with MAKING=owner), seeded `done --with-saves`. From the repo root:
//   node scripts/look/shelf-check.mjs [--browser chrome|webkit] [--who guest,member,owner] [--theme light,dark]
//     [--widths 360,390,820,821,900,1024,1180,1280,1281,1366,1440,1920] [--scale <n>] [--height <px>] [--scrollbar <px>]
//     [--require-lamp] [--cpu <n>] [--measure] [--out <dir>]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (default folder of --out).
// WebKit needs PLAYWRIGHT_BROWSERS_PATH (the folder the WebKit download was put in), else the script stops with one line.
//
// For every person, theme and width (the window is 844 high up to 820 px wide, else 900; --height sets one height for all) it opens
// `/shelf` and checks:
//   - the shelf is there: exactly the books the seed gives that person (a guest the one public manga, a member the one they saved, the owner
//     their two; the Add a book slot is not a book), at least one spine title on screen, and the first plate says "Made by you" for the owner,
//     "Saved from the feed" for a member and "Public manga" for a guest;
//   - the lamp's box and the plate's box do not overlap (the plate is what ChapterLabel paints: its ink plate and its slash). The
//     public shelf's plate is not shown up to 820 px (its h1 says it); there is then nothing to cover. A missing lamp box is a FAIL
//     in both themes once the lamp is a button (`button[data-lamp]`);
//   - from 821 px the page must not scroll (a page that scrolls there is a FAIL, the band could not be measured), but the owner's below
//     1281 px, where the title column stands above the two rows of the stand; when it does not scroll, innerHeight minus the stand's bottom is
//     at most 48 px (the wall fills the window);
//   - from 1281 px: the key-hint column and every kbd and word in it end at least 24 px inside documentElement.clientWidth, start inside
//     it, and no ancestor with overflow cuts them (--scrollbar draws a classic scroll bar of that width, so the page is narrower than
//     the window; --scale sets the device scale factor, Safari at 75 % zoom on a 2x screen is 1.5);
//   - shelfChecks (kit.mjs): spine titles whole or ending in an ellipsis, "Room for more" 120 to 260 px;
//   - the light (Chrome, dark, scale 1): the mean luminance (in linear light) of an 80 x 30 crop of wall right under the bulb over a 30 x 30
//     crop of wall at the stand's far end (the end farther from the bulb, inside the upright), at the same height, is at least 3 from
//     821 px and 2.5 up to 820. The crops are cut from a screenshot and decoded through a canvas, as compare-shots.mjs does. For that
//     one screenshot the row of volumes and the plate are hidden, so a spine can never be read as wall (on a phone the books fill the
//     far end at the lamp's height); a crop outside the window, on an upright, or down on the first plank is a FAIL. Because that hides
//     what a person sees, the script also works out how much of the crop under the bulb the books and the plate cover in the real layout:
//     from 821 px up more than half covered is a FAIL (up to 820 px it is only printed).
// A check that finds nothing to measure (no stand, no lamp, no key column, an empty crop) is a FAIL, never a pass, and a kind of check that
// ran zero times in the whole run is a FAIL too.
//
// The middle of the wall (run by default, whatever --widths says): at 1920x1200, 1440x900, 1300x1000, 1100x1000 and 821x1180, for all three
// and for the owner's first-run page (GET /books answered with no book, and GET /status as a real server with a key answers; then the
// same with no key, so the notice above the stand shows), light and dark, the free space above the shelves (the inner top edge to the
// first plate) and below them (the last plank's shadow to the inner bottom edge) differ by at most 2 px (shelves pushed down a wall that
// has no room for that fail too); the lamp keeps its place over the first section; its cord is one line from the
// inner top edge to the cap; and the light's cone starts at the bulb.
//
// The tag and the lamp (run by default): a guest and a member at 1440x900 and 1440x1100, light and dark, with one book on the stand and then
// with six (copies, made in the browser). Each spine is hovered and focused: its tag must not cross the lamp's own drawing (cord, cap, shade, bulb; not its glow or rays) and
// must stay inside the stand.
//
// Nothing moves (run by default, at 1920x1200, 1440x900, 1100x1000 and 390x844), with what this browser saw last stored as the app stores it
// (lib/view.ts): the first plank, the plate and the lamp stand within 1 px of where the loading view put them when the shelf arrives with one,
// two or three rows (owner; the books are copied in the answer to GET /books, in the browser), when a member's saved manga arrive, and when the
// public shelf arrives empty (guest); a shelf that could not load holds them in the same place on the stand; the second row that answers a
// second later than the first, with volumes, with none or not at all, moves nothing that was there; and the first run of a member who can make
// manga stands within 4 px of its loading view.
//
// The lamp (Chrome, from the night lamp on; skipped with one line while no `button[data-lamp]` is on the page, a FAIL with --require-lamp,
// and a lamp in the stand that is not a button is reported once per run): the button's name, size, Tab focus ring, the switch with and
// without reduced motion, two more Enters during the reveal, the animations' length, a picture at 250 ms of the reveal (in --out), the
// Look choice on /settings and the browser-bar colour after a client move there. The Enter reads: after the click the script waits (up
// to 2 s) for the new theme, the new name and data-theme-switch="reveal" together, then presses Enter twice and reads the page after
// each press. The page's animations run at a tenth of their speed (CDP) from before the click to the end of those reads, so a slow Mac
// does not turn the 500 ms reveal into a false FAIL (when the slowdown cannot be set the case runs at full speed and says so in an info
// line). If a press still lands after the reveal is over, nothing is kept from that try but its info lines and its FAIL lines turned into
// info, and the case runs once more in a fresh context (twice "late" is a FAIL). A changed theme or a reveal cleared by a press is a FAIL
// at once. A MutationObserver on <html>, set before the click, must count exactly one change of data-theme after the reveal and 1.2 s more.
// A held Enter (first press, then repeats for 1.5 s, with and without reduced motion) must change data-theme exactly once. With two pages
// of one context, a click in A changes data-theme, the lamp's name and the browser-bar meta in B once and at once, and B's next click goes
// the right way. And with A on a book page (no lamp there), a click in B changes A's data-theme and its first theme-color meta once and
// at once, and they (and A's lamp's name) are still right after A makes a client move to `/shelf`.
// --cpu <n> slows the CPU of that case n times (Chrome): the case must pass with it too.
//
// --measure prints, for each page, the boxes of the lamp, the plate, the stand and the key column, the light ratio, and the computed widths
// of `main`, its head and the key column with its grid tracks (these also tell why a column is cut in one browser and not in the other).
//
// Safety: every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the run.
// The rule is on the context before any page exists. Nothing here presses anything that writes.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { webkit } = require("playwright-core");
import { signInAs } from "./session.mjs";
import { shelfChecks, launchChrome, untilClosed } from "./kit.mjs";

const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const DEFAULT_WIDTHS = [360, 390, 820, 821, 900, 1024, 1180, 1280, 1281, 1366, 1440, 1920];
const PEOPLE = ["guest", "member", "owner"];
const THEMES = ["light", "dark"];
const TITLE = { guest: "Public manga", member: "Saved from the feed", owner: "Made by you" };
/** The books each person sees on the shelf of the seed (the Add a book slot is not a book). */
const BOOKS = { guest: 1, member: 1, owner: 2 };

// ---------------------------------------------------------------------------- arguments
const stop = (line) => {
  console.error(line);
  console.log("SOME CHECKS FAILED");
  process.exit(2);
};
const argv = process.argv.slice(2);
const FLAGS = new Set(["browser", "who", "theme", "widths", "out", "scale", "height", "scrollbar", "cpu"]);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--measure" || a === "--require-lamp") continue;
  if (!a.startsWith("--") || !FLAGS.has(a.slice(2))) stop(`shelf-check: I do not know "${a}".`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) stop(`shelf-check: ${a} needs a value.`);
  i++;
}
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? null : argv[i + 1];
};
const list = (name, all, parse = (x) => x) => {
  const v = opt(name);
  if (v === null) return all;
  const out = v.split(",").map((x) => x.trim()).filter(Boolean).map(parse);
  if (!out.length) stop(`shelf-check: --${name} names nothing.`);
  return out;
};
const BROWSER = opt("browser") ?? "chrome";
if (BROWSER !== "chrome" && BROWSER !== "webkit") stop(`shelf-check: --browser is chrome or webkit, not "${BROWSER}".`);
const WHO = list("who", PEOPLE);
for (const w of WHO) if (!PEOPLE.includes(w)) stop(`shelf-check: --who takes guest, member or owner, not "${w}".`);
const THEME = list("theme", THEMES);
for (const t of THEME) if (!THEMES.includes(t)) stop(`shelf-check: --theme takes light or dark, not "${t}".`);
const WIDTHS = list("widths", DEFAULT_WIDTHS, (x) => (/^\d+$/.test(x) ? Number(x) : NaN));
for (const w of WIDTHS) if (!(w >= 320 && w <= 3000)) stop("shelf-check: --widths takes whole widths from 320 to 3000.");
const MEASURE = argv.includes("--measure");
const REQUIRE_LAMP = argv.includes("--require-lamp");
const num = (name, fallback, inRange) => {
  const v = opt(name);
  if (v === null) return fallback;
  if (!/^\d+(\.\d+)?$/.test(v) || !inRange(Number(v))) stop(`shelf-check: --${name} "${v}" is not a number in range.`);
  return Number(v);
};
/** --scale: the device scale factor (Safari at 75 % zoom on a 2x screen is 1.5); --height: one window height for every width; --scrollbar: a classic bar of this many px. */
const SCALE = num("scale", 1, (n) => n >= 0.5 && n <= 4);
const HEIGHT = num("height", null, (n) => n >= 400 && n <= 3000);
const SCROLLBAR = num("scrollbar", 0, (n) => n <= 40);
/** --cpu: slow the CPU of the lamp's switch case by this factor (Chrome only), to see that a slow machine does not fail it. */
const CPU = num("cpu", 1, (n) => n >= 1 && n <= 20);
const heightFor = (w) => HEIGHT ?? (w <= 820 ? 844 : 900);
const OUT = resolve(opt("out") ?? join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "shelf"));
mkdirSync(OUT, { recursive: true });
if (BROWSER === "webkit" && !process.env.PLAYWRIGHT_BROWSERS_PATH) stop("shelf-check: WebKit needs PLAYWRIGHT_BROWSERS_PATH set to the folder that holds webkit-2203 (see scripts/look/README.md).");

// ---------------------------------------------------------------------------- results
const results = [];
const attempts = [];
const fail = (m) => results.push("FAIL " + m);
const ok = (m) => results.push("ok   " + m);
const info = (m) => results.push("info " + m);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
/** How many times each kind of check could run (a kind that never ran is a FAIL at the end). */
const ran = { shelf: 0, overlap: 0, band: 0, keys: 0, titles: 0, light: 0, middle: 0, steady: 0, tag: 0 };
/** The "not a button" FAIL is printed once per run. */
let notButtonSaid = false;
const R = (r) => (r ? `${r.l},${r.t} ${r.w}x${r.h}` : "none");

// ---------------------------------------------------------------------------- browser
let browser;
try {
  browser = BROWSER === "webkit" ? await webkit.launch({ headless: true }) : await launchChrome();
} catch (e) {
  stop(`shelf-check: ${BROWSER} did not start: ${String(e.message).split("\n")[0]}`);
}
// The light is decoded in Chrome only (the brief's measure); one extra blank page of the same browser does it.
const decoder = BROWSER === "chrome" ? await browser.newPage() : null;
if (decoder) await decoder.setContent("<!doctype html><title>decode</title>");

/** For route.fetch: the server may close a connection that waited, just as it is used again (ECONNRESET). */
const AGAIN = { maxRetries: 3 };

/** `seen`: what the app stored about this person's last visit (lib/view.ts). */
async function openContext(w, { theme, who, reduced = "no-preference", seen = {} }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: heightFor(w) }, colorScheme: theme, reducedMotion: reduced, deviceScaleFactor: SCALE, serviceWorkers: "block" });
  // nothing but GET and HEAD leaves the browser, to any host
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD") fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      attempts.push(`${req.method()} ${req.url()}`);
      fail(`a ${req.method()} was attempted (aborted): ${req.url()}`);
      return route.abort();
    }
    return route.continue();
  });
  await signInAs(ctx, who);
  // the choice is stored, so data-theme is set before the first paint, the way a person's own choice is
  await ctx.addInitScript((items) => {
    try {
      for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
    } catch {}
  }, { "ps-theme": theme, ...seen });
  // a classic scroll bar that takes room from the window (Chrome and WebKit both draw one for this style, whatever the system setting)
  if (SCROLLBAR > 0) {
    await ctx.addInitScript((px) => {
      document.addEventListener("DOMContentLoaded", () => {
        const st = document.createElement("style");
        st.textContent = `html{overflow-y:scroll}html::-webkit-scrollbar{width:${px}px;background:#ccc}html::-webkit-scrollbar-thumb{background:#888}`;
        document.head.appendChild(st);
      });
    }, SCROLLBAR);
  }
  return ctx;
}

/** Opens `/shelf` and waits for the shelf of this person: the plate with its title and one book (not the Add a book slot). Returns false (after a FAIL) when it never shows. */
async function openShelf(page, tag, who) {
  await page.goto(`${WEB}/shelf`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(
      (title) => !!document.querySelector('[data-stand] [data-stop]:not([data-stop="add"])') && (document.querySelector("[data-stand] [data-plate-row]")?.textContent ?? "").includes(title),
      TITLE[who],
      { timeout: 30000 },
    );
  } catch {
    fail(`${tag}: the shelf did not show "${TITLE[who]}" with a book within 30 s`);
    return false;
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  return true;
}

/** Everything measured on the page in one pass (rects in CSS px, one decimal). */
function measure(page) {
  return page.evaluate(() => {
    const rect = (el) => {
      if (!el || !el.getClientRects().length) return null;
      const r = el.getBoundingClientRect();
      const n = (x) => Math.round(x * 10) / 10;
      return { l: n(r.left), t: n(r.top), r: n(r.right), b: n(r.bottom), w: n(r.width), h: n(r.height) };
    };
    const union = (els) => {
      const rs = els.map(rect).filter(Boolean);
      if (!rs.length) return null;
      const l = Math.min(...rs.map((r) => r.l));
      const t = Math.min(...rs.map((r) => r.t));
      const r = Math.max(...rs.map((x) => x.r));
      const b = Math.max(...rs.map((x) => x.b));
      return { l, t, r, b, w: Math.round((r - l) * 10) / 10, h: Math.round((b - t) * 10) / 10 };
    };
    const de = document.documentElement;
    const stand = document.querySelector("[data-stand]");
    const lamp = stand?.querySelector("[data-lamp]") ?? null;
    const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const wrap = stand?.querySelector("[data-plate-row]") ?? null;
    // the plate is what ChapterLabel paints: the children of its label (the ink plate and the slash)
    const label = wrap?.firstElementChild ?? null;
    const plate = label ? union(Array.from(label.children)) : null;
    // the bulb: the ellipse of the lamp's drawing when it has one, else the lamp's own box
    const bulbEl = lamp?.querySelector("ellipse") ?? null;
    const lampAll = lamp ? union([lamp, ...Array.from(lamp.querySelectorAll("*"))]) : null;
    // the key column: the parent of the last kbd (the Esc key), a grid of the keys and their words
    const kbds = Array.from(document.querySelectorAll("main kbd")).filter((k) => k.getClientRects().length);
    const keysEl = kbds.length ? kbds[kbds.length - 1].parentElement : null;
    // an ancestor whose overflow cuts the element's box (the page itself scrolls, so the root is left out)
    const cutBy = (el) => {
      const r = el.getBoundingClientRect();
      for (let a = el.parentElement; a && a !== de; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
        const ar = a.getBoundingClientRect();
        const left = ar.left + a.clientLeft;
        const right = left + a.clientWidth;
        if (cs.overflowX !== "visible" && (r.right > right + 0.5 || r.left < left - 0.5)) return `${a.tagName.toLowerCase()}.${String(a.className).split(" ")[0]} (overflow-x ${cs.overflowX}, its box ends at ${Math.round(right * 10) / 10})`;
      }
      return null;
    };
    const keyParts = keysEl ? [keysEl, ...Array.from(keysEl.querySelectorAll("*"))].filter((e) => e.getClientRects().length) : [];
    const cut = keyParts.map(cutBy).find(Boolean) ?? null;
    const maxRight = keyParts.length ? Math.max(...keyParts.map((e) => e.getBoundingClientRect().right)) : null;
    const minLeft = keyParts.length ? Math.min(...keyParts.map((e) => e.getBoundingClientRect().left)) : null;
    const cs = (el) => (el ? getComputedStyle(el) : null);
    const main = document.querySelector("main");
    const head = keysEl?.parentElement ?? null;
    const spines = Array.from(stand?.querySelectorAll("[data-stop]") ?? []).map(rect).filter(Boolean);
    const books = Array.from(stand?.querySelectorAll('[data-stop]:not([data-stop="add"])') ?? []).filter(visible).length;
    const titles = Array.from(stand?.querySelectorAll('[data-part="title"]') ?? []).filter(visible).length;
    return {
      vw: de.clientWidth,
      iw: innerWidth,
      ih: innerHeight,
      scrollH: de.scrollHeight,
      scrollW: de.scrollWidth,
      scrolls: de.scrollHeight > innerHeight + 1,
      theme: de.getAttribute("data-theme"),
      stand: rect(stand),
      standPlate: stand?.getAttribute("data-plate") ?? null,
      volumes: books,
      titles,
      lampIsButton: lamp ? lamp.tagName === "BUTTON" : null,
      sbar: innerWidth - de.clientWidth,
      spines,
      lampButton: !!document.querySelector("button[data-lamp]"),
      lamp: rect(lamp),
      lampAll,
      bulb: bulbEl ? rect(bulbEl) : rect(lamp),
      plate,
      plateText: (wrap?.textContent ?? "").trim(),
      plateShown: !!wrap && wrap.getClientRects().length > 0,
      keys: rect(keysEl),
      keyCount: kbds.length,
      keyMaxRight: maxRight === null ? null : Math.round(maxRight * 10) / 10,
      keyMinLeft: minLeft === null ? null : Math.round(minLeft * 10) / 10,
      keyCut: cut,
      sizes: {
        main: main ? { w: rect(main)?.w, display: cs(main).display, direction: cs(main).flexDirection, wrap: cs(main).flexWrap, gap: cs(main).columnGap, padding: cs(main).paddingLeft + "/" + cs(main).paddingRight } : null,
        head: head ? { w: rect(head)?.w, flex: cs(head).flex, display: cs(head).display } : null,
        keys: keysEl ? { w: rect(keysEl)?.w, display: cs(keysEl).display, tracks: cs(keysEl).gridTemplateColumns, minW: cs(keysEl).minWidth, justify: cs(keysEl).justifyItems } : null,
        scrollbar: innerWidth - de.clientWidth,
      },
    };
  });
}

const overlap = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/** The light: the crops, then their mean luminance from a screenshot of the window. */
async function lightRatio(page, m) {
  const crop = (x, y, w, h) => ({ l: Math.round(x), t: Math.round(y), r: Math.round(x) + w, b: Math.round(y) + h, w, h });
  if (!m.lamp || !m.bulb || !m.stand || !m.lampAll) return { problem: "no lamp or stand to measure from" };
  const bulbX = m.bulb.l + m.bulb.w / 2;
  const top = Math.ceil(m.lampAll.b) + 2;
  // the uprights: 15 px, 11 on a phone. Beside one (a lone saved row on a phone) the crop under the bulb is narrower, and still as wide as the cone there
  const upright = m.iw <= 820 ? 11 : 15;
  const half = Math.max(20, Math.floor(Math.min(40, bulbX - m.stand.l - upright, m.stand.r - upright - bulbX)));
  const a = crop(bulbX - half, top, 2 * half, 30);
  // the far end of the stand: the side farther from the bulb, inside the upright and a little more
  const right = bulbX - m.stand.l <= m.stand.r - bulbX;
  const b = crop(right ? m.stand.r - upright - 12 - 30 : m.stand.l + upright + 12, top, 30, 30);
  const bounds = { l: m.stand.l + upright, r: m.stand.r - upright };
  // the first plank starts where the first row's spines end
  const plank = m.spines.length ? Math.min(...m.spines.map((r) => r.b)) : Infinity;
  const where = `under the bulb ${R(a)}, far end ${R(b)}`;
  for (const [name, c] of [["the crop under the bulb", a], ["the crop at the far end", b]]) {
    if (c.l < 0 || c.t < 0 || c.r > m.iw || c.b > m.ih) return { problem: `${name} is outside the window (${where})` };
    if (c.l < bounds.l || c.r > bounds.r) return { problem: `${name} reaches the upright (${where})` };
    if (c.b > plank) return { problem: `${name} reaches the first plank, which starts at ${plank} (${where})` };
  }
  if (overlap(a, b)) return { problem: `the two crops overlap (${where})` };
  // how much of the crop under the bulb the books and the plate cover in the real layout (the screenshot below hides them to read the wall)
  const area = (r) => Math.max(0, r.r - r.l) * Math.max(0, r.b - r.t);
  const cut = (p, q) => ({ l: Math.max(p.l, q.l), t: Math.max(p.t, q.t), r: Math.min(p.r, q.r), b: Math.min(p.b, q.b) });
  const covered = [...m.spines, ...(m.plate ? [m.plate] : [])].reduce((sum, r) => sum + area(cut(a, r)), 0) / area(a);
  // wall only: the row of volumes (with the Add a book slot and the bookend) and the plate are hidden for the screenshot
  const hide = await page.evaluate(() => {
    const els = [document.querySelector("[data-stand] [data-stop]")?.parentElement, document.querySelector("[data-stand] [data-plate-row]")].filter(Boolean);
    window.__hidden = els.map((e) => [e, e.style.visibility]);
    for (const e of els) e.style.visibility = "hidden";
    return els.length;
  });
  if (hide !== 2) return { problem: `could not hide the volumes and the plate (${hide} of 2 found)` };
  let png;
  try {
    png = await page.screenshot({ animations: "disabled", caret: "hide" });
  } finally {
    await page.evaluate(() => {
      for (const [e, v] of window.__hidden ?? []) e.style.visibility = v;
    });
  }
  const got = await decoder.evaluate(
    async ([b64, crops]) => {
      const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error("decode failed"));
        i.src = "data:image/png;base64," + b64;
      });
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(img, 0, 0);
      const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return {
        size: [img.naturalWidth, img.naturalHeight],
        means: crops.map((r) => {
          const d = x.getImageData(r.l, r.t, r.w, r.h).data;
          let gamma = 0;
          let linear = 0;
          const n = d.length / 4;
          for (let i = 0; i < d.length; i += 4) {
            gamma += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
            linear += 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
          }
          return { n, gamma: gamma / n, linear: linear / n };
        }),
      };
    },
    [png.toString("base64"), [a, b]],
  );
  if (got.size[0] !== m.iw || got.size[1] !== m.ih) return { problem: `the picture is ${got.size.join("x")}, not the window ${m.iw}x${m.ih} (${where})` };
  const [ma, mb] = got.means;
  if (!ma.n || !mb.n || !(mb.gamma > 0) || !(mb.linear > 0)) return { problem: `a crop is empty or black (${where})` };
  return { gamma: ma.gamma / mb.gamma, linear: ma.linear / mb.linear, a, b, png, where, covered };
}

// ---------------------------------------------------------------------------- the shelf, per person, theme and width
const wantBand = WIDTHS.some((w) => w >= 821);
const wantKeys = WIDTHS.some((w) => w >= 1281);
if (BROWSER === "chrome" && THEME.includes("dark") && SCALE !== 1) results.push("info the light is measured at scale 1 only (--scale is " + SCALE + "), so it is skipped");
const wantLight = BROWSER === "chrome" && THEME.includes("dark") && SCALE === 1;

for (const who of WHO) {
  for (const theme of THEME) {
    const ctx = await openContext(WIDTHS[0], { theme, who });
    const page = await ctx.newPage();
    for (const w of WIDTHS) {
      const tag = `${BROWSER} ${who} ${theme} ${w}`;
      await page.setViewportSize({ width: w, height: heightFor(w) });
      if (!(await openShelf(page, tag, who))) continue;
      const m = await measure(page);
      ran.shelf++;
      check(m.theme === theme, `${tag}: <html data-theme> is "${m.theme}" (wanted "${theme}")`);
      check(!!m.stand && m.volumes === BOOKS[who], `${tag}: the stand holds ${m.volumes} book(s) (the seed gives ${who} ${BOOKS[who]}; the Add a book slot is not counted)`);
      check(m.titles >= 1, `${tag}: ${m.titles} spine title(s) on screen (at least 1)`);

      // the lamp and the plate
      const lampDrawn = !!m.lamp;
      const lampDue = theme === "dark" || m.lampButton;
      const plateHiddenByDesign = !m.plateShown && m.standPlate === "wide" && w <= 820;
      if (m.lamp && m.lampIsButton === false && REQUIRE_LAMP && !notButtonSaid) {
        notButtonSaid = true;
        fail(`${tag}: the lamp in the stand is not a button (--require-lamp): an <svg> hook is not the lamp control (said once; the same holds at every width)`);
      }
      if (!m.plate && !plateHiddenByDesign) fail(`${tag}: no plate on the shelf (text "${m.plateText}", shown ${m.plateShown})`);
      else if (!lampDrawn && lampDue) {
        ran.overlap++;
        fail(`${tag}: no lamp box on the page (the lamp is due: ${theme === "dark" ? "dark theme" : "a lamp button is on the page"})`);
      } else if (!lampDrawn) info(`${tag}: the lamp is not drawn by day yet; nothing to overlap`);
      else if (m.lamp.w < 40 || m.lamp.h < 40) {
        ran.overlap++;
        fail(`${tag}: the lamp's box is only ${m.lamp.w}x${m.lamp.h} (at least 40x40), so it covers nothing by being nothing`);
      } else if (plateHiddenByDesign) {
        ran.overlap++;
        ok(`${tag}: the plate is not shown up to 820 px on the public shelf; the lamp ${R(m.lamp)} covers nothing`);
      } else {
        ran.overlap++;
        check(!overlap(m.lamp, m.plate), `${tag}: the lamp ${R(m.lamp)} and the plate "${m.plateText}" ${R(m.plate)} ${overlap(m.lamp, m.plate) ? "OVERLAP" : "do not overlap"}`);
      }

      // the empty band under the stand (from 821 px, when the page does not scroll)
      if (w >= 821) {
        if (m.scrolls && who === "owner" && w < 1281) info(`${tag}: the title column and two rows are higher than the window (${m.scrollH} px in ${m.ih} px)`);
        else if (m.scrolls) fail(`${tag}: the page scrolls (${m.scrollH} px in a ${m.ih} px window), so the band under the stand cannot be measured`);
        else if (!m.stand) fail(`${tag}: no stand to measure the band from`);
        else {
          ran.band++;
          const band = Math.round((m.ih - m.stand.b) * 10) / 10;
          check(band <= 48, `${tag}: ${band} px of plain background under the stand (at most 48; the stand ends at ${m.stand.b})`);
        }
      }

      // the key hints: inside the window by at least 24 px (Chrome shows 66), whole, and not cut by an ancestor
      if (w >= 1281) {
        if (!m.keys || !m.keyCount) fail(`${tag}: no key-hint column on the shelf${m.sbar > 0 && m.vw <= 1280 ? ` (the window is ${m.iw} px but the page is ${m.vw} px wide after a ${m.sbar} px scroll bar, and the shelf took the narrow layout)` : ""}`);
        else {
          ran.keys++;
          const slack = Math.round((m.vw - m.keyMaxRight) * 10) / 10;
          const inside = slack >= 24 && m.keyMinLeft >= -0.5;
          check(inside && !m.keyCut, `${tag}: the key hints ${R(m.keys)} (${m.keyCount} keys) span ${m.keyMinLeft} to ${m.keyMaxRight} in a window ${m.vw} px wide: ${slack} px inside (at least 24)${m.keyCut ? `; cut by ${m.keyCut}` : ""}${inside ? "" : "; CUT or too close to the edge"}`);
        }
      }

      // spine titles and "Room for more"
      ran.titles++;
      const problems = await shelfChecks(page, tag);
      check(problems.length === 0, `${tag}: the spine titles and the "Room for more" box hold${problems.length ? " (" + problems.join("; ") + ")" : ""}`);

      // the light
      let ratio = null;
      if (wantLight && theme === "dark") {
        ran.light++;
        ratio = await lightRatio(page, m);
        if (ratio.problem) fail(`${tag}: the light could not be measured: ${ratio.problem}`);
        else {
          const need = w <= 820 ? 2.5 : 3;
          check(ratio.linear >= need, `${tag}: the light under the bulb is ${ratio.linear.toFixed(2)}x the far wall (at least ${need}; by gamma-coded luma ${ratio.gamma.toFixed(2)}x; ${ratio.where})`);
          if (ratio.linear < need) await page.screenshot({ path: join(OUT, `${tag.replaceAll(" ", "-")}.png`) });
          const pct = Math.round(ratio.covered * 100);
          const line = `${tag}: the books and the plate cover ${pct}% of the lit wall under the bulb (the light above is read with them hidden)`;
          if (w >= 821) check(ratio.covered <= 0.5, `${line}; at most 50% from 821 px up`);
          else info(`${line}; printed only up to 820 px`);
        }
      }

      if (MEASURE) {
        const s = m.sizes;
        info(
          `measure ${tag}: window ${m.iw}x${m.ih} at scale ${SCALE} (clientWidth ${m.vw}, scrollbar ${s.scrollbar}, page ${m.scrollW}x${m.scrollH}); lamp ${R(m.lamp)}; plate ${R(m.plate)}; stand ${R(m.stand)}; keys ${R(m.keys)} (${m.keyMinLeft} to ${m.keyMaxRight}); light ${ratio && !ratio.problem ? `${ratio.linear.toFixed(2)}x (gamma luma ${ratio.gamma.toFixed(2)}x, ${Math.round(ratio.covered * 100)}% covered)` : ratio ? "n/a: " + ratio.problem : "n/a"}`,
        );
        info(`measure ${tag}: main ${JSON.stringify(s.main)}; head ${JSON.stringify(s.head)}; keys ${JSON.stringify(s.keys)}`);
      }
    }
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- the shelves in the middle of a tall wall, the lamp on its cord
const TALL = [[1920, 1200], [1440, 900]];
/** TALL, and one size for each other layout of the page's header above the stand (the constants of shelf.module.css). */
const MIDDLE = [...TALL, [1300, 1000], [1100, 1000], [821, 1180]];
/** Measures where the shelves stand on the wall, the lamp's cord and the light, and checks them. */
async function middleCheck(page, tag) {
  const g = await readMiddle(page);
  ran.middle++;
  const n = (x) => Math.round(x * 10) / 10;
  // 18 px is where a plate starts on a wall with nothing free (.labelWrap): the shelves then stand at the top, with no more than that under them
  const full = n(g.above) === 18 && g.below > 0 && g.below < g.above;
  check(full || Math.abs(g.above - g.below) <= 2, `${tag}: ${n(g.above)} px free above the shelves, ${n(g.below)} px below (${full ? "no free wall" : "at most 2 apart"})`);
  check(Math.abs(g.lampDrop) <= 1, `${tag}: the lamp's box starts ${n(g.lampDrop)} px from the first section's top (0, as with no free space)`);
  check(Math.abs(g.cordTop) <= 1, `${tag}: the cord starts ${n(g.cordTop)} px from the stand's inner top edge (within 1)`);
  check(g.joint >= -0.5 && g.joint <= 1.5 && g.capGap <= 1, `${tag}: the cord is unbroken down to the cap (the two parts overlap ${n(g.joint)} px; ${n(g.capGap)} px short of the cap)`);
  check(Math.abs(g.cordOff) <= 0.5 && Math.abs(g.cordWidth - g.lampCordWidth) <= 0.1 && g.sameColour, `${tag}: one straight cord, the drawing's width, of one colour (off by ${n(g.cordOff)} px, ${n(g.cordWidth)} px wide, same colour ${g.sameColour})`);
  check(Math.abs(g.dx) <= 2 && Math.abs(g.dy) <= 2, `${tag}: the light starts at the bulb (the bulb is ${n(g.dx)}, ${n(g.dy)} px from the cone's origin; within 2)`);
}
function readMiddle(page) {
  return page.evaluate(() => {
    const stand = document.querySelector("[data-stand]");
    const lamp = stand.querySelector("[data-lamp]");
    const light = stand.querySelector("[data-light]");
    const rect = (el) => el.getBoundingClientRect();
    const sr = rect(stand);
    const innerTop = sr.top + stand.clientTop;
    const innerBottom = innerTop + stand.clientHeight;
    const label = stand.querySelector("[data-plate-row]").firstElementChild;
    const plateTop = Math.min(...Array.from(label.children, (c) => rect(c).top));
    const planks = Array.from(stand.querySelectorAll('[class*="lastPlank"], [class*="stand_plank"]'), (e) => rect(e).bottom);
    const section = stand.querySelector("section");
    const path = lamp.querySelector("path");
    const cap = lamp.querySelector("rect");
    const bulb = rect(lamp.querySelector("ellipse"));
    const cord = stand.querySelector("[data-cord] path");
    // the upper part's line: a vertical path has no width of its own, so its width is the stroke's at the drawing's scale
    const box = cord ? rect(cord) : null;
    const wide = cord ? (parseFloat(getComputedStyle(cord).strokeWidth) * rect(cord.ownerSVGElement).width) / 60 : 0;
    const cr = box ? { top: box.top, bottom: box.bottom, height: box.height, width: wide, left: box.left - wide / 2 } : null;
    const pr = rect(path);
    // where the light's mask is centred: a probe laid out inside the light with the same two values
    // by day the light is not drawn: show it for the length of the reading
    const was = light.style.display;
    light.style.display = "block";
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;left:var(--lamp-at);top:var(--bulb-y);width:0;height:0";
    light.appendChild(probe);
    const origin = rect(probe);
    probe.remove();
    light.style.display = was;
    const drawn = cord && cr.height > 0 ? cr : null;
    return {
      above: plateTop - innerTop,
      below: innerBottom - (Math.max(...planks) + 6),
      lampDrop: rect(lamp).top - rect(section).top,
      cordTop: (drawn ? drawn.top : pr.top) - innerTop,
      joint: drawn ? drawn.bottom - pr.top : 0,
      capGap: rect(cap).top - pr.bottom,
      cordOff: drawn ? drawn.left + drawn.width / 2 - (pr.left + pr.width / 2 || rect(lamp).left + rect(lamp).width / 2) : 0,
      cordWidth: drawn ? drawn.width : (3 * rect(lamp).width) / 60,
      lampCordWidth: (3 * rect(lamp).width) / 60,
      sameColour: !drawn || getComputedStyle(cord).stroke === getComputedStyle(path).stroke,
      dx: bulb.left + bulb.width / 2 - origin.left,
      dy: bulb.top + bulb.height / 2 - origin.top,
    };
  });
}
for (const who of WHO) {
  for (const theme of THEME) {
    const ctx = await openContext(MIDDLE[0][0], { theme, who });
    const page = await ctx.newPage();
    for (const [w, h] of MIDDLE) {
      const tag = `${BROWSER} middle ${who} ${theme} ${w}x${h}`;
      await page.setViewportSize({ width: w, height: h });
      if (!(await openShelf(page, tag, who))) continue;
      await middleCheck(page, tag);
    }
    await ctx.close();
  }
}

// the first-run page (the owner with no book): with a key, and without one (the notice above the stand)
for (const keySet of WHO.includes("owner") ? [true, false] : []) {
  for (const theme of THEME) {
    const ctx = await openContext(MIDDLE[0][0], { theme, who: "owner" });
    await ctx.route((url) => url.pathname === "/books" || url.pathname === "/status", untilClosed(async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch(AGAIN);
      const body = await res.json();
      // the fixture's worker says it replays, in a longer line than a real one: answer as a real server does
      return route.fulfill({ response: res, json: Array.isArray(body) ? [] : { ...body, worker: { reachable: true, key_set: keySet, replay: false } } });
    }));
    const page = await ctx.newPage();
    for (const [w, h] of MIDDLE) {
      const tag = `${BROWSER} middle first-run${keySet ? "" : " no key"} ${theme} ${w}x${h}`;
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${WEB}/shelf`, { waitUntil: "domcontentloaded" });
      try {
        await page.waitForSelector('ul[aria-label="Server status"]', { timeout: 30000 });
        if (!keySet) await page.waitForSelector('[role="alert"]', { timeout: 30000 });
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => document.fonts.ready);
      } catch {
        fail(`${tag}: the first-run page did not show within 30 s`);
        continue;
      }
      await middleCheck(page, tag);
    }
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------- the lifted spine's tag and the lamp
/** The same volumes again and again, `n` in all, each with an id of its own. */
const copies = (n) => (list) => (list.length ? Array.from({ length: n }, (_, i) => ({ ...list[i % list.length], id: `${list[i % list.length].id}-${i}` })) : []);
for (const [who, theme] of ["guest", "member"].filter((w) => WHO.includes(w)).flatMap((w) => THEME.map((t) => [w, t]))) {
  for (const h of [900, 1100]) {
    for (const count of [1, 6]) {
      const ctx = await openContext(1440, { theme, who });
      await ctx.route((url) => url.pathname === "/books", untilClosed(async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const res = await route.fetch(AGAIN);
        return route.fulfill({ response: res, json: copies(count)(await res.json()) });
      }));
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1440, height: h });
      const at = `${BROWSER} tag ${who} ${theme} 1440x${h} ${count} book(s)`;
      if (await openShelf(page, at, who)) {
        const spines = page.locator('[data-stand] [data-stop]:not([data-stop="add"])');
        for (let i = 0; i < (await spines.count()); i++) {
          for (const how of ["hover", "focus"]) {
            const spine = spines.nth(i);
            await page.mouse.move(2, 2);
            await page.evaluate(() => document.activeElement?.blur());
            if (how === "hover") await spine.hover();
            else {
              await page.keyboard.press("Shift"); // the last input is a key, so the focus is drawn (:focus-visible)
              await spine.focus();
            }
            await page.waitForTimeout(400); // the lift and the tip's fade
            const m = await spine.evaluate((el) => {
              const box = (e) => {
                const r = e.getBoundingClientRect();
                return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
              };
              const tip = el.querySelector('[class*="tip"] > *');
              const stand = el.closest("[data-stand]");
              const parts = Array.from(stand.querySelectorAll('[data-lamp] [class*="cord"], [data-lamp] [class*="cap"], [data-lamp] [class*="shade"], [data-lamp] [class*="bulb"]')).filter((e) => e.getClientRects().length);
              return { tip: box(tip), text: tip.textContent, shown: getComputedStyle(tip.parentElement).opacity, parts: parts.map(box), stand: box(stand) };
            });
            ran.tag++;
            const tag = `${at}, spine ${i} ${how}`;
            const hit = m.parts.filter((p) => overlap(m.tip, p));
            check(m.shown === "1" && m.parts.length >= 4 && !hit.length, `${tag}: the tag "${m.text}" ${R(m.tip)} (opacity ${m.shown}) ${hit.length ? "CROSSES the lamp " + hit.map(R).join(" and ") : `is clear of the lamp's ${m.parts.length} parts`}`);
            check(m.tip.l >= m.stand.l && m.tip.r <= m.stand.r && m.tip.t >= m.stand.t, `${tag}: the tag stays inside the stand ${R(m.stand)}`);
          }
        }
      }
      await ctx.close();
    }
  }
}

// ---------------------------------------------------------------------------- nothing moves when the shelf arrives, however many rows
/** What the app stored after the last visit of each person, on a stack where only the owner makes manga. */
const SEEN = { guest: { "ps-view": "guest" }, member: { "ps-view": "member", "ps-view-shelf": "saved" }, owner: { "ps-view": "maker" } };
/** Somebody else's manga, saved: the owner's own books in another person's name (the owner has nothing of others to save on this seed). */
const asSaved = (list) => list.map((b) => ({ ...b, id: `${b.id}-saved`, mine: false, can_edit: false, can_make: false, saved: true, owner_handle: "writer" }));
/** How long the second row's answer comes after the first one's, when `saved` is given. */
const LATER = 1500;
/**
 * One load of `/shelf` with its API answers changed in the browser: /auth/me is held, so the loading view is read first; GET /books is
 * answered with `books(list)` (or with a 500 when `books` is "fail"). `saved`: the second row is answered LATER, with `saved(list)` or a 500.
 * `me` changes who the server says this is, `seen` is what the app had stored. Returns where the first plank, the plate and the lamp were on the
 * loading view, on the page that followed and once the second row had answered, and the rows of the first shelf. null (after a FAIL) when
 * one of them never showed.
 */
async function arrive(tag, who, theme, [w, h], books, { saved = null, me = null, seen = SEEN[who] } = {}) {
  const ctx = await openContext(w, { theme, who, seen });
  try {
    await ctx.route((url) => url.pathname === "/auth/me" || url.pathname === "/books", untilClosed(async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() !== "GET") return route.fallback();
      if (url.pathname === "/auth/me") {
        await new Promise((r) => setTimeout(r, 1500));
        if (!me) return route.fallback();
        const res = await route.fetch(AGAIN);
        return route.fulfill({ response: res, json: me(await res.json()) });
      }
      const second = url.searchParams.get("scope") === "saved" && saved !== null;
      if (second) await new Promise((r) => setTimeout(r, LATER));
      const say = second ? saved : books;
      // the second row is made of the first one's books: the owner has saved nothing on this seed
      const res = await (second ? route.fetch({ ...AGAIN, url: `${url.origin}/books` }) : route.fetch(AGAIN));
      if (say === "fail") return route.fulfill({ response: res, status: 500, json: { detail: "made to fail by shelf-check" } });
      return route.fulfill({ response: res, json: say(await res.json()) });
    }));
    const page = await ctx.newPage();
    await page.setViewportSize({ width: w, height: h });
    const read = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const stand = document.querySelector("[data-stand]");
        const top = (el) => el?.getBoundingClientRect().top ?? null;
        const stops = Array.from((stand.querySelector("section") ?? stand).querySelectorAll("[data-stop]"), (e) => e.offsetTop);
        // the second row's plate: not the hidden one of a loading view that knows of one row only
        const plates = Array.from(stand.querySelectorAll("[data-plate-row]")).filter((e) => e.getClientRects().length);
        const lines = [...new Set(stops)];
        return {
          // the ones that are drawn: the loading view keeps a second row that it shows only when two are coming
          plank: Math.min(...Array.from(stand.querySelectorAll('[class*="stand_plank"]')).filter((e) => e.getClientRects().length).map(top)),
          plate: top(plates[0] ?? stand.querySelector("[data-plate-row]")),
          second: top(plates[1]),
          under: top(document.querySelector('main [class*="limitsLine"]')),
          saved: stand.querySelectorAll('[aria-labelledby="shelf-saved"] [data-vol]').length,
          lamp: top(stand.querySelector("[data-lamp]")),
          stand: top(stand),
          rows: lines.length,
          // how many volumes stand before each row
          starts: lines.map((t) => stops.indexOf(t)),
        };
      });
    await page.goto(`${WEB}/shelf`, { waitUntil: "commit" });
    await page.waitForSelector('main[aria-busy="true"] [data-stand] [data-plate-row]', { state: "attached", timeout: 30000 });
    const loading = await read();
    await page.waitForFunction(() => !!document.querySelector("main:not([aria-busy]) [data-stand] [data-plate-row]"), null, { timeout: 30000 });
    await page.waitForTimeout(400);
    const loaded = await read();
    if (saved !== null) await page.waitForTimeout(LATER + 500);
    return { loading, loaded, later: saved === null ? loaded : await read() };
  } catch (e) {
    fail(`${tag}: the loading view and the shelf could not both be read (${String(e.message).split("\n")[0]})`);
    return null;
  } finally {
    await ctx.close();
  }
}
function still(tag, a, b, { from = false, most = 1, parts = ["plank", "plate", "lamp"] } = {}) {
  ran.steady++;
  const d = (k) => (a[k] === null && b[k] === null ? 0 : a[k] === null || b[k] === null ? NaN : Math.round((b[k] - a[k] - (from ? b.stand - a.stand : 0)) * 10) / 10);
  const NAMES = { plank: "the first plank", plate: "the plate", lamp: "the lamp", second: "the second plate", under: "the line under the intro", stand: "the stand" };
  check(parts.every((k) => Math.abs(d(k)) <= most), `${tag}: ${parts.map((k) => `${NAMES[k]} moves ${d(k)} px`).join(", ")} (at most ${most})`);
}
const PHONE = [390, 844];
for (const theme of THEME) {
  for (const size of [...TALL, [1100, 1000], PHONE]) {
    const at = `${size[0]}x${size[1]}`;
    if (WHO.includes("owner")) {
      const tag = `${BROWSER} steady owner ${theme} ${at}`;
      // 60 volumes first, to learn how many this width puts on a row
      const many = await arrive(`${tag} many books`, "owner", theme, size, copies(60));
      if (many) {
        const starts = many.loaded.starts;
        let one = null;
        for (const rows of [1, 2, 3]) {
          // one volume on the last row; the Add a book slot is a stop too
          const n = rows === 1 ? 2 : starts[rows - 1] + 1;
          const got = await arrive(`${tag} ${rows} row(s)`, "owner", theme, size, copies(n));
          if (!got) continue;
          check(got.loaded.rows === rows, `${tag}: ${n} books stand on ${got.loaded.rows} row(s) (wanted ${rows})`);
          // the second plate stands under one row of books, as far as the loading view can know
          still(`${tag}, loading view to ${rows} row(s)`, got.loading, got.loaded, rows === 1 ? { parts: ["plank", "plate", "lamp", "second"] } : {});
          if (rows === 1) one = got.loaded;
        }
        // the second row answers after the first
        for (const [what, saved, volumes] of [["with volumes", (list) => asSaved(copies(3)(list)), 3], ["with nothing", () => [], 0], ["with an error", "fail", 0]]) {
          const got = await arrive(`${tag} the second row later, ${what}`, "owner", theme, size, copies(2), { saved });
          if (!got) continue;
          check(got.loaded.saved === 0 && got.later.saved === volumes, `${tag}: the second row had ${got.loaded.saved} volume(s) before its answer and ${got.later.saved} after (wanted 0 and ${volumes})`);
          still(`${tag}, the second row answers later ${what}`, got.loaded, got.later, { parts: ["plank", "plate", "lamp", "second", "under", "stand"] });
        }
        const bare = await arrive(`${tag} failed load`, "owner", theme, size, "fail");
        // the error band pushes the whole stand down, so the places are compared on the stand
        if (bare && one) still(`${tag}, the bare stand (Try again) to 1 row, on the stand`, bare.loaded, one, { from: true });
      }
    }
    if (WHO.includes("member")) {
      const tag = `${BROWSER} steady member ${theme} ${at}`;
      const got = await arrive(`${tag} one saved row`, "member", theme, size, (list) => list);
      if (got) {
        check(got.loaded.saved === BOOKS.member, `${tag}: the saved row holds ${got.loaded.saved} volume(s) (the seed gives ${BOOKS.member})`);
        still(`${tag}, loading view to the saved row`, got.loading, got.loaded, { parts: ["plank", "plate"] });
      }
      const maker = await arrive(`${tag} first run`, "member", theme, size, () => [], { me: (b) => ({ ...b, can_make: true, making: "open" }), seen: { "ps-view": "maker", "ps-view-shelf": "first" } });
      if (maker) still(`${tag}, loading view to the first run`, maker.loading, maker.loaded, { most: 4, parts: ["plank", "plate", "lamp", "second"] });
    }
    if (WHO.includes("guest")) {
      const tag = `${BROWSER} steady guest ${theme} ${at}`;
      const got = await arrive(`${tag} empty public shelf`, "guest", theme, size, () => []);
      if (got) still(`${tag}, loading view to the empty public shelf`, got.loading, got.loaded);
    }
  }
}

// ---------------------------------------------------------------------------- the lamp (Chrome, once a button[data-lamp] exists)
const NAME = { dark: "Turn the lamp off (light theme)", light: "Turn the lamp on (dark theme)" };
/** The reveal's length in ms (--app-reveal in tokens.css). */
const REVEAL_MS = 500;
const COLOUR = { light: "#F4EFE3", dark: "#0E1424" };
const other = (t) => (t === "dark" ? "light" : "dark");

/**
 * The switch case of the lamp (3 above), in a fresh context. Returns "late" when a press landed after the reveal was over (so the
 * second Enter could not be tested; the caller tries once more), else "done".
 *  - After the click the theme is applied one or two frames later (inside the transition's update), so the script first waits (up to
 *    2 s) for data-theme, the lamp's name and data-theme-switch="reveal" together, and only then presses Enter.
 *  - The animations of the page run at a tenth of their speed (CDP Animation.setPlaybackRate) from before the click until the two
 *    Enters have been read, then at full speed again. So a slow Mac cannot turn the 500 ms reveal into a false FAIL. The 600 ms rule
 *    reads each animation's endTime, which the rate does not change.
 *  - A MutationObserver on <html>, set before the click, records every write of data-theme: after the reveal and the 1.2 s wait the
 *    theme must have changed exactly once (two toggles would give back the old theme by parity, so the count is the proof).
 */
async function switchCase(who, w, theme, tag) {
  const ctx = await openContext(w, { theme, who });
  const page = await ctx.newPage();
  let cdp = null;
  // a failed Animation.setPlaybackRate leaves the page at full speed (the clock check below then sees it is not slowed, and the 500 ms
  // reveal is judged at its own length); it is said once in an info line, never a FAIL of the shelf
  let rateSaid = false;
  const rate = async (r) => {
    if (!cdp) return;
    try {
      await cdp.send("Animation.setPlaybackRate", { playbackRate: r });
    } catch (e) {
      if (!rateSaid && r !== 1) info(`${tag}: could not slow the animations (${String(e.message).split("\n")[0]}); the case runs at full speed`);
      rateSaid = true;
    }
  };
  try {
    if (CPU > 1) {
      const c = await ctx.newCDPSession(page);
      await c.send("Emulation.setCPUThrottlingRate", { rate: CPU });
    }
    if (!(await openShelf(page, tag, who))) return "done";
    cdp = await ctx.newCDPSession(page);
    await cdp.send("Animation.enable");
    const next = other(theme);
    await page.evaluate(() => {
      window.__anims = { n: 0, longest: 0, longestName: "", infinite: 0 };
      const until = performance.now() + 1500;
      const tick = () => {
        for (const a of document.getAnimations()) {
          const t = a.effect?.getComputedTiming?.();
          if (!t) continue;
          window.__anims.n++;
          if (!Number.isFinite(t.endTime)) window.__anims.infinite++;
          else if (t.endTime > window.__anims.longest) {
            window.__anims.longest = t.endTime;
            window.__anims.longestName = a.animationName ?? a.constructor.name;
          }
        }
        if (performance.now() < until) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      // every write of data-theme, with the value it replaced
      window.__themeWrites = [];
      new MutationObserver((recs) => {
        for (const r of recs) window.__themeWrites.push(r.oldValue);
      }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"], attributeOldValue: true });
    });
    const lamp = page.locator("button[data-lamp]").first();
    const state = () => page.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? "", sw: document.documentElement.getAttribute("data-theme-switch") }));
    let t0 = Date.now();
    let late = false;
    try {
      await rate(0.1);
      // does the slowdown hold? the animation clock (the document timeline) against the wall clock, over 120 ms
      const clock = await page.evaluate(async () => {
        const t1 = document.timeline.currentTime;
        const p1 = performance.now();
        await new Promise((r) => setTimeout(r, 120));
        return (document.timeline.currentTime - t1) / (performance.now() - p1);
      });
      const slowed = clock < 0.5;
      // when the reveal can have ended on its own, in wall-clock time (a little early is allowed for): 500 ms, or ten times that when slowed
      const naturalMs = (REVEAL_MS / (slowed ? 0.1 : 1)) * 0.9;
      const early = (what) => {
        fail(`${tag}: ${what}, ${Date.now() - t0} ms after the click; the reveal lasts ${REVEAL_MS} ms of animation time (animation clock ${clock.toFixed(2)}x the wall clock), so it could not have ended on its own`);
        return "done";
      };
      t0 = Date.now();
      await lamp.click();
      const sw = await page.evaluate(() => document.documentElement.getAttribute("data-theme-switch"));
      check(sw === "reveal", `${tag}: a click sets data-theme-switch="reveal" (${sw})`);
      // the click left the focus on the lamp, so the Enters really are presses on it
      check(await page.evaluate(() => !!document.activeElement?.matches("button[data-lamp]")), `${tag}: the focus stays on the lamp after the click`);
      // the new theme, the new name and the reveal, together, before the first Enter
      try {
        await page.waitForFunction(([t, n]) => document.documentElement.getAttribute("data-theme") === t && document.querySelector("button[data-lamp]")?.getAttribute("aria-label") === n && document.documentElement.getAttribute("data-theme-switch") === "reveal", [next, NAME[next]], { timeout: 2000 });
      } catch {
        const s = await state();
        if (s.theme === next && s.name === NAME[next] && s.sw !== "reveal") {
          if (Date.now() - t0 < naturalMs) return early(`data-theme-switch was "${s.sw}" before the first Enter`);
          info(`${tag}: the reveal was already over ${Date.now() - t0} ms after the click`);
          late = true;
        } else {
          fail(`${tag}: 2 s after the click the page was not at the new theme with the reveal running: theme "${s.theme}" (wanted "${next}"), name "${s.name}", data-theme-switch "${s.sw}"`);
          return "done";
        }
      }
      // two more Enters while the reveal runs: after each one, at once, the theme, the name and the reveal must still be the first switch's
      for (const n of [1, 2]) {
        if (late) break;
        const was = await state();
        if (was.sw !== "reveal") {
          // over because the time ran out (the theme is the first switch's, written once), or because a press undid it (a FAIL at once)
          const writes = await page.evaluate(() => window.__themeWrites.length);
          if (Date.now() - t0 < naturalMs) return early(`the reveal was gone before Enter ${n} (data-theme-switch "${was.sw}", theme "${was.theme}", ${writes} write(s) of data-theme)`);
          if (was.theme !== next || was.name !== NAME[next] || writes !== 1) {
            fail(`${tag}: before Enter ${n} the reveal was gone and the page had changed: theme "${was.theme}" (the first switch set "${next}"), name "${was.name}", ${writes} write(s) of data-theme (wanted 1), data-theme-switch "${was.sw}"`);
            return "done";
          }
          info(`${tag}: before Enter ${n} the reveal was over (${Date.now() - t0} ms after the click); the theme is still the first switch's`);
          late = true;
          break;
        }
        await page.keyboard.press("Enter");
        const now = await state();
        if (now.theme !== next || now.name !== NAME[next]) fail(`${tag}: Enter ${n} during the reveal changed the page: theme "${now.theme}" (the first switch set "${next}"), name "${now.name}"`);
        else if (now.sw !== "reveal") fail(`${tag}: Enter ${n} cleared the reveal: data-theme-switch is "${now.sw}" (it was "reveal" just before, ${Date.now() - t0} ms after the click, at a tenth of the speed)`);
        else ok(`${tag}: Enter ${n} during the reveal changes nothing at once: theme "${now.theme}", name "${now.name}", reveal still running`);
      }
    } finally {
      await rate(1).catch(() => undefined);
    }
    if (late) return "late";
    // the picture at 250 ms of the reveal (the animation's own clock: it ran slowly while the presses were read)
    await page
      .waitForFunction(() => {
        const a = document.getAnimations().find((x) => x.animationName === "ps-reveal");
        return !a || Number(a.currentTime) >= 250;
      }, null, { timeout: 3000, polling: "raf" })
      .catch(() => undefined);
    await page.screenshot({ path: join(OUT, `lamp-${who}-${w}-${theme}-250ms.png`) });
    let ended = true;
    try {
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-theme-switch"), null, { timeout: 4000 });
    } catch {
      ended = false;
    }
    check(ended, `${tag}: the reveal ends (data-theme-switch is gone within 4 s)`);
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? "", anims: window.__anims, writes: window.__themeWrites, now: document.documentElement.getAttribute("data-theme") }));
    check(after.theme === next && after.name === NAME[next], `${tag}: after the reveal the theme is "${after.theme}" (the first switch set "${next}") and the name "${after.name}"`);
    // the values data-theme went through: each one it replaced, then where it ended; a change is a step to another value
    const path = [...after.writes, after.now];
    const changes = path.slice(1).filter((v, i) => v !== path[i]).length;
    check(changes === 1, `${tag}: data-theme changed exactly once (${changes} change(s), ${after.writes.length} write(s): ${path.map((v) => v ?? "none").join(" > ")})`);
    check(after.anims.n > 0, `${tag}: animations were seen running (${after.anims.n} samples)`);
    check(after.anims.infinite === 0 && after.anims.longest <= 600, `${tag}: every animation is 600 ms or less (longest ${Math.round(after.anims.longest)} ms, ${after.anims.longestName}; ${after.anims.infinite} without an end)`);
    // a client move to /settings: no full load (a marker on window must survive)
    await page.evaluate(() => (window.__marker = 1));
    const link = page.locator('a[href="/settings"]:visible').first();
    if ((await link.count()) === 0) fail(`${tag}: no visible link to /settings to move to`);
    else {
      await link.click();
      try {
        await page.waitForFunction(() => location.pathname === "/settings" && !!document.querySelector('input[name="theme"]'), null, { timeout: 15000 });
        const s = await page.evaluate(() => ({ marker: window.__marker === 1, checked: document.querySelector('input[name="theme"]:checked')?.value ?? null, meta: document.querySelector("meta#ps-theme-color")?.getAttribute("content") ?? null }));
        check(s.marker, `${tag}: the move to /settings was a client move (no full load)`);
        check(s.checked === next, `${tag}: Settings shows the Look choice "${s.checked}" (wanted "${next}")`);
        check((s.meta ?? "").toUpperCase() === COLOUR[next], `${tag}: meta#ps-theme-color is ${s.meta} (wanted ${COLOUR[next]})`);
      } catch {
        fail(`${tag}: /settings did not show the Look choices within 15 s`);
      }
    }
    return "done";
  } finally {
    await ctx.close();
  }
}

/** Counts the changes of data-theme from the writes the observer saw (each write holds the value it replaced) and where the theme ended. */
const themeChanges = (writes, now) => {
  const path = [...writes, now];
  return { n: path.slice(1).filter((v, i) => v !== path[i]).length, path: path.map((v) => v ?? "none").join(" > ") };
};
const WRITES_OBSERVER = () => {
  window.__themeWrites = [];
  new MutationObserver((recs) => {
    for (const r of recs) window.__themeWrites.push(r.oldValue);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"], attributeOldValue: true });
};

/**
 * A key held down on the lamp: the first press switches the theme once, the repeats (1.5 s of them, one every 33 ms) do nothing, with
 * and without reduced motion. Playwright sends a keydown with repeat set when the key is already down; the case counts those repeats
 * in the page, and a run that produced none is a FAIL (nothing was tested).
 */
async function heldEnterCase(who, w, reduced) {
  const tag = `lamp ${who} ${w} dark held Enter${reduced ? " reduced motion" : ""}`;
  const ctx = await openContext(w, { theme: "dark", who, reduced: reduced ? "reduce" : "no-preference" });
  try {
    const page = await ctx.newPage();
    if (!(await openShelf(page, tag, who))) return;
    await page.evaluate(WRITES_OBSERVER);
    await page.evaluate(() => {
      window.__keys = { down: 0, repeats: 0 };
      document.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        window.__keys.down++;
        if (e.repeat) window.__keys.repeats++;
      }, true);
    });
    await page.locator("button[data-lamp]").first().focus();
    await page.keyboard.down("Enter");
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      await page.keyboard.down("Enter");
      await page.waitForTimeout(33);
    }
    await page.keyboard.up("Enter");
    await page.waitForTimeout(700);
    const s = await page.evaluate(() => ({ keys: window.__keys, writes: window.__themeWrites, now: document.documentElement.getAttribute("data-theme"), name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? "" }));
    check(s.keys.repeats >= 10, `${tag}: the held key produced repeat keydowns (${s.keys.repeats} of ${s.keys.down}; at least 10, or nothing was tested)`);
    const c = themeChanges(s.writes, s.now);
    check(c.n === 1 && s.now === "light" && s.name === NAME.light, `${tag}: data-theme changed exactly once in 1.5 s of a held Enter (${c.n} change(s): ${c.path}; the name is "${s.name}")`);
  } finally {
    await ctx.close();
  }
}

/**
 * Two pages of one browser context (two tabs of one person): a click on the lamp in A changes data-theme, the lamp's name and the
 * browser-bar meta in B once and at once (no reveal, no animation), and B's next click goes the right way (back to the first theme).
 */
async function twoTabsCase(who, w, theme) {
  const tag = `lamp ${who} ${w} ${theme} two tabs`;
  const next = other(theme);
  const ctx = await openContext(w, { theme, who });
  try {
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    if (!(await openShelf(a, `${tag} (A)`, who)) || !(await openShelf(b, `${tag} (B)`, who))) return;
    await b.evaluate(WRITES_OBSERVER);
    await a.bringToFront();
    await a.locator("button[data-lamp]").first().click();
    const sees = ([t, n, c]) => document.documentElement.getAttribute("data-theme") === t && document.querySelector("button[data-lamp]")?.getAttribute("aria-label") === n && (document.querySelector("meta#ps-theme-color")?.getAttribute("content") ?? "").toUpperCase() === c;
    let followed = true;
    try {
      await b.waitForFunction(sees, [next, NAME[next], COLOUR[next]], { timeout: 3000 });
    } catch {
      followed = false;
    }
    const sb = await b.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? "", meta: document.querySelector("meta#ps-theme-color")?.getAttribute("content") ?? null, sw: document.documentElement.getAttribute("data-theme-switch"), anims: document.getAnimations().length, writes: window.__themeWrites }));
    check(followed, `${tag}: a click in A changes B at once: data-theme "${sb.theme}", name "${sb.name}", meta ${sb.meta} (wanted "${next}", "${NAME[next]}", ${COLOUR[next]})`);
    check(sb.sw === null, `${tag}: B does not reveal (data-theme-switch ${sb.sw})`);
    const c = themeChanges(sb.writes, sb.theme);
    check(c.n === 1, `${tag}: B's data-theme changed exactly once (${c.n} change(s): ${c.path})`);
    // B's next click goes the right way: back to the first theme, and A follows
    await b.bringToFront();
    await b.locator("button[data-lamp]").first().click();
    let back = true;
    try {
      await b.waitForFunction(([t, n]) => document.documentElement.getAttribute("data-theme") === t && document.querySelector("button[data-lamp]")?.getAttribute("aria-label") === n, [theme, NAME[theme]], { timeout: 3000 });
    } catch {
      back = false;
    }
    const sb2 = await b.evaluate(() => document.documentElement.getAttribute("data-theme"));
    check(back, `${tag}: B's next click goes back to "${theme}" (B shows "${sb2}")`);
    let aBack = true;
    try {
      await a.waitForFunction(([t, n]) => document.documentElement.getAttribute("data-theme") === t && document.querySelector("button[data-lamp]")?.getAttribute("aria-label") === n, [theme, NAME[theme]], { timeout: 3000 });
    } catch {
      aBack = false;
    }
    check(aBack, `${tag}: A follows B's click back to "${theme}"`);
  } finally {
    await ctx.close();
  }
}

/**
 * Two tabs, and the one that follows has no lamp: page A on a book page (no lamp and no Settings there, so nothing of useTheme.ts runs
 * in A), the lamp pressed in tab B. A's data-theme and its browser-bar meta (the first theme-color meta of the head, ours) change at
 * once: one listener for the whole tab follows the other tab on every page (lib/theme.ts keepThemeColor). Then A makes a client move
 * to `/shelf` (Next.js rebuilds the head's metas there): A's theme, its meta and its lamp's name are still the new theme, at once and 1 s later.
 */
async function bookTabCase(who, w, theme) {
  const tag = `lamp ${who} ${w} ${theme} two tabs, A on a book page`;
  const next = other(theme);
  const ctx = await openContext(w, { theme, who });
  try {
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    if (!(await openShelf(b, `${tag} (B)`, who))) return;
    const id = await b.evaluate(() => document.querySelector('[data-stand] [data-stop]:not([data-stop="add"])')?.getAttribute("data-stop") ?? null);
    if (!id) return fail(`${tag}: B's shelf has no book to open in A`);
    await a.goto(`${WEB}/books/${id}`, { waitUntil: "domcontentloaded" });
    try {
      await a.waitForSelector("main[data-state]", { timeout: 30000 });
    } catch {
      return fail(`${tag}: the book page did not show in A within 30 s`);
    }
    // A: what the theme is, the head's first theme-color meta (the one the browser bar uses), and the lamp's name if a lamp is there
    const look = () =>
      a.evaluate(() => {
        const m = document.head.querySelector('meta[name="theme-color"]');
        return { theme: document.documentElement.getAttribute("data-theme"), first: m ? { id: m.id, content: (m.getAttribute("content") ?? "").toUpperCase() } : null, lamps: document.querySelectorAll("button[data-lamp]").length, name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? null };
      });
    const before = await look();
    check(before.lamps === 0 && before.theme === theme, `${tag}: A is a book page with no lamp, in "${theme}" (lamps ${before.lamps}, data-theme ${before.theme})`);
    await a.evaluate(WRITES_OBSERVER);
    await b.bringToFront();
    await b.locator("button[data-lamp]").first().click();
    const right = ([t, c]) => {
      const m = document.head.querySelector('meta[name="theme-color"]');
      return document.documentElement.getAttribute("data-theme") === t && !!m && m.id === "ps-theme-color" && (m.getAttribute("content") ?? "").toUpperCase() === c;
    };
    let followed = true;
    try {
      await a.waitForFunction(right, [next, COLOUR[next]], { timeout: 3000 });
    } catch {
      followed = false;
    }
    const sa = await look();
    check(followed, `${tag}: a click in B changes A at once: data-theme "${sa.theme}", first theme-color meta ${JSON.stringify(sa.first)} (wanted "${next}", ps-theme-color ${COLOUR[next]})`);
    const c = themeChanges(await a.evaluate(() => window.__themeWrites), sa.theme);
    check(c.n === 1, `${tag}: A's data-theme changed exactly once (${c.n} change(s): ${c.path})`);
    // A makes a client move to the shelf: Next.js rebuilds the head's metas; the theme, the meta and the lamp's name stay the new theme
    await a.bringToFront();
    await a.evaluate(() => window.next.router.push("/shelf"));
    try {
      await a.waitForFunction(() => location.pathname === "/shelf" && !!document.querySelector("[data-stand] button[data-lamp]"), null, { timeout: 30000 });
    } catch {
      return fail(`${tag}: A's client move to /shelf did not show the shelf with its lamp within 30 s`);
    }
    for (const when of ["at once", "1 s later"]) {
      if (when !== "at once") await a.waitForTimeout(1000);
      const s = await look();
      check(s.theme === next && s.first?.id === "ps-theme-color" && s.first?.content === COLOUR[next] && s.name === NAME[next], `${tag}: after A's client move to /shelf, ${when}: data-theme "${s.theme}", first theme-color meta ${JSON.stringify(s.first)}, lamp "${s.name}" (wanted "${next}", ps-theme-color ${COLOUR[next]}, "${NAME[next]}")`);
    }
  } finally {
    await ctx.close();
  }
}

async function lampSection() {
  if (BROWSER !== "chrome") return info("the lamp checks run in Chrome only");
  const widths = [1440, 390].filter((w) => WIDTHS.includes(w));
  if (!widths.length) widths.push(WIDTHS[0]);
  let present = null;
  {
    const ctx = await openContext(widths[0], { theme: "dark", who: WHO[0] });
    const page = await ctx.newPage();
    if (await openShelf(page, "lamp probe", WHO[0])) present = (await page.locator("button[data-lamp]").count()) > 0;
    await ctx.close();
  }
  if (present === null) return;
  if (!present) return REQUIRE_LAMP ? fail("lamp: --require-lamp is set and there is no button[data-lamp] on the shelf") : info("lamp: no button[data-lamp] on the shelf yet, so the lamp checks are skipped");
  for (const who of WHO) {
    for (const w of widths) {
      const base = `lamp ${who} ${w}`;
      // 1. names, size and the Tab ring, in both themes
      for (const theme of THEME) {
        const tag = `${base} ${theme}`;
        const ctx = await openContext(w, { theme, who });
        const page = await ctx.newPage();
        if (await openShelf(page, tag, who)) {
          const lamps = page.locator("button[data-lamp]");
          check((await lamps.count()) === 1, `${tag}: exactly one lamp button (${await lamps.count()})`);
          const named = page.getByRole("button", { name: NAME[theme], exact: true });
          check((await named.count()) === 1 && (await named.evaluate((el) => el.matches("[data-lamp]"))), `${tag}: the lamp button is named "${NAME[theme]}"`);
          const box = await lamps.first().boundingBox();
          check(!!box && box.width >= 43.5 && box.height >= 43.5, `${tag}: the lamp's box is at least 44x44 (${box ? Math.round(box.width) + "x" + Math.round(box.height) : "none"})`);
          let reached = false;
          for (let i = 0; i < 60 && !reached; i++) {
            await page.keyboard.press("Tab");
            reached = await page.evaluate(() => !!document.activeElement?.matches("button[data-lamp]"));
          }
          check(reached, `${tag}: Tab reaches the lamp`);
          if (reached) {
            const ring = await page.evaluate(() => {
              const cs = getComputedStyle(document.activeElement);
              return { w: cs.outlineWidth, s: cs.outlineStyle, o: cs.outlineOffset };
            });
            check(ring.w === "3px" && ring.s === "solid" && ring.o === "3px", `${tag}: the focus ring is 3px solid, offset 3px (${ring.w} ${ring.s} offset ${ring.o})`);
          }
        }
        await ctx.close();
      }
      // 2. reduced motion: Enter flips the theme and the name at once, with no animation
      for (const theme of THEME) {
        const tag = `${base} ${theme} reduced motion`;
        const ctx = await openContext(w, { theme, who, reduced: "reduce" });
        const page = await ctx.newPage();
        if (await openShelf(page, tag, who)) {
          await page.locator("button[data-lamp]").first().focus();
          await page.keyboard.press("Enter");
          const s = await page.evaluate(() => ({ theme: document.documentElement.getAttribute("data-theme"), name: document.querySelector("button[data-lamp]")?.getAttribute("aria-label") ?? "", anims: document.getAnimations().length, sw: document.documentElement.getAttribute("data-theme-switch") }));
          check(s.theme === other(theme) && s.name === NAME[other(theme)], `${tag}: Enter flips data-theme to "${s.theme}" and the name to "${s.name}" at once`);
          check(s.anims === 0 && s.sw === null, `${tag}: no animation runs (${s.anims} running, data-theme-switch ${s.sw})`);
          await page.waitForTimeout(150);
          check((await page.evaluate(() => document.getAnimations().length)) === 0, `${tag}: still no animation 150 ms later`);
        }
        await ctx.close();
      }
      // 3. with motion: the reveal, two more Enters during it, the animations' length, the picture at 250 ms, then /settings
      for (const theme of THEME) {
        const tag = `${base} ${theme} switch`;
        const before = results.length;
        let outcome = await switchCase(who, w, theme, tag);
        if (outcome === "late") {
          // a press landed after the reveal was over, so nothing was tested: one more try in a fresh context. The first try's ok lines are
          // dropped, its info lines stay, and its FAIL lines stay as info (a FAIL of the first try is read, not lost)
          const why = results.slice(before).filter((r) => !r.startsWith("ok"));
          results.length = before;
          for (const r of why) results.push(r.startsWith("FAIL") ? `info first try: ${r.replace(/^FAIL\s+/, "")}` : r);
          info(`${tag}: a press landed after the reveal was over; trying once more in a fresh context`);
          outcome = await switchCase(who, w, theme, tag);
          if (outcome === "late") {
            const why2 = results.slice(before).filter((r) => r.startsWith("info")).map((r) => r.replace(/^info\s+/, "")).join(" / ");
            results.length = before;
            fail(`${tag}: could not test the Enters during the reveal: the reveal was over before a press landed, twice (with the animations slowed to a tenth): ${why2}`);
          }
        }
      }
    }
    // 4. a held Enter switches once, and every open tab follows a switch (once, with no reveal), a tab with no lamp too
    for (const reduced of [false, true]) await heldEnterCase(who, widths[0], reduced);
    for (const theme of THEME) await twoTabsCase(who, widths[0], theme);
    for (const theme of THEME) await bookTabCase(who, widths[0], theme);
  }
}
await lampSection();

// ---------------------------------------------------------------------------- the end
const expected = { shelf: true, overlap: true, titles: true, band: wantBand, keys: wantKeys, light: wantLight, middle: true, steady: true, tag: WHO.includes("guest") || WHO.includes("member") };
for (const [kind, want] of Object.entries(expected)) {
  if (want && ran[kind] === 0) fail(`the "${kind}" check never ran in this run (nothing was measured)`);
}
check(attempts.length === 0, `the run attempted ${attempts.length} request(s) that are not GET or HEAD${attempts.length ? ": " + attempts.join("; ") : ""}`);
await browser.close();

const bad = results.filter((r) => r.startsWith("FAIL"));
const good = results.filter((r) => r.startsWith("ok"));
console.log(results.join("\n"));
console.log(`\n${bad.length || !good.length ? "FAILED" : "PASSED"}: ${good.length} ok, ${bad.length} failed. Browser ${BROWSER}. Pictures: ${OUT}`);
process.exit(bad.length || !good.length ? 1 : 0);
