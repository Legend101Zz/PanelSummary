// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md). From the repo root:
//   node scripts/look/reader-check.mjs <label> <bookId> [--reduced]
// Env: LOOK_URL (default http://127.0.0.1:3100), LOOK_API (default http://127.0.0.1:8000), LOOK_OUT (screenshots; default the temp dir).
//
// Looks at the reader of the book's latest edition at 1440x900, 390x844 and 390x664, light and dark: the first page, a middle page,
// the Sources drawer open, the failed page (when the edition has one), and FIN. Checks: no sideways scroll; the "Sources" button with
// aria-controls="source-drawer" and #source-drawer; the drawer opens, Esc closes it and focus is back on the button; the Page / Panels
// switch; the bars' targets are 44 px; no orange in the reader except FIN's one control. FIN: Next on the last stop (the key and the
// button) shows it exactly when the edition is complete or completed_with_failures (the state is read from the API), with the heading,
// "You read all N pages.", one orange control "Book page" to /books/{id}, a "My shelf" link to /, none of Share, Save, Next manga;
// focus on the heading; the URL does not change; Previous (key and button) returns to the last page. A stopped edition (cancelled,
// provider-stop, drawing) shows no FIN, and Next on its last drawn page does what it did. The manga page's own paper is the same
// in light and dark. With --reduced the FIN animation is the fade.
// FIN counts the pages that were drawn: "You read all N pages." when none is missing, else "You read the N drawn pages. M pages are missing."
// On a phone in panel mode: a tap in the middle hides the bars, taps on the right zone go on to the end, FIN opens WITH its bars and
// Previous returns to the last page. At 1440, 1366 and 1280 wide the page ticks (as many as the rule ticksAreButtons allows, made with
// copies in the page for the measuring) must not pass the left edge of the "All pages" button, and must be 44 px wide with no gap.
// The page's own shadow root must not inherit the bars' font-variant-numeric (it stays normal).
// Never presses "Retry failed pages", "Resume drawing" or any other paid control (it only counts them: at most one copy of each).
// Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the run.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

const args = process.argv.slice(2);
const label = args[0] ?? "reader";
const bookId = args[1] ?? "";
const reduced = args.includes("--reduced");
const WEB = process.env.LOOK_URL ?? "http://127.0.0.1:3100";
const API = process.env.LOOK_API ?? "http://127.0.0.1:8000";
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });
if (!/^[0-9a-f]{24}$/.test(bookId)) throw new Error("usage: reader-check.mjs <label> <bookId> [--reduced]");

