// Run against the fixture stack, started as README.md in this folder says (sign-up open, test Google values) and seeded once with the
// two visitor books and what the people saved (the seed's --with-visitor-books --with-saves; `done` or `complete`). From the repo root:
//   node scripts/look/visitor-check.mjs [--out <dir>]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (the folder that holds the
// default screenshot folder; --out names the screenshot folder itself).
//
// What a person who did NOT make a book sees. As a guest and as a member (Sample Reader), at 1440x900 and 390x844, light and dark:
//   the shelf (a guest's "Public manga" stand, a member's "Saved from the feed" with the same two manga on it, and never the public book
//   that has no page drawn), a volume picked up on it (the finished one and the STOPPED one), a public book page, the stopped book's page, the reader (a drawn page, the Sources drawer open, the stopped book's last drawn page, FIN), the address of
//   a PRIVATE book that has an edition and a job (its book page, reader and source viewer show the very screen an address that is not
//   there shows, and nothing of the book), the address of a PUBLIC book with no page drawn yet (the same screen), and /upload.
//   And, once for each of the two people at the network: the private book's book, edition, page, PDF and job addresses answer 404
//   (the owner's answers 200, so the 404 is the access rule and not a typo), and so does the public book with no page drawn.
// As the owner (Sample Owner): the book page with Keep private in both positions (the switch is pressed, the POST is aborted, and
//   the script answers the next GET in the browser, so the page shows the other position), the private book's own page (switch on),
//   and the picked-up finished volume (its own Keep private and Read).
//   Then "Remove this book…", the last control of a book page of the owner, also at 390x700: the dialog and its words, Cancel, and
//   "Remove it" with the answer given by the script (504, 409, 200 and 404), so no book is removed. While it runs, Close is off and
//   Escape does nothing. Then the browser is signed out, or signed in as another person, before the press: the dialog stays, says
//   so and nothing is forgotten. A guest and a member see no such button. A member's private book as the owner sees it (the GET is
//   changed by the script) says who can see it.
//
// The screens of a guest and a member must never hold any of these texts (any letter case): Generate manga, Draw the pages, Resume
// drawing, Retry failed pages, Draw this page again, Continue with the next section, PDF page, MiniMax, "plan ran out", "Drawing
// stopped with an error.", "Check that the backend is running", MINIMAX_API_KEY, ./start.sh. They also hold no file input, no Keep
// private switch and no paid button. The texts are looked for in what is on screen, and in the aria-labels, titles and alt texts.
// Per screen: no sideways scroll, every link, button and field at least 44 px, sentences at least 16 px and labels at least 14 px,
// and in a dialog: focus goes in, Tab and Shift+Tab stay in, Esc closes and the page behind is live again (kit.mjs, the same
// checks as account-check.mjs).
//
// Every request that is not a GET or a HEAD, to any host, is aborted before it leaves the browser and counted. Only the owner's
// Keep private presses expect one (POST /books/<id>/visibility); the run fails on any other write, and no guest or member case
// expects any. The one other write is POST /books/<id>/remove in the owner's removal cases: the script answers it in the browser
// (route.fulfill), so it reaches no server either.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { signInAs } from "./session.mjs";
import { HAPPY, PRIVATE_TITLE, STOPPED_TITLE, audit, errorBlock, focusInChecks, lookChecks, pageLiveChecks, pageText, readStack, shelfChecks, stackProblem, launchChrome, untilClosed } from "./kit.mjs";

const argv = process.argv.slice(2);
const outAt = argv.indexOf("--out");
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = (outAt >= 0 && argv[outAt + 1] ? resolve(argv[outAt + 1]) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "visitor")) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
const fail = (m) => results.push("FAIL " + m);
const ok = (m) => results.push("ok   " + m);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));
const checkAll = (pairs) => pairs.forEach(([cond, msg]) => check(cond, msg));
/** Lines the design sets as 14 px labels (the byline under the cover, a spine's title): their size is looked at by book-check and pickup-check. */
const LABEL_LINES = '[class*="kicker"], [data-vol]';
const checkLook = async (page, scope, tag) => checkAll(await lookChecks(page, scope, tag, { labelLines: LABEL_LINES }));
/** The reader has its own bars and drawer, measured by reader-check: here only that nothing scrolls sideways. */
const checkNoSideways = async (page, tag) => check(!(await audit(page, "body")).pageWider, `${tag}: no sideways overflow`);

const apiUrl = new URL(API);
const EDITION = "8bd807c518ebcbba9dc61bee";
const CIVIL = "fa51abc2f62e287bf07874c3";

