#!/usr/bin/env node
/**
 * A manga on a person's own key, from the first press to the last page, in a real Chrome. It needs no running stack: it starts the servers of the
 * proof (scripts/own-key-proof: the real API, runner and worker, a database of their own, a made-up provider) and a web server beside them, all on
 * ports that nobody uses, and ends them all. The machine needs what that proof needs (its README.md), and Chrome.
 *
 *   node scripts/look/own-key-check.mjs [--only run|tabs|stops|background] [--out <folder for the pictures>] [--minutes 20] [--keep]
 *
 *   run         the key goes into Settings, a manga is started, the person moves to the shelf and to the reader, reloads in the middle of a call,
 *               closes the tab (paused within 15 seconds), opens it again and presses Keep drawing until it is finished; then the card of the next part
 *   tabs        two tabs with the same manga: the newest is closed and the other goes on. Another browser without the key says so. The site owner,
 *               and a press after somebody else has signed in, on the book page and in the reader
 *   stops       a wrong key, no credit, a limit, no answer: the words of each, and the way on
 *   background  the tab lies behind another one while the manga is drawn, for more than `--minutes`
 *
 * THE KEY IS MADE UP, AND NOTHING LEAVES THIS MACHINE: this Chrome finds MiniMax on this machine (own-key-minimax.mjs) and no other host. At the end
 * everything that our side got, said and wrote is searched for the key (the places of the proof, and what the browser sent to the web server).
 * The last line is PASS (exit 0) or FAIL (exit 1).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { refusal, startProvider } from "../own-key-proof/fake-provider.mjs";
import { clearUp, freePorts, inFolder, interrupt, interrupted, openFolder, problems, start, stop, until } from "../own-key-proof/processes.mjs";
import { look, places, printHits, printTable, readGuards } from "../own-key-proof/report.mjs";
import { BOOK, PAGES, randomText, REPLAY, ROOT, theStack, ticketsOnTheWire } from "../own-key-proof/stack.mjs";
import { launchChrome, lookChecks } from "./kit.mjs";
import { startMiniMax } from "./own-key-minimax.mjs";

const PARTS = { run, tabs, stops, background };
const { values: options } = parseArgs({ options: { only: { type: "string", default: "run" }, out: { type: "string" }, minutes: { type: "string", default: "20" }, keep: { type: "boolean", default: false } } });
if (!PARTS[options.only]) throw new Error(`--only is one of ${Object.keys(PARTS).join(", ")}`);
const inTheBackground = options.only === "background";
const TIME_LIMIT_MIN = inTheBackground ? Number(options.minutes) * 2 + 10 : 12;

const word = randomText(18); // it must be found in every place that is searched
const key = randomText(36);
const failed = [];
const check = (passed, what) => {
  console.log(`${passed ? "ok  " : "FAIL"} ${what}`);
  if (!passed) failed.push(what);
  return passed;
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ---------------------------------------------------------------- the servers and the person

let web, api, provider, minimax, browser;
/** The sample member and the site owner: { cookie, token } of each. */
const people = {};
/** What the provider says to the next question: a function that changes the good answer (fake-provider.mjs). */
let says;

async function startAll() {
  openFolder(word, { keep: options.keep });
  const [webPort] = await freePorts(1);
  web = `http://localhost:${webPort}`;
  const stack = theStack({ word, siteKey: randomText(36), ownKey: true, web });
  provider = await startProvider({ replay: REPLAY, record: inFolder("provider-received.txt"), word, trouble: () => says });
  const servers = await stack.startServers(provider, { open: true, pagesAtOnce: inTheBackground ? 1 : 2 });
  api = servers.api.replace("127.0.0.1", "localhost"); // the same site as the page: a browser sends the cookie along only then
  const next = createRequire(join(ROOT, "frontend/package.json")).resolve("next/dist/bin/next");
  start("web", process.execPath, [next, "dev", join(ROOT, "frontend"), "--turbopack", "-p", String(webPort)], { NEXT_PUBLIC_API_URL: api, NEXT_TELEMETRY_DISABLED: "1" });
  for (const who of ["member", "owner"]) {
    await stack.runPython(`session-${who}`, ["-m", "app.dev_session", who, "--out", inFolder(`session-${who}.json`)], { DEV_SESSIONS: "1" });
    people[who] = JSON.parse(readFileSync(inFolder(`session-${who}.json`), "utf8"));
  }
  minimax = await startMiniMax({ provider, folder: inFolder(), web });
  await until("the web server", 90, () => fetch(`${web}/privacy`).then((r) => r.ok, () => false));
  return { stack, servers };
}