const results = [];
/** Requests that would change something (not GET / HEAD), to any host: each one was aborted before the network. */
const attempts = [];
const fail = (msg) => results.push("FAIL " + msg);
const info = (msg) => results.push("info " + msg);
const ok = (msg) => results.push("ok   " + msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

/** The paid controls (they start or redo a drawing run): the script never clicks one, by element or by coordinates. */
const PAID_LABEL = /generate manga|draw the pages|resume drawing|try again|retry failed pages|continue with the next section|draw (this )?page \d* ?again/i;
/**
 * A click by coordinates (the phone touch path taps zones, not elements). Before it, the element under the point is looked up:
 * a button, link or [role=button] whose text or label is a paid one is NOT clicked and fails the run with a clear line.
 * Returns false when nothing was clicked.
 */
async function clickAt(page, x, y, tag) {
  const under = await page.evaluate(([px, py]) => {
    const c = document.elementFromPoint(px, py)?.closest("button, a, [role=button]");
    return c ? `${c.getAttribute("aria-label") ?? ""} ${c.textContent ?? ""}`.trim().replace(/\s+/g, " ").slice(0, 80) : null;
  }, [x, y]);
  if (under !== null && PAID_LABEL.test(under)) {
    fail(`${tag}: the click at (${Math.round(x)}, ${Math.round(y)}) would land on a paid control ("${under}"): NOT clicked`);
    return false;
  }
  await page.mouse.click(x, y);
  return true;
}

const editions = await (await fetch(`${API}/books/${bookId}/editions`)).json();
const edition = editions[0];
if (!edition) throw new Error("the book has no edition");
const total = edition.page_total;
const failedPages = [];
{
  const detail = await (await fetch(`${API}/editions/${edition.id}`)).json();
  for (const p of detail.pages) if (p.status === "failed") failedPages.push(p.page_number);
}
const drawn = (await (await fetch(`${API}/editions/${edition.id}`)).json()).pages.filter((p) => p.status === "accepted").length;
const missing = total - drawn;
const plural = (n) => `${n} ${n === 1 ? "page" : "pages"}`;
const sentence = missing <= 0 ? `You read all ${plural(drawn)}.` : `You read the ${drawn} drawn ${drawn === 1 ? "page" : "pages"}. ${plural(missing)} ${missing === 1 ? "is" : "are"} missing.`;
const expectFin = edition.status === "complete" || edition.status === "completed_with_failures";
info(`edition ${edition.id}: status ${edition.status}, ${total} pages, failed ${JSON.stringify(failedPages)}, FIN expected: ${expectFin}`);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const sizes = [
  [1440, 900],
  [390, 844],
  [390, 664],
];
const readerUrl = (n) => `${WEB}/books/${bookId}/read?edition=${edition.id}&page=${n}`;
/** The paper of the manga page, per theme: it must be the same in both. */
const pagePaper = new Map();

async function openContext(theme, w, h) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
  // nothing but GET and HEAD leaves the browser, to any host: the route is on the context before any page exists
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
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource|404/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" });

/** Opens a reader page and waits until it shows the page (drawn or not), or FIN. */
async function openReader(page, n, tag) {
  await page.goto(readerUrl(n), { waitUntil: "load", timeout: 45000 });
  try {
    await page.waitForFunction(
      (want) => {
        const live = document.querySelector('[aria-roledescription="manga page"]');
        if (!live) return false;
        const counter = document.body.innerText;
        const drawn = Array.from(document.querySelectorAll("div")).some((d) => d.shadowRoot && d.shadowRoot.querySelector("svg"));
        const stated = /could not be drawn|is being drawn|waiting to be drawn|Drawing stopped|not planned|Nothing was sent/.test(counter);
        return counter.includes(`Page ${want} of`) && (drawn || stated);
      },
      n,
      { timeout: 30000 },
    );
  } catch {
    fail(`${tag}: the reader did not show page ${n}`);
    return false;
  }
  await hideDev(page);
  await page.waitForTimeout(500); // the camera settles
  return true;
}

const shot = (page, name) => page.screenshot({ path: `${OUT}${name}.png` });

async function chooseMode(page, name) {
  await page.getByRole("button", { name, exact: true }).first().click();
  await page.waitForTimeout(150);
}

async function measure(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    };
    const targets = Array.from(document.querySelectorAll("header a, header button, footer button, section[aria-labelledby=fin-heading] a")).filter(visible);
    const small = targets.filter((el) => {
      const b = box(el);
      return b.w < 43.5 || b.h < 43.5;
    });
    const offscreen = targets.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.left < -0.5 || r.right > window.innerWidth + 0.5;
    });
    return {
      offscreen: offscreen.map((el) => (el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 30)),
      scrollW: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      h1: Array.from(document.querySelectorAll("h1")).filter(visible).map((h) => h.textContent.trim()),
      text: document.body.innerText,
      small: small.map((el) => `${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 30)} ${Math.round(box(el).w)}x${Math.round(box(el).h)}`),
      orange: Array.from(document.querySelectorAll("a, button, div, span, p"))
        .filter((el) => visible(el) && getComputedStyle(el).backgroundColor === "rgb(242, 107, 29)")
        .map((el) => ({ text: el.textContent.trim().slice(0, 30), href: el.getAttribute("href") })),
      retryCopies: Array.from(document.querySelectorAll("button")).filter((b) => /retry failed pages/i.test(b.textContent)).length,
      resumeCopies: Array.from(document.querySelectorAll("button")).filter((b) => /resume drawing/i.test(b.textContent)).length,
      sourcesBtn: (() => {
        const b = Array.from(document.querySelectorAll("button")).find((x) => x.textContent.trim() === "Sources");
        return b ? { controls: b.getAttribute("aria-controls"), expanded: b.getAttribute("aria-expanded") } : null;
      })(),
      drawer: !!document.getElementById("source-drawer"),
      active: document.activeElement ? { tag: document.activeElement.tagName, text: (document.activeElement.textContent ?? "").trim().slice(0, 30), inDrawer: !!document.activeElement.closest("#source-drawer") } : null,
      shadowVariant: (() => {
        for (const d of Array.from(document.querySelectorAll("div"))) {
          const svg = d.shadowRoot?.querySelector("svg");
          if (svg) return getComputedStyle(svg.querySelector("text") ?? svg).fontVariantNumeric;
        }
        return null;
      })(),
      paper: (() => {
        for (const d of Array.from(document.querySelectorAll("div"))) {
          const svg = d.shadowRoot?.querySelector("svg");
          if (!svg) continue;
          const r = Array.from(svg.querySelectorAll("rect")).find((x) => x.getAttribute("width") === "1000" && x.getAttribute("height") === "1500");
          if (r) return r.getAttribute("fill");
        }
        return null;
      })(),
      fin: (() => {
        const sec = document.querySelector("section[aria-labelledby=fin-heading]");
        if (!sec || !visible(sec)) return null;
        const h = sec.querySelector("h1");
        return {
          heading: h?.textContent.trim(),
          focused: document.activeElement === h,
          anim: h ? getComputedStyle(h).animationName : "",
          links: Array.from(sec.querySelectorAll("a")).map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href") })),
          buttons: sec.querySelectorAll("button").length,
          text: sec.innerText,
          figure: !!sec.querySelector("figure") && visible(sec.querySelector("figure")),
        };
      })(),
    };
  });
}

