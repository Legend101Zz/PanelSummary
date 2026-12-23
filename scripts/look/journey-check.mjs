// The whole way of a new member with free pages, on the real server and the replay worker, as one walk for each size. From the repo root:
//
//   SEED_BOOKS_DIR=<the folder with the PDFs> node scripts/look/journey-check.mjs [--w 390,1440] [--out <dir>]
//
// The stack: ./start.sh with MAKING=open (its default) and PANELSUMMARY_REPLAY_WORKER=scripts/fixtures/replays/happy-prince-two-tales, as
// README.md says. SEED_BOOKS_DIR also holds happy-prince-two-tales.pdf (the one book the saved answers fit) and civil-disobedience.pdf.
//
// The walk: Sample Writer is here for the first time and keeps the handle; adds the PDF; reads the estimate; presses Generate while a manga of
// the site owner is being drawn, and waits behind it; reads page 1 while the rest is drawn; gets 10 pages; has 0 of 10 left; adds another PDF,
// and reads OUT OF INK. Every answer is the server's: this script changes none and lays none over. Not walked: Google's own page (the seed makes
// the person and the session that a first sign-in makes).
//
// It never costs money. Before EACH press of Generate the script asks GET /status as the site owner, and stops the run unless the server says that
// its worker replays (lib.mjs, workerProblem). Only then may one POST to /books/<id>/editions leave the browser. Besides that, only the uploads and the
// handle dialog's POST may, each as often as the walk needs it; any other write is aborted and fails the run.
//
// Writes: this script seeds the fixture database, before each walk and at the end (the plain `done` state).
// Pictures: <out>/<width>-<step>-<theme>.png (the window), and one sheet for each size with all steps side by side: <out>/sheet-<width>.png.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { signInAs } from "./session.mjs";
import { errorBlock, launchChrome, lookChecks, seedFixture } from "./kit.mjs";
import { seedTargetProblem, workerProblem } from "./lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const option = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : undefined);
const die = (line) => {
  console.error(`journey-check: ${line}`);
  process.exit(2);
};
for (let i = 0; i < argv.length; i += 2) if (!["--w", "--out"].includes(argv[i]) || !argv[i + 1]) die(`I do not know "${argv[i]}" (--w 390,1440 and --out <dir>, each with a value).`);
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
for (const url of [WEB, API]) if (new URL(url).hostname !== "localhost") die(`${url} is not a stack on this computer.`);
const WIDTHS = (option("--w") ?? "390,1440").split(",").map(Number);
if (!WIDTHS.every((w) => w === 390 || w === 1440)) die("--w takes 390 and 1440.");
if (!process.env.SEED_BOOKS_DIR) die("set SEED_BOOKS_DIR to the folder that holds the PDFs (see README.md).");
if (seedTargetProblem(process.env)) die(seedTargetProblem(process.env));
const TALES = join(process.env.SEED_BOOKS_DIR, "happy-prince-two-tales.pdf");
const ESSAY = join(process.env.SEED_BOOKS_DIR, "civil-disobedience.pdf");
for (const pdf of [TALES, ESSAY]) if (!existsSync(pdf)) die("SEED_BOOKS_DIR must hold happy-prince-two-tales.pdf and civil-disobedience.pdf.");
const OUT = option("--out") ? resolve(option("--out")) : join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "journey");
mkdirSync(OUT, { recursive: true });

const FIXTURE_BOOK = "1299c0bd0f84fc7722eeb820"; // the seed's Happy Prince book
const FREE = 10; // free_pages_per_account (backend/app/settings.py)
let bad = 0;
let good = 0;
const check = (cond, msg) => {
  cond ? good++ : bad++;
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
};
/** Ends the walk: what follows could not mean anything, or could cost money. */
class Stop extends Error {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launchChrome();

/** One person's browser. `may`: how often each write may go to the server ("POST /upload" -> 2); a press of Generate needs a permit instead (`press`). */
async function person(who, w, may) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, colorScheme: "light", reducedMotion: "reduce", deviceScaleFactor: 1, serviceWorkers: "block" });
  const p = { ctx, page: null, errors: [], permit: false, may: { ...may } };
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() === "GET" || req.method() === "HEAD") return route.continue();
    const url = new URL(req.url());
    const what = `${req.method()} ${url.origin === new URL(API).origin ? url.pathname : url.href}`;
    if (/^POST \/books\/[0-9a-f]{24}\/editions$/.test(what) && p.permit) {
      p.permit = false;
      return route.continue();
    }
    if (p.may[what] > 0) {
      p.may[what]--;
      return route.continue();
    }
    check(false, `a write that the walk does not have (aborted): ${what}`);
    return route.abort();
  });
  await signInAs(ctx, who);
  p.page = await ctx.newPage();
  p.page.on("console", (m) => {
    if (m.type() === "error" && !/net::/.test(m.text())) p.errors.push(m.text());
  });
  p.page.on("pageerror", (e) => p.errors.push(String(e)));
  p.ask = async (path) => {
    const res = await ctx.request.get(`${API}${path}`);
    if (!res.ok()) throw new Stop(`GET ${path} answered ${res.status()}`);
    return res.json();
  };
  return p;
}

