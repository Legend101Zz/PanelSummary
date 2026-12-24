// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh`, then seed a state (README-local.md). From the repo root:
//   node scripts/look/reader-check.mjs <label> <bookId> [--reduced]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (screenshots; default the temp dir).
//
// Looks at the reader of the book's latest edition at 1440x900, 390x844 and 390x664, light and dark: the first page, a middle page,
// the Sources drawer open, the failed page (when the edition has one), and FIN. Checks: no sideways scroll; the "Sources" button with
// aria-controls="source-drawer" and #source-drawer; the drawer opens, Esc closes it and focus is back on the button; the Page / Panels
// switch; the bars' targets are 44 px; no orange in the reader except FIN's one control. FIN: Next on the last stop (the key and the
// button) shows it exactly when the edition is complete or completed_with_failures (the state is read from the API), with the heading,
// "You read all N pages.", one orange control "Book page" to /books/{id}, a "My shelf" link to /, neither Save nor Next manga, and
// Share once in the bar and once in FIN when the site has it (FEATURES.share), else nowhere;
// focus on the heading; the URL does not change; Previous (key and button) returns to the last page. A stopped edition (cancelled,
// provider-stop, drawing) shows no FIN, and Next on its last drawn page does what it did. The manga page's own paper is the same
// in light and dark. With --reduced the FIN animation is the fade.
// FIN counts the pages that were drawn: "You read all N pages." ("You read the one page." for one) when none is missing, else "You read the N drawn pages. M pages are missing."
// On a phone in panel mode: a tap in the middle hides the bars, taps on the right zone go on to the end, FIN opens WITH its bars and
// Previous returns to the last page. At 1440, 1366 and 1280 wide the page ticks (as many as the rule ticksAreButtons allows, made with
// copies in the page for the measuring) must not pass the left edge of the "All pages" button, and must be 44 px wide with no gap.
// The page's own shadow root must not inherit the bars' font-variant-numeric (it stays normal).
// A "long manga" case (60 pages, and 16): the script rewrites the GET RESPONSES for the edition and its pages (never a request) so the
// reader believes the edition is longer (the real pages repeat with new page numbers). On a phone (390x844 and 360x740, light) the bottom bar's
// Previous, All pages and Next must each be the topmost thing at their own centre, no page-strip segment may lie outside the strip or over
// those buttons, and the top bar must say "of 60". At 1440x900 the 60-page strip must be shown and inside its box. The 60-page phone
// picture is saved as reader-60-pages-390x844-light.png.
// Somebody else's manga (the book's own answer rewritten): the menu in the top bar by key, whole and with nothing moved, one report, which the
// script answers itself, and the menu at FIN.
// Never presses "Retry failed pages", "Resume drawing" or any other paid control (it only counts them: at most one copy of each).
// Every other request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser, counted, and fails the run.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { errorBlock, launchChrome, sharingIsOn, untilClosed } from "./kit.mjs";
import { signInAs } from "./session.mjs";

const args = process.argv.slice(2);
const label = args[0] ?? "reader";
const bookId = args[1] ?? "";
const reduced = args.includes("--reduced");
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const API = process.env.LOOK_API ?? "http://localhost:8000";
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
const sentence = missing <= 0 ? (drawn === 1 ? "You read the one page." : `You read all ${plural(drawn)}.`) : `You read the ${drawn} drawn ${drawn === 1 ? "page" : "pages"}. ${plural(missing)} ${missing === 1 ? "is" : "are"} missing.`;
const expectFin = edition.status === "complete" || edition.status === "completed_with_failures";
info(`edition ${edition.id}: status ${edition.status}, ${total} pages, failed ${JSON.stringify(failedPages)}, FIN expected: ${expectFin}`);

const browser = await launchChrome();
const sizes = [
  [1440, 900],
  [390, 844],
  [390, 664],
];
const readerUrl = (n) => `${WEB}/books/${bookId}/read?edition=${edition.id}&page=${n}`;
/** The paper of the manga page, per theme: it must be the same in both. */
const pagePaper = new Map();