async function runFor(w, h, theme) {
  const tag = `${w}x${h} ${theme}`;
  const file = `${w}x${h}-${theme}`;
  const { ctx, page, errors } = await openContext(theme, w, h);
  const pause = () => page.waitForTimeout(250);
  try {
    // ---- the first page
    if (!(await openReader(page, 1, tag))) return;
    let m = await measure(page);
    check(m.scrollW <= m.vw, `${tag}: no sideways scroll on page 1 (${m.scrollW} <= ${m.vw})`);
    check(m.sourcesBtn?.controls === "source-drawer", `${tag}: the Sources button has aria-controls="source-drawer"`);
    check(!m.drawer, `${tag}: no drawer before Sources is pressed`);
    check(m.small.length === 0, `${tag}: bars' targets are 44 px (${m.small.join("; ") || "all"})`);
    check(m.shadowVariant === "normal", `${tag}: inside the manga page font-variant-numeric is normal (${m.shadowVariant})`);
    check(m.offscreen.length === 0, `${tag}: every control of the bars is on the screen (${m.offscreen.join("; ") || "all"})`);
    check(m.orange.length === 0, `${tag}: no orange in the reader (${m.orange.map((o) => o.text).join("; ") || "none"})`);
    if (m.paper) pagePaper.set(`${file}`, m.paper);
    else info(`${tag}: no page paper rect found on page 1`);
    await shot(page, `${file}-1-first`);

    // ---- the Page / Panels switch
    await chooseMode(page, "Panels");
    const pressed = await page.getByRole("button", { name: "Panels", exact: true }).first().getAttribute("aria-pressed");
    check(pressed === "true", `${tag}: the Panels segment is pressed after a tap`);
    if (w === 1440) await shot(page, `${file}-1b-panels`);
    await chooseMode(page, "Page");
    const pressedPage = await page.getByRole("button", { name: "Page", exact: true }).first().getAttribute("aria-pressed");
    check(pressedPage === "true", `${tag}: the Page segment is pressed again`);

    // ---- a middle page
    const mid = Math.max(2, Math.ceil(total / 2));
    if (await openReader(page, mid, tag)) {
      await chooseMode(page, "Page");
      await page.waitForTimeout(300);
      await shot(page, `${file}-2-middle`);
      m = await measure(page);
      check(m.scrollW <= m.vw, `${tag}: no sideways scroll on page ${mid}`);

      // ---- the Sources drawer: opens, focus goes in, Esc closes it, focus returns to the button
      const btn = page.getByRole("button", { name: "Sources", exact: true }).first();
      await btn.click();
      await page.waitForTimeout(500);
      m = await measure(page);
      check(m.drawer, `${tag}: #source-drawer exists after pressing Sources`);
      check(m.sourcesBtn?.expanded === "true", `${tag}: the Sources button says expanded`);
      check(m.active?.inDrawer === true, `${tag}: focus moved into the drawer (${JSON.stringify(m.active)})`);
      check(m.scrollW <= m.vw, `${tag}: no sideways scroll with the drawer open`);
      check(/PDF page \d+/.test(m.text), `${tag}: the drawer lists PDF pages`);
      check(/Quoted|Paraphrased|Dramatized|metaphor/i.test(m.text), `${tag}: the drawer names the marks`);
      await shot(page, `${file}-3-sources`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      m = await measure(page);
      check(!m.drawer, `${tag}: Esc closes the drawer`);
      check(m.active?.tag === "BUTTON" && m.active?.text === "Sources", `${tag}: focus is back on the Sources button (${JSON.stringify(m.active)})`);
    }

    // ---- a failed page: said in words, one Retry copy at most, never pressed
    for (const f of failedPages.slice(0, 1)) {
      if (!(await openReader(page, f, tag))) continue;
      m = await measure(page);
      check(/could not be drawn/.test(m.text), `${tag}: page ${f} says "could not be drawn"`);
      check(m.retryCopies <= 1, `${tag}: at most one "Retry failed pages" in the DOM (${m.retryCopies})`);
      check(m.scrollW <= m.vw, `${tag}: no sideways scroll on the failed page`);
      await shot(page, `${file}-4-failed`);
    }

    // ---- the end
    if (!(await openReader(page, total, tag))) return;
    await chooseMode(page, "Page");
    await page.waitForTimeout(300);
    const url0 = page.url();
    m = await measure(page);
    check(m.fin === null, `${tag}: FIN is not there before Next`);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(700);
    m = await measure(page);
    if (expectFin) {
      check(m.fin !== null && m.fin.heading === "FIN", `${tag}: Next (key) on the last stop shows FIN`);
      if (m.fin) {
        check(m.h1.includes("FIN"), `${tag}: the heading "FIN" is visible`);
        check(m.fin.focused, `${tag}: focus is on the FIN heading`);
        check(m.fin.text.includes(sentence), `${tag}: the sentence is "${sentence}"`);
        check(m.fin.text.includes(`· ${drawn} ${drawn === 1 ? "page" : "pages"} · made by you`), `${tag}: the line counts the ${drawn} drawn pages and says "made by you"`);
        check(!/could not be drawn/.test(m.fin.text), `${tag}: FIN does not use the words of a failed page`);
        check(m.orange.length === 1 && m.orange[0].text === "Book page" && m.orange[0].href === `/books/${bookId}`, `${tag}: exactly one orange control, "Book page" to /books/{id} (${JSON.stringify(m.orange)})`);
        check(m.fin.links.some((l) => l.text === "My shelf" && l.href === "/"), `${tag}: a "My shelf" link to /`);
        check(!/\b(Share|Save|Next manga)\b/.test(m.text), `${tag}: no Share, Save or Next manga anywhere`);
        check(m.fin.buttons === 0, `${tag}: FIN holds no button`);
        check(m.retryCopies <= 1 && m.resumeCopies <= 1, `${tag}: still at most one copy of each paid control under FIN`);
        check(page.url() === url0, `${tag}: the URL did not change (${page.url()})`);
        check(/The end/.test(m.text) && m.sourcesBtn === null, `${tag}: the top bar reads "The end" with no Sources`);
        check(m.scrollW <= m.vw, `${tag}: no sideways scroll on FIN`);
        check(m.small.length === 0, `${tag}: FIN's targets are 44 px (${m.small.join("; ") || "all"})`);
        check(w >= 700 ? m.fin.figure === !failedPages.includes(total) : !m.fin.figure, `${tag}: the last page shows beside FIN on a wide screen only (when it is drawn)`);
        if (reduced) check(/fade/.test(m.fin.anim), `${tag}: with reduced motion FIN fades (${m.fin.anim})`);
        else check(/land/.test(m.fin.anim), `${tag}: FIN lands (${m.fin.anim})`);
      }
      await shot(page, `${file}-5-fin`);
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(500);
      m = await measure(page);
      check(m.fin === null && page.url() === url0, `${tag}: Previous (key) returns to the last page`);
      // the buttons
      const nextBtn = page.getByRole("button", { name: /^Next (page|panel)$/ }).first();
      check(await nextBtn.isEnabled(), `${tag}: the Next button is on at the last stop`);
      await nextBtn.click();
      await page.waitForTimeout(600);
      m = await measure(page);
      check(m.fin !== null, `${tag}: the Next button shows FIN`);
      check(!(await page.getByRole("button", { name: /^Next (page|panel)$/ }).first().isEnabled()), `${tag}: Next is off under FIN`);
      await page.getByRole("button", { name: /^Previous (page|panel)$/ }).first().click();
      await page.waitForTimeout(500);
      m = await measure(page);
      check(m.fin === null && page.url() === url0, `${tag}: the Previous button returns to the last page`);
      // a phone in panel mode: the bars hidden by a tap in the middle; FIN brings them back
      if (w < 700) {
        if (await openReader(page, total, tag)) {
          await chooseMode(page, "Panels");
          await page.waitForTimeout(400);
          await clickAt(page, w / 2, h / 2, tag);
          await page.waitForTimeout(500);
          check((await page.locator("header").count()) === 0, `${tag}: a tap in the middle hides the bars`);
          let shown = false;
          for (let i = 0; i < 16 && !shown; i++) {
            if (!(await clickAt(page, w - 30, h / 2, tag))) break;
            await page.waitForTimeout(600);
            shown = (await measure(page)).fin !== null;
          }
          m = await measure(page);
          check(shown, `${tag}: taps on the right zone reach FIN`);
          const prevBtn = page.getByRole("button", { name: /^Previous (page|panel)$/ }).first();
          check((await prevBtn.count()) === 1 && (await prevBtn.isVisible()) && (await prevBtn.isEnabled()), `${tag}: FIN opened with its bars: Previous is visible and on`);
          check(m.small.length === 0, `${tag}: the bars on FIN have 44 px targets (${m.small.join("; ") || "all"})`);
          if (shown) {
            await shot(page, `${file}-5b-fin-after-tap`);
            await prevBtn.click();
            await page.waitForTimeout(500);
            m = await measure(page);
            check(m.fin === null && page.url() === url0, `${tag}: Previous returns to the last page after the touch path`);
          }
          await chooseMode(page, "Page");
          await page.keyboard.press("ArrowRight");
          await page.waitForTimeout(500);
        }
      }
      // Home leaves FIN too
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(400);
      await page.keyboard.press("Home");
      await page.waitForTimeout(500);
      m = await measure(page);
      check(m.fin === null && /page=1(&|$)/.test(page.url()), `${tag}: Home leaves FIN for page 1`);
    } else {
      check(m.fin === null && !m.h1.includes("FIN"), `${tag}: no FIN on a ${edition.status} edition`);
      check(page.url() === url0, `${tag}: Next on the last page changes nothing`);
      const nextBtn = page.getByRole("button", { name: /^Next (page|panel)$/ }).first();
      check(!(await nextBtn.isEnabled()), `${tag}: the Next button is off at the last page, as before`);
      // Next on the last drawn page goes on to the next page, as today
      const drawn = await (async () => {
        const detail = await (await fetch(`${API}/editions/${edition.id}`)).json();
        return detail.pages.filter((p) => p.status === "accepted").map((p) => p.page_number);
      })();
      const lastDrawn = Math.max(...drawn);
      if (lastDrawn < total && (await openReader(page, lastDrawn, tag))) {
        await chooseMode(page, "Page");
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(700);
        m = await measure(page);
        check(m.fin === null && new RegExp(`page=${lastDrawn + 1}(&|$)`).test(page.url()), `${tag}: Next on the last drawn page (${lastDrawn}) goes to page ${lastDrawn + 1}, no FIN`);
        await shot(page, `${file}-5-after-last-drawn`);
      }
    }
    check(errors.length === 0, `${tag}: no console errors${errors.length ? ": " + errors[0].slice(0, 160) : ""}`);

    // which fonts the reader really used (desktop light, once)
    if (w === 1440 && theme === "light") {
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        const loaded = Array.from(document.fonts).filter((f) => f.status === "loaded").map((f) => `${f.family} ${f.weight}`);
        const preloaded = Array.from(document.querySelectorAll('link[rel="preload"][as="font"]')).map((l) => l.getAttribute("href"));
        return { loaded, preloaded };
      });
      info(`fonts loaded on the reader: ${[...new Set(fonts.loaded)].join(", ")}`);
      info(`fonts preloaded: ${fonts.preloaded.map((h) => h.split("/").pop()).join(", ")}`);
    }
  } catch (e) {
    fail(`${tag}: the script stopped: ${String(e).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
}

/** The page ticks: as many as ticksAreButtons (components/reader/picker.ts: width / total >= 44, width = the middle area - 140) allows. */
async function tickRun(w, h, theme) {
  const tag = `${w}x${h} ${theme} ticks`;
  const { ctx, page } = await openContext(theme, w, h);
  try {
    if (!(await openReader(page, 1, tag))) return;
    const r = await page.evaluate(() => {
      const ol = document.querySelector('footer ol[aria-label="Pages"]');
      if (!ol) return null;
      const middle = ol.parentElement;
      const picker = Array.from(document.querySelectorAll("footer button")).find((b) => (b.getAttribute("aria-label") ?? "").startsWith("All pages"));
      const chip = Array.from(middle.querySelectorAll("button")).filter((b) => b !== picker && !ol.contains(b)).length;
      const midW = middle.clientWidth;
      const nMax = Math.floor((midW - 140) / 44); // ticksAreButtons(midW - 140, n) is true up to here
      const lis = Array.from(ol.children);
      const made = [];
      while (ol.children.length < nMax) {
        const c = lis[0].cloneNode(true);
        c.removeAttribute("data-clone");
        ol.appendChild(c);
        made.push(c);
      }
      const last = ol.lastElementChild.getBoundingClientRect();
      const pk = picker.getBoundingClientRect();
      const first = ol.firstElementChild.querySelector("button").getBoundingClientRect();
      const hit = document.elementFromPoint(pk.left + pk.width / 2, pk.top + pk.height / 2);
      const out = {
        midW,
        nMax,
        count: ol.children.length,
        gap: getComputedStyle(ol).columnGap,
        tickW: first.width,
        lastRight: last.right,
        pickerLeft: pk.left,
        pickerHit: !!hit && (hit === picker || picker.contains(hit)),
        olOverflow: ol.scrollWidth - ol.clientWidth,
        chips: chip,
      };
      made.forEach((c) => c.remove());
      return out;
    });
    if (!r) return fail(`${tag}: no page ticks as buttons`);
    info(`${tag}: middle area ${Math.round(r.midW)} px, up to ${r.nMax} tick buttons (${r.chips} other button(s) beside All pages)`);
    check(r.gap === "0px" || r.gap === "normal", `${tag}: no gap between the tick buttons (${r.gap})`);
    check(r.tickW >= 43.99 && r.tickW <= 48.01, `${tag}: a tick button is 44 to 48 px wide (${r.tickW.toFixed(2)})`);
    check(r.nMax * 44 <= r.midW - 140, `${tag}: ${r.nMax} ticks x 44 px fit in the ${Math.round(r.midW - 140)} px the rule counts`);
    check(r.lastRight <= r.pickerLeft + 0.5, `${tag}: with ${r.count} ticks the last one ends at ${r.lastRight.toFixed(1)}, before All pages starts at ${r.pickerLeft.toFixed(1)}`);
    check(r.olOverflow <= 0, `${tag}: the tick list does not overflow (${r.olOverflow})`);
    check(r.pickerHit, `${tag}: a click on All pages reaches the button`);
  } catch (e) {
    fail(`${tag}: the script stopped: ${String(e).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
}

for (const [w, h] of sizes) for (const theme of ["light", "dark"]) await runFor(w, h, theme);
for (const w of [1440, 1366, 1280]) for (const theme of ["light", "dark"]) await tickRun(w, 800, theme);
await browser.close();

// the manga page keeps its paper in both themes
for (const [w, h] of sizes) {
  const a = pagePaper.get(`${w}x${h}-light`);
  const b = pagePaper.get(`${w}x${h}-dark`);
  if (a && b) check(a === b, `${w}x${h}: the manga page's paper is the same in light (${a}) and dark (${b})`);
}

check(attempts.length === 0, `the run attempted ZERO non-GET requests (${attempts.length})`);
console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.filter((r) => r.startsWith("ok")).length} ok, ${failed} FAIL, ${attempts.length} non-GET requests attempted. Screenshots: ${OUT}`);
process.exit(failed ? 1 : 0);