const flat = (s) => s.replace(/\s+/g, " ");
/** The manga page that is open in the reader. */
const drawnPage = (page) => page.locator('[class*="_art__"] svg').first();
const reads = async (page, scope = "main") => flat(await page.locator(scope).first().innerText());
const go = async (page, path) => {
  await page.goto(`${WEB}${path}`, { waitUntil: "load", timeout: 60000 });
  await page.waitForSelector("main:not([aria-busy])", { timeout: 30000 });
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
};
/** How long a manga may take, in seconds. Alone the replay worker needs about 50 s for 22 pages; on a busy computer it took ten times that. */
const DRAWN_IN = 900;
/** Waits until `is` of what the server or the page says is true. */
async function until(what, seconds, is) {
  const ends = Date.now() + seconds * 1000;
  for (;;) {
    const got = await is();
    if (got) return got;
    if (Date.now() > ends) throw new Stop(`${what}: not in ${seconds} s`);
    await sleep(400);
  }
}

/** Adds a PDF on /upload, as a person does, and gives the id of its book once its page is open and the PDF is read. */
async function addPdf(p, pdf) {
  await p.page.setInputFiles('main input[type="file"]', pdf);
  await p.page.waitForURL(/\/books\/[0-9a-f]{24}$/, { timeout: 60000 });
  const id = p.page.url().split("/").pop();
  await until("the PDF is read", 120, async () => (await p.ask(`/books/${id}`)).status === "parsed");
  await p.page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  return id;
}