const ask = async (address, init = {}, { cookie, token } = people.member) => {
  const response = await fetch(api + address, { ...init, headers: { cookie: `${cookie}=${token}`, origin: web, "x-proof": `${word}-header` } });
  if (!response.ok) throw new Error(`${address}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.json();
};
let books = 0;
/** The book of the replay. A comment at its end makes each upload another file. */
async function addBook(who = people.member) {
  const form = new FormData();
  form.append("file", new File([readFileSync(BOOK), `\n%${word}-body-${(books += 1)}\n`], `${word}-${books}.pdf`, { type: "application/pdf" }));
  const { book } = await ask("/upload", { method: "POST", body: form }, who);
  await until("the reading of the PDF", 120, async () => (await ask(`/books/${book.id}`, {}, who)).status === "parsed");
  return book.id;
}
const latest = async (book) => (await ask(`/books/${book}/editions`))[0];
const edition = async (book) => ask(`/editions/${(await latest(book)).id}`);
const drawn = (e) => e.pages.filter((page) => page.status === "accepted").length;
/** The questions that the provider got since `n`. */
const since = (n) => provider.calls.length - n;

// ---------------------------------------------------------------- the browser

const received = []; // what the browser sent to the web server, as text
const consoles = [];
const errors = [];
const dialogs = [];

const signIn = (ctx, { cookie, token }) => ctx.addCookies([{ name: cookie, value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax", secure: false }]);
/** One browser of a person, signed in. Each has a key store of its own. */
async function openBrowser(who = people.member) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true, reducedMotion: "reduce", serviceWorkers: "block" });
  await signIn(ctx, who);
  ctx.on("request", async (request) => {
    if (new URL(request.url()).origin !== web) return;
    const headers = await request.allHeaders().catch(() => request.headers());
    received.push(`${request.method()} ${request.url()}\n${JSON.stringify(headers)}\n${request.postDataBuffer()?.toString("latin1") ?? ""}`);
  });
  return ctx;
}
async function openTab(ctx, address) {
  const page = await ctx.newPage();
  page.relays = [];
  page.on("websocket", (socket) => socket.url().endsWith("/relay") && page.relays.push(socket));
  page.on("console", (message) => {
    consoles.push(message.text());
    if (message.type() === "error" && !/Failed to load resource|net::|WebSocket connection/.test(message.text())) errors.push(message.text());
  });
  page.on("pageerror", (error) => (consoles.push(String(error)), errors.push(String(error))));
  page.on("dialog", (dialog) => (dialogs.push(dialog.type()), dialog.accept().catch(() => {})));
  await go(page, address);
  return page;
}
const go = async (page, address) => {
  await page.goto(web + address, { waitUntil: "load", timeout: 90_000 });
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
};
const text = (page) => page.evaluate(() => document.body.innerText.replace(/\s+/g, " "));
/** Waits until the page says this. */
async function saysNow(page, words, what = "the page", seconds = 40) {
  const there = await page.waitForFunction((w) => document.body.innerText.replace(/\s+/g, " ").includes(w), words, { timeout: seconds * 1000 }).then(() => true, () => false);
  return check(there, `${what} says "${words}"${there ? "" : `. It says: ${(await text(page)).slice(0, 700)}`}`);
}
/** A press on a paid button, once its guard lets one through. */
const press = (page, name) => page.locator("button[data-paid=ready]").filter({ hasText: name }).first().click({ timeout: 30_000 });

/** The key goes the way of every person's: into the field of Settings, tested, saved. */
async function saveTheKey(page) {
  await page.locator("#model").getByRole("radio", { name: "My own key" }).check({ timeout: 30_000 });
  await page.locator("[data-own-key] input").click();
  await page.keyboard.insertText(key);
  await page.locator("#model").getByRole("button", { name: "Test key", exact: true }).click();
  await saysNow(page, "Key works: MiniMax answered.", "Settings");
}

const SIZES = [[390, 844], [1440, 900]];
/** One state of the site: at both sizes, light and dark, its look, its one orange control, and one sheet with the four pictures. */
async function picture(page, name, { orange = 1, whole = true } = {}) {
  const shots = [];
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(350);
      if (colorScheme === "light") {
        for (const [passed, message] of await lookChecks(page, "#main", `${name} ${width}`, { labelLines: '[class*="kicker"], [class*="madeBy"]' })) check(passed, message);
        const found = await page.locator("main a, main button, [data-bar] a, [data-bar] button").evaluateAll((all) =>
          all.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).backgroundColor === "rgb(242, 107, 29)").map((e) => e.innerText.trim()));
        check(found.length <= orange, `${name} ${width}: at most ${orange} orange control (${found.join(", ") || "none"})`);
        const wide = await page.locator('main [class*="btn"]:visible').evaluateAll((all) =>
          all.filter((e) => {
            const [box, words] = [e.getBoundingClientRect(), document.createRange()];
            words.selectNodeContents(e);
            const inside = words.getBoundingClientRect();
            return inside.left < box.left || inside.right > box.right;
          }).map((e) => e.innerText.trim()));
        check(wide.length === 0, `${name} ${width}: the words of each button are inside it${wide.length ? `. Not: ${wide.join(", ")}` : ""}`);
      }
      if (!options.out) continue;
      // A window as high as the page (`whole`): then the bars at the bottom of a phone hide nothing.
      if (whole) await page.setViewportSize({ width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
      await page.waitForTimeout(250);
      shots.push([`${width} ${colorScheme}`, (await page.screenshot()).toString("base64"), width]);
      await page.setViewportSize({ width, height });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  if (options.out) await sheet(name, shots);
}
async function sheet(name, shots) {
  const page = await browser.newPage({ viewport: { width: 2600, height: 900 } });
  const cells = shots.map(([title, png, width]) => `<figure><figcaption>${title}</figcaption><img width="${width === 390 ? 390 : 860}" src="data:image/png;base64,${png}"></figure>`).join("");
  await page.setContent(`<style>body{margin:16px;font:16px sans-serif;background:#888}main{display:flex;gap:16px;align-items:flex-start}figure{margin:0}figcaption{padding:4px 0}</style><h1>${name}</h1><main>${cells}</main>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete));
  mkdirSync(options.out, { recursive: true });
  await page.screenshot({ path: join(options.out, `${name}.png`), fullPage: true });
  await page.close();
}

/** Settings with the key, and a page of a new book that is not drawn yet. */
async function readyToDraw(who = people.member) {
  const book = await addBook(who);
  const ctx = await openBrowser(who);
  const page = await openTab(ctx, "/settings#model");
  await saveTheKey(page);
  await go(page, `/books/${book}`);
  await saysNow(page, "Draws with your own key (MiniMax M3.1 Flash).", "the estimate");
  return { ctx, page, book };
}
async function startDrawing(page, name = "Generate manga") {
  await press(page, name);
  await saysNow(page, "Keep this tab open. Your key draws from this browser.");
}

// ---------------------------------------------------------------- the parts

async function run() {
  const { ctx, page, book } = await readyToDraw();
  await saysNow(page, "Your provider bills you about");
  await saysNow(page, "MB of your internet connection.");
  await picture(page, "1-estimate");
  check(minimax.seen.tests === 1 && page.relays.length === 0, "before the press: one question to MiniMax, the test in Settings, and no line to our server");
  minimax.pace.ms = 2500;
  await startDrawing(page);
  await until("the first question", 60, () => provider.calls.length > 0);
  await until("a drawn page", 120, async () => drawn(await edition(book)) > 0);
  await saysNow(page, "Calls to MiniMax:");
  await saysNow(page, "your cost so far about");
  await picture(page, "2-drawing-here");

  const line = page.relays.at(-1);
  const goesOn = async (where) => {
    const n = provider.calls.length;
    await until(`more questions ${where}`, 60, () => since(n) >= 2).catch(() => {});
    check(since(n) >= 2 && !line.isClosed(), `${where} the manga goes on (${since(n)} more questions), over the same line`);
  };
  await page.locator('a[href="/shelf"]:visible').first().click();
  await page.waitForURL("**/shelf");
  await goesOn("on the shelf");
  await page.goBack();
  await page.locator(`a[href^="/books/${book}/read"]:visible`).first().click({ timeout: 30_000 });
  await page.waitForURL("**/read**");
  await goesOn("in the reader");
  await page.goBack();
  await page.waitForURL(`**/books/${book}`);

  await until("a question that is out", 30, () => minimax.seen.open > 0);
  const [before, asked] = [provider.calls.length, dialogs.length];
  await page.reload({ waitUntil: "load" });
  check(dialogs.slice(asked).includes("beforeunload"), "a reload while it draws: the browser asks first");
  await until("more questions after the reload", 60, () => since(before) >= 2).catch(() => {});
  const now = await edition(book);
  check(since(before) >= 2 && !now.provider_stop && now.status === "drawing", `a reload in the middle of a call: it goes on (${since(before)} more questions, ${now.status}, ${drawn(now)} of ${PAGES} pages)`);
  await saysNow(page, "Keep this tab open.");

  await until("a question that is out", 30, () => minimax.seen.open > 0);
  const closing = dialogs.length;
  await Promise.all([page.waitForEvent("close"), page.close({ runBeforeUnload: true })]);
  const closed = Date.now();
  check(dialogs.slice(closing).includes("beforeunload"), "closing the tab while it draws: the browser asks first");
  await until("the pause", 40, async () => (await edition(book)).status === "failed");
  const [paused, seconds] = [await edition(book), (Date.now() - closed) / 1000];
  check(paused.provider_stop?.code === "OWN_KEY_AWAY" && seconds <= 15, `the tab was closed: paused after ${seconds.toFixed(1)} s (${paused.provider_stop?.code})`);

  const again = await openTab(ctx, `/books/${book}`);
  await saysNow(again, `Paused while you were away. ${drawn(paused)} of ${PAGES} pages are drawn.`);
  await saysNow(again, "Keep it open this time.");
  await picture(again, "3-paused");
  await go(again, "/shelf");
  await again.locator(`[data-vol="${book}"]`).click();
  await saysNow(again, "Paused while you were away.", "the shelf");
  await picture(again, "3-paused-on-the-shelf", { whole: false });
  await go(again, `/books/${book}/read?page=${drawn(paused)}`);
  await again.waitForTimeout(1000);
  await again.keyboard.press("End");
  await saysNow(again, "Paused while you were away.", "the reader");
  await picture(again, "3-paused-in-the-reader", { whole: false });
  await go(again, `/books/${book}`);
  minimax.pace.ms = 0;
  const kept = drawn(paused);
  await startDrawing(again, "Keep drawing");
  await saysNow(again, "Your cost was about", "the finished manga", 240);
  const done = await edition(book);
  check(done.status === "complete" && drawn(done) === PAGES, `finished: ${drawn(done)} of ${PAGES} pages, ${kept} of them from before the pause`);
  await until("the line to close", 20, () => again.relays.at(-1).isClosed()).catch(() => {});
  check(again.relays.at(-1).isClosed(), "the line to our server is closed when the manga is finished");
  await picture(again, "4-finished");

  // The next part, with a key here and without. The sample was drawn whole, so these browsers are told that a section is left; the rest is the server's.
  const { sections } = await ask(`/books/${book}`);
  const other = await openBrowser();
  for (const one of [ctx, other])
    await one.route(`${api}/books/${book}/parts`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), can_continue: true, continue_from: done.id, needs_own_key: true, remaining: sections.slice(-1) } });
    });
  await go(again, `/books/${book}`);
  await saysNow(again, "My own key, MiniMax M3.1 Flash Change in Settings", "the next part");
  await again.locator("button[data-paid=ready]").filter({ hasText: "Continue" }).first().waitFor({ timeout: 30_000 });
  await picture(again, "16-next-part");
  const away = await openTab(other, `/books/${book}`);
  await saysNow(away, "There is no key in this browser.", "the next part");
  await picture(away, "17-next-part-no-key");
  return [ctx, other];
}

