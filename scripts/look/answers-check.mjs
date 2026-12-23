// Run against the fixture stack, started as README.md in this folder says and seeded once (`done`; the two visitor books do no harm). From the repo root:
//   node scripts/look/answers-check.mjs [--only delete,switch,...] [--out <dir>]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (the folder that holds the
// default screenshot folder; --out names the screenshot folder itself).
//
// What a screen says when an answer is lost, late or refused: it never says that something was done, or was not done, when that is not
// known. At 390x844 light and 1440x900 dark, in a real Chrome, each case on the real screen:
//   delete    a 401 to "Delete my account": the dialog and its sentence stay, and Settings turns into the guest's only when the dialog is
//             closed; while the server is asked the field is read-only and Close is off, and neither loses focus; after a deletion the
//             shelf says once that the account was deleted
//   switch    Keep private and "New manga are public" when the answer is lost or a 504: the server is asked again, and the switch shows what
//             it says; when that fails too the line says so. Nothing on the page moves, but for that last line under Keep private: no
//             room is held for it, and the page may grow by one line
//   account   the display name and the handle, the same way
//   remove    another account signs in while the dialog is open: a second dialog says the same as the first, and the page loads its book
//             again when the dialog is closed; when nobody knew who was signed in as the page opened, that is asked before anything is sent
//   gone      a book that was removed in another tab: the book page while the PDF is read and while pages are drawn, and the upload page
//   upload    an answer that is lost, a 500, a 503 with the server's own reason, the two 429s (only one can be tried again) and a 401 (Sign in)
//   offline   GET /auth/me keeps failing: the shelf and Settings, Account show the offline line and Try again, and go on by themselves
//   members   the site owner on a member's book: the switch while it is public, only a line while it is private
// Per screen: no sideways scroll, targets of 44 px, texts of 16 px (sentences) and 14 px (labels), at most one orange control in the page.
//
// Every request that is not a GET or a HEAD is answered by the script in the browser, or aborted; one that no case expects fails the run.
// Nothing reaches the server, so no book, account or setting changes, and nothing that draws is pressed.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signInAs } from "./session.mjs";
import { HAPPY, errorBlock, launchChrome, lookChecks } from "./kit.mjs";

const argv = process.argv.slice(2);
const option = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : undefined);
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const OUT = (option("--out") ? resolve(option("--out")) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "answers")) + "/";
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (cond, msg) => results.push((cond ? "ok   " : "FAIL ") + msg);
const checkAll = (pairs) => pairs.forEach(([cond, msg]) => check(cond, msg));

const CIVIL = "fa51abc2f62e287bf07874c3";
const EDITION = "8bd807c518ebcbba9dc61bee";
const VIEWS = [
  [390, 844, "light"],
  [1440, 900, "dark"],
];
// the words of the screens (frontend/lib/words.ts)
const W = {
  deleteButton: "Delete account…",
  deleteTitle: "Delete your account?",
  deleteConfirm: "Delete my account",
  deleteSignedOut: "You are signed out, so we could not tell whether your account was deleted. Sign in again: if your books are still there, it was not deleted.",
  deleted: "Your account was deleted.",
  saveFailed: "Saving did not work. Try again.",
  saveUnclear: "We could not tell whether this was saved. Load this page again to see.",
  public: "Public, anyone can find it on this site and read it",
  privateOwner: "Private, only you see it",
  privateMembers: "Private, only the person who made it and you can see it. Only they can make it public again.",
  notYou: "You are signed out, or signed in with another account. Sign in again and look at your shelf.",
  removeFailed: "Removing did not work. Try again.",
  notHere: "This manga is not here.",
  bookRemoved: "This book was removed.",
  mayBeThere: "It may have been added: look at your shelf.",
  signInFirst: "Sign in first.",
  noRoom: "PanelSummary has no room for new books right now. Try again later.",
  stillOpen: "Your other PDF is still being added. Try again when that is done.",
  dayLimit: "You can add 5 books a day. Try again tomorrow.",
};

