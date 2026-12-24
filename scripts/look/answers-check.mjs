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
//   upload    an answer that is lost, a 500, a 503 with the server's own reason, the two 429s (only one can be tried again), a 403 (making is
//             closed: none of these three asks for another PDF) and a 401 (Sign in)
//   offline   GET /auth/me keeps failing: the shelf and Settings, Account show the offline line and Try again, and go on by themselves
//   members   the site owner on a member's book: the switch while it is public, only a line while it is private; "Stop drawing" while it
//             waits or is drawn (also while making is closed), and no other control over the run; after the Stop, how far the drawing got
//             stands where the button was, is announced and has the focus
//   making    making is open (the script lays a member's or a guest's answers over the fixture's own, which are MAKING=owner): a guest's Make
//             button and sign-in; a member's upload page before a PDF is chosen, with free pages and without; Settings, Model and key; the
//             shelf with a manga in line and a stopped one, and a Resume drawing that is refused; the reader's page of a manga that waits or stopped,
//             and of a page that could not be drawn; the landing page; free pages that did not come at first; and, as the fixture is, making
//             closed: a guest reads what a member reads, and is not asked to sign in for it
// Per screen: no sideways scroll, targets of 44 px, texts of 16 px (sentences) and 14 px (labels), at most one orange control in the page.
//
// Every request that is not a GET or a HEAD is answered by the script in the browser, or aborted; one that no case expects fails the run.
// Reads go to the server, and the script changes some of their answers. No write reaches it (but for the sample sign-in, a session of the
// fixture's own people), so no book, account or setting changes, and nothing is drawn.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { signInAs } from "./session.mjs";
import { HAPPY, errorBlock, launchChrome, lookChecks, untilClosed } from "./kit.mjs";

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
  deleteSignedOut: "You are signed out, so we could not tell whether your account was deleted. Sign in again: if your books are still there, it was not deleted. If you are asked to choose a handle, it was deleted, and this is a new account.",
  deleted: "Your account was deleted.",
  saveUnclear: "We could not tell whether this was saved. Load this page again to see.",
  public: "Public, anyone can read it. Public manga show in the feed with your handle.",
  publicMembers: "Public, anyone can find it on this site and read it",
  privateOwner: "Private, only you see it. It does not show in the feed.",
  privateMembers: "Private, only the person who made it, you and people with a secret link, if there is one, can see it. Only its maker can make it public again.",
  notYou: "You are signed out, or signed in with another account. Sign in again and look at your shelf.",
  removeFailed: "Removing did not work. Try again.",
  notHere: "This manga is not here.",
  bookRemoved: "This book was removed.",
  mayBeThere: "Your PDF may have been added: look at your shelf.",
  signInFirst: "Sign in first.",
  noRoom: "PanelSummary has no room for new books right now. Try again later.",
  stillOpen: "Your other PDF is still being added. Try again when that is done.",
  dayLimit: "You can add 5 books a day. Try again tomorrow.",
  ownerMakes: "Making manga is only open to the site owner right now.",
  signInOpen: ["Sign in to make your own manga", "Sign in to save manga to your shelf and make your own. You get 10 free manga pages."],
  sent: "Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.",
  newPublic: 'New manga are public: once the first page is drawn, anyone can find them on this site. "Keep private" changes that.',
  signInToMake: "Sign in to make your own manga.",
  unsure: "We could not confirm that the drawing resumed. Open the book to see.",
  kept: "If you remove a book after MiniMax has made reading notes from it, we keep it without your account on it. Nobody can open it on the site.",
  usedUp: "You used your 10 free pages, so a new book can't be drawn.",
  lede: "Give us a PDF and we draw it as a black-and-white manga.",
  closed: "Making new manga is closed right now.",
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
  await ctx.route("**/*", untilClosed(async (route) => {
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
  }));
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
  const sizes = await lookChecks(page, scope, tag, { labelLines: '[class*="kicker"], [data-vol], [class*="_cap__"]' });
  // the drop zone's own input is one pixel on purpose: the label around it is the target, and it is measured
  checkAll(sizes.map(([cond, msg]) => [cond || /\(too small: INPUT 1x1\)$/.test(msg), msg]));
  const o = await orange(page, scope);
  check(o.length <= 1, `${tag}: at most one orange control (${JSON.stringify(o)})`);
  await shot(page, name);
}
const guestMe = (b) => ({ ...b, user: null, can_make: false, can_delete: false });