async function openContext(theme, w, h, longTotal = 0, strangers = null) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    colorScheme: theme,
    reducedMotion: reduced ? "reduce" : "no-preference",
    deviceScaleFactor: 1,
    serviceWorkers: "block",
  });
  // nothing but GET and HEAD leaves the browser, to any host: the route is on the context before any page exists
  ctx.on("requestfinished", (req) => {
    if (strangers && req.url().endsWith("/report")) return; // the script answered it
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
  await signInAs(ctx, "owner");
  // The long-manga case only: rewrite two GET RESPONSES. This route is added AFTER the abort rule above and only matches GET
  // requests for the edition and its pages; anything else (every write included) falls through to the abort rule.
  if (longTotal) {
    const isEditionGet = (u) => new RegExp(`^${API.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/editions/${edition.id}(/pages/\\d+)?(\\?.*)?$`).test(u);
    await ctx.route(
      (url) => isEditionGet(url.href),
      untilClosed(async (route) => {
        const req = route.request();
        if (req.method() !== "GET") return route.fallback();
        const u = new URL(req.url());
        const m = u.pathname.match(/\/pages\/(\d+)$/);
        if (m) {
          // page N of the long edition: a real page (the real pages repeat), with the number N
          const n = Number(m[1]);
          const real = ((n - 1) % total) + 1;
          const res = await route.fetch({ url: `${u.origin}/editions/${edition.id}/pages/${real}${u.search}` });
          const body = await res.json();
          return route.fulfill({ response: res, json: { ...body, page_number: n } });
        }
        const res = await route.fetch();
        const body = await res.json();
        const pages = Array.from({ length: longTotal }, (_, i) => ({ ...body.pages[i % body.pages.length], page_number: i + 1 }));
        return route.fulfill({ response: res, json: { ...body, page_total: longTotal, pages } });
      }),
    );
  }
  // Somebody else's manga: the book's own answer, rewritten, and the report, which the script answers itself
  if (strangers) {
    await ctx.route(
      (url) => url.href.startsWith(`${API}/books/${bookId}`),
      untilClosed(async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (req.method() === "POST" && path.endsWith("/report")) {
          strangers.push(req.postDataJSON());
          return route.fulfill({ json: { ok: true }, headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" } });
        }
        if (req.method() !== "GET" || !path.endsWith(bookId)) return route.fallback();
        const res = await route.fetch();
        return route.fulfill({ response: res, json: { ...(await res.json()), mine: false, owner_handle: "writer" } });
      }),
    );
  }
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
      // the top bar's title (its box must hold its glyphs) and the counter's centre (it must not move between the last page and FIN)
      topTitle: (() => {
        const el = document.querySelector("header p");
        return el ? { sh: el.scrollHeight, ch: el.clientHeight, text: el.textContent.trim().slice(0, 40) } : null;
      })(),
      counterCx: (() => {
        const el = document.querySelectorAll("header p")[1];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { cx: r.left + r.width / 2, text: el.textContent.trim().slice(0, 20) };
      })(),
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
          buttons: Array.from(sec.querySelectorAll("button")).map((b) => b.getAttribute("aria-label") || b.textContent.trim()),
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
    check(m.topTitle !== null && m.topTitle.sh <= m.topTitle.ch, `${tag}: the top bar's title is not clipped (scrollHeight ${m.topTitle?.sh} <= clientHeight ${m.topTitle?.ch})`);
    const lastCx = m.counterCx?.cx ?? null;
    const lastBar = m.fin === null ? await page.evaluate(() => document.querySelector("header")?.getBoundingClientRect().height ?? null) : null;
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
        check(m.fin.links.some((l) => l.text === "My shelf" && l.href === "/shelf"), `${tag}: a "My shelf" link to /shelf`);
        check(!/\b(Save|Next manga)\b/.test(m.text), `${tag}: no Save or Next manga anywhere`);
        const shares = await page.locator('button[aria-label="Share"]:visible').count();
        const wanted = sharingIsOn() ? ["Share"] : [];
        check(shares === 2 * wanted.length && m.fin.buttons.join() === wanted.join(), `${tag}: ${wanted.length ? "Share in the bar and in FIN, which holds no other button" : "no Share anywhere, and FIN holds no button"} (${shares} in all; FIN: ${m.fin.buttons.join(", ") || "none"})`);
        check(m.retryCopies <= 1 && m.resumeCopies <= 1, `${tag}: still at most one copy of each paid control under FIN`);
        check(page.url() === url0, `${tag}: the URL did not change (${page.url()})`);
        check(/The end/.test(m.text) && m.sourcesBtn === null, `${tag}: the top bar reads "The end" with no Sources`);
        check(lastCx !== null && m.counterCx !== null && Math.abs(m.counterCx.cx - lastCx) <= 1, `${tag}: "The end" sits where "Page N of M" was (centre ${lastCx?.toFixed(1)} then ${m.counterCx?.cx.toFixed(1)})`);
        const finBar = await page.evaluate(() => document.querySelector("header")?.getBoundingClientRect().height ?? null);
        check(lastBar !== null && finBar !== null && Math.abs(finBar - lastBar) <= 1, `${tag}: the top bar keeps its height under FIN (${lastBar} then ${finBar})`);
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
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);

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

/** What each long-manga run saw: { tag, strip shown }. */
const longSeen = [];
/** The long manga: the bottom bar's middle with `n` pages (the responses are rewritten, see openContext). */
async function longRun(w, h, theme, n, { shotName = "" } = {}) {
  const tag = `long ${n} pages ${w}x${h} ${theme}`;
  const { ctx, page, errors } = await openContext(theme, w, h, n);
  try {
    if (!(await openReader(page, Math.ceil(n / 2), tag))) return;
    const r = await page.evaluate(() => {
      const foot = document.querySelector("footer");
      const find = (re) => Array.from(foot.querySelectorAll("button")).find((b) => re.test(`${b.getAttribute("aria-label") ?? ""} ${b.textContent}`));
      const buttons = {
        Previous: find(/^previous/i),
        "All pages": find(/^all pages/i),
        Next: find(/^next/i),
      };
      const chip = Array.from(foot.querySelectorAll("button")).find((b) => /whole page|read size/i.test(b.textContent));
      const top = {};
      for (const [name, el] of Object.entries(buttons)) {
        if (!el) {
          top[name] = null;
          continue;
        }
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        top[name] = !!hit && (hit === el || el.contains(hit));
      }
      const rects = Object.values(buttons).concat(chip ? [chip] : []).filter(Boolean).map((el) => el.getBoundingClientRect());
      const strip = foot.querySelector('[role="img"]');
      const sr = strip ? strip.getBoundingClientRect() : null;
      const segs = strip ? Array.from(strip.children).map((c) => c.getBoundingClientRect()) : [];
      const hits = (a, b) => a.left < b.right - 0.01 && a.right > b.left + 0.01 && a.top < b.bottom - 0.01 && a.bottom > b.top + 0.01;
      const fr = foot.getBoundingClientRect();
      return {
        found: Object.fromEntries(Object.entries(buttons).map(([k, v]) => [k, !!v])),
        top,
        chip: !!chip,
        strip: !!strip,
        stripW: sr ? sr.width : 0,
        segCount: segs.length,
        segsOutside: sr ? segs.filter((g) => g.left < sr.left - 0.5 || g.right > sr.right + 0.5 || g.top < sr.top - 0.5 || g.bottom > sr.bottom + 0.5).length : 0,
        segsOverButtons: segs.filter((g) => rects.some((b) => hits(g, b))).length,
        stripOverButtons: sr ? rects.filter((b) => hits(sr, b)).length : 0,
        footerOverflow: foot.scrollWidth - foot.clientWidth,
        footerRight: fr.right,
        vw: window.innerWidth,
        stripPointerEvents: strip ? getComputedStyle(strip).pointerEvents : null,
        segW: segs.length ? Math.min(...segs.map((g) => g.width)) : 0,
        text: document.body.innerText,
      };
    });
    for (const k of ["Previous", "All pages", "Next"]) {
      check(r.found[k], `${tag}: the "${k}" button is there`);
      check(r.top[k] === true, `${tag}: "${k}" is the topmost element at its own centre`);
    }
    check(new RegExp(`Page \\d+ of ${n}\\b`).test(r.text), `${tag}: the page counter says "of ${n}"`);
    check(r.segsOutside === 0, `${tag}: no strip segment lies outside the strip's box (${r.segsOutside})`);
    check(r.segsOverButtons === 0 && r.stripOverButtons === 0, `${tag}: the strip and its segments are not over Previous, All pages, Next or the Whole page chip (${r.segsOverButtons} / ${r.stripOverButtons})`);
    check(r.footerOverflow <= 0, `${tag}: the bottom bar does not overflow sideways (${r.footerOverflow})`);
    if (r.strip) {
      check(r.segCount === n, `${tag}: the strip has one segment per page (${r.segCount})`);
      check(r.segW >= 1.99, `${tag}: every segment is at least 2 px wide (${r.segW.toFixed(2)})`);
      check(r.stripPointerEvents === "none", `${tag}: the strip catches no taps (pointer-events ${r.stripPointerEvents})`);
    }
    info(`${tag}: ${r.strip ? `strip shown, ${Math.round(r.stripW)} px wide` : "no strip (it does not fit; the top bar says the page)"}; Whole page chip ${r.chip ? "in" : "not in"} the bar`);
    longSeen.push({ tag, strip: r.strip, chip: r.chip });
    if (shotName) await shot(page, shotName);
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  } catch (e) {
    fail(`${tag}: the script stopped: ${String(e).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
}

/** Somebody else's manga: the menu in the top bar, by key, and one report. */
async function strangerRun(w, h, theme) {
  const tag = `${w}x${h} ${theme}, somebody else's`;
  const heard = [];
  const { ctx, page, errors } = await openContext(theme, w, h, 0, heard);
  const at = () => page.evaluate(() => JSON.stringify(Array.from(document.querySelectorAll("header :is(a,button,p)")).filter((e) => !e.closest("[role=menu]")).map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })));
  const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim());
  try {
    if (!(await openReader(page, 2, tag))) return;
    const m = await measure(page);
    check(m.small.length === 0 && m.offscreen.length === 0 && m.scrollW <= m.vw, `${tag}: the bar still has room for all its controls (${[...m.small, ...m.offscreen].join("; ") || "all"})`);
    check(m.topTitle.sh <= m.topTitle.ch, `${tag}: and its title is not clipped`);
    const before = await at();
    const dots = page.getByRole("button", { name: "More about this manga" });
    for (const key of ["Enter", "Space", "ArrowDown"]) {
      await dots.focus();
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      const on = await focused();
      for (const k of ["ArrowRight", "ArrowLeft", "ArrowDown", "PageDown", "End"]) await page.keyboard.press(k);
      await page.waitForTimeout(250);
      const item = await page.evaluate(() => {
        const e = document.querySelector("[role=menuitem]");
        const r = e?.getBoundingClientRect();
        return !!r && r.height >= 44 && [[r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]].every(([x, y]) => e.contains(document.elementFromPoint(x, y)));
      });
      check(on === "Report this manga" && item && /page=2(&|$)/.test(page.url()) && (await at()) === before, `${tag}: ${key} opens the menu, whole; the reader's keys turn nothing and the bar does not move`);
      if (key === "Enter") await shot(page, `${w}x${h}-${theme}-6-menu`);
      await page.keyboard.press("Escape");
      check((await page.getByRole("menu").count()) === 0 && (await focused()) === "More about this manga", `${tag}: Escape closes it, and the focus is back on the button`);
    }
    await dots.click();
    await page.getByRole("menuitem").click();
    const dialog = page.getByRole("dialog", { name: "Report this manga" });
    await dialog.getByText("It is harmful or hateful").click();
    await page.waitForTimeout(300);
    await shot(page, `${w}x${h}-${theme}-7-report`);
    await dialog.getByRole("textbox").fill("Page 2.");
    await page.keyboard.press("End");
    await dialog.getByRole("button", { name: "Send report" }).click();
    await dialog.getByText("Thank you.").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "detached" });
    check(JSON.stringify(heard) === '[{"reason":"harmful","note":"Page 2."}]' && (await focused()) === "More about this manga" && /page=2(&|$)/.test(page.url()), `${tag}: one report, and the reader is on the same page (${JSON.stringify(heard)})`);
    if (await openReader(page, total, tag)) {
      await chooseMode(page, "Page");
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(700);
      const end = await measure(page);
      check(!expectFin || (end.fin !== null && (await dots.isVisible()) && end.small.length === 0 && end.offscreen.length === 0), `${tag}: the menu is in the bar at FIN too`);
      await shot(page, `${w}x${h}-${theme}-8-fin`);
    }
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
    if (await openReader(page, 2, tag)) {
      // it goes away under the person who reads it: what the browser says of a 404 is no error here
      await ctx.route((url) => url.href.startsWith(`${API}/`) && /^\/(books|editions)\//.test(url.pathname), (route) => route.fulfill({ status: 404, json: { detail: "Not found" }, headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" } }));
      await dots.click();
      await page.getByRole("menuitem").click();
      await dialog.getByText("Something else").click();
      await dialog.getByRole("button", { name: "Send report" }).click();
      await dialog.getByText("This manga is not here any more.").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: "Back to the book" }).or(page.getByRole("link", { name: /shelf/i })).first().waitFor();
      await page.waitForTimeout(500);
      const on = await focused();
      check(on === "This manga is not here.", `${tag}: the screen that takes its place takes the focus (${on})`);
      await shot(page, `${w}x${h}-${theme}-9-gone`);
    }
  } catch (e) {
    fail(`${tag}: the script stopped: ${String(e).slice(0, 300)}`);
  } finally {
    await ctx.close();
  }
}