/** What a guest or a member must never read, in any letter case. */
const BANNED = [
  "Generate manga",
  "Draw the pages",
  "Resume drawing",
  "Retry failed pages",
  "Draw this page again",
  "Continue with the next section",
  "PDF page",
  "MiniMax",
  "MINIMAX_API_KEY",
  "plan ran out",
  "Drawing stopped with an error.",
  "Check that the backend is running",
  "./start.sh",
  "Remove this book",
];

const browser = await launchChrome();
let IDS;
try {
  const seen = await readStack(browser);
  const problem = stackProblem(seen);
  if (problem) {
    console.error(`The stack is not as this check needs it: ${problem}.`);
    await browser.close();
    process.exit(1);
  }
  IDS = seen.ids;
} catch (e) {
  console.error(`Could not ask the API at ${API}: ${String(e).slice(0, 160)}. Start the stack as README.md says and seed it.`);
  await browser.close();
  process.exit(1);
}
const P = IDS.priv;
const PE = IDS.privEdition;
const S = IDS.stopped;
const SE = IDS.stoppedEdition;

// ---------------------------------------------------------------------------- writes: only the owner's Keep private cases expect one
const attempts = [];
let active = null;
/** Requests the script answers itself (route.fulfill): they finish in the browser and reach no server. */
const scripted = new WeakSet();
const unexpectedOutside = [];
const wherePath = (url) => {
  const u = new URL(url);
  return u.origin === apiUrl.origin ? u.pathname : `${u.origin}${u.pathname}`;
};
/** Runs `fn`, then checks that exactly `expected` ("METHOD /path") were attempted while it ran. */
async function expectWrites(page, name, expected, fn) {
  active = { name, got: [] };
  try {
    await fn();
    await page.waitForTimeout(500);
  } finally {
    const got = active.got;
    active = null;
    const a = [...got].sort().join(" | ");
    const e = [...expected].sort().join(" | ");
    check(a === e, `${name}: ${expected.length ? `exactly ${expected.join(" | ")} attempted (aborted)` : "no write attempted"}${a === e ? "" : ` (attempted: ${a || "none"})`}`);
  }
}

async function openContext(w, h, theme, who) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block" });
  ctx.on("requestfinished", (req) => {
    if (req.method() !== "GET" && req.method() !== "HEAD" && !scripted.has(req)) fail(`a ${req.method()} reached the network: ${req.url()}`);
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
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    // the 404 screens are made by a failed request on purpose
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::|404/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

/** Opens a page and waits until the browser has been told who is signed in. `selector` names what must be there. */
async function go(page, path, selector = "main h1, main h2, [data-vol], main") {
  const answered = page.waitForResponse((r) => r.url() === `${API}/auth/me` && r.request().method() === "GET", { timeout: 20000 }).catch(() => null);
  const resp = await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 45000 });
  if (!resp) throw new Error(`${path}: no response`);
  await page.waitForSelector(selector, { timeout: 20000 });
  await answered;
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.waitForTimeout(700);
  return resp;
}

const shot = (page, name, opts = {}) => page.screenshot({ path: `${OUT}${name}.png`, ...opts });

/** What is on screen and what a screen reader is told: the text, the aria-labels, the titles and the alt texts. */
const reading = (page) =>
  page.evaluate(() => {
    const bits = [document.body.innerText];
    for (const el of document.querySelectorAll("[aria-label],[title],[alt]")) bits.push(el.getAttribute("aria-label") ?? "", el.getAttribute("title") ?? "", el.getAttribute("alt") ?? "");
    return bits.join("\n");
  });

/** A reader's screen: none of the banned texts, no file input, no Keep private switch, no paid button. */
async function noMaking(page, tag) {
  const text = (await reading(page)).toLowerCase();
  const hits = BANNED.filter((b) => text.includes(b.toLowerCase()));
  check(hits.length === 0, `${tag}: none of the banned texts${hits.length ? ` (found: ${hits.join(", ")})` : ""}`);
  const controls = await page.evaluate(() => ({
    files: document.querySelectorAll('input[type="file"]').length,
    keep: document.querySelectorAll("[data-keep-private]").length,
    paid: document.querySelectorAll("[data-paid]").length,
  }));
  check(controls.files === 0 && controls.keep === 0 && controls.paid === 0, `${tag}: no file input, no Keep private switch, no paid button (${JSON.stringify(controls)})`);
}

