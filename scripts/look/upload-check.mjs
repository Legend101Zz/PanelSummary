// Run against the fixture stack: `PANELSUMMARY_DB_NAME=ps_frontend_fixture ./start.sh` (README-local.md). From the repo root:
//   node scripts/look/upload-check.mjs [label] [--upload] [--reduced] [--only state1,state2]
// Env: LOOK_URL (default http://localhost:3100), LOOK_API (default http://localhost:8000), LOOK_OUT (screenshots; default the temp dir),
//      LOOK_PDF (REQUIRED with --upload, not used without it: the path of the PDF to upload for real; a book that is parsed locally,
//      no model call. The script stops with one line if it is missing or the file is not there).
//
// Opens /upload at 1440x900, 390x844 and 390x664, light and dark, in every state of the screen, takes a screenshot of each
// (and, on a phone, one scrolled to the foot), and checks: no sideways scroll; exactly one input[type=file] in the DOM; the title
// "Add a book" (one h1); a visible "Choose a PDF" / "Choose another PDF" control in the states that have it; at most one orange
// control; every link, button and label at least 44 px; no text under 14 px; on a phone nothing is covered by the tab bar; the live
// regions and roles of the state; no console errors (only the failed loads the script causes itself are let by). It also presses Tab, Enter and Space on the "Choose a PDF" control
// (a file chooser must open) and reads its focus ring; it checks where focus goes when the zone changes under a keyboard user
// (an error: the main action; Cancel: back to "Choose a PDF"; reading: the zone's heading; never taken from somewhere else; a
// window blur, as the native file dialog makes, keeps the place), and that Cancel and then choosing a file again work; that a
// held Enter (key repeats after the file is chosen with Enter still down) presses none of Cancel, Try again, Open the book and
// Choose another PDF while a fresh Enter presses each; and (with --reduced) checks that the DROP! burst does not pop.
//
// How each state is made, with no code path in the app for it:
//   idle, drag, focus   the page as it is; the drag is dispatched in the page (dragenter with a DataTransfer).
//   uploading           the page's XMLHttpRequest.send is wrapped in the page for the upload: it sends nothing and reports 62 %.
//   reading             the one upload POST is answered by the script (the book id of the fixture and a job id), the job polls get "running".
//   no-text             the same, and the job polls get "failed" with the parser's text.
//   too-large, not-pdf  a small file made in the script (a sparse 84 MB file, a .docx): the page refuses them before any request.
//   server-error        the one upload POST is answered with 502 and no body; server-detail: with 400 and FastAPI's {"detail": "..."}.
//   offline             the GET /status is aborted.
//   already             the upload POST is answered with the fixture book as "parsed" (or the real answer with --upload).
// Only with --upload: the PDF is really uploaded (the one POST to /upload is let through; nothing else): once as it is, once as a
// copy with a few bytes added (a new book of the fixture database, parsed on this computer, no model call). The script stops at the book page.
//
// Every request that is not a GET or a HEAD is aborted before it leaves the browser, counted and reported, EXCEPT the POST to
// {API}/upload while --upload is set and the state is a real upload. The route is on the context before any page exists.
//
// --upload also needs the API to be the fixture's. Before anything is uploaded, GET {API}/books must list only the fixture's three
// books (their stable ids, as in edge-check.mjs) and the books this script itself uploaded on an earlier run (their ids are kept in
// .dev/look-upload-ids.json, which git ignores, and written only after a real upload into a stack that passed this test), and the
// always-there Civil Disobedience book must be among them. Any other book, no answer, or a missing fixture book stops the script
// with one line, before the first request that writes.
import { createRequire } from "node:module";
import { copyFileSync, appendFileSync, mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
import { errorBlock, launchChrome } from "./kit.mjs";
import { signInAs } from "./session.mjs";

const args = process.argv.slice(2);
const label = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--only") ?? "upload";
const REAL = args.includes("--upload");
const reduced = args.includes("--reduced");
const onlyArg = args.indexOf("--only") >= 0 ? args[args.indexOf("--only") + 1] : null;
const only = onlyArg ? new Set(onlyArg.split(",")) : null;
const WEB = process.env.LOOK_URL ?? "http://localhost:3100";
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const PDF = process.env.LOOK_PDF ?? "";
if (REAL && (!PDF || !existsSync(PDF))) {
  console.error(`--upload needs LOOK_PDF=<path of a PDF that exists>${PDF ? ` (not found: ${PDF})` : ""}`);
  process.exit(2);
}
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), label) + "/";
mkdirSync(OUT, { recursive: true });
const SCRATCH = mkdtempSync(join(tmpdir(), "upload-check-"));
const FIXTURE_BOOK = "fa51abc2f62e287bf07874c3"; // Civil Disobedience, parsed, in the fixture seed
const FIXTURE_IDS = ["1299c0bd0f84fc7722eeb820", FIXTURE_BOOK, "8b43e0e8120d99d1aed9105b"]; // the seed's books (frontend/scripts/seed-fixture.ts)
const LEDGER = join(ROOT, ".dev", "look-upload-ids.json");
const FAKE_BOOK = "0000000000000000000000a1";
const FAKE_JOB = "0000000000000000000000b1";