async function tabs() {
  const { ctx, page, book } = await readyToDraw();
  minimax.pace.ms = 3000;
  await startDrawing(page);
  await until("the first question", 60, () => provider.calls.length > 0);
  const second = await openTab(ctx, `/books/${book}`);
  await saysNow(second, "Keep this tab open.", "the second tab");
  await until("the second tab's line", 30, () => second.relays.length > 0);

  // the same person in another browser, which has no key
  const other = await openBrowser();
  const away = await openTab(other, `/books/${book}`);
  await saysNow(away, "This manga draws with the key in another browser. Keep that tab open.", "another browser");
  await picture(away, "5-another-browser");
  check(away.relays.length === 0, "the browser without a key opens no line");

  await until("a question that is out", 30, () => minimax.seen.open > 0);
  await sleep(1500);
  await second.close();
  const n = provider.calls.length;
  await until("more questions", 90, () => since(n) >= 4).catch(() => {});
  await sleep(10_000); // longer than a manga without a tab goes on
  const now = await edition(book);
  check(since(n) >= 4 && !now.provider_stop && ["drawing", "complete"].includes(now.status), `the newest of two tabs was closed: it goes on in the other (${since(n)} more questions, ${now.status})`);

  await page.getByRole("button", { name: "Stop drawing" }).first().click();
  await saysNow(page, "Keep drawing");
  await picture(page, "6-stopped");
  await saysNow(away, "There is no key in this browser.", "another browser");
  check((await away.locator('a[href="/settings#model"]').filter({ hasText: "Add my key" }).count()) > 0, "Add my key leads to Settings, Model and key");
  await picture(away, "7-no-key-stopped");

  // a book that is not drawn, where the own key is chosen and is not there
  const fresh = await addBook();
  await go(away, "/settings#model");
  await away.locator("#model").getByRole("radio", { name: "My own key" }).check();
  await go(away, `/books/${fresh}`);
  await saysNow(away, "There is no key in this browser.", "a new manga");
  await saysNow(away, "Draw with free pages", "a new manga");
  await picture(away, "8-no-key-estimate");

  // another tab signs somebody else in while the reader is open: a press starts nothing, and the page says who it is not for
  const before = provider.calls.length;
  await go(page, `/books/${book}/read`);
  await page.waitForTimeout(1000);
  await page.keyboard.press("End");
  await signIn(ctx, people.owner);
  await press(page, "Keep drawing");
  await saysNow(page, "Someone else is signed in here now, so nothing was started.", "the reader");
  await saysNow(page, "Someone else is signed in here now. Load this page again", "the reader");
  await picture(page, "20-somebody-else-in-the-reader", { whole: false });
  check(since(before) === 0, `and nothing was asked of MiniMax (${since(before)} questions)`);
  await signIn(ctx, people.member);

  // the site owner has a choice between two keys, and reads whose key draws
  const owner = await readyToDraw(people.owner);
  await picture(owner.page, "14-owner-own-key");
  // another tab has signed somebody else in, and this page does not know it yet
  const asked = provider.calls.length;
  await signIn(owner.ctx, people.member);
  await press(owner.page, "Generate manga");
  await sleep(6000);
  const made = await ask(`/books/${owner.book}/editions`, {}, people.owner);
  check(made.length === 0 && since(asked) === 0 && owner.page.relays.length === 0, `somebody else is signed in: a press starts nothing (${made.length} manga, ${since(asked)} questions, ${owner.page.relays.length} lines)`);
  await saysNow(owner.page, "Someone else is signed in here now. Load this page again", "a page that was loaded for another person");
  await picture(owner.page, "19-somebody-else");
  await Promise.all([owner.page.waitForEvent("load"), owner.page.getByRole("button", { name: "Load this page again" }).click()]);
  await sleep(3000);
  check(!(await text(owner.page)).includes("Someone else is signed in"), "loaded again, it is the page of the person who is here now");
  await signIn(owner.ctx, people.owner);
  await go(owner.page, "/settings#model");
  await owner.page.locator("#model").getByRole("radio", { name: "PanelSummary's key" }).check();
  await go(owner.page, `/books/${owner.book}`);
  await saysNow(owner.page, "PanelSummary's key Change in Settings", "the site owner's estimate");
  await picture(owner.page, "15-owner-site-key");
  return [ctx, other, owner.ctx];
}