/** A whole screen of a reader: the banned texts, the sizes, a picture. */
async function visitorScreen(page, tag, scope, name, opts = {}) {
  await noMaking(page, tag);
  if (scope === "reader") await checkNoSideways(page, tag);
  else await checkLook(page, scope, tag);
  await shot(page, name, opts);
}

/** The three "not here" screens of the app: the book page's, the source viewer's and the reader's. */
const NOT_HERE_WORDS = ["This manga is not here.", "This page is not here."];
const NOTHING_ID = "000000000000000000000000";

/**
 * Opens `path` and waits for one of the "not here" screens. Returns the text of the screen. The 404 for a private book must be
 * the very screen a book that does not exist gets (`reference` is that text): it says nothing of the book, not even that it is there.
 */
async function notHere(page, path) {
  const answered = page.waitForResponse((r) => r.url() === `${API}/auth/me` && r.request().method() === "GET", { timeout: 20000 }).catch(() => null);
  await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 45000 });
  await page.waitForFunction((words) => words.some((w) => document.body.innerText.includes(w)), NOT_HERE_WORDS, { timeout: 20000 });
  await answered;
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.waitForTimeout(700);
  return pageText(page);
}

/** A private book's address: the same screen as an address that is not there, and nothing of the book on it. */
async function checkNotHere(page, tag, path, reference, name) {
  const body = await notHere(page, path);
  check(NOT_HERE_WORDS.some((w) => body.includes(w)), `${tag}: a "not here" screen`);
  check(body === reference, `${tag}: the same screen as an address that is not there${body === reference ? "" : ` (is ${JSON.stringify(body.slice(0, 120))})`}`);
  const leaked = [PRIVATE_TITLE, "Happy Prince", "Fixture Tales", "Civil Disobedience"].filter((x) => body.includes(x));
  check(leaked.length === 0, `${tag}: says nothing of the book${leaked.length ? ` (found: ${leaked.join(", ")})` : ""}`);
  await noMaking(page, tag);
  // sizes of the screen's own words and controls (its starburst may reach past main, as on every 404; the page itself must not scroll sideways)
  const look = await audit(page, (await page.locator("main").count()) ? "main" : "body");
  check(!look.pageWider, `${tag}: the page does not scroll sideways`);
  check(look.small.length === 0 && look.under.length === 0, `${tag}: targets and texts big enough${look.small.concat(look.under).length ? ` (${look.small.concat(look.under).join("; ")})` : ""}`);
  await shot(page, name);
}

/** The title on the cover of a book page: the words that break in two without a hyphen, and those that lie under the ribbon of a stopped manga. */
const coverWords = (page) =>
  page.evaluate(() => {
    const text = document.querySelector('main [class*="_vName_"]')?.firstChild;
    const ribbon = document.querySelector('main [class*="_ribbon_"]')?.getBoundingClientRect();
    if (!text) return ["no title on the cover"];
    const bad = [];
    for (const m of text.data.matchAll(/\S+/g)) {
      const word = document.createRange();
      word.setStart(text, m.index);
      word.setEnd(text, m.index + m[0].length);
      const boxes = [...word.getClientRects()];
      if (boxes.length > 1 && !m[0].includes("\u00AD")) bad.push(`"${m[0]}" breaks`); // a word with soft hyphens may break at one
      // the box of a word begins 5 px above its letters
      if (ribbon && boxes.some((r) => r.right > ribbon.left && r.left < ribbon.right && r.top + 5 < ribbon.bottom)) bad.push(`"${m[0]}" lies under the ribbon`);
    }
    return bad;
  });

const SIZES = [
  [1440, 900],
  [390, 844],
];
const THEMES = ["light", "dark"];
const vol = (id) => `[data-vol="${id}"]`;

/** Picks a volume up on the shelf and puts it back with Esc: one dialog, focus in, Tab stays, nothing banned. */
async function pickUp(page, id, tag, name, bannedToo = true) {
  const opener = page.locator(vol(id));
  await opener.click();
  const dlg = page.getByRole("dialog");
  await dlg.waitFor();
  await page.waitForTimeout(500);
  check((await page.getByRole("dialog").count()) === 1, `${tag}: one dialog`);
  // the maker's @handle on the cover is one line (it never breaks inside the name), at any width
  const handle = await page.evaluate(() => {
    const el = [...document.querySelectorAll("[data-fly] span")].find((e) => !e.children.length && /^@/.test((e.textContent ?? "").trim()));
    if (!el) return null;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    return { height: el.getBoundingClientRect().height, line, text: el.textContent, cut: el.scrollWidth > el.clientWidth + 1 };
  });
  check(handle !== null && handle.height < 1.5 * handle.line, `${tag}: the maker's @handle on the cover is one line (${handle ? `${handle.text}, height ${handle.height}, line ${handle.line}${handle.cut ? ", ends in …" : ""}` : "none shown"})`);
  if (bannedToo) await noMaking(page, tag);
  await checkLook(page, "[role=dialog]", tag);
  checkAll(await focusInChecks(page, tag));
  await shot(page, name);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  checkAll(await pageLiveChecks(page, `${tag} after Esc`));
  check(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), vol(id)), `${tag}: focus goes back to the volume`);
}