const browser = await launchChrome();

/** What the script answers a request with. `lost`: no answer at all. */
const lost = "lost";
const cors = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true" };

/**
 * One person's browser. `answers` holds what the script answers itself, by "METHOD /path": a function of the server's own answer (for a
 * GET that changes it), `lost`, or [status, body, wait]. A case changes it while it runs. Everything else goes on, except writes.
 */
async function open(who, [w, h, theme], answers) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block" });
  const seen = [];
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const what = `${req.method()} ${url.origin === new URL(API).origin ? url.pathname : url.href}`;
    const isRead = req.method() === "GET" || req.method() === "HEAD";
    if (url.origin === new URL(API).origin) seen.push(what);
    const answer = url.origin === new URL(API).origin ? answers[what] : undefined;
    if (answer === lost) return route.abort();
    if (Array.isArray(answer)) {
      const [status, body, wait = 0] = answer;
      await new Promise((r) => setTimeout(r, wait));
      return route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) }).catch(() => undefined);
    }
    if (typeof answer === "function") {
      const res = await route.fetch();
      return route.fulfill({ response: res, json: answer(await res.json()) }).catch(() => undefined);
    }
    if (isRead) return route.continue();
    results.push(`FAIL a write no case expects (aborted): ${what}`);
    return route.abort();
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
    if (m.type() === "error" && !/Failed to load resource|ERR_FAILED|net::/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, seen, errors, count: (what) => seen.filter((s) => s === what).length };
}

async function go(page, path, selector = "main") {
  await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 45000 });
  await page.waitForSelector(selector, { timeout: 20000 });
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.waitForTimeout(700);
}
const shot = (page, name) => page.screenshot({ path: `${OUT}${name}.png` });
const text = (locator) => locator.innerText({ timeout: 4000 }).then((t) => t.replace(/\s+/g, " ").trim(), () => null);
/** The orange controls on screen in `scope`. */
const orange = (page, scope = "main") =>
  page.locator(`${scope} :is(a,button,label)`).evaluateAll((els) => els.filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).backgroundColor === "rgb(242, 107, 29)").map((e) => e.textContent.trim()));
/** A finished state: the sizes, one orange control at most, a picture. */
async function look(page, tag, name, scope = "main") {
  const sizes = await lookChecks(page, scope, tag, { labelLines: '[class*="kicker"], [data-vol]' });
  // the drop zone's own input is one pixel on purpose: the label around it is the target, and it is measured
  checkAll(sizes.map(([cond, msg]) => [cond || /\(too small: INPUT 1x1\)$/.test(msg), msg]));
  const o = await orange(page, scope);
  check(o.length <= 1, `${tag}: at most one orange control (${JSON.stringify(o)})`);
  await shot(page, name);
}
const guestMe = (b) => ({ ...b, user: null, can_make: false, can_delete: false });