/** The ids of the books this script uploaded on earlier runs (into a stack that passed the fixture test). */
function ledgerIds() {
  try {
    const list = JSON.parse(readFileSync(LEDGER, "utf8"));
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function recordUpload(id) {
  if (typeof id !== "string" || !/^[0-9a-f]{24}$/.test(id)) return;
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, JSON.stringify([...new Set([...ledgerIds(), id])]));
}
// --upload writes to the API for real: only the fixture's own books (and the ones this script added) may be on it.
if (REAL) {
  let ids = null;
  try {
    const r = await fetch(`${API}/books`, { headers: { accept: "application/json" } });
    const list = r.ok ? await r.json() : null;
    ids = Array.isArray(list) ? list.map((b) => b?.id) : null;
  } catch {
    ids = null;
  }
  const allowed = new Set([...FIXTURE_IDS, ...ledgerIds()]);
  const strangers = ids ? ids.filter((id) => !allowed.has(id)) : [];
  if (!ids || strangers.length > 0 || !ids.includes(FIXTURE_BOOK)) {
    console.error(
      !ids
        ? `upload-check: no book list from ${API}/books; start the fixture stack and seed it first. Nothing was uploaded.`
        : strangers.length > 0
          ? `upload-check: ${API} has ${strangers.length} book(s) that are not the fixture's; refusing to upload into it. Nothing was uploaded.`
          : `upload-check: ${API} does not hold the fixture (its always-there book is missing); refusing to upload into it. Nothing was uploaded.`,
    );
    process.exit(1);
  }
}

const results = [];
const fail = (m) => results.push("FAIL " + m);
const info = (m) => results.push("info " + m);
const ok = (m) => results.push("ok   " + m);
const check = (c, m) => (c ? ok(m) : fail(m));
/** What the route did with the requests that would change something. */
const net = { aborted: [], allowed: 0, simulated: 0, reachedNetwork: 0 };
/** Requests the script answered itself: they are "finished" for the browser but never left it. */
const answered = new WeakSet();

const sizes = [
  [1440, 900],
  [390, 844],
  [390, 664],
];
const themes = ["light", "dark"];

// The browser sends its session cookie with every API call (credentials: "include"), so a cross-origin answer must name the page's
// origin and allow credentials: "*" is refused by the browser for such a call, as the real API's CORS answer is too.
const cors = { "access-control-allow-origin": new URL(WEB).origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "*", "content-type": "application/json" };
const json = (body, status = 200) => ({ status, headers: cors, body: JSON.stringify(body) });
const bookBody = (id, status, error = null) => ({ id, title: "x", author: "", status, error, page_count: 0, word_count: 0, section_count: 0, parser: "pymupdf", parse_job_id: FAKE_JOB, created_at: "2026-12-19T00:00:00Z", sections: [] });
const jobBody = (status, over = {}) => ({ id: FAKE_JOB, kind: "parse", status, stage: "parse", done: 0, total: 0, message: "", error: null, events: [], created_at: "2026-12-19T00:00:00Z", finished_at: null, ...over });

/** A new context for one page. `sim` says what the script answers itself; everything else that changes something is aborted. */
async function openPage(browser, theme, w, h, sim) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: reduced ? "reduce" : "no-preference", deviceScaleFactor: 1, serviceWorkers: "block" });
  ctx.on("requestfinished", (req) => {
    if (req.method() === "GET" || req.method() === "HEAD" || answered.has(req)) return;
    net.reachedNetwork++;
    const u = new URL(req.url());
    if (!(REAL && sim.real && req.method() === "POST" && u.origin === API && u.pathname === "/upload")) fail(`a ${req.method()} reached the network: ${req.url()}`);
  });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const m = req.method();
    const u = new URL(req.url());
    if (m === "GET" || m === "HEAD") {
      if (sim.statusDown && u.pathname === "/status") return route.abort();
      if (sim.job && /^\/jobs\//.test(u.pathname)) return route.fulfill(json(sim.job));
      if (sim.book && u.pathname === `/books/${FAKE_BOOK}`) return route.fulfill(json(sim.book));
      return route.continue();
    }
    const isUpload = m === "POST" && u.origin === API && u.pathname === "/upload";
    if (isUpload && sim.upload) {
      net.simulated++;
      answered.add(req);
      return route.fulfill(typeof sim.upload === "function" ? sim.upload() : sim.upload);
    }
    if (isUpload && REAL && sim.real) {
      net.allowed++;
      return route.continue();
    }
    net.aborted.push(`${m} ${req.url()}`);
    return route.abort();
  });
  await signInAs(ctx, "owner");
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("ps-theme", t);
    } catch {}
    // "uploading": the upload of the page is held at a fraction. Nothing is sent. (window.__hold is set by the script.)
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__upload = String(url).endsWith("/upload");
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.__upload && typeof window.__hold === "number") {
        const total = body instanceof FormData ? (body.get("file")?.size ?? 1000) : 1000;
        const xhr = this;
        setTimeout(() => xhr.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: Math.round(total * window.__hold), total })), 30);
        return;
      }
      return send.apply(this, arguments);
    };
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  // only the failed loads that the script itself causes are let by: the aborted GET /status (offline) and the answers it gives with a status
  const expected = sim.expectConsole ?? null;
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (expected && expected.test(m.text())) return;
    errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return { ctx, page, errors };
}

const hideDev = (page) => page.addStyleTag({ content: "nextjs-portal{display:none!important}" });