// ===================================================================== the guest and the member
for (const who of ["guest", "member"]) {
  for (const [w, h] of SIZES) {
    for (const theme of THEMES) {
      const sz = `${who}-${w}-${theme}`;
      const t = (what) => `${who} ${w}x${h} ${theme}: ${what}`;
      const { ctx, page, errors } = await openContext(w, h, theme, who);

      // ---- the shelf: a guest's one stand, "Public manga"; a member's one row, "Saved from the feed". None of the private book, nor the public one
      // that has no page to read yet
      const guest = who === "guest";
      const title = guest ? "Public manga" : "Saved from the feed";
      await go(page, "/shelf", vol(HAPPY));
      const shelf = await pageText(page);
      check(shelf.includes(title), t(`the shelf has the "${title}" stand`));
      check((await page.locator("[data-stand] section").count()) === 1, t("one shelf on it"));
      for (const id of [HAPPY, S]) check((await page.locator(vol(id)).count()) === 1, t(`the public book ${id.slice(0, 6)} is a volume on the stand`));
      check((await page.locator(vol(CIVIL)).count()) === 0 && !shelf.includes("Civil Disobedience"), t("the public book with no page drawn yet is not on the shelf"));
      check((await page.locator(vol(P)).count()) === 0 && !shelf.includes(PRIVATE_TITLE), t(`the private book is not on the shelf (${PRIVATE_TITLE})`));
      check(((await page.locator("main h1").innerText()) === "My shelf") === !guest, t(`its heading is ${guest ? "Public manga" : "My shelf"}`));
      // "Public manga" shows once on a phone (the h1 says it; the stand's plate stays out) and its h1 is one line on a desktop
      if (guest && w === 390) {
        const shown = await page.evaluate(() =>
          [...document.querySelectorAll("body *")].filter(
            (e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim() === "Public manga",
          ).length,
        );
        check(shown === 1, t(`"Public manga" is visible once (is ${shown})`));
        check(!/\bMy shelf\b/.test(await pageText(page)), t('no "My shelf" anywhere on the shelf'));
      }
      if (guest && w === 1440) {
        const h1 = await page.evaluate(() => {
          const el = document.querySelector("main h1");
          const cs = el ? getComputedStyle(el) : null;
          return el && cs ? { height: el.getBoundingClientRect().height, line: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2 } : null;
        });
        check(h1 !== null && h1.height < 1.5 * h1.line, t(`the Public manga h1 is one line (height ${h1?.height}, line ${h1?.line})`));
      }
      await visitorScreen(page, t("the shelf"), "main", `shelf-${sz}`);
      {
        const problems = await shelfChecks(page, t("the shelf"));
        check(problems.length === 0, t(`spine titles are whole or end in "…", no Room for more for a reader${problems.length ? ` (${problems.join("; ")})` : ""}`));
        check((await page.getByText("Room for more").count()) === 0, t('no "Room for more" on the shelf (only the maker has it)'));
      }

      // ---- the finished volume and the stopped one, picked up
      await pickUp(page, HAPPY, t("the finished volume picked up"), `pickup-finished-${sz}`);
      await pickUp(page, S, t("the stopped volume picked up"), `pickup-stopped-${sz}`);

      // ---- the public book page, and the stopped book's page
      await go(page, `/books/${HAPPY}`);
      check((await page.locator('main[data-page="visitor"]').count()) === 1, t("the book page is the reader's view"));
      await visitorScreen(page, t("the public book page"), "main", `book-${sz}`, { fullPage: true });
      await go(page, `/books/${S}`);
      check((await page.locator('main[data-page="visitor"]').count()) === 1, t("the stopped book's page is the reader's view"));
      await visitorScreen(page, t("the stopped book's page"), "main", `book-stopped-${sz}`, { fullPage: true });
      for (const width of w === 390 ? [390, 360] : [w]) {
        await page.setViewportSize({ width, height: h });
        const bad = await coverWords(page);
        check(bad.length === 0, t(`the title on the stopped book's cover has whole words, clear of the ribbon, at ${width} px${bad.length ? ` (${bad.join("; ")})` : ""}`));
      }
      await page.setViewportSize({ width: w, height: h });

      // ---- the reader: a drawn page, the Sources drawer, the stopped book, FIN
      await go(page, `/books/${HAPPY}/read?edition=${EDITION}&page=2`, "button");
      await page.getByRole("button", { name: "Sources", exact: true }).first().waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "Sources", exact: true }).first().click();
      await page.waitForSelector("#source-drawer", { timeout: 10000 });
      await page.waitForTimeout(500);
      await visitorScreen(page, t("the reader with the Sources drawer open"), "reader", `reader-sources-${sz}`);
      await go(page, `/books/${S}/read?edition=${SE}&page=6`, "button");
      await page.waitForTimeout(500);
      await visitorScreen(page, t("the stopped book's last drawn page"), "reader", `reader-stopped-${sz}`);
      // the stopped book's undrawn page: said in plain words, with no reason
      await go(page, `/books/${S}/read?edition=${SE}&page=7`, "button");
      await page.waitForTimeout(500);
      await visitorScreen(page, t("the stopped book's undrawn page"), "reader", `reader-stopped-undrawn-${sz}`);
      // FIN: the last page of the finished book, then Next
      await go(page, `/books/${HAPPY}/read?edition=${EDITION}&page=8`, "button");
      await page.waitForTimeout(600);
      const mode = page.getByRole("button", { name: "Page", exact: true }).first();
      if (await mode.count()) await mode.click();
      await page.waitForTimeout(300);
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(900);
      check((await page.locator("section[aria-labelledby=fin-heading] h1").count()) === 1, t("Next on the last page shows FIN"));
      await visitorScreen(page, t("FIN"), "reader", `reader-fin-${sz}`);

      // ---- the private book's address: the screen of an address that is not there, for the book page, the reader and the source viewer
      for (const [what, kind, path] of [
        ["the private book's address", "book", (id, ed) => `/books/${id}`],
        ["the private book's reader", "reader", (id, ed) => `/books/${id}/read?edition=${ed}&page=1`],
        ["the private book's source viewer", "source", (id, ed) => `/books/${id}/source?page=1`],
      ]) {
        const reference = await notHere(page, path(NOTHING_ID, NOTHING_ID));
        await checkNotHere(page, t(what), path(P, PE), reference, `private-404-${kind}-${sz}`);
      }
      // ---- and the address of the public book that has no page drawn yet
      await checkNotHere(page, t("the undrawn book's address"), `/books/${CIVIL}`, await notHere(page, `/books/${NOTHING_ID}`), `undrawn-404-${sz}`);

      // ---- /upload: no file input, no way to make
      await go(page, "/upload", "h1, main");
      await page.waitForTimeout(500);
      await noMaking(page, t("/upload"));
      await checkLook(page, "main", t("/upload"));
      await shot(page, `upload-${sz}`);

      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
  }

  // ---- once for each person, at the network: the private book answers 404 at every address, the owner gets 200 (so the 404 is the rule)
  {
    const guestOrMember = await browser.newContext();
    await signInAs(guestOrMember, who);
    const owner = await browser.newContext();
    await signInAs(owner, "owner");
    for (const path of [`/books/${P}`, `/editions/${PE}`, `/editions/${PE}/pages/1`, `/jobs/${IDS.privJob}`, `/books/${P}/pdf/info`, `/books/${CIVIL}`]) {
      const mine = await guestOrMember.request.get(`${API}${path}`);
      const theirs = await owner.request.get(`${API}${path}`);
      check(mine.status() === 404, `${who} GET ${path.replace(P, "<private book>").replace(CIVIL, "<public book, nothing drawn>").replace(PE, "<its edition>").replace(IDS.privJob, "<its job>")}: 404 (is ${mine.status()})`);
      check(theirs.status() === 200, `owner GET the same address: 200 (is ${theirs.status()})`);
    }
    // the shelf list holds none of the private book's rows
    const list = await (await guestOrMember.request.get(`${API}/books`)).json();
    check(Array.isArray(list) && !list.some((b) => b.id === P || b.id === CIVIL), `${who} GET /books: neither the private book nor the undrawn one is in the list`);
    await guestOrMember.close();
    await owner.close();
  }
}