/** A real press of Generate manga. The site owner's /status is asked first, each time: no replay worker, no press. */
async function generate(p, owner, tag) {
  const problem = workerProblem(await owner.ask("/status"));
  if (problem) throw new Stop(problem);
  const button = p.page.locator('main button[data-paid="ready"]', { hasText: "Generate manga" }).first();
  await button.waitFor({ timeout: 20000 });
  await button.scrollIntoViewIfNeeded();
  await button.and(p.page.locator('[data-paid="ready"]')).waitFor({ timeout: 5000 });
  const answer = p.page.waitForResponse((r) => r.request().method() === "POST" && /\/editions$/.test(new URL(r.url()).pathname), { timeout: 20000 });
  p.permit = true;
  await button.click();
  const res = await answer;
  p.permit = false;
  check(res.ok(), `${tag}: Generate manga is pressed (the worker replays), and the server says ${res.status()}`);
  if (!res.ok()) throw new Stop(`Generate was refused: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).edition.id;
}

async function walk(w) {
  const t = (what) => `${w}: ${what}`;
  const shots = [];
  await seedFixture(ROOT, ["--state", "done", "--new-writer"], { label: "done --new-writer" });
  const owner = await person("owner", 1440, { "POST /upload": 1 });
  const writer = await person("writer", w, { "POST /upload": 2, "POST /auth/me": 1 });
  const { page } = writer;
  /** A step: the checks of its look, and the window in light and dark. `scope` is what is checked. */
  const step = async (name, caption, scope = "main") => {
    const n = String(shots.length + 1).padStart(2, "0");
    const files = {};
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await sleep(350);
      files[theme] = `${w}-${n}-${name}-${theme}.png`;
      await page.screenshot({ path: join(OUT, files[theme]) });
    }
    await page.emulateMedia({ colorScheme: "light" });
    for (const [cond, msg] of await lookChecks(page, scope, t(caption), { labelLines: '[class*="kicker"], [data-vol], [class*="_cap__"]' })) check(cond || /\(too small: INPUT 1x1\)$/.test(msg), msg);
    shots.push({ caption: `${shots.length + 1}. ${caption}`, files });
  };
  const inView = (locator) => locator.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  try {
    const first = workerProblem(await owner.ask("/status"));
    if (first) throw new Stop(first);
    if ((await writer.ask("/auth/me")).can_make !== true) throw new Stop("making is closed on this stack: start it with MAKING=open");

    // the reader is opened once before (the dev server builds a page at its first visit), so that page 1 is open in time later
    await owner.page.goto(`${WEB}/books/${FIXTURE_BOOK}/read`, { waitUntil: "load", timeout: 60000 });
    await drawnPage(owner.page).waitFor({ timeout: 30000 });

    // the first visit
    await go(page, "/shelf");
    const dialog = page.getByRole("dialog", { name: "This is your handle" });
    await dialog.waitFor({ timeout: 20000 });
    await step("handle", "The first visit: the handle", "[role=dialog]");
    await dialog.getByRole("button", { name: "Keep it" }).click();
    await dialog.waitFor({ state: "detached", timeout: 10000 });
    check((await writer.ask("/auth/me")).user.welcomed === true, t("the server knows that the handle was seen"));
    await sleep(500);
    await step("shelf", "The shelf of a new member");

    // a PDF
    await go(page, "/upload");
    const upload = await reads(page);
    for (const says of ["New manga are public: once the first page is drawn, anyone can find them on this site.", "Nothing of your PDF goes to MiniMax, an AI service, until you press Generate."]) check(upload.includes(says), t(`before a PDF is chosen: ${says}`));
    await step("upload", "Add a PDF");
    const mine = await addPdf(writer, TALES);
    await until("the estimate", 60, async () => /Uses up to 10 of your free pages/.test(await reads(page)));
    const before = await reads(page);
    for (const says of ["Free pages cost you nothing.", `${FREE} of ${FREE} left`]) check(before.toLowerCase().includes(says.toLowerCase()), t(`the estimate: ${says}`));
    await inView(page.locator('main button[data-paid]', { hasText: "Generate manga" }));
    await step("estimate", "The estimate");

    // the site owner's manga is at work first
    await go(owner.page, "/upload");
    const theirs = await addPdf(owner, TALES);
    const ownerEdition = await generate(owner, owner, t("the site owner"));
    await until("the site owner's manga is at work", 60, async () => ["understanding", "planning", "drawing"].includes((await owner.ask(`/editions/${ownerEdition}`)).status));
    const edition = await generate(writer, owner, t("the member"));
    await until("the line", 60, async () => /In line/.test(await reads(page)));
    const waits = await writer.ask(`/editions/${edition}`);
    check(waits.status === "queued" && waits.queue?.ahead >= 1 && waits.lane === "free", t(`the server has it in line behind ${waits.queue?.ahead} (${waits.status}, ${waits.lane})`));
    check(/In line: 1 book ahead of yours\. You can close this page\. Your place is kept\./.test(await reads(page)), t("it says so: In line: 1 book ahead of yours."));
    await inView(page.locator("main h2", { hasText: "In line" }));
    await step("in-line", "In line, behind the site owner's manga");
    check((await writer.ask("/auth/me")).free.left === FREE, t("while it waits no free page is used"));

    // the drawing, and page 1 while the rest is drawn
    await until("the site owner's manga is done", DRAWN_IN, async () => ["complete", "completed_with_failures"].includes((await owner.ask(`/editions/${ownerEdition}`)).status));
    const drawing = await until("page 1 is drawn", DRAWN_IN, async () => {
      const e = await writer.ask(`/editions/${edition}`);
      return e.pages.find((x) => x.page_number === 1)?.status === "accepted" ? e : null;
    });
    const held = (await owner.ask("/status")).free_today.held_usd;
    check(held > 0, t(`of the day's money $${held} is set aside for this manga while it is drawn`));
    check(drawing.status === "drawing" && drawing.pages_accepted < drawing.page_total, t(`page 1 is there while the rest is drawn (${drawing.pages_accepted} of ${drawing.page_total}, ${drawing.status})`));
    // what the member sees, not only what the server says: the page asks every few seconds, and a later page can be drawn before page 1
    const read = page.locator('main a[href*="/read"]:visible', { hasText: "Read it now" }).first();
    await read.waitFor({ timeout: 60000 });
    await step("drawing", "Page 1 is ready, the rest is being drawn");
    await read.click();
    await page.waitForURL(/\/read/, { timeout: 30000 });
    await drawnPage(page).waitFor({ timeout: 30000 });
    await sleep(600);
    const open = /Page \d+ of \d+/.exec(await reads(page, "body"))?.[0];
    check(open === `Page 1 of ${FREE}`, t(`the reader is open on: ${open}`));
    const meanwhile = await writer.ask(`/editions/${edition}`);
    check(meanwhile.status === "drawing", t(`and while it is read, ${meanwhile.page_total - meanwhile.pages_accepted} pages are still to be drawn (${meanwhile.status})`));
    await step("reader", "Reading page 1 meanwhile", "body");

    // all ten
    const done = await until("the manga is done", DRAWN_IN, async () => {
      const e = await writer.ask(`/editions/${edition}`);
      return ["complete", "completed_with_failures", "failed", "cancelled"].includes(e.status) ? e : null;
    });
    check(done.status === "complete" && done.page_total === FREE && done.pages_accepted === FREE, t(`the manga has ${done.pages_accepted} of ${done.page_total} pages (${done.status})`));
    const drawn = await Promise.all(done.pages.map((x) => writer.ask(`/editions/${edition}/pages/${x.page_number}`)));
    check(drawn.length === FREE && drawn.every((x) => x.status === "accepted" && x.svg), t("each of the ten pages is there to read"));
    const me = await writer.ask("/auth/me");
    check(me.free.left === 0 && me.free.used === FREE, t(`the server says ${me.free.left} of ${me.free.limit} free pages left`));
    await go(page, `/books/${mine}`);
    await sleep(800);
    await step("done", "The manga of 10 pages");
    await go(page, "/shelf");
    await sleep(500);
    await step("shelf-done", "The shelf with their first manga");

    // another book
    await go(page, "/upload");
    const USED_UP = "You used your 10 free pages, so a new book can't be drawn.";
    await page.getByText(USED_UP).waitFor({ timeout: 15000 }).catch(() => {}); // it comes with the answer to how many are left
    check((await reads(page)).includes(USED_UP), t(`before another PDF: ${USED_UP}`));
    await step("upload-used-up", "Another PDF: none left");
    await addPdf(writer, ESSAY);
    const ink = page.locator('[data-ink="FREE_PAGES_OUT"]');
    await ink.waitFor({ timeout: 30000 });
    const said = flat(await ink.innerText());
    check(/You used your 10 free pages\./.test(said) && /Free pages: 0 of 10 left/.test(said) && /out of ink/i.test(await reads(page)), t(`OUT OF INK: ${said}`));
    check((await page.locator("main button[data-paid]:visible").count()) === 0, t("and nothing that draws can be pressed"));
    await inView(ink);
    await step("out-of-ink", "OUT OF INK");

    const day = (await owner.ask("/status")).free_today;
    check(day.held_usd === 0, t(`and of the day's money nothing is set aside any more (the saved answers cost $${day.spent_usd})`));
    check(theirs !== mine, t("the same PDF is two books, one for each person"));
    for (const p of [owner, writer]) check(p.errors.length === 0, t(`no console errors${errorBlock(p.errors)}`));
    check(Object.values(writer.may).every((n) => n === 0) && Object.values(owner.may).every((n) => n === 0), t("each write of the walk was sent, and no other"));
  } finally {
    await sheet(w, shots);
    await owner.ctx.close();
    await writer.ctx.close();
  }
}