/** The end of the day of the free pages: the next 00:00 UTC. In the last 20 minutes before it, the one after: the check runs for about 9, and once the time is past the site rightly says that they "were used up". */
const DAY_ENDS = new Date((Math.floor((Date.now() + 20 * 60_000) / 86_400_000) + 1) * 86_400_000).toISOString();
/** A member who may make manga, with `left` of their 10 free pages. */
const memberMe = (left) => (b) => ({
  ...b, can_make: true, making: "open", signup: "open", can_delete: true, user: { ...b.user, name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" },
  free: { limit: 10, used: 10 - left, left, goes_on_left: 5, resets_at: DAY_ENDS },
});
const yes = { can_start: true, code: null, message: null, resets_at: null };
const no = (code, message, resets_at = null) => ({ can_start: false, code, message, resets_at });
const PAGES_OUT = no("FREE_PAGES_OUT", "You used your 10 free pages.");
/** The fixture's drawn manga as a free run in another state: pages 5 and on were not drawn yet (`none`: nothing is planned yet). */
const asRun = (status, { queue = null, stop = null, go_on = null, none = false } = {}) => (e) => {
  // the list of a book's editions has the numbers only, one edition has its pages too
  const total = none ? 0 : (e.pages?.length ?? e.page_total);
  const pages = e.pages && { pages: e.pages.slice(0, total).map((p, i) => ({ ...p, status: i < 4 ? "accepted" : "pending", error: null })) };
  return {
    ...e, status, lane: "free", queue, go_on, ...pages, page_total: total, pages_accepted: Math.min(4, total), pages_failed: 0, has_plan: !none, error: null, finished_at: null, failed_stage: stop ? "drawing" : null,
    provider_stop: stop ? { code: stop, at: e.created_at, stage: "drawing", page: 5, resets_at: go_on?.resets_at ?? null } : null,
  };
};
/** The person's own shelf, with the drawn book in the state of `e` (as the shelf's answer has it: no lane and no place in the line). */
const shelfWith = (e) => (books) =>
  books.map((b) => ({
    ...b, mine: true, can_edit: true, can_make: true, owner_handle: "sample",
    latest_edition: b.id === HAPPY ? { ...b.latest_edition, ...e } : b.latest_edition,
  }));
const inShelf = (status, over = {}) => ({ status, page_total: 10, pages_accepted: 4, pages_failed: 0, provider_stop: null, go_on: null, ...over });
const buttons = (scope) => scope.locator("a[href], button").evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\s+/g, " ").trim()));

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
      await page.waitForURL(`${WEB}/shelf`, { timeout: 15000 });
      await page.waitForSelector("[data-vol]", { timeout: 20000 });
      await page.waitForTimeout(700);
      // the first one: the shelf has a status line of its own
      const notice = page.locator("#app-content > [role=status]").first();
      check((await text(notice)) === W.deleted, t(`after a deletion the shelf says: ${W.deleted} (is ${JSON.stringify(await text(notice))})`));
      check(page.url() === `${WEB}/shelf`, t("the address says nothing about it"));
      await look(page, t("the shelf after a deletion"), `deleted-${w}-${theme}`, "#app-content");
      await page.reload();
      await page.waitForSelector("[data-vol]", { timeout: 20000 });
      await page.waitForTimeout(700);
      check((await text(notice)) === "", t("loaded again, it does not say it a second time"));
      // the page still goes back and forth after it, and neither way says it again
      await page.locator('a[href="/settings"]:visible').first().click();
      await page.waitForURL(`${WEB}/settings`, { timeout: 15000 });
      await page.goBack();
      await page.waitForURL(`${WEB}/shelf`, { timeout: 15000 });
      await page.waitForSelector("[data-vol]", { timeout: 20000 });
      await page.waitForTimeout(700);
      check((await text(notice)) === "" && (await page.locator("[data-vol]").count()) > 0, t("Settings and Back: the shelf, and it is not said again"));
      await page.goForward();
      await page.waitForURL(`${WEB}/settings`, { timeout: 15000 });
      await page.waitForTimeout(700);
      check((await page.locator('#account a[href*="/auth/google/start"]').count()) === 1, t("and Forward: Settings, as a guest"));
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
    // (a slow server can still save after the page looked, so it does not say that saving did not work)
    check((await state()) === `true ${W.saveUnclear}`, t(`a 504 and the book is still private: ${W.saveUnclear} (${await state()})`));
    // public again and it worked after all: a book that is public never stands under a switch that says private
    delete answers[get];
    await press();
    check((await state()) === `false ${W.public}`, t(`a 504 and the book is public: the switch says so (${await state()})`));
    check((await height()) === before, t(`and everything is where it was (${before} to ${await height()})`));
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
      check((await sw.isChecked()) === was && (await text(box.getByRole("alert"))) === W.saveUnclear, t(`New manga are public: the server still has the old choice: ${W.saveUnclear}`));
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
    const { ctx, page, count, errors } = await open("member", view, answers);
    await go(page, "/settings", "#account");
    const acc = page.locator("#account");
    const name = acc.getByLabel("Display name", { exact: true });
    const handle = acc.getByLabel("Handle", { exact: true });
    answers["GET /auth/me"] = (b) => ({ ...b, user: { ...b.user, name: "Sample Reader Two" } });
    await name.fill("Sample Reader Two");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    check(count("POST /auth/me") === 1, t(`the name was sent once (${count("POST /auth/me")})`));
    check((await acc.getByRole("alert").count()) === 0 && (await name.inputValue()) === "Sample Reader Two", t("the name was saved although its answer was a 504: no alert"));
    answers["GET /auth/me"] = lost;
    await handle.fill("sample_two");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(900);
    check(count("POST /auth/me") === 2, t(`and so was the handle (${count("POST /auth/me")} in all)`));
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
        ["503", [503, { detail: W.noRoom }], [W.noRoom, "Choose a PDF"], [W.mayBeThere, "another PDF"]],
        ["429-open", [429, { detail: W.stillOpen }], [W.stillOpen, "Choose a PDF"], [W.mayBeThere, "another PDF"]],
        ["429-day", [429, { detail: W.dayLimit }], [W.dayLimit, "Choose a PDF"], [W.mayBeThere, "another PDF"]],
        ["403", [403, { detail: W.ownerMakes }], [W.ownerMakes, "Choose a PDF"], [W.mayBeThere, "another PDF"]],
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
          // the day's limit: nothing more today. The other PDF still on its way: the same file goes again with one press.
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
      ["/shelf", "shelf", "[data-plate-row]"],
      ["/settings", "settings", "#account input"],
    ]) {
      const answers = { "GET /auth/me": lost };
      const { ctx, page, errors } = await open("member", view, answers);
      await go(page, path);
      await page.waitForTimeout(800);
      const scope = path === "/shelf" ? "main" : "#account";
      const said = (await text(page.locator(scope))) ?? "";
      check(/Can't reach/.test(said), t(`${path}: the offline line is there (${JSON.stringify(said.slice(0, 120))})`));
      const again = page.locator(scope).getByRole("button", { name: "Try again" });
      check((await again.count()) === 1, t(`${path}: one Try again`));
      check((await page.locator("main[aria-busy=true]").count()) === 0, t(`${path}: it does not go on loading for ever`));
      if (path !== "/shelf") await page.locator(scope).scrollIntoViewIfNeeded();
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
    check((await sw.count()) === 1 && !(await sw.isChecked()) && (await text(keep.locator("p"))) === W.publicMembers, t("public: the switch is there, off, and the line has no word about a handle of ours"));
    const before = await height();
    await sw.focus();
    answers[get] = theirs("private"); // the page reads the book again once the choice is saved
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    check((await sw.count()) === 1 && (await sw.isChecked()), t("the switch stays until the server has answered"));
    await page.waitForTimeout(900);
    check((await sw.count()) === 0 && (await text(keep.locator("p"))) === W.privateMembers, t(`made private: no switch, only the line (${JSON.stringify(await text(keep))})`));
    check((await height()) === before, t(`nothing moved (${before} to ${await height()})`));
    check(await page.evaluate(() => !!document.activeElement?.closest("[data-keep-private]")), t("focus went to the line, it is not lost"));
    await keep.scrollIntoViewIfNeeded();
    await look(page, t("a member's book made private just now"), `members-book-made-private-${w}-${theme}`);
    await go(page, `/books/${HAPPY}`);
    check((await sw.count()) === 0 && (await text(keep)) === W.privateMembers, t(`private: no switch, only the line (${JSON.stringify(await text(keep))})`));
    await keep.scrollIntoViewIfNeeded();
    await look(page, t("a member's private book"), `members-book-private-${w}-${theme}`);
    check(errors.length === 0, t(`no console errors${errorBlock(errors)}`));
    await ctx.close();

    // the run of a member: the site owner reads that it waits or is drawn, and may stop it. Nothing else over it is there
    for (const [name, run, state, says] of [
      ["waits", asRun("queued", { queue: { ahead: 2, closed: false }, none: true }), "queued", ["In line: 2 books ahead of it.", "Its place is kept."]],
      ["waits-closed", asRun("drawing", { queue: { ahead: 0, closed: true } }), "queued", [W.closed, "Its place is kept."]],
      ["drawn", asRun("drawing"), "drawing", ["Drawing now"]],
    ]) {
      const stop = `POST /editions/${EDITION}/cancel`;
      const a = { [get]: theirs("public"), [`GET /books/${HAPPY}/editions`]: (list) => list.map(run), [`GET /editions/${EDITION}`]: run, [stop]: [409, { detail: "This manga is not being drawn." }, 700] };
      const s = await open("owner", view, a);
      await go(s.page, `/books/${HAPPY}`);
      const main = s.page.locator("main");
      const said = (await text(main)) ?? "";
      check((await main.getAttribute("data-state")) === state && says.every((x) => said.includes(x)) && !/of yours|Yours is|Your place/.test(said), t(`${name}: the page says ${JSON.stringify(says)}, about the book`));
      if (state === "queued") check(!/Drawing now/.test(said), t(`${name}: nothing says that it is being drawn`));
      const making = (await buttons(main)).filter((x) => /Generate|Draw the pages|Resume|Retry|Draw this page|Continue with|Stop/.test(x));
      check(making.join() === "Stop drawing", t(`${name}: "Stop drawing" is the one control over the run (${making.join(", ")})`));
      await look(s.page, t(`a member's book, ${name}`), `members-book-${name}-${w}-${theme}`);
      if (name === "drawn") {
        const top = () => s.page.evaluate(() => [...document.querySelectorAll("main a[href*='/read?']")].map((e) => Math.round(e.getBoundingClientRect().top))[0]);
        const at = await top();
        // the cover of a stopped book has a ribbon, which can give its title one more line: on a phone everything stands under the cover
        const cover = () => s.page.locator('main [class*="coverWrap"]').first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
        const coverWas = await cover();
        await s.page.getByRole("button", { name: "Stop drawing" }).click();
        await s.page.waitForTimeout(250);
        check((await buttons(main)).includes("Stopping") && (await top()) === at, t("pressed: it says Stopping, and the read button does not move"));
        await s.page.waitForTimeout(1300);
        const alert = await text(main.getByRole("alert"));
        check(!!alert && (await top()) === at, t(`refused: the reason comes under the read button, which does not move (${JSON.stringify(alert)}, ${at} to ${await top()})`));
        check(s.count(stop) === 1, t("pressed once: one request to stop"));
        check(await s.page.evaluate(() => document.activeElement?.textContent === "Stop drawing"), t("refused: the button has kept the focus"));
        // pressed again, with the keyboard, and the server takes it: the run is over
        const over = asRun("cancelled");
        Object.assign(a, { [stop]: [200, { id: EDITION, book_id: HAPPY, status: "cancelled", job_id: null }, 300], [`GET /books/${HAPPY}/editions`]: (list) => list.map(over), [`GET /editions/${EDITION}`]: over });
        await s.page.keyboard.press("Enter");
        await s.page.waitForTimeout(100);
        check((await s.page.locator("main > [role=status], [role=status]").allInnerTexts()).includes("Stopping"), t("Stopping is announced"));
        const ended = main.locator("[data-stop-answer]");
        await ended.waitFor({ timeout: 8000 }).catch(() => undefined);
        await s.page.waitForTimeout(300);
        const answer = await text(ended);
        check(/^Stopped at 4 of \d+ pages$/.test(answer ?? ""), t(`stopped: where the button was it says how far the drawing got (${JSON.stringify(answer)})`));
        check((await s.page.locator("[role=status]").allInnerTexts()).includes(answer), t("stopped: it is announced"));
        check(await ended.evaluate((el) => document.activeElement === el).catch(() => false), t("stopped: the focus went there with the button gone"));
        const grew = w <= 820 ? (await cover()) - coverWas : 0;
        check(Math.abs((await top()) - at - grew) <= 1, t(`stopped: the answer is as high as the button was, so the read button moves with the cover only (${at} to ${await top()}, the cover grew ${grew} px)`));
        check(!(await buttons(main)).some((x) => /Stop/.test(x)), t("stopped: there is nothing left to stop"));
        await look(s.page, t("a member's book, stopped by the site owner"), `members-book-stopped-${w}-${theme}`);
      }
      check(s.errors.length === 0, t(`${name}: no console errors${errorBlock(s.errors)}`));
      await s.ctx.close();
    }
  },

  async making(view) {
    const [w, h, theme] = view;
    const t = (what) => `making ${w}x${h} ${theme}: ${what}`;
    const phone = w <= 820;
    /** Opens a page, looks at it, and gives its words. */
    const visit = async (who, path, answers, name, { scope = "main", ready = "main", then } = {}) => {
      const o = await open(who, view, answers);
      await go(o.page, path, ready);
      await o.page.waitForTimeout(500);
      const said = (await text(o.page.locator(scope).first())) ?? "";
      if (name) await look(o.page, t(name), `making-${name}-${w}-${theme}`, scope);
      if (then) await then(o, said);
      check(o.errors.length === 0, t(`${name ?? path}: no console errors${errorBlock(o.errors)}`));
      await o.ctx.close();
      return said;
    };

    // ---- a guest: Make your own manga, and what the sign-in dialog says
    const openToAll = { "GET /auth/me": (b) => ({ ...guestMe(b), making: "open", signup: "open", google: true }) };
    await visit("guest", "/shelf", openToAll, "guest-shelf", {
      then: async ({ page }) => {
        const make = page.locator(phone ? 'nav[aria-label="Tabs"] a[href="/upload"]' : 'aside a[href="/upload"]');
        check((await make.count()) === 1 && (await make.isVisible()), t(`a guest has "Make your own manga" (${phone ? "tab bar" : "rail"})`));
        await make.click();
        const dlg = page.getByRole("dialog", { name: "Sign in" });
        check(await dlg.waitFor({ timeout: 15000 }).then(() => true, () => false), t("pressed: /upload asks to sign in"));
        await page.waitForTimeout(500);
        const words = (await text(dlg)) ?? "";
        check(new URL(page.url()).pathname === "/upload" && W.signInOpen.every((x) => words.includes(x)), t(`the dialog says ${JSON.stringify(W.signInOpen)} (${JSON.stringify(words)})`));
        check(!/\bshare\b/i.test(words), t("the dialog does not name Share: that needs no account"));
        const href = (await dlg.locator('a[href*="/auth/google/start"]').getAttribute("href")) ?? "";
        check(new URL(href).searchParams.get("next") === "/upload", t(`Google comes back to /upload (${href.replace(API, "")})`));
        await look(page, t("guest-sign-in"), `making-guest-sign-in-${w}-${theme}`, "[role=dialog]");
      },
    });
    // while making is closed (the fixture's own answer) the guest has no Make, and the two tabs stand where they stood while we asked
    await visit("guest", "/shelf", {}, null, {
      then: async ({ page }) => {
        check((await page.locator('a[href="/upload"]').count()) === 0, t("making is closed: no Make for a guest"));
        if (phone) check((await page.locator('nav[aria-label="Tabs"] > *').evaluateAll((e) => e.filter((x) => x.getClientRects().length).length)) === 4, t("making is closed: the tab bar keeps its four columns (the Feed, the shelf, Make's room and You)"));
      },
    });

    // ---- a member's upload page before a PDF is chosen
    for (const [name, left] of [["upload", 6], ["upload-used-up", 0]]) {
      await visit("member", "/upload", { "GET /auth/me": memberMe(left) }, name, {
        ready: "input[type=file]",
        then: async ({ page }, said) => {
          check(said.includes(W.sent) && said.includes(W.kept) && (await page.locator('main a[href="/privacy"]').count()) === 1, t(`${name}: what is sent, what is kept, and the Privacy page`));
          check(said.includes(W.usedUp) === (left === 0) && said.includes(W.lede) === (left > 0), t(`${name}: ${left ? "the promise to draw it" : "no page is left, and no promise to draw it"}`));
          check(!/\bcosts?\b/i.test(said), t(`${name}: no cost is named`));
          check(said.includes(W.newPublic), t(`${name}: ${JSON.stringify(W.newPublic)}`));
          check((await page.locator("input[type=file]").count()) === 1, t(`${name}: a book can be added`));
        },
      });
    }
    // a member whose new manga start private (Settings, Privacy) does not read that they are public
    await visit("member", "/upload", { "GET /auth/me": (b) => { const m = memberMe(6)(b); return { ...m, user: { ...m.user, default_visibility: "private" } }; } }, null, {
      ready: "input[type=file]",
      then: async (_, said) => check(said.includes(W.sent) && !said.includes("New manga are public"), t("upload, new manga start private: nothing says that they are public")),
    });
    // the numbers come after the page: nothing on it moves when they say that no page is left
    {
      let send;
      const held = new Promise((r) => (send = r));
      const o = await open("member", view, {});
      let asked = 0;
      await o.ctx.route(`${API}/auth/me`, untilClosed(async (route) => {
        const res = await route.fetch();
        if (++asked > 1) await held;
        return route.fulfill({ response: res, json: memberMe(0)(await res.json()) }).catch(() => undefined);
      }));
      await go(o.page, "/upload", "input[type=file]");
      const at = () => o.page.evaluate(() => [...document.querySelectorAll("main h1, main [data-zone], main section, main a[href='/privacy']")].map((e) => Math.round(e.getBoundingClientRect().top)).join(","));
      const [before, saidBefore] = [await at(), (await text(o.page.locator("main"))) ?? ""];
      check(asked > 1 && !/free page/.test(saidBefore), t("upload: while the numbers are not known nothing is said about them"));
      send();
      await o.page.waitForTimeout(700);
      check(((await text(o.page.locator("main"))) ?? "").includes(W.usedUp) && (await at()) === before, t(`upload: the numbers come and nothing moves (${before} to ${await at()})`));
      await o.ctx.close();
    }

    // ---- Settings, Model and key
    await visit("member", "/settings#model", { "GET /auth/me": memberMe(6) }, "settings-model", {
      ready: "#model",
      then: async ({ page }) => {
        const said = (await text(page.locator("#model"))) ?? "";
        check(/Model and key/i.test(said) && said.includes("Free pages are drawn with our key.") && /Free pages: 6 of 10 left/.test(said) && !/own key/.test(said), t(`Model and key: the meter and whose key draws (${JSON.stringify(said)})`));
        const box = await page.locator("#model").boundingBox();
        // on a narrow screen the title and the contents stay at the top: the chapter opens under them
        const bar = await page.locator('main :has(> nav[aria-label="Contents"])').evaluate((e) => (getComputedStyle(e).position === "sticky" ? Math.round(e.getBoundingClientRect().bottom) : 0));
        const under = w < 1180 ? bar : 0;
        check(!!box && box.y >= under && box.y < h - 60, t(`/settings#model opens at the chapter, under the contents (its top is at ${Math.round(box?.y ?? -1)}, the contents end at ${under})`));
      },
    });

    // the second question about the free pages fails: the meter's place is held, it is asked again, and the numbers come (once is enough for the wait of 15 s)
    if (phone) {
      const o = await open("member", view, {});
      let asked = 0;
      await o.ctx.route(`${API}/auth/me`, async (route) => {
        if (++asked === 2) return route.abort();
        const res = await route.fetch();
        return route.fulfill({ response: res, json: memberMe(6)(await res.json()) }).catch(() => undefined);
      });
      await go(o.page, "/shelf", "main");
      await o.page.locator('nav[aria-label="Tabs"] a[href="/settings"]').click();
      await o.page.waitForSelector("#model [data-reserve=meter]", { state: "attached", timeout: 15000 }).catch(() => undefined);
      await o.page.waitForTimeout(500);
      const held = await o.page.locator("#model").boundingBox();
      check(asked === 2 && !/of 10 left/.test((await text(o.page.locator("#model"))) ?? ""), t("Model and key: the numbers did not come, and none is shown"));
      await o.page.waitForTimeout(16000);
      check(/Free pages: 6 of 10 left/.test((await text(o.page.locator("#model"))) ?? "") && asked === 3, t(`Model and key: asked again, the meter is there (${asked} questions)`));
      check(Math.abs((await o.page.locator("#model").boundingBox()).height - held.height) < 1, t("Model and key: nothing moved when it came"));
      await o.ctx.close();
    }

    // ---- the shelf
    const spine = `[data-vol="${HAPPY}"]`;
    const pickUp = async (page) => {
      await page.locator(spine).click();
      await page.waitForSelector("[role=dialog][data-landed]", { timeout: 8000 });
      await page.waitForTimeout(600);
      return page.locator("[role=dialog]");
    };
    for (const [name, detail, label, line] of [
      ["in-line", asRun("queued", { queue: { ahead: 2, closed: false }, none: true }), "In line.", "In line: 2 books ahead of yours."],
      ["in-line-no-place", lost, "In line.", "In line."],
    ]) {
      const answers = { "GET /auth/me": memberMe(6), "GET /books": shelfWith(inShelf("queued", { page_total: 0, pages_accepted: 0 })), [`GET /editions/${EDITION}`]: detail };
      await visit("owner", "/shelf", answers, `shelf-${name}`, {
        ready: spine,
        then: async ({ page }, said) => {
          check(/My shelf/.test(said) && (await page.locator('main a[href="/upload"]').count()) >= 1, t(`${name}: My shelf, with Add a book`));
          const called = (await page.locator(spine).getAttribute("aria-label")) ?? "";
          check(called.includes(label) && !/draw/i.test(called), t(`${name}: the spine is named ${JSON.stringify(called)}`));
          const dlg = await pickUp(page);
          const words = (await text(dlg)) ?? "";
          check(words.includes(line) && !/Drawing now|Getting ready/.test(words), t(`${name}: picked up it says ${JSON.stringify(line)} (${JSON.stringify(words.slice(0, 160))})`));
          await look(page, t(`${name}, picked up`), `making-shelf-${name}-picked-${w}-${theme}`, "[role=dialog]");
        },
      });
    }
    for (const [name, stop, go_on, line, first] of [
      ["ran-out", "FREE_PAGES_OUT", PAGES_OUT, "Your free pages ran out. 4 of 10 pages drawn.", "Book page"],
      ["day-over", "FREE_DAY_CAP", yes, "Free pages were used up for the day. 4 of 10 pages drawn.", "Resume drawing"],
      ["not-working", "FREE_NOT_WORKING", yes, "PanelSummary can't draw right now. 4 of 10 pages drawn.", "Resume drawing"],
      ["day-budget", "FREE_DAY_CAP", no("FREE_DAY_BUDGET", "Free pages are used up for today.", DAY_ENDS), /Free pages are used up for (now\. They come back today|today\. They come back tomorrow) at [^.]+\. 4 of 10 pages drawn\./, "Book page"],
    ]) {
      const answers = { "GET /auth/me": memberMe(name === "ran-out" ? 0 : 6), "GET /books": shelfWith(inShelf("failed", { provider_stop: { code: stop }, go_on })) };
      const resume = `POST /editions/${EDITION}/resume`;
      answers[resume] = [409, { detail: { code: "FREE_PAGES_OUT", message: "You used your 10 free pages.", resets_at: null } }];
      await visit("owner", "/shelf", answers, null, {
        ready: spine,
        then: async (o) => {
          const { page } = o;
          const dlg = await pickUp(page);
          const words = (await text(dlg)) ?? "";
          const keys = await buttons(dlg.locator("[data-actions]"));
          check((line instanceof RegExp ? line.test(words) : words.includes(line)) && !/MiniMax/i.test(words), t(`${name}: ${line instanceof RegExp ? line : JSON.stringify(line)}, and no MiniMax`));
          check(keys[0] === first && keys.includes("Resume drawing") === (first === "Resume drawing"), t(`${name}: it offers ${JSON.stringify(keys)}`));
          await look(page, t(`stopped, ${name}`), `making-shelf-stopped-${name}-${w}-${theme}`, "[role=dialog]");
          if (name !== "day-over") return;
          // the server refuses the press after all (the pages were used up elsewhere): its reason, and Resume drawing goes
          answers["GET /books"] = shelfWith(inShelf("failed", { provider_stop: { code: stop }, go_on: PAGES_OUT }));
          await dlg.getByRole("button", { name: "Resume drawing" }).click();
          await page.waitForTimeout(1200);
          const alert = await text(dlg.getByRole("alert"));
          check(o.count(resume) === 1 && alert === "You used your 10 free pages.", t(`a refused Resume drawing says the server's reason (${JSON.stringify(alert)})`));
          check((await buttons(dlg.locator("[data-actions]")))[0] === "Book page", t("after the refusal Resume drawing is gone and Book page is there"));
          check(await page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), t("focus stays in the dialog"));
          await look(page, t("a refused Resume drawing"), `making-shelf-refused-${w}-${theme}`, "[role=dialog]");
        },
      });
    }
    // Resume drawing with no clear answer (the run did start), and one refused with a code that this page does not know
    for (const [name, answer, says] of [
      ["unsure", [502, { detail: "" }], W.unsure],
      ["unknown-code", [409, { detail: { code: "FREE_LATER_RULE", message: "Free manga rest on Sundays.", resets_at: null } }], "Free manga rest on Sundays."],
    ]) {
      const stopped = shelfWith(inShelf("failed", { provider_stop: { code: "FREE_NOT_WORKING" }, go_on: yes }));
      const answers = { "GET /auth/me": memberMe(6), "GET /books": stopped, [`POST /editions/${EDITION}/resume`]: answer };
      await visit("owner", "/shelf", answers, null, {
        ready: spine,
        then: async (o) => {
          const dlg = await pickUp(o.page);
          await dlg.getByRole("button", { name: "Resume drawing" }).click();
          await o.page.waitForTimeout(900);
          check((await text(dlg.getByRole("alert"))) === says, t(`${name}: it says ${JSON.stringify(says)} and nothing after it (${JSON.stringify(await text(dlg.getByRole("alert")))})`));
          if (name !== "unsure") return;
          // pressed again, no clear answer again, but now the shelf reads that the run is there: the volume is being drawn, and the sentence is over
          answers["GET /books"] = shelfWith(inShelf("drawing"));
          answers[`GET /editions/${EDITION}`] = asRun("drawing");
          await dlg.getByRole("button", { name: "Resume drawing" }).click();
          await dlg.getByText("See progress").waitFor({ timeout: 9000 }).catch(() => undefined);
          const words = (await text(dlg)) ?? "";
          check(/See progress/.test(words) && !words.includes("could not confirm") && (await dlg.getByRole("alert").count()) === 0, t(`unsure: once the volume shows the run, it no longer says that it could not confirm it (${JSON.stringify(words.slice(0, 160))})`));
          check(await o.page.evaluate(() => !!document.activeElement?.closest("[role=dialog]")), t("unsure: focus stays in the dialog"));
        },
      });
    }

    // ---- the reader (its main part is a div with the role)
    const main = '[role="main"]';
    const mine = (b) => ({ ...b, mine: true, can_edit: true, can_make: true, owner_handle: "sample" });
    const resume = `POST /editions/${EDITION}/resume`;
    for (const [name, run, left, says, button] of [
      ["in-line", asRun("drawing", { queue: { ahead: 1, closed: false } }), 6, ["Page 5 is waiting to be drawn", "In line: 1 book ahead of yours."], null],
      ["ran-out", asRun("failed", { stop: "FREE_PAGES_OUT", go_on: PAGES_OUT }), 0, ["Your free pages ran out after page 4.", "The 4 pages drawn so far stay."], null],
      ["day-over", asRun("failed", { stop: "FREE_DAY_CAP", go_on: no("FREE_DAY_BUDGET", "Free pages are used up for today.", DAY_ENDS) }), 6, [/Free pages are used up for (now\. They come back today|today\. They come back tomorrow) at /, "The 4 pages drawn so far stay."], null],
      ["stopped", asRun("cancelled", { go_on: yes }), 6, ["Drawing stopped before this page."], "Resume drawing"],
    ]) {
      const page5 = (p) => ({ ...p, page_number: 5, status: "pending", svg: null, error: null });
      const answers = { "GET /auth/me": memberMe(left), [`GET /books/${HAPPY}`]: mine, [`GET /editions/${EDITION}`]: run, [`GET /editions/${EDITION}/pages/5`]: page5, [resume]: [409, { detail: { code: "FREE_AGAIN_TODAY", message: "You continued a free manga 5 times today. Try again tomorrow.", resets_at: DAY_ENDS } }] };
      await visit("owner", `/books/${HAPPY}/read?edition=${EDITION}&page=5`, answers, `reader-${name}`, {
        scope: main,
        ready: main,
        then: async (o, said) => {
          check(says.every((x) => (x instanceof RegExp ? x.test(said) : said.includes(x))) && !/MiniMax|is being drawn/.test(said), t(`reader, ${name}: ${says.join(" | ")} (${JSON.stringify(said.slice(0, 260))})`));
          const paid = (await buttons(o.page.locator(main))).filter((x) => /Resume|Retry/.test(x));
          check(paid.join() === (button ?? ""), t(`reader, ${name}: ${button ? `"${button}" is there` : "no paid button"} (${paid.join(", ")})`));
          if (!button || paid.join() !== button) return;
          await o.page.waitForSelector('[data-paid="ready"]', { timeout: 5000 });
          await o.page.getByRole("button", { name: button }).click();
          await o.page.waitForTimeout(1200);
          const alert = (await text(o.page.locator(main).getByRole("alert"))) ?? "";
          check(/^You continued a free manga 5 times today\. You can continue (today|tomorrow) at /.test(alert) && !/moment/.test(alert), t(`reader: a refused Resume drawing says the server's reason (${JSON.stringify(alert)})`));
          check((await buttons(o.page.locator(main))).every((x) => !/Resume/.test(x)), t("reader: after the refusal Resume drawing is gone"));
          check(await o.page.locator(main).getByRole("alert").evaluate((el) => document.activeElement === el), t("reader: the focus of the button went to the reason"));
          await look(o.page, t("reader, a refused Resume drawing"), `making-reader-refused-${w}-${theme}`, main);
        },
      });
    }

    // ---- the reader: a page that could not be drawn. A member does not read the engine's text, the site owner does; a refusal with no code of the free pages
    for (const [who, answersMe] of [["member", memberMe(6)], ["owner", undefined]]) {
      const failed = (e) => ({ ...asRun("completed_with_failures", { go_on: yes })(e), lane: who === "member" ? "free" : "owner", pages: e.pages?.slice(0, 5).map((p, i) => ({ ...p, status: i < 4 ? "accepted" : "failed", error: null })) });
      const page5 = (p) => ({ ...p, page_number: 5, status: "failed", svg: null, error: { message: "panel 3 overlaps panel 4 by 12 units" } });
      const answers = { ...(answersMe ? { "GET /auth/me": answersMe } : {}), [`GET /books/${HAPPY}`]: mine, [`GET /editions/${EDITION}`]: failed, [`GET /editions/${EDITION}/pages/5`]: page5, [resume]: [409, { detail: { code: "FREE_LATER_RULE", message: "Free manga rest on Sundays.", resets_at: null } }] };
      await visit("owner", `/books/${HAPPY}/read?edition=${EDITION}&page=5`, answers, `reader-failed-${who}`, {
        scope: main,
        ready: main,
        then: async (o, said) => {
          check(said.includes("This page could not be drawn") && /Technical detail|overlaps/.test(said) === (who === "owner"), t(`reader, a failed page, ${who}: ${who === "owner" ? "the technical detail is there" : "nothing of the engine's text"} (${JSON.stringify(said.slice(0, 200))})`));
          await o.page.waitForSelector('[data-paid="ready"]', { timeout: 5000 });
          await o.page.getByRole("button", { name: "Retry failed pages" }).press("Enter");
          await o.page.waitForTimeout(1200);
          const alert = o.page.locator(main).getByRole("alert");
          check((await text(alert)) === "Free manga rest on Sundays.", t(`reader, ${who}: a refusal with a code nobody knows is the server's sentence alone (${JSON.stringify(await text(alert))})`));
          check(await alert.evaluate((el) => document.activeElement === el), t(`reader, ${who}: the focus went to it`));
          check((await buttons(o.page.locator(main))).includes("Retry failed pages"), t(`reader, ${who}: Retry failed pages is still there`));
          await look(o.page, t(`reader, ${who}, a refused Retry`), `making-reader-retry-refused-${who}-${w}-${theme}`, main);
        },
      });
    }

    // ---- the landing page: what is sent and kept, for everyone; the drop zone for a member, the sign-in for a guest
    for (const [name, who, answers] of [["landing-guest", "guest", openToAll], ["landing-member", "member", { "GET /auth/me": memberMe(6) }], ["landing-used-up", "member", { "GET /auth/me": memberMe(0) }]]) {
      await visit(who, "/welcome", answers, name, {
        then: async ({ page }, said) => {
          check(said.includes(W.sent) && said.includes(W.kept) && !/\bcosts?\b/i.test(said), t(`${name}: what is sent and what is kept, and no cost is named`));
          check((await page.locator("main input[type=file]").count()) === (who === "guest" ? 0 : 1), t(`${name}: ${who === "guest" ? "no drop zone for a guest" : "the drop zone is there"}`));
          check(said.includes(W.usedUp) === (name === "landing-used-up") && /Drop a PDF here|Add a PDF/.test(said) === (name === "landing-member"), t(`${name}: ${name === "landing-used-up" ? "no page is left, in place of the promise" : "nothing about pages used up"}`));
          await page.getByText(W.kept).scrollIntoViewIfNeeded();
          await page.waitForTimeout(200);
          await shot(page, `making-${name}-facts-${w}-${theme}`);
        },
      });
    }

    // ---- making is closed (the fixture's own answer): what a member with no books reads
    for (const [path, name] of [["/shelf", "closed-shelf"], ["/upload", "closed-upload"], ["/welcome", "closed-landing"]]) {
      const said = await visit("member", path, {}, name);
      check(said.includes(W.closed) && !/opens soon/.test(said) && !/free (manga )?pages?/.test(said), t(`${name}: ${JSON.stringify(W.closed)}`));
      if (path === "/upload") check(said.includes("Until it opens, read the public manga."), t(`${name}: what there is until it opens`));
      if (path === "/shelf") continue;
      // a guest reads the same there, and is not asked to sign in for what they could not do then
      const guest = await visit("guest", path, {}, `${name}-guest`, {
        then: async ({ page }) => check((await page.getByRole("dialog").count()) === 0 && (await page.locator("main").getByRole("button", { name: "Sign in" }).count()) === 0, t(`${name}, a guest: no sign-in dialog and no Sign in in the page`)),
      });
      check(guest.includes(W.closed) && !guest.includes(W.signInToMake), t(`${name}, a guest: ${JSON.stringify(W.closed)}`));
      if (path === "/upload") check(guest === said, t(`${name}: the guest's page says what the member's says`));
    }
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