// ===================================================================== the owner: Keep private in both positions, and the picked-up finished volume
for (const [w, h] of SIZES) {
  for (const theme of THEMES) {
    const sz = `${w}-${theme}`;
    const t = (what) => `owner ${w}x${h} ${theme}: ${what}`;
    const { ctx, page, errors } = await openContext(w, h, theme, "owner");
    const keep = page.locator("[data-keep-private]");
    const sw = page.getByRole("switch", { name: "Keep private" });
    const visibilityPost = `POST /books/${HAPPY}/visibility`;

    // ---- position 1: off (the book is public). Pressing the switch sends the POST, which is aborted: the switch goes back and says so
    await go(page, `/books/${HAPPY}`);
    check((await keep.count()) === 1 && (await keep.getAttribute("data-keep-private")) === "public" && !(await sw.isChecked()), t("Keep private is there, off, and the book says it is public"));
    check((await keep.innerText()).includes("Public, anyone can read it. Public manga show in the feed with your handle."), t("the line under the switch says the book is public"));
    await checkLook(page, "main", t("the book page, Keep private off"));
    await shot(page, `owner-keep-private-off-${sz}`);
    await expectWrites(page, t("pressing Keep private (off to on)"), [visibilityPost], async () => {
      await sw.click({ force: true });
    });
    check((await page.locator("[data-keep-private] [role=alert]").count()) === 1 && (await keep.getAttribute("data-keep-private")) === "public", t("the refused change puts the switch back and says so in one line"));
    await shot(page, `owner-keep-private-refused-${sz}`);

    // ---- position 2: on. The script answers the next GET of this book as private, as the server would after the change
    await ctx.route(`${API}/books/${HAPPY}`, untilClosed(async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      return route.fulfill({ response: res, json: { ...(await res.json()), visibility: "private" } });
    }));
    await go(page, `/books/${HAPPY}`);
    check((await keep.getAttribute("data-keep-private")) === "private" && (await sw.isChecked()), t("Keep private on: the switch is on and the book says it is private"));
    check((await keep.innerText()).includes("Private, only you see it"), t("the line under the switch says only you see it"));
    await checkLook(page, "main", t("the book page, Keep private on"));
    await shot(page, `owner-keep-private-on-${sz}`);
    await expectWrites(page, t("pressing Keep private (on to off)"), [visibilityPost], async () => {
      await sw.click({ force: true });
    });
    check((await page.locator("[data-keep-private] [role=alert]").count()) === 1 && (await keep.getAttribute("data-keep-private")) === "private", t("the refused change puts the switch back (still on) and says so"));
    await ctx.unroute(`${API}/books/${HAPPY}`);

    // ---- a member's private book as the site owner sees it (the script changes the GET): the line says that its maker sees it too
    await ctx.route(`${API}/books/${HAPPY}`, untilClosed(async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      return route.fulfill({ response: res, json: { ...(await res.json()), visibility: "private", mine: false, can_make: false, can_remove: false, owner_handle: "sample" } });
    }));
    await go(page, `/books/${HAPPY}`);
    check((await keep.innerText()).trim() === "Private, only the person who made it, you and people with a secret link, if there is one, can see it. Only its maker can make it public again.", t("on a member's private book the line says who sees it and who can make it public"));
    check((await sw.count()) === 0, t("on a member's private book there is no switch: the server lets only its maker make it public"));
    await checkLook(page, "main", t("a member's private book"));
    await shot(page, `owner-members-book-private-${sz}`);
    await ctx.unroute(`${API}/books/${HAPPY}`);

    // ---- the private fixture book as the owner sees it: its page opens, the switch is on (as the server says), no 404
    await go(page, `/books/${P}`);
    check((await page.locator("h1").first().innerText()).includes(PRIVATE_TITLE) && (await keep.getAttribute("data-keep-private")) === "private" && (await sw.isChecked()), t("the private book opens for its owner with Keep private on"));
    await checkLook(page, "main", t("the private book's page"));
    await shot(page, `owner-private-book-${sz}`);

    // ---- the shelf and the picked-up finished volume
    await go(page, "/shelf");
    check((await page.locator(vol(P)).count()) === 1 && (await page.locator(vol(HAPPY)).count()) === 1, t("the shelf has the owner's private book and the public ones"));
    {
      const problems = await shelfChecks(page, t("the shelf"));
      check(problems.length === 0, t(`spine titles are whole or end in "…", Room for more fits${problems.length ? ` (${problems.join("; ")})` : ""}`));
    }
    await page.locator(vol(HAPPY)).click();
    await page.getByRole("dialog").waitFor();
    await page.waitForTimeout(500);
    check((await page.getByRole("dialog").getByRole("switch", { name: "Keep private" }).count()) === 1, t("the picked-up finished volume has Keep private"));
    check((await page.getByRole("dialog").getByRole("link", { name: /^(Read|Continue from page \d+)$/ }).count()) >= 1, t("the picked-up finished volume has Read"));
    await checkLook(page, "[role=dialog]", t("the picked-up finished volume"));
    checkAll(await focusInChecks(page, t("the picked-up finished volume")));
    await shot(page, `owner-pickup-finished-${sz}`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    checkAll(await pageLiveChecks(page, t("after Esc")));

    check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
    await ctx.close();
  }
}