/** Everything the checks read, in one pass over the page. */
function measure(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || !el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
    };
    const main = document.querySelector("main");
    const tabbar = document.querySelector('nav[aria-label="Tabs"]');
    const tabTop = tabbar && visible(tabbar) ? tabbar.getBoundingClientRect().top : null;
    const controls = Array.from(document.querySelectorAll("main a[href], main button, main label")).filter(visible);
    const orange = Array.from(document.querySelectorAll("main *")).filter((el) => visible(el) && getComputedStyle(el).backgroundColor === "rgb(242, 107, 29)");
    // the smallest text of the screen itself (text nodes whose element is visible; the rail and the tab bar are the shell's)
    let minFont = 99;
    let minFontText = "";
    const walker = document.createTreeWalker(document.getElementById("app-content") ?? document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n.textContent.trim();
      const el = n.parentElement;
      if (!t || !el || !visible(el) || el.closest("script,style,nextjs-portal")) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < minFont) {
        minFont = fs;
        minFontText = t.slice(0, 40);
      }
    }
    // everything a tap can reach in the viewport must not be under the tab bar
    const covered = controls
      .filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= innerHeight || (tabTop !== null && r.top >= tabTop)) return false;
        const cx = Math.min(innerWidth - 1, Math.max(0, (r.left + r.right) / 2));
        const cy = Math.min(tabTop !== null ? tabTop - 1 : innerHeight - 1, Math.max(0, (r.top + r.bottom) / 2));
        const top = document.elementFromPoint(cx, cy);
        return !(top && (top === el || el.contains(top) || top.contains(el)));
      })
      .map((el) => (el.textContent ?? "").trim().slice(0, 30));
    const lastBottom = main ? Math.max(...Array.from(main.querySelectorAll("*")).filter((el) => visible(el) && !el.closest("[aria-hidden=true]")).map((el) => el.getBoundingClientRect().bottom), 0) : 0;
    return {
      scrollW: document.documentElement.scrollWidth,
      vw: innerWidth,
      inputs: document.querySelectorAll('input[type="file"]').length,
      inputDisabled: document.querySelector('input[type="file"]')?.disabled ?? null,
      inputAccept: document.querySelector('input[type="file"]')?.getAttribute("accept") ?? null,
      h1: Array.from(document.querySelectorAll("h1")).map((h) => h.textContent.trim()),
      choose: controls.filter((el) => /^Choose (a|another) PDF$/.test((el.textContent ?? "").trim())).map((el) => el.textContent.trim()),
      orange: orange.map((el) => (el.textContent ?? "").trim().slice(0, 30)),
      small: controls.filter((el) => Math.min(el.getBoundingClientRect().width, el.getBoundingClientRect().height) < 44).map((el) => `${(el.textContent ?? "").trim().slice(0, 24)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`),
      minFont,
      minFontText,
      covered,
      tabTop,
      docH: document.documentElement.scrollHeight,
      lastBottom,
      alerts: document.querySelectorAll('[role="alert"]').length,
      statuses: Array.from(document.querySelectorAll('[role="status"]')).map((el) => (el.textContent ?? "").trim().slice(0, 60)),
      bars: Array.from(document.querySelectorAll('[role="progressbar"]')).map((el) => ({ label: el.getAttribute("aria-label"), now: el.getAttribute("aria-valuenow"), text: el.getAttribute("aria-valuetext") })),
      text: document.body.innerText,
      zone: document.querySelector("[data-zone]")?.getAttribute("data-zone") ?? null,
      works: !!document.getElementById("works-h") && visible(document.getElementById("works-h")),
      next: !!document.getElementById("next-h") && visible(document.getElementById("next-h")),
      // the "01 New volume" label is a paragraph (not a heading: the h1 "Add a book" is the first heading of the page)
      chapter: Array.from(document.querySelectorAll("main p")).filter(visible).map((h) => h.textContent.trim()),
      firstHeading: document.querySelector("main h1, main h2, main h3, main h4")?.tagName ?? null,
    };
  });
}

const file = (name, bytes, type = "application/pdf") => ({ name, mimeType: type, buffer: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(bytes, 0x20)]) });