async function stops() {
  const { ctx, page, book } = await readyToDraw();
  says = () => refusal(401, "authentication_error", `login fail: ${key} is not a valid key`);
  await startDrawing(page);
  await saysNow(page, "MiniMax said your key is wrong.", "the page", 90);
  await picture(page, "9-wrong-key");
  const toSettings = page.locator('a[href="/settings#model"]').filter({ hasText: "Check my key" });
  await toSettings.first().click();
  await page.waitForURL("**/settings#model");
  await page.locator("#model").getByRole("button", { name: "Test key", exact: true }).click({ timeout: 20_000 });
  await saysNow(page, "Key works: MiniMax answered.", "Settings");
  await go(page, `/books/${book}`);
  for (const [name, answer, words] of [
    ["10-no-credit", refusal(402, "billing_error", `insufficient balance on ${key}`), "Your MiniMax account has no credit left. Add credit at MiniMax, then keep drawing."],
    ["11-limit", refusal(429, "rate_limit_error", `rate limit reached for ${key}`), "Your MiniMax key reached its limit."],
    ["12-no-answer", refusal(500, "api_error", `the key ${key} failed`), "MiniMax did not answer."],
  ]) {
    says = () => answer;
    await press(page, "Keep drawing");
    await saysNow(page, words, "the page", 150);
    await picture(page, name);
  }
  // every page is refused for what it asks: no stop, and each page says that it could not be drawn
  says = undefined;
  await startDrawing(page, "Keep drawing");
  await until("the plan", 120, async () => (await edition(book)).pages.length > 0);
  says = () => refusal(400, "invalid_request_error", "invalid params");
  await saysNow(page, "could not be drawn", "the page", 200);
  await until("the end", 120, async () => !["drawing", "planning"].includes((await edition(book)).status)).catch(() => {});
  const end = await edition(book);
  check(!end.provider_stop && end.pages.some((p) => p.status === "failed"), `pages refused with a 400 are pages that could not be drawn, not a stop (${end.status}, ${end.pages.filter((p) => p.status === "failed").length} failed)`);
  await saysNow(page, "Retry with my key");
  await picture(page, "13-pages-refused");
  await go(page, `/books/${book}/read`);
  await page.waitForTimeout(1000);
  await page.keyboard.press("End");
  await saysNow(page, "Retry with my key", "the reader");
  await picture(page, "18-refused-in-the-reader", { whole: false });
  says = undefined;
  return [ctx];
}