const cases = {
  async delete(view) {
    const [w, h, theme] = view;
    const t = (what) => `delete ${w}x${h} ${theme}: ${what}`;
    const typeAndPress = async (page) => {
      await page.locator("#account").getByRole("button", { name: W.deleteButton }).click();
      const dlg = page.getByRole("dialog", { name: W.deleteTitle });
      await dlg.getByRole("textbox").fill("sample");
      return dlg;
    };
    for (const how of ["Cancel", "Close", "Escape"]) {
      const answers = { "POST /auth/delete": [401, { detail: "Sign in first." }, 500] };
      const { ctx, page, count, errors } = await open("member", view, answers);
      await go(page, "/settings");
      const dlg = await typeAndPress(page);
      answers["GET /auth/me"] = guestMe;
      const asked = count("GET /auth/me");
      const field = dlg.getByRole("textbox");
      await field.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      check((await field.getAttribute("readonly", { timeout: 1000 })) !== null && (await field.evaluate((el) => document.activeElement === el && !el.disabled)), t("while the server is asked the field is read-only and keeps its focus"));
      const close = dlg.getByRole("button", { name: "Close", exact: true });
      check((await close.getAttribute("aria-disabled")) === "true" && (await close.getAttribute("disabled")) === null, t("while the server is asked Close is off (aria-disabled)"));
      await page.waitForTimeout(2000);
      check((await dlg.count()) === 1, t("after the 401 the dialog is still there"));
      check((await text(page.getByRole("dialog").getByRole("alert"))) === W.deleteSignedOut, t(`after the 401 it says: ${W.deleteSignedOut}`));
      check(count("GET /auth/me") === asked, t("who is signed in is not asked while the dialog is open"));
      if (how === "Cancel") await look(page, t("the dialog after a 401"), `delete-401-${w}-${theme}`, "[role=dialog]");
      if (how === "Escape") await page.keyboard.press("Escape");
      else await dlg.getByRole("button", { name: how, exact: true }).click({ timeout: 3000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      check((await page.getByRole("dialog").count()) === 0 && (await page.locator('#account a[href*="/auth/google/start"]').count()) === 1, t(`${how}: the dialog closes, and Account is the guest's now`));
      check(await page.evaluate(() => document.activeElement?.id === "main"), t(`${how}: focus is on the page, not lost`));
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
    {
      const answers = { "POST /auth/delete": [200, { ok: true }] };
      const { ctx, page, errors } = await open("member", view, answers);
      await go(page, "/settings");
      const dlg = await typeAndPress(page);
      answers["GET /auth/me"] = guestMe;
      await dlg.getByRole("button", { name: W.deleteConfirm }).click();
      await page.waitForURL(`${WEB}/`, { timeout: 15000 });
      await page.waitForSelector("[data-vol]", { timeout: 20000 });
      await page.waitForTimeout(700);
      const notice = page.locator("#app-content > [role=status]");
      check((await text(notice)) === W.deleted, t(`after a deletion the shelf says: ${W.deleted} (is ${JSON.stringify(await text(notice))})`));
      check(page.url() === `${WEB}/`, t("the address says nothing about it"));
      await look(page, t("the shelf after a deletion"), `deleted-${w}-${theme}`, "#app-content");
      await page.reload();
      await page.waitForSelector("[data-vol]", { timeout: 20000 });
      await page.waitForTimeout(700);
      check((await text(notice)) === "", t("loaded again, it does not say it a second time"));
      // the page still goes back and forth after it
      await page.locator("[data-vol]").first().waitFor();
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
  },

  async switch(view) {
    const [w, h, theme] = view;
    const t = (what) => `switch ${w}x${h} ${theme}: ${what}`;
    // ---- a book
    const post = `POST /books/${HAPPY}/visibility`;
    const get = `GET /books/${HAPPY}`;
    const answers = { [post]: lost };
    const { ctx, page, errors } = await open("owner", view, answers);
    const keep = page.locator("[data-keep-private]");
    const sw = page.getByRole("switch", { name: "Keep private" });
    const line = keep.locator("p");
    const heights = () => page.evaluate(() => [document.querySelector("[data-keep-private]").getBoundingClientRect().height, document.documentElement.scrollHeight].map(Math.round));
    const height = async () => (await heights()).join("/");
    const state = async () => `${await sw.isChecked()} ${await text(line)}`;
    const press = async () => {
      await sw.click({ force: true });
      await page.waitForTimeout(900);
    };
    await go(page, `/books/${HAPPY}`);
    const first = await heights();
    const before = first.join("/");
    // saved, but the answer was lost: the book is private now
    answers[get] = (b) => ({ ...b, visibility: "private" });
    await press();
    check((await state()) === `true ${W.privateOwner}` && (await keep.getByRole("alert").count()) === 0, t(`the answer was lost and the book is private: the switch says so (${await state()})`));
    // public again, a 504, and the book says it is still private
    answers[post] = [504, { detail: "" }];
    await press();
    check((await state()) === `true ${W.saveFailed}`, t(`a 504 and the book is still private: ${W.saveFailed} (${await state()})`));
    check((await height()) === before, t(`nothing moved (${before} to ${await height()})`));
    // public again and it worked after all: a book that is public never stands under a switch that says private
    delete answers[get];
    await press();
    check((await state()) === `false ${W.public}`, t(`a 504 and the book is public: the switch says so (${await state()})`));
    // the second look fails too
    answers[post] = lost;
    answers[get] = lost;
    await press();
    check((await text(line)) === W.saveUnclear && (await keep.getByRole("alert").count()) === 1, t(`the second look fails too: ${W.saveUnclear} (is ${await text(line)})`));
    // no room is held for this line (every private book would show it empty): the block and the page may grow by one line of 16 px text, no more
    const grown = (await heights()).map((now, i) => now - first[i]);
    check(grown.every((px) => px >= 0 && px <= 24), t(`the longer line adds one line at most (the block ${grown[0]} px, the page ${grown[1]} px, of ${before})`));
    await keep.scrollIntoViewIfNeeded();
    await look(page, t("the book page, not known"), `switch-unclear-${w}-${theme}`);
    check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
    await ctx.close();
    // ---- "New manga are public"
    {
      const answers = { "POST /auth/me": lost };
      const { ctx, page, errors } = await open("member", view, answers);
      await go(page, "/settings", "#privacy");
      const box = page.locator("#privacy");
      const sw = box.getByRole("switch");
      const was = await sw.isChecked();
      const height = () => box.evaluate((el) => Math.round(el.getBoundingClientRect().height));
      const before = await height();
      answers["GET /auth/me"] = (b) => ({ ...b, user: { ...b.user, default_visibility: was ? "private" : "public" } });
      await sw.click({ force: true });
      await page.waitForTimeout(900);
      check((await sw.isChecked()) === !was && (await box.getByRole("alert").count()) === 0, t("New manga are public: the answer was lost and it was saved: the switch stays"));
      delete answers["GET /auth/me"];
      await sw.click({ force: true });
      await page.waitForTimeout(900);
      check((await sw.isChecked()) === was && (await box.getByRole("alert").count()) === 0, t("New manga are public: back again, the answer lost, and saved"));
      await sw.click({ force: true });
      await page.waitForTimeout(900);
      check((await sw.isChecked()) === was && (await text(box.getByRole("alert"))) === W.saveFailed, t(`New manga are public: the server still has the old choice: ${W.saveFailed}`));
      answers["GET /auth/me"] = lost;
      await sw.click({ force: true });
      await page.waitForTimeout(900);
      check((await text(box.getByRole("alert"))) === W.saveUnclear, t(`New manga are public: the second look fails too: ${W.saveUnclear}`));
      check((await height()) === before, t(`Privacy: nothing moved for the line (${before} to ${await height()})`));
      await box.scrollIntoViewIfNeeded();
      await look(page, t("Settings, Privacy, not known"), `settings-unclear-${w}-${theme}`, "#privacy");
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
  },

  async account(view) {
    const [w, h, theme] = view;
    const t = (what) => `account ${w}x${h} ${theme}: ${what}`;
    const answers = { "POST /auth/me": [504, { detail: "" }] };
    const { ctx, page, errors } = await open("member", view, answers);
    await go(page, "/settings", "#account");
    const acc = page.locator("#account");
    const name = acc.getByLabel("Display name", { exact: true });
    const handle = acc.getByLabel("Handle", { exact: true });
    answers["GET /auth/me"] = (b) => ({ ...b, user: { ...b.user, name: "Sample Reader Two" } });
    await name.fill("Sample Reader Two");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    check((await acc.getByRole("alert").count()) === 0 && (await name.inputValue()) === "Sample Reader Two", t("the name was saved although its answer was a 504: no alert"));
    answers["GET /auth/me"] = lost;
    await handle.fill("sample_two");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    check((await text(acc.getByRole("alert"))) === W.saveUnclear && (await handle.inputValue()) === "sample_two", t(`the handle, and the second look fails too: ${W.saveUnclear}`));
    await look(page, t("the handle, not known"), `handle-unclear-${w}-${theme}`, "#account");
    check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
    await ctx.close();
  },

  async remove(view) {
    const [w, h, theme] = view;
    const t = (what) => `remove ${w}x${h} ${theme}: ${what}`;
    const post = `POST /books/${HAPPY}/remove`;
    const get = `GET /books/${HAPPY}`;
    const opener = (page) => page.getByRole("button", { name: "Remove this book…" });
    const dialog = (page) => page.getByRole("dialog", { name: "Remove this book?" });
    const press = async (page) => {
      await opener(page).click();
      await dialog(page).getByRole("button", { name: /^Remove it/ }).click();
      await page.waitForTimeout(1500);
    };
    {
      const answers = { [post]: [404, { detail: "Book not found" }] };
      const { ctx, page, count, errors } = await open("owner", view, answers);
      await go(page, `/books/${HAPPY}`);
      const said = () => text(dialog(page).getByRole("alert"));
      // another account signs in in another tab (the cookies are shared); the page keeps the book it has, as after a failed load
      await signInAs(ctx, "member");
      const loads = count(get);
      answers[get] = lost;
      await press(page);
      check((await said()) === W.notYou, t(`first dialog: ${W.notYou}`));
      check(count(get) === loads, t("the page does not load its book while the dialog is open"));
      await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForTimeout(800);
      check(count(get) === loads + 1, t(`the dialog is closed: the page loads its book again (${count(get) - loads} times)`));
      await press(page).catch(() => undefined);
      check(page.url() === `${WEB}/books/${HAPPY}` && (await said()) === W.notYou, t(`second dialog: the same sentence, and not the shelf (${page.url().replace(WEB, "")}, ${JSON.stringify(await said())})`));
      // with an answer for the new account: nothing of the other person's is offered any more
      answers[get] = (b) => ({ ...b, mine: false, can_edit: false, can_make: false, can_remove: false, can_see_source: false });
      if (await dialog(page).count()) await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForTimeout(1000);
      check((await opener(page).count()) === 0 && (await page.locator("h1").count()) === 1, t("the book as the new account sees it has no Remove this book…"));
      await look(page, t("the page after another account signed in"), `remove-other-account-${w}-${theme}`);
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
    // nobody knew who was signed in as the page opened: that is asked before anything is sent
    for (const [who, me, wanted, posts] of [
      ["another account", (b) => ({ ...b, user: { ...b.user, id: "0123456789abcdef01234567", handle: "writer", role: "member" } }), W.notYou, 0],
      ["nobody", guestMe, W.notYou, 0],
      ["no answer", lost, W.removeFailed, 0],
      ["the person who has the book", undefined, "We could not tell whether the book was removed. Load this page again to see.", 1],
    ]) {
      const answers = { [post]: [504, { detail: "" }], "GET /auth/me": lost };
      const { ctx, page, count } = await open("owner", view, answers);
      await go(page, `/books/${HAPPY}`);
      if (me === undefined) delete answers["GET /auth/me"];
      else answers["GET /auth/me"] = me;
      await press(page);
      const said = await text(dialog(page).getByRole("alert"));
      check(said === wanted && count(post) === posts, t(`/auth/me had failed, now it says ${who}: "${wanted}", ${posts} sent (is ${JSON.stringify(said)}, ${count(post)})`));
      await ctx.close();
    }
  },

  async gone(view) {
    const [w, h, theme] = view;
    const t = (what) => `gone ${w}x${h} ${theme}: ${what}`;
    const NOT_FOUND = [404, { detail: "Book not found" }];
    // ---- the book page while the PDF is read
    {
      const get = `GET /books/${CIVIL}`;
      const answers = { [get]: (b) => ({ ...b, status: "parsing" }) };
      const { ctx, page, count, errors } = await open("owner", view, answers);
      await go(page, `/books/${CIVIL}`, "main[data-state=reading]");
      answers[get] = NOT_FOUND;
      answers[`GET /books/${CIVIL}/editions`] = NOT_FOUND;
      await page.waitForTimeout(3500);
      check((await text(page.locator("h1"))) === W.notHere, t(`reading: the page says "${W.notHere}" (is ${JSON.stringify(await text(page.locator("h1")))})`));
      const asked = count(get);
      await page.waitForTimeout(3000);
      check(count(get) === asked, t("reading: the page stops asking for it"));
      await look(page, t("removed while it was read"), `gone-book-${w}-${theme}`);
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
    // ---- the book page while pages are drawn: it is the edition that is asked for
    {
      const edition = `GET /editions/${EDITION}`;
      const answers = { [edition]: (b) => ({ ...b, status: "drawing" }) };
      const { ctx, page } = await open("owner", view, answers);
      await go(page, `/books/${HAPPY}`, "main[data-state]");
      answers[edition] = [404, { detail: "Edition not found" }];
      answers[`GET /books/${HAPPY}`] = NOT_FOUND;
      answers[`GET /books/${HAPPY}/editions`] = NOT_FOUND;
      await page.waitForTimeout(3500);
      check((await text(page.locator("h1"))) === W.notHere, t(`drawing: the page says "${W.notHere}" (is ${JSON.stringify(await text(page.locator("h1")))})`));
      await ctx.close();
    }
    // ---- the upload page
    for (const [who, me, words] of [
      ["the same person", undefined, W.bookRemoved],
      ["nobody any more", guestMe, W.notYou],
    ]) {
      const job = "GET /jobs/00000000000000000000000a";
      const running = { id: "00000000000000000000000a", kind: "parse", status: "running", stage: "parsing", done: 0, total: 1, message: "", error: null, events: [], created_at: "2026-12-23T00:00:00Z", finished_at: null };
      const answers = { "POST /upload": [200, { book: { id: "00000000000000000000000b", title: "A Test", status: "parsing" }, job_id: "00000000000000000000000a", cached: false }], [job]: [200, running] };
      const { ctx, page, errors } = await open("owner", view, answers);
      await go(page, "/upload", "input[type=file]");
      await page.locator("input[type=file]").setInputFiles({ name: "a-test.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") });
      await page.waitForSelector("[data-zone=reading]");
      answers[job] = [404, { detail: "Job not found" }];
      answers["GET /books/00000000000000000000000b"] = NOT_FOUND;
      if (me) answers["GET /auth/me"] = me;
      await page.waitForTimeout(3000);
      const zone = await text(page.locator("[data-zone]"));
      check(!!zone?.includes(words), t(`upload, ${who}: "${words}" (is ${JSON.stringify(zone)})`));
      check((await page.locator("input[type=file]").count()) === 1, t(`upload, ${who}: another PDF can be chosen`));
      await look(page, t(`upload, ${who}`), `gone-upload-${me ? "signed-out" : "removed"}-${w}-${theme}`);
      check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
      await ctx.close();
    }
  },

  async upload(view) {
    const [w, h, theme] = view;
    const t = (what) => `upload ${w}x${h} ${theme}: ${what}`;
    const send = async (page) => {
      await page.locator("input[type=file]").setInputFiles({ name: "a-test.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") });
      await page.waitForTimeout(1000);
    };
    for (const path of ["/upload", "/welcome"]) {
      for (const [name, answer, said, not] of [
        ["lost", lost, ["reach", W.mayBeThere], [W.signInFirst]],
        ["500", [500, { detail: "" }], ["The server answered 500.", W.mayBeThere], ["We couldn’t add this PDF", W.signInFirst]],
        ["503", [503, { detail: W.noRoom }], [W.noRoom], [W.mayBeThere]],
        ["429-open", [429, { detail: W.stillOpen }], [W.stillOpen, "Choose another PDF"], [W.mayBeThere]],
        ["429-day", [429, { detail: W.dayLimit }], [W.dayLimit, "Choose another PDF"], [W.mayBeThere]],
        ["401", [401, { detail: W.signInFirst }], [W.signInFirst], [W.mayBeThere]],
      ]) {
        const answers = { "POST /upload": answer };
        const { ctx, page, errors, seen } = await open("owner", view, answers);
        await go(page, path, "input[type=file]");
        await send(page);
        const main = (await text(page.locator("main"))) ?? "";
        check(said.every((s) => main.includes(s)) && not.every((s) => !main.includes(s)), t(`${path}, ${name}: says ${JSON.stringify(said)} and not ${JSON.stringify(not)}`));
        await page.evaluate(() => window.scrollTo(0, 0));
        // the landing's own sizes are looked at by shots.mjs: here only its first screen with the line
        if (path === "/upload") await look(page, t(`${path}, ${name}`), `upload-${name}-${w}-${theme}`);
        else await shot(page, `welcome-${name}-${w}-${theme}`);
        if (name.startsWith("429")) {
          // the day's limit: only another PDF tomorrow. The other PDF still on its way: the same file goes again with one press.
          const again = page.locator("main [data-zone=error]").getByRole("button", { name: "Try again", exact: true });
          check((await again.count()) === (name === "429-open" ? 1 : 0), t(`${path}, ${name}: "Try again" is ${name === "429-open" ? "there" : "not there"}`));
          if (await again.count()) {
            const before = seen.filter((r) => r === "POST /upload").length;
            await again.click();
            await page.waitForTimeout(600);
            check(seen.filter((r) => r === "POST /upload").length === before + 1, t(`${path}, ${name}: it sends the same PDF again`));
          }
        }
        if (name === "401") {
          const button = page.locator("main [data-zone=error]").getByRole("button", { name: "Sign in", exact: true });
          check((await button.count()) === 1, t(`${path}, 401: "Sign in" stands beside the sentence`));
          if (await button.count()) {
            await button.click();
            check(await page.getByRole("dialog", { name: "Sign in" }).waitFor({ timeout: 3000 }).then(() => true, () => false), t(`${path}, 401: it opens the sign-in dialog`));
            await page.keyboard.press("Escape");
            await page.waitForTimeout(400);
            check(((await text(page.locator("main"))) ?? "").includes(W.signInFirst), t(`${path}, 401: the sentence is still there afterwards`));
          }
        }
        check(errors.length === 0, t(`${path}, ${name}: no console errors${errorBlock(errors)}`));
        await ctx.close();
      }
    }
  },

  async offline(view) {
    const [w, h, theme] = view;
    const t = (what) => `offline ${w}x${h} ${theme}: ${what}`;
    for (const [path, name, there] of [
      ["/", "shelf", "[data-vol]"],
      ["/settings", "settings", "#account input"],
    ]) {
      const answers = { "GET /auth/me": lost };
      const { ctx, page, errors } = await open("member", view, answers);
      await go(page, path);
      await page.waitForTimeout(800);
      const scope = path === "/" ? "main" : "#account";
      const said = (await text(page.locator(scope))) ?? "";
      check(/Can't reach/.test(said), t(`${path}: the offline line is there (${JSON.stringify(said.slice(0, 120))})`));
      const again = page.locator(scope).getByRole("button", { name: "Try again" });
      check((await again.count()) === 1, t(`${path}: one Try again`));
      check((await page.locator("main[aria-busy=true]").count()) === 0, t(`${path}: it does not go on loading for ever`));
      if (path !== "/") await page.locator(scope).scrollIntoViewIfNeeded();
      await look(page, t(path), `offline-${name}-${w}-${theme}`);
      if ((await again.count()) === 1) {
        // it answers again: one press is enough
        delete answers["GET /auth/me"];
        await again.click();
        check(await page.waitForSelector(there, { timeout: 3500 }).then(() => true, () => false), t(`${path}: Try again brings the page`));
        // the button that was pressed is gone: a keyboard user is not put back at the top without a word
      }
      check(errors.length === 0, t(`${path}: no console errors${errorBlock(errors)}`));
      await ctx.close();
      // and without a press: it asks by itself
      const second = { "GET /auth/me": lost };
      const b = await open("member", view, second);
      await go(b.page, path);
      delete second["GET /auth/me"];
      check(await b.page.waitForSelector(there, { timeout: 8000 }).then(() => true, () => false), t(`${path}: it asks again by itself`));
      await b.ctx.close();
    }
  },

  async members(view) {
    const [w, h, theme] = view;
    const t = (what) => `members ${w}x${h} ${theme}: ${what}`;
    const get = `GET /books/${HAPPY}`;
    const post = `POST /books/${HAPPY}/visibility`;
    const theirs = (visibility) => (b) => ({ ...b, visibility, mine: false, can_make: false, can_remove: false, owner_handle: "sample" });
    const answers = { [get]: theirs("public"), [post]: [200, { id: HAPPY, visibility: "private" }, 400] };
    const { ctx, page, errors } = await open("owner", view, answers);
    const keep = page.locator("[data-keep-private]");
    const sw = page.getByRole("switch", { name: "Keep private" });
    const height = () => page.evaluate(() => [document.querySelector("[data-keep-private]").getBoundingClientRect().height, document.documentElement.scrollHeight].map(Math.round).join("/"));
    await go(page, `/books/${HAPPY}`);
    check((await sw.count()) === 1 && !(await sw.isChecked()) && (await text(keep.locator("p"))) === W.public, t("public: the switch is there, off"));
    const before = await height();
    await sw.focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    check((await sw.count()) === 1 && (await sw.isChecked()), t("the switch stays until the server has answered"));
    await page.waitForTimeout(900);
    check((await sw.count()) === 0 && (await text(keep.locator("p"))) === W.privateMembers, t(`made private: no switch, only the line (${JSON.stringify(await text(keep))})`));
    check((await height()) === before, t(`nothing moved (${before} to ${await height()})`));
    check(await page.evaluate(() => !!document.activeElement?.closest("[data-keep-private]")), t("focus went to the line, it is not lost"));
    await keep.scrollIntoViewIfNeeded();
    await look(page, t("a member's book made private just now"), `members-book-made-private-${w}-${theme}`);
    answers[get] = theirs("private");
    await go(page, `/books/${HAPPY}`);
    check((await sw.count()) === 0 && (await text(keep)) === W.privateMembers, t(`private: no switch, only the line (${JSON.stringify(await text(keep))})`));
    await keep.scrollIntoViewIfNeeded();
    await look(page, t("a member's private book"), `members-book-private-${w}-${theme}`);
    check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
    await ctx.close();
  },
};

const only = option("--only")?.split(",");
const unknown = only?.filter((n) => !cases[n]) ?? [];
if (unknown.length) {
  console.error(`No such case: ${unknown.join(", ")}. The cases are ${Object.keys(cases).join(", ")}.`);
  await browser.close();
  process.exit(2);
}
for (const [name, run] of Object.entries(cases)) {
  if (only && !only.includes(name)) continue;
  for (const view of VIEWS) await run(view).catch((e) => results.push(`FAIL ${name} ${view.join(" ")}: the case stopped: ${String(e).split("\n")[0].slice(0, 200)}`));
}
await browser.close();

const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log(`\n${bad.length ? "FAILED" : "PASSED"}: ${results.length - bad.length} ok, ${bad.length} FAIL. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