/** The states. `make` brings the page to the state; `want` is text that must show; `choose` says whether the chooser must be visible. */
const STATES = [
  {
    name: "idle",
    choose: true,
    want: ["Add a book", "Give us a PDF and we draw it as a black-and-white manga.", "What works", "A PDF with text you can select", "Up to 60 MB"],
    make: async () => {},
  },
  {
    name: "drag",
    desktopOnly: true,
    choose: false,
    want: ["Let go to add it"],
    make: async (page) => {
      await page.evaluate(() => {
        const zone = document.querySelector("[data-zone]");
        const dt = new DataTransfer();
        zone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
        zone.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      await page.waitForSelector('[data-zone="over"]');
    },
  },
  {
    name: "uploading",
    choose: false,
    want: ["Uploading", "62%", "3.1 MB · 1.9 MB sent", "four-tales.pdf", "Cancel"],
    sim: () => ({}),
    make: async (page) => {
      await page.evaluate(() => (window.__hold = 0.62));
      await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
      await page.waitForSelector('[data-zone="uploading"] [role="progressbar"][aria-valuenow="62"]');
    },
  },
  {
    name: "reading",
    choose: false,
    want: ["Reading your PDF", "Uploaded", "Finding the text…", "Counting sections and words", "When it’s read, the book page opens by itself."],
    sim: () => ({ upload: json({ book: bookBody(FAKE_BOOK, "uploaded"), job_id: FAKE_JOB, cached: false }), job: jobBody("running", { message: "Reading page 3 of 22" }) }),
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
      await page.waitForSelector('[data-zone="reading"]');
      await page.waitForFunction(() => document.body.innerText.includes("Finding the text"));
    },
  },
  {
    name: "too-large",
    choose: true,
    want: ["This PDF is too large", "four-tales-illustrated.pdf is 84 MB. The limit is 60 MB.", "What to do:", "Save a smaller copy, for example without the pictures, or split the book into parts. Then add it again."],
    alert: true,
    make: async (page) => {
      const p = join(SCRATCH, "four-tales-illustrated.pdf");
      writeFileSync(p, "%PDF-1.4\n");
      truncateSync(p, 84 * 1048576);
      await page.setInputFiles('input[type="file"]', p);
      await page.waitForSelector('[role="alert"]');
    },
  },
  {
    name: "no-text",
    choose: true,
    want: ["We couldn’t find any text", "jataka-tales-scan.pdf looks like photos of pages, so there is no text to read.", "What to do:", "Use a PDF where you can select the text, or run this one through a text recognition (OCR) tool first."],
    alert: true,
    sim: () => ({
      upload: json({ book: bookBody(FAKE_BOOK, "uploaded"), job_id: FAKE_JOB, cached: false }),
      job: jobBody("failed", { error: "The PDF has no extractable text.", message: "The PDF has no extractable text." }),
      book: bookBody(FAKE_BOOK, "failed", "The PDF has no extractable text."),
    }),
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("jataka-tales-scan.pdf", 4000));
      await page.waitForSelector('[role="alert"]', { timeout: 15000 });
    },
  },
  {
    name: "not-pdf",
    choose: true,
    want: ["This file is not a PDF", "story-notes.docx is a Word file.", "What to do:", "Save it as a PDF, then add it again."],
    alert: true,
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("story-notes.docx", 2000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
      await page.waitForSelector('[role="alert"]');
    },
  },
  {
    name: "server-error",
    choose: true,
    want: ["We can’t tell if this PDF was added", "The server answered 502. Your PDF may have been added: look at your shelf.", "Try again in a moment.", "Try again"],
    alert: true,
    sim: () => ({ upload: json({}, 502), expectConsole: /Failed to load resource: the server responded with a status of 502/ }),
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 4000));
      await page.waitForSelector('[role="alert"]');
    },
  },
  {
    name: "server-detail",
    choose: true,
    want: ["We couldn’t add this PDF", "The PDF could not be read. The file may be damaged."],
    absent: ["What to do:", "FileDataError", "That file is not a PDF"],
    alert: true,
    // the real shape of a FastAPI error: {"detail": "..."} (backend/app/api/library.py)
    sim: () => ({ upload: json({ detail: "That file is not a PDF" }, 400), expectConsole: /Failed to load resource: the server responded with a status of 400/ }),
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 4000));
      await page.waitForSelector('[role="alert"]');
    },
  },
  {
    name: "offline",
    choose: true,
    want: ["Can't reach the PanelSummary server"],
    alert: true, // the offline band is a role=alert of its own
    sim: () => ({ statusDown: true, expectConsole: /Failed to load resource: net::ERR_FAILED/ }),
    make: async (page) => {
      await page.waitForFunction(() => document.body.innerText.includes("Can't reach the PanelSummary server"));
    },
  },
  {
    name: "already",
    choose: false,
    want: ["This book is already on your shelf.", "Open the book", "Choose a different PDF"],
    sim: () => ({ upload: json({ book: bookBody(FIXTURE_BOOK, "parsed"), job_id: null, cached: true }) }),
    make: async (page) => {
      await page.setInputFiles('input[type="file"]', file("civil-disobedience.pdf", 4000));
      await page.waitForSelector('[data-zone="already"]');
      await page.waitForTimeout(600);
    },
  },
];

/**
 * The maker's upload screen has finished loading: /upload shows an empty <main aria-busy> until GET /auth/me says who is there, so the
 * file input mounts after "load". Wait for the input and for the busy state to be gone before any key is pressed on it.
 */
async function settled(page) {
  await page.waitForSelector('main#main input[type="file"]', { state: "attached", timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('main[aria-busy="true"]'), null, { timeout: 20000 });
}

/**
 * Does `act` (a key or a click) and gives the file chooser it opened; throws when none opened. A chooser is only caught once Playwright has
 * switched its interception on (it does that when the listener is added, a round trip to the browser, and switches it off again with the last
 * listener): a key that goes down in the same tick can open a chooser nobody catches. So wait for the listener first.
 */
async function chooserAfter(page, act) {
  const caught = page.waitForEvent("filechooser", { timeout: 4000 });
  caught.catch(() => undefined); // when `act` itself throws, that is the error to report
  await page.waitForTimeout(150);
  await act();
  return caught;
}

/** Tab, Enter and Space on "Choose a PDF": the chooser must open each time; the focus ring is read on the way. */
async function keyboardCheck(browser) {
  const { ctx, page } = await openPage(browser, "light", 1440, 900, {});
  await page.goto(`${WEB}/upload`, { waitUntil: "load" });
  await page.waitForSelector("main#main h1");
  await settled(page);
  await hideDev(page);
  let tabs = 0;
  for (; tabs < 30; tabs++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(() => document.activeElement?.type === "file")) break;
  }
  check(tabs < 30, `keyboard: Tab reaches the file input of "Choose a PDF" (${tabs + 1} presses)`);
  const ring = await page.evaluate(() => {
    const label = document.activeElement?.closest("label");
    const cs = label ? getComputedStyle(label) : null;
    return cs ? { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, color: cs.outlineColor } : null;
  });
  check(ring && ring.style === "solid" && ring.width === "3px" && ring.offset === "3px", `keyboard: the focus ring is 3px solid, offset 3px (${JSON.stringify(ring)})`);
  await page.screenshot({ path: OUT + "focus__1440x900__light.png" });
  for (const key of ["Enter", "Space"]) {
    try {
      await chooserAfter(page, () => page.keyboard.press(key));
      ok(`keyboard: ${key} on "Choose a PDF" opens the file chooser`);
    } catch {
      fail(`keyboard: ${key} on "Choose a PDF" did not open the file chooser`);
    }
  }
  // a click on the visible label opens it as well
  try {
    await chooserAfter(page, () => page.getByText("Choose a PDF", { exact: true }).click());
    ok(`click on "Choose a PDF" opens the file chooser`);
  } catch {
    fail(`click on "Choose a PDF" did not open the file chooser`);
  }
  await ctx.close();
}