/** Playwright tells Chrome that each of its tabs has the focus, and then none is ever hidden. No option of its own turns that off. */
async function letItHide(page) {
  const { _delegate, delegate = _delegate } = page._connection.toImpl(page);
  await delegate._mainFrameSession._client.send("Emulation.setFocusEmulationEnabled", { enabled: false });
}

async function background() {
  const { ctx, page, book } = await readyToDraw();
  await letItHide(page);
  minimax.pace.ms = (Number(options.minutes) * 60_000 * 1.2) / (3 * PAGES); // about three questions for a page
  await startDrawing(page);
  await until("the first question", 60, () => provider.calls.length > 0);
  await page.evaluate(() => {
    window.seen = [];
    document.addEventListener("visibilitychange", () => window.seen.push(`${document.visibilityState} ${Math.round(performance.now())}`));
  });
  const front = await ctx.newPage();
  await front.goto(`${web}/privacy`);
  await front.bringToFront();
  await sleep(1000);
  const hidden = await page.evaluate(() => document.visibilityState);
  check(hidden === "hidden", `the tab lies behind another one (${hidden})`);
  const from = Date.now();
  // a timer of the page, to see that the browser really holds a hidden tab back
  await page.evaluate(() => {
    window.beats = [];
    const beat = () => (window.beats.push(performance.now()), setTimeout(beat, 1000));
    beat();
  });
  let stopped = null;
  for (let minute = 1; ; minute += 1) {
    await sleep(60_000);
    const now = await edition(book);
    console.log(`     ${minute} min behind another tab: ${now.status}, ${drawn(now)} of ${PAGES} pages, ${provider.calls.length} questions, ${page.relays.length} line(s)`);
    stopped = now.provider_stop?.code ?? null;
    if (now.status !== "drawing" && now.status !== "planning" && now.status !== "understanding") break;
  }
  const minutes = (Date.now() - from) / 60_000;
  const end = await edition(book);
  const beats = await page.evaluate(() => window.beats);
  const longest = Math.max(...beats.slice(1).map((at, i) => at - beats[i])) / 1000;
  check((await page.evaluate(() => document.visibilityState)) === "hidden" && (await page.evaluate(() => window.seen.filter((s) => s.startsWith("visible")).length)) === 0, "it was hidden all the time");
  check(!stopped && end.status === "complete" && drawn(end) === PAGES, `drawn behind another tab: ${end.status}, ${drawn(end)} of ${PAGES} pages`);
  check(minutes >= Number(options.minutes), `it took ${minutes.toFixed(1)} min behind the other tab, at least ${options.minutes}`);
  console.log(`     a timer of one second in the page took up to ${longest.toFixed(0)} s; ${page.relays.length} line(s) to our server`);
  return [ctx];
}