for (const [w, h] of sizes) for (const theme of ["light", "dark"]) await runFor(w, h, theme);
for (const [w, h] of [...sizes, [360, 640], [1024, 768]]) for (const theme of ["light", "dark"]) await strangerRun(w, h, theme);
{
  await longRun(390, 844, "light", 60, { shotName: "reader-60-pages-390x844-light" });
  await longRun(360, 740, "light", 60);
  await longRun(390, 664, "light", 60);
  await longRun(390, 844, "light", 16);
  await longRun(360, 740, "light", 16);
  await longRun(390, 664, "light", 16);
  await longRun(1440, 900, "light", 60);
  // a tablet: the "Whole page" chip is in the bar beside All pages (it never is on a phone), so the strip's box is smaller
  await longRun(700, 600, "light", 22);
  await longRun(700, 600, "light", 60);
  // the 1440 case must show the strip, inside its box; the 16-page phone cases show it too (it fits there)
  const shown = longSeen;
  for (const [t, want] of [["long 60 pages 1440x900", true], ["long 16 pages 390x844", true], ["long 16 pages 360x740", true]]) {
    const hit = shown.find((x) => x.tag.startsWith(t));
    check(!!hit && hit.strip === want, `${t}: the strip is ${want ? "shown" : "hidden"}`);
  }
  {
    const hit = shown.find((x) => x.tag.startsWith("long 22 pages 700x600"));
    check(!!hit && hit.chip === true && hit.strip === true, "long 22 pages 700x600: the Whole page chip is in the bar and the strip still fits beside it");
    const hit60 = shown.find((x) => x.tag.startsWith("long 60 pages 700x600"));
    check(!!hit60 && hit60.chip === true && hit60.strip === false, "long 60 pages 700x600: the chip is in the bar and the strip is not shown");
  }
  for (const t of ["long 60 pages 390x844", "long 60 pages 360x740", "long 60 pages 390x664"]) {
    const hit = shown.find((x) => x.tag.startsWith(t));
    check(!!hit && hit.strip === false, `${t}: no strip (60 pages do not fit a phone's bar)`);
  }
}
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