/** Where focus goes when the zone changes under a keyboard user, and Cancel. All with the simulated upload: nothing is sent. */
async function flowChecks(browser) {
  const active = (page) => page.evaluate(() => ({ tag: document.activeElement?.tagName, type: document.activeElement?.type ?? null, text: (document.activeElement?.closest("label,button,a")?.textContent ?? document.activeElement?.textContent ?? "").trim().slice(0, 40), inMain: !!document.activeElement?.closest("main") }));
  const tabToInput = async (page) => {
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.type === "file")) return true;
    }
    return false;
  };
  const open = async (sim) => {
    const o = await openPage(browser, "light", 1440, 900, sim);
    await o.page.goto(`${WEB}/upload`, { waitUntil: "load" });
    await o.page.waitForSelector("main#main h1");
    await settled(o.page);
    await hideDev(o.page);
    await o.page.waitForLoadState("networkidle").catch(() => {});
    return o;
  };

  // 1. a file chosen by keyboard that the page refuses: focus goes to "Choose another PDF" (the orange main action)
  {
    const { ctx, page, errors } = await open({});
    check(await tabToInput(page), "focus: Tab reaches the file input");
    await page.setInputFiles('input[type="file"]', file("story-notes.docx", 2000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    await page.waitForSelector('[role="alert"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.type === "file" && /Choose another PDF/.test(a.text), `focus: after an error, focus is on "Choose another PDF" (${JSON.stringify(a)})`);
    check(errors.length === 0, `focus: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
  // 2. focus is somewhere else (a link of the rail): the error does not take it
  {
    const { ctx, page } = await open({});
    await page.focus("nav a, aside a");
    const before = await active(page);
    await page.setInputFiles('input[type="file"]', file("story-notes.docx", 2000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    await page.waitForSelector('[role="alert"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.tag === "A" && !a.inMain && a.text === before.text, `focus: focus that was outside the zone stays there (${JSON.stringify(a)})`);
    await ctx.close();
  }
  // 3. keyboard: choose (held upload) -> focus on Cancel; Enter on Cancel -> idle, focus back on "Choose a PDF"; choose again works
  {
    const { ctx, page, errors } = await open({});
    await page.evaluate(() => (window.__hold = 0.62));
    check(await tabToInput(page), "cancel: Tab reaches the file input");
    await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
    await page.waitForSelector('[data-zone="uploading"] [role="progressbar"][aria-valuenow="62"]');
    await page.waitForTimeout(150);
    let a = await active(page);
    check(a.tag === "BUTTON" && /Cancel/.test(a.text), `cancel: while a file goes up, focus is on Cancel (${JSON.stringify(a)})`);
    const during = await page.evaluate(() => ({ inputs: document.querySelectorAll('input[type="file"]').length, status: Array.from(document.querySelectorAll('[role="status"]')).map((e) => e.textContent.trim()).filter(Boolean) }));
    check(during.inputs === 1, `cancel: one input while uploading (${during.inputs})`);
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-zone="idle"]');
    await page.waitForTimeout(150);
    a = await active(page);
    check(a.type === "file" && /Choose a PDF/.test(a.text), `cancel: after Cancel, focus is back on "Choose a PDF" (${JSON.stringify(a)})`);
    const idle = await page.evaluate(() => ({ inputs: document.querySelectorAll('input[type="file"]').length, disabled: document.querySelector('input[type="file"]')?.disabled, text: document.body.innerText.includes("Drop a PDF here") }));
    check(idle.inputs === 1 && idle.disabled === false && idle.text, `cancel: the idle zone is back with one enabled input (${JSON.stringify(idle)})`);
    await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
    await page.waitForSelector('[data-zone="uploading"] [role="progressbar"][aria-valuenow="62"]', { timeout: 5000 }).then(
      () => ok("cancel: choosing a file again works (the simulated upload starts again)"),
      () => fail("cancel: choosing a file again did not start the upload"),
    );
    check(errors.length === 0, `cancel: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
  // 4. Cancel with the mouse (focus was not in the zone before the click on a non-focus-keeping target is not needed): the click itself puts focus on Cancel
  {
    const { ctx, page } = await open({});
    await page.evaluate(() => (window.__hold = 0.62));
    await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
    await page.waitForSelector('[data-zone="uploading"]');
    await page.getByRole("button", { name: "Cancel upload" }).click();
    await page.waitForSelector('[data-zone="idle"]');
    const inputs = await page.evaluate(() => document.querySelectorAll('input[type="file"]').length);
    check(inputs === 1, `cancel: a click on Cancel returns to the idle zone (inputs ${inputs})`);
    await ctx.close();
  }

  // 5. A held Enter. Enter goes down on "Choose a PDF" (the chooser opens), the file is chosen while it is still down, and focus
  // moves to the new control; the key repeats (Playwright's keyboard.down on a key that is down sends keydowns with repeat set)
  // must not press it. Then the key goes up and a fresh Enter must press it. Every request is simulated or aborted.
  const zoneOf = (page) => page.evaluate(() => document.querySelector("[data-zone]")?.getAttribute("data-zone") ?? null);
  const countRepeats = (page) => page.evaluate(() => {
    window.__repeats = 0;
    addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") window.__repeats++; }, true);
  });
  const hold = async (page, n = 6) => {
    for (let i = 0; i < n; i++) {
      await page.keyboard.down("Enter");
      await page.waitForTimeout(60);
    }
    return page.evaluate(() => window.__repeats);
  };
  /** Tab to "Choose a PDF", press Enter down there and choose the file in the chooser it opens (Enter stays down). */
  const chooseWithEnterDown = async (page, f) => {
    if (!(await tabToInput(page))) return false;
    const chooser = await chooserAfter(page, () => page.keyboard.down("Enter"));
    await chooser.setFiles(f);
    return true;
  };
  // 5a. Cancel
  {
    const { ctx, page, errors } = await open({});
    await page.evaluate(() => (window.__hold = 0.62));
    await countRepeats(page);
    check(await chooseWithEnterDown(page, file("four-tales.pdf", 3250585 - 9)), "held key, Cancel: Enter down on Choose a PDF opens the chooser");
    await page.waitForSelector('[data-zone="uploading"] [role="progressbar"][aria-valuenow="62"]');
    await page.waitForTimeout(100);
    const a = await active(page);
    check(a.tag === "BUTTON" && /Cancel/.test(a.text), `held key, Cancel: focus is on Cancel while the key is down (${JSON.stringify(a)})`);
    const reps = await hold(page);
    const zone = await zoneOf(page);
    check(reps >= 5 && zone === "uploading", `held key, Cancel: ${reps} key repeats on Cancel did not cancel (zone ${zone})`);
    await page.keyboard.up("Enter");
    await page.keyboard.press("Enter");
    await page.waitForSelector('[data-zone="idle"]', { timeout: 3000 }).then(
      () => ok("held key, Cancel: a fresh Enter on Cancel cancels"),
      () => fail("held key, Cancel: a fresh Enter on Cancel did not cancel"),
    );
    check(errors.length === 0, `held key, Cancel: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
  // 5b. Try again (it sends the file again)
  {
    let sends = 0;
    const { ctx, page, errors } = await open({ upload: () => (sends++, json({}, 502)), expectConsole: /Failed to load resource: the server responded with a status of 502/ });
    await countRepeats(page);
    check(await chooseWithEnterDown(page, file("four-tales.pdf", 4000)), "held key, Try again: Enter down on Choose a PDF opens the chooser");
    await page.waitForSelector('[role="alert"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.tag === "BUTTON" && /Try again/.test(a.text), `held key, Try again: focus is on Try again while the key is down (${JSON.stringify(a)})`);
    const reps = await hold(page);
    await page.waitForTimeout(200);
    check(reps >= 5 && sends === 1, `held key, Try again: ${reps} key repeats on Try again sent nothing again (uploads sent ${sends})`);
    await page.keyboard.up("Enter");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('[role="alert"]'), null, { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(400);
    check(sends === 2, `held key, Try again: a fresh Enter on Try again sends it again (uploads sent ${sends})`);
    check(errors.length === 0, `held key, Try again: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
  // 5c. Open the book (a link: it navigates)
  {
    const { ctx, page, errors } = await open({ upload: json({ book: bookBody(FIXTURE_BOOK, "parsed"), job_id: null, cached: true }) });
    await countRepeats(page);
    check(await chooseWithEnterDown(page, file("civil-disobedience.pdf", 4000)), "held key, Open the book: Enter down on Choose a PDF opens the chooser");
    await page.waitForSelector('[data-zone="already"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.tag === "A" && /Open the book/.test(a.text), `held key, Open the book: focus is on Open the book while the key is down (${JSON.stringify(a)})`);
    const reps = await hold(page);
    await page.waitForTimeout(300);
    const path = new URL(page.url()).pathname;
    check(reps >= 5 && path === "/upload", `held key, Open the book: ${reps} key repeats on Open the book did not open it (${path})`);
    await page.keyboard.up("Enter");
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`/books/${FIXTURE_BOOK}$`), { timeout: 8000 }).then(
      () => ok("held key, Open the book: a fresh Enter on Open the book opens the book page"),
      () => fail(`held key, Open the book: a fresh Enter did not open the book (${page.url()})`),
    );
    check(errors.length === 0, `held key, Open the book: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
  // 5d. Choose another PDF (a refused file: focus goes to the chooser, which must not reopen on a repeat)
  {
    const { ctx, page, errors } = await open({});
    await countRepeats(page);
    check(await chooseWithEnterDown(page, file("story-notes.docx", 2000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")), "held key, Choose another PDF: Enter down on Choose a PDF opens the chooser");
    await page.waitForSelector('[role="alert"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.type === "file" && /Choose another PDF/.test(a.text), `held key, Choose another PDF: focus is on Choose another PDF while the key is down (${JSON.stringify(a)})`);
    let opened = 0;
    const count = () => opened++;
    page.on("filechooser", count);
    await page.waitForTimeout(150); // as in chooserAfter: a chooser that a repeat opens before the listener works would not be counted
    const reps = await hold(page);
    await page.waitForTimeout(300);
    page.off("filechooser", count);
    check(reps >= 5 && opened === 0, `held key, Choose another PDF: ${reps} key repeats did not reopen the chooser (opened ${opened})`);
    await page.keyboard.up("Enter");
    await chooserAfter(page, () => page.keyboard.press("Enter")).then(
      () => ok("held key, Choose another PDF: a fresh Enter opens the chooser"),
      () => fail("held key, Choose another PDF: a fresh Enter did not open the chooser"),
    );
    check(errors.length === 0, `held key, Choose another PDF: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }

  // 6. The busy zone turns into the reading zone (Cancel goes away): focus goes to the zone's heading, not to the page's top
  {
    const { ctx, page, errors } = await open({ upload: json({ book: bookBody(FAKE_BOOK, "uploaded"), job_id: FAKE_JOB, cached: false }), job: jobBody("running", { message: "Reading page 3 of 22" }) });
    check(await tabToInput(page), "reading: Tab reaches the file input");
    await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 4000));
    await page.waitForSelector('[data-zone="reading"]');
    await page.waitForTimeout(200);
    const a = await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: (document.activeElement?.textContent ?? "").trim().slice(0, 40), inZone: !!document.activeElement?.closest('[data-zone="reading"]') }));
    check(a.tag === "H2" && a.text === "Reading your PDF" && a.inZone, `reading: focus is on the zone's heading "Reading your PDF" (${JSON.stringify(a)})`);
    check(errors.length === 0, `reading: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }

  // 7. The native file dialog blurs the window: that must not clear "focus was inside". Headless Chrome opens no dialog, so the
  // window's blur is played in the page: document.hasFocus() answers false (as it does while a dialog is open) and the input
  // loses focus with no new target. Then the file arrives and focus must go to Cancel, as it does for a keyboard user.
  {
    const { ctx, page, errors } = await open({});
    await page.evaluate(() => (window.__hold = 0.62));
    check(await tabToInput(page), "dialog blur: Tab reaches the file input");
    await page.evaluate(() => {
      const real = document.hasFocus.bind(document);
      document.hasFocus = () => false;
      document.activeElement.blur();
      setTimeout(() => (document.hasFocus = real), 200);
    });
    await page.waitForTimeout(300);
    await page.setInputFiles('input[type="file"]', file("four-tales.pdf", 3250585 - 9));
    await page.waitForSelector('[data-zone="uploading"] [role="progressbar"][aria-valuenow="62"]');
    await page.waitForTimeout(150);
    const a = await active(page);
    check(a.tag === "BUTTON" && /Cancel/.test(a.text), `dialog blur: after the window's blur, the chosen file still puts focus on Cancel (${JSON.stringify(a)})`);
    check(errors.length === 0, `dialog blur: no console errors${errorBlock(errors)}`);
    await ctx.close();
  }
}

async function runState(browser, state, theme, [w, h]) {
  const tag = `${state.name} ${w}x${h} ${theme}`;
  if (state.desktopOnly && w < 800) return;
  const sim = state.sim ? state.sim() : {};
  const { ctx, page, errors } = await openPage(browser, theme, w, h, sim);
  try {
    await page.goto(`${WEB}/upload`, { waitUntil: "load", timeout: 45000 });
    await page.waitForSelector("main#main h1", { timeout: 20000 });
    await hideDev(page);
    await page.waitForLoadState("networkidle").catch(() => {});
    await state.make(page);
    await page.waitForTimeout(350);
    const m = await measure(page);
    const phone = w <= 820;
    const file = `${state.name}__${w}x${h}__${theme}.png`;
    await page.screenshot({ path: OUT + file });
    check(m.scrollW <= m.vw, `${tag}: no sideways scroll (${m.scrollW} <= ${m.vw})`);
    check(m.inputs === 1, `${tag}: exactly one input[type=file] (${m.inputs})`);
    check(m.inputAccept === "application/pdf,.pdf", `${tag}: the input accepts application/pdf,.pdf (${m.inputAccept})`);
    check(m.h1.length === 1 && m.h1[0] === "Add a book", `${tag}: one h1, "Add a book" (${JSON.stringify(m.h1)})`);
    if (state.choose) check(m.choose.length === 1, `${tag}: one visible "Choose a PDF" control (${JSON.stringify(m.choose)})`);
    else check(m.choose.length === 0, `${tag}: no "Choose a PDF" control in this state (${JSON.stringify(m.choose)})`);
    check(m.orange.length <= 1, `${tag}: at most one orange control (${JSON.stringify(m.orange)})`);
    check(m.small.length === 0, `${tag}: every link, button and label is 44 px or more (${JSON.stringify(m.small)})`);
    check(m.minFont >= 14, `${tag}: no text under 14 px (smallest ${m.minFont}px: "${m.minFontText}")`);
    check(m.covered.length === 0, `${tag}: nothing is covered by the tab bar (${JSON.stringify(m.covered)})`);
    for (const t of state.absent ?? []) check(!m.text.includes(t), `${tag}: does not show "${t}"`);
    for (const t of state.want) check(m.text.toLowerCase().includes(t.toLowerCase()), `${tag}: shows "${t}"`);
    if (state.alert) check(m.alerts === 1, `${tag}: exactly one role=alert (${m.alerts})`);
    else check(m.alerts === 0, `${tag}: no role=alert (${m.alerts})`);
    if (state.name === "uploading") check(m.bars.length === 1 && m.bars[0].label === "Uploading four-tales.pdf" && m.bars[0].now === "62", `${tag}: one progress bar named by the file at 62 (${JSON.stringify(m.bars)})`);
    if (state.name === "uploading") check(m.statuses.some((t) => t === "Uploading four-tales.pdf") && !m.statuses.some((t) => /\d%/.test(t)), `${tag}: the one live region says the upload and never a percent (${JSON.stringify(m.statuses)})`);
    if (state.name === "reading") check(m.statuses.some((s) => s.startsWith("Reading your PDF") || s.includes("Reading your PDF")), `${tag}: the zone is a status region`);
    check(m.works === (!phone || !["uploading", "reading"].includes(state.name)), `${tag}: "What works" ${m.works ? "shows" : "is hidden"} (phone hides it while a file goes up or is read)`);
    check(m.next === !phone, `${tag}: "What happens next" ${m.next ? "shows" : "is hidden"} (desktop only)`);
    check(m.firstHeading === "H1", `${tag}: the first heading of the page is the h1 (${m.firstHeading})`);
    check(m.chapter.includes("New volume") === !phone, `${tag}: the "01 New volume" banner is ${phone ? "absent" : "there"} (${JSON.stringify(m.chapter)})`);
    if (phone) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(150);
      const b = await measure(page);
      check(b.lastBottom <= b.tabTop + 0.5, `${tag}: at the foot, the last element ends above the tab bar (${Math.round(b.lastBottom)} <= ${Math.round(b.tabTop)})`);
      await page.screenshot({ path: OUT + `${state.name}__${w}x${h}__${theme}__foot.png` });
    }
    if (state.name === "drag" && theme === "light" && w >= 1440) {
      const anims = await page.evaluate(() => document.querySelector("[data-zone]").getAnimations({ subtree: true }).map((a) => a.animationName ?? "anim"));
      if (reduced) check(!anims.some((n) => /pop/.test(n)), `${tag}: with reduced motion the DROP! burst does not pop (${JSON.stringify(anims)})`);
      else info(`${tag}: animations on the zone: ${JSON.stringify(anims)}`);
    }
    check(errors.length === 0, `${tag}: no console errors${errorBlock(errors)}`);
  } catch (e) {
    fail(`${tag}: ${String(e).split("\n")[0].slice(0, 200)}`);
    await page.screenshot({ path: OUT + `${state.name}__${w}x${h}__${theme}__ERROR.png` }).catch(() => {});
  } finally {
    await ctx.close();
  }
}

/** --upload: the real upload of the PDF (the one POST allowed). Once as it is, once as a copy with bytes added. Stops at the book page. */
async function realUploads(browser) {
  if (!existsSync(PDF)) return fail(`--upload: the PDF is not there: ${PDF}`);
  const copy = join(SCRATCH, `look-copy-${Date.now()}.pdf`);
  copyFileSync(PDF, copy);
  appendFileSync(copy, `\n% added by upload-check ${Date.now()}\n`);
  for (const [name, path, theme] of [
    ["real-as-is", PDF, "light"],
    ["real-copy", copy, "dark"],
  ]) {
    const { ctx, page, errors } = await openPage(browser, theme, 1440, 900, { real: true });
    try {
      await page.goto(`${WEB}/upload`, { waitUntil: "load" });
      await page.waitForSelector("main#main h1");
      await hideDev(page);
      await page.waitForLoadState("networkidle").catch(() => {});
      const post = page.waitForResponse((r) => r.request().method() === "POST" && r.url() === `${API}/upload`, { timeout: 60000 });
      await page.setInputFiles('input[type="file"]', path);
      await page.screenshot({ path: OUT + `${name}__start__1440x900__${theme}.png` }).catch(() => {});
      const resp = await post;
      const body = await resp.json().catch(() => null);
      info(`${name}: POST /upload answered ${resp.status()} cached=${body?.cached} book status=${body?.book?.status}`);
      recordUpload(body?.book?.id);
      // watch for the reading state (it can pass in a blink)
      const seen = await page.waitForSelector('[data-zone="reading"]', { timeout: 2500 }).then(() => true).catch(() => false);
      if (seen) await page.screenshot({ path: OUT + `${name}__reading__1440x900__${theme}.png` });
      info(`${name}: the reading zone was ${seen ? "seen" : "not seen (too quick)"}`);
      const where = await Promise.race([
        page.waitForURL(/\/books\/[0-9a-f]{24}/, { timeout: 45000 }).then(() => "book-page"),
        page.waitForSelector('[data-zone="already"]', { timeout: 45000 }).then(() => "already"),
      ]);
      await page.waitForTimeout(500);
      await page.screenshot({ path: OUT + `${name}__after__1440x900__${theme}.png` });
      if (where === "already") {
        const m = await measure(page);
        check(m.text.includes("This book is already on your shelf."), `${name}: the real answer was "already on the shelf" and the screen says it`);
      } else {
        check(/\/books\/[0-9a-f]{24}$/.test(new URL(page.url()).pathname), `${name}: the page went to the book page (${new URL(page.url()).pathname}); the script stops here`);
      }
      check(errors.length === 0, `${name}: no console errors${errorBlock(errors)}`);
    } catch (e) {
      fail(`${name}: ${String(e).split("\n")[0].slice(0, 200)}`);
    } finally {
      await ctx.close();
    }
  }
}

const browser = await launchChrome();
try {
  if (!only) await keyboardCheck(browser);
  if (!only) await flowChecks(browser);
  for (const state of STATES) {
    if (only && !only.has(state.name)) continue;
    for (const theme of themes) for (const size of sizes) await runState(browser, state, theme, size);
  }
  if (REAL && !only) await realUploads(browser);
} finally {
  await browser.close();
  rmSync(SCRATCH, { recursive: true, force: true });
}

check(net.reachedNetwork === net.allowed, `the requests that reached the network and are not GET or HEAD: ${net.reachedNetwork}, allowed: ${net.allowed} (only POST ${API}/upload, only with --upload)`);
info(`requests that change something: aborted ${net.aborted.length}, answered by the script ${net.simulated}, let through ${net.allowed}`);
for (const a of net.aborted.slice(0, 10)) fail(`aborted: ${a}`);
const bad = results.filter((r) => r.startsWith("FAIL"));
console.log(results.join("\n"));
console.log(`\n${bad.length ? "FAILED" : "PASSED"}: ${results.filter((r) => r.startsWith("ok")).length} ok, ${bad.length} failed. Screenshots: ${OUT}`);
process.exit(bad.length ? 1 : 0);