// ---------------------------------------------------------------- the search

/** Everything that our side got, said and wrote, and what the browser kept or printed. */
async function searchAll({ stack, servers }, contexts) {
  const kept = [];
  for (const ctx of contexts) {
    kept.push(JSON.stringify(await ctx.cookies()));
    for (const page of ctx.pages()) kept.push(await page.evaluate(() => JSON.stringify([location.href, { ...localStorage }, { ...sessionStorage }, history.state, window.name, document.documentElement.outerHTML])));
  }
  await browser.close();
  await stack.readOutcomes(servers);
  const ids = (await Promise.all((await ask("/books")).map(({ id }) => latest(id).catch(() => null)))).filter(Boolean).map(({ id }) => id);
  writeFileSync(inFolder("receipts.json"), JSON.stringify({ exported_for: word, all: await Promise.all(ids.map((id) => ask(`/editions/${id}/receipts`))) }, null, 1));
  await stop("web");
  await minimax.close();
  const rowsInDatabase = await stack.endAndDump(provider);
  for (const [name, texts] of [["web-received.txt", received], ["browser-kept.txt", kept], ["browser-console.txt", consoles]]) appendFileSync(inFolder(name), texts.map((one) => `\n>>> ${one}`).join("") || "\n>>> (nothing)");
  const requests = (file) => readFileSync(file, "latin1").split("\n>>> ").length - 1;
  const more = [["web server: all it received", "web-received.txt", "/_next/"], ["web server: log", "logs/web.log", "GET /books/"], ["browser: cookies, storage, address, page", "browser-kept.txt", "<html"], ["browser: console", "browser-console.txt"]];
  const list = [...places({ rowsInDatabase, ownDatabase: true, ownKey: true }), ...more.map(([name, file, shows]) => ({ name, files: [inFolder(file)], count: requests, mayBeEmpty: true, shows, expected: [], noWord: true }))];
  const { goals } = readGuards({ ownKey: true });
  const results = list.map((place) => look(place, { word, user: key, ticket: ticketsOnTheWire() }));
  printTable(results);
  printHits(results);
  const wrong = results.filter((result) => result.wrong.length > 0);
  const ours = results.filter((result) => !result.name.startsWith("OUTSIDE"));
  const found = ours.filter((result) => result.hits.user.length > 0).length;
  check(found === 0, `the key is in ${found} of the ${ours.length} places of our side and of the browser that were searched (${goals} goals)`);
  check(wrong.length === 0, `each place was searched and had what it must have${wrong.length ? `. Not: ${wrong.map((result) => `${result.name} (${result.wrong.join(", ")})`).join("; ")}` : ""}`);
  check(provider.calls.every((call) => call.key === key), `each of the ${provider.calls.length} questions to MiniMax had the person's key`);
  check(minimax.seen.strange.length === 0, `MiniMax got nothing else, and no cookie${minimax.seen.strange.length ? `: ${minimax.seen.strange.join(", ")}` : ""}`);
  check(errors.length === 0, `no errors in the console${errors.length ? `: ${[...new Set(errors)].join(" | ").replaceAll(key, "(the key)").slice(0, 900)}` : ""}`);
}

const began = Date.now();
setTimeout(() => interrupt(`its time limit of ${TIME_LIMIT_MIN} min`), TIME_LIMIT_MIN * 60_000).unref();
try {
  console.log(`own-key check: ${options.only}\n`);
  const all = await startAll();
  const back = inTheBackground ? { ignoreDefaultArgs: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] } : {};
  browser = await launchChrome({ args: [`--host-resolver-rules=${minimax.rule}`], ...back });
  const contexts = await PARTS[options.only]();
  await searchAll(all, contexts);
} catch (error) {
  if (!interrupted) check(false, String(error.stack ?? error).replaceAll(key, "(the key)").slice(0, 1500));
  await browser?.close().catch(() => {});
}
if (interrupted) await new Promise(() => {}); // interrupt() ends this process
await clearUp().catch((error) => problems.push(error.message));
for (const problem of problems) check(false, problem.replaceAll(key, "(the key)"));
console.log(`\nTime: ${Math.round((Date.now() - began) / 1000)} s\n${failed.length === 0 ? "PASS" : `FAIL (${failed.length})`}`);
process.exit(failed.length === 0 ? 0 : 1);