// ===================================================================== the owner: "Remove this book…" and its dialog
const REMOVE_WORDS = [
  "It leaves your shelf and the site. You can't undo this.",
  "If you pressed Generate for this book, MiniMax, the AI service that reads it, may have read it and made reading notes. If there are reading notes, we keep them with the PDF, its text, the plans and the drawn pages, without your account on them. Nobody can open them on the site, not even you.",
];
const UNCLEAR = "We could not tell whether the book was removed. Load this page again to see.";
const SAMPLE_STAYS = "The sample book can't be removed.";
const NOT_YOU = "You are signed out, or signed in with another account. Sign in again and look at your shelf.";
const PLACE = `ps:last-page:${EDITION}`;

/** The control is scrolled to, and nothing (the phone's bars) lies over its middle. */
const reachable = async (locator) => {
  await locator.evaluate((el) => el.scrollIntoView({ block: "center" }));
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.top >= 0 && r.bottom <= window.innerHeight && !!hit && el.contains(hit);
  });
};

for (const [w, h] of [...SIZES, [390, 700]]) {
  for (const theme of THEMES) {
    const sz = `${w}x${h}-${theme}`;
    const t = (what) => `owner ${w}x${h} ${theme}: ${what}`;
    const { ctx, page, errors } = await openContext(w, h, theme, "owner");
    const opener = page.getByRole("button", { name: "Remove this book…" });
    const dialog = page.getByRole("dialog", { name: "Remove this book?" });
    const posts = [];
    let answer = null;
    await page.route(`${API}/books/*/remove`, async (route) => {
      const req = route.request();
      if (req.method() !== "POST") return route.fallback();
      scripted.add(req);
      posts.push(wherePath(req.url()));
      const { status, body, wait = 0 } = answer;
      await new Promise((r) => setTimeout(r, wait));
      return route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" }, body: JSON.stringify(body) });
    });
    const open = async () => {
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      await dialog.waitFor();
      await page.waitForTimeout(400);
    };
    const confirm = () => dialog.getByRole("button", { name: /^Remove it/ });

    // a finished book and one not drawn yet (on a phone that one has Generate in the bottom bar)
    for (const [what, id] of [["finished", HAPPY], ["not drawn yet", CIVIL]]) {
      await go(page, `/books/${id}`);
      await opener.waitFor();
      check((await opener.count()) === 1, t(`${what}: one "Remove this book…" button`));
      const isLast = await page.evaluate(() => {
        const list = [...document.querySelectorAll("main a[href], main button, main input")].filter((e) => e.getClientRects().length && !e.closest('[data-bar="true"]'));
        return list.at(-1)?.textContent === "Remove this book…";
      });
      check(isLast, t(`${what}: it is the last control of the page`));
      check(await reachable(opener), t(`${what}: it can be reached, with nothing over it`));
    }

    await go(page, `/books/${HAPPY}`);
    await checkLook(page, "main", t("the book page with the remove button"));
    await open();
    const said = await dialog.evaluate((d) => (d.getAttribute("aria-describedby") ? document.getElementById(d.getAttribute("aria-describedby"))?.innerText ?? "" : ""));
    check(REMOVE_WORDS.every((s) => said.includes(s)) && said.replace(/\s+/g, " ").trim() === REMOVE_WORDS.join(" "), t(`the dialog is described by its two paragraphs, letter for letter (${JSON.stringify(said)})`));
    check((await dialog.locator("input").count()) === 0, t("nothing has to be typed"));
    await checkLook(page, "[role=dialog]", t("the remove dialog"));
    checkAll(await focusInChecks(page, t("the remove dialog")));
    for (const name of ["Cancel", "Remove it"]) check(await reachable(dialog.getByRole("button", { name, exact: true })), t(`"${name}" can be reached in the dialog`));
    await shot(page, `remove-dialog-${sz}`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.waitForTimeout(400);
    check((await page.getByRole("dialog").count()) === 0 && posts.length === 0, t("Cancel closes the dialog and sends nothing"));
    check(await opener.evaluate((el) => document.activeElement === el), t("after Cancel the focus is back on the button"));
    checkAll(await pageLiveChecks(page, t("after Cancel")));

    // the answer does not come back as done: the dialog says so and stays
    await open();
    for (const [status, body, line] of [
      [504, { detail: "Gateway Timeout" }, UNCLEAR],
      [409, { detail: SAMPLE_STAYS }, SAMPLE_STAYS],
    ]) {
      answer = { status, body, wait: 600 };
      await confirm().click();
      await page.waitForTimeout(150);
      check((await confirm().innerText()) === "Removing", t(`${status}: while it runs the button says Removing`));
      check(await dialog.getByRole("button", { name: "Close", exact: true }).isDisabled(), t(`${status}: while it runs Close is off`));
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      check((await page.getByRole("dialog").count()) === 1, t(`${status}: while it runs Escape does nothing`));
      await dialog.getByRole("alert").waitFor();
      check((await dialog.getByRole("alert").innerText()) === line, t(`${status}: "${line}" (is ${JSON.stringify(await dialog.getByRole("alert").innerText())})`));
      check(await reachable(confirm()), t(`${status}: "Remove it" can still be reached with the line shown`));
      await shot(page, `remove-dialog-${status}-${sz}`);
    }

    // done, and gone already: the shelf is loaded and this browser forgets the reading place
    for (const [status, body] of [
      [200, { ok: true }],
      [404, { detail: "Book not found" }],
    ]) {
      await go(page, `/books/${HAPPY}`);
      await page.evaluate((key) => localStorage.setItem(key, "3"), PLACE);
      await open();
      answer = { status, body };
      const loaded = page.waitForURL(`${WEB}/shelf`, { timeout: 20000 });
      await confirm().click();
      await loaded;
      await page.locator(vol(CIVIL)).waitFor({ timeout: 20000 });
      check((await page.getByRole("dialog").count()) === 0, t(`${status}: the shelf is loaded, with no dialog`));
      check((await page.evaluate((key) => localStorage.getItem(key), PLACE)) === null, t(`${status}: the reading place of the book is forgotten`));
    }
    // the session ends, or another account signs in, in another tab (the cookies are shared): the 404 a stranger gets removes nothing
    for (const who of ["guest", "member"]) {
      await signInAs(ctx, "owner");
      await go(page, `/books/${HAPPY}`);
      await page.evaluate((key) => localStorage.setItem(key, "3"), PLACE);
      await open();
      const other = await ctx.newPage();
      await signInAs(ctx, who);
      await other.close();
      answer = { status: 404, body: { detail: "Book not found" } };
      await confirm().click();
      await dialog.getByRole("alert").waitFor();
      await page.waitForTimeout(1500); // who is signed in has been asked again, and the page has followed
      check((await dialog.count()) === 1 && (await dialog.getByRole("alert").innerText()) === NOT_YOU, t(`404 as ${who}: the dialog stays and says "${NOT_YOU}"`));
      check(page.url() === `${WEB}/books/${HAPPY}`, t(`404 as ${who}: the page stays`));
      check((await page.evaluate((key) => localStorage.getItem(key), PLACE)) === "3", t(`404 as ${who}: the reading place is kept`));
      await checkLook(page, "[role=dialog]", t(`the remove dialog, ${who}`));
      await shot(page, `remove-dialog-not-you-${who}-${sz}`);
    }
    const route = `/books/${HAPPY}/remove`;
    check(posts.length === 6 && posts.every((p) => p === route), t(`six presses, six POSTs to the book's remove route (${posts.length})`));
    // the 504, 409 and 404 above are failed requests made on purpose
    const real = errors.filter((e) => !/status of (404|409|504)/.test(e));
    check(real.length === 0, t(`no console errors${errorBlock(real)}`));
    await ctx.close();
  }
}

check(unexpectedOutside.length === 0, `no write was attempted outside a case that expects it (${unexpectedOutside.length})`);
await browser.close();

const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log(`\nwrites attempted in the whole run: ${attempts.length}, all aborted in the browser, all expected by a case (${unexpectedOutside.length} unexpected)`);
console.log(`${bad.length ? "FAILED" : "PASSED"}: ${results.filter((r) => r.startsWith("ok")).length} ok, ${bad.length} FAIL. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