/** All steps of one size on one picture: light above dark, side by side (a wide window in two rows of each). */
async function sheet(w, shots) {
  if (!shots.length) return;
  const each = w === 390 ? shots.length : Math.ceil(shots.length / 2);
  const width = w === 390 ? 300 : 620;
  const rows = [];
  for (let i = 0; i < shots.length; i += each) for (const theme of ["light", "dark"]) rows.push(shots.slice(i, i + each).map((s) => `<figure><figcaption>${s.caption} (${theme})</figcaption><img src="${s.files[theme]}" width="${width}"></figure>`).join(""));
  const html = join(OUT, `sheet-${w}.html`);
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>body{margin:24px;background:#fff;font:600 17px/1.3 system-ui;color:#111;width:max-content}div{display:flex;gap:20px;margin-bottom:28px}figure{margin:0;width:${width}px}figcaption{height:46px}img{display:block;border:1px solid #999}</style>${rows.map((r) => `<div>${r}</div>`).join("")}`);
  const ctx = await browser.newContext({ viewport: { width: (width + 20) * each + 48, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(pathToFileURL(html).href, { waitUntil: "load" });
  await page.screenshot({ path: join(OUT, `sheet-${w}.png`), fullPage: true });
  await ctx.close();
  console.log(`sheet: ${join(OUT, `sheet-${w}.png`)}`);
}

try {
  for (const w of WIDTHS) {
    const began = Date.now();
    try {
      await walk(w);
    } catch (e) {
      check(false, `${w}: the walk stopped: ${e instanceof Stop ? e.message : String(e).split("\n").slice(0, 3).join(" ").slice(0, 400)}`);
    }
    console.log(`${w}: ${Math.round((Date.now() - began) / 1000)} s`);
  }
} finally {
  await browser.close();
  await seedFixture(ROOT, ["--state", "done"], { label: "done" }).catch((e) => check(false, `the plain done seed at the end: ${e.message}`));
}
console.log(`\n${bad ? "FAILED" : "PASSED"}: ${good} ok, ${bad} FAIL. Pictures: ${OUT}`);
process.exit(bad ? 1 : 0);
