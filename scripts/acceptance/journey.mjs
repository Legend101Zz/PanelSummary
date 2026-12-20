#!/usr/bin/env node
/**
 * Live acceptance journey (REAL MiniMax calls — it spends money).
 *
 * Drives a running stack (./start.sh) in Google Chrome: upload a PDF through
 * the UI, click Generate, read pages in the main reader (desktop page mode and
 * phone panel mode), then checks the persisted evidence. Exits non-zero if:
 *   - any model call did not go through the agent worker (receipts: provider,
 *     model allowlist, goal types) or the worker contacted a non-MiniMax host
 *     (so an image-generation endpoint was called);
 *   - the reader shows anything other than the persisted SVG of that page
 *     (element tree compared against the API's stored SVG; svg_hash verified);
 *   - authored panel geometry is missing from the page, or panel mode does not
 *     frame the stored panels;
 *   - a core/supporting claim is neither conveyed, nor omitted with a reason,
 *     nor listed as lost on a failed page; or the edition says "complete" with
 *     failed pages.
 *
 * Usage:
 *   node scripts/acceptance/journey.mjs --pdf book.pdf --out DIR --session-file FILE [--web http://localhost:3100]
 *        [--api http://localhost:8000] [--pages 4] [--full] [--timeout-min 90] [--replay] [--check-hosts]
 *
 * --session-file FILE (required): the owner's session, made by `python -m app.dev_session owner --out FILE` (run from backend/, with
 *   DEV_SESSIONS=1 and the API's own MONGODB_URL and DB_NAME; the server must run with OWNER_EMAIL=owner@example.test so that this
 *   owner is the site owner). Since step 2 only the owner can upload and draw. The cookie goes into every browser context for the web
 *   host and onto the script's own API reads (a Cookie header); a write of its own would carry the web site's Origin. The web and
 *   API defaults use `localhost`, the host the cookie belongs to; use localhost in both addresses, not 127.0.0.1.
 *
 * --check-hosts (opt-in): records the host of every request the browser makes and fails the journey if one is not
 *   the --web or the --api host (no third-party request from the app: fonts, telemetry). Off by default.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { apiFetcher, readSession, signContextIn } from "./session-file.mjs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : "true";
}

const WEB = arg("web", "http://localhost:3100");
const API = arg("api", "http://localhost:8000");
const SESSION_FILE = arg("session-file");
const PDF = arg("pdf");
const OUT = arg("out");
const READ_PAGES = Number(arg("pages", "4"));
const FULL = arg("full") === "true";
// --replay: the worker is the offline replay worker (track F1, docs/v0.2/F1-replay-worker.md). Its receipts say
// provider "replay" and its egress list is empty. Without the flag the live checks below are unchanged.
const CHECK_HOSTS = arg("check-hosts") === "true";
const REPLAY = arg("replay") === "true";
const TIMEOUT_MS = Number(arg("timeout-min", "90")) * 60_000;
if ((!PDF && !process.argv.includes("--edition")) || !OUT || !SESSION_FILE || SESSION_FILE === "true") {
  console.error("usage: --pdf FILE --out DIR --session-file FILE [--full]   |   --edition ID --out DIR --session-file FILE");
  process.exit(2);
}
const SESSION = readSession(SESSION_FILE);
const apiFetch = apiFetcher(SESSION, API, WEB);
mkdirSync(OUT, { recursive: true });

const report = { started_at: new Date().toISOString(), web: WEB, api: API, pdf: PDF, checks: [], timings: {}, screenshots: [] };
const check = (name, ok, detail = "") => {
  report.checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const api = async (p) => {
  const r = await apiFetch(p);
  if (!r.ok) throw new Error(`${p} → HTTP ${r.status}`);
  return r.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  report.screenshots.push(file);
};

/** In-page comparison: reader DOM vs the stored SVG re-parsed the same way. */
async function readerMatchesStored(page, editionId, pageNumber) {
  return page.evaluate(
    async ({ api, editionId, pageNumber }) => {
      const stored = await (await fetch(`${api}/editions/${editionId}/pages/${pageNumber}`, { credentials: "include" })).json();
      const hosts = Array.from(document.querySelectorAll("div")).filter((d) => d.shadowRoot && d.shadowRoot.querySelector("svg"));
      // The page being read is the largest visible shadow-hosted SVG.
      const visible = hosts
        .map((h) => ({ h, r: h.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 50 && r.height > 50 && r.right > 0 && r.left < innerWidth)
        .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
      if (!visible.length || !stored.svg) return { ok: false, reason: "no page svg in the DOM or no stored svg" };
      const root = visible[0].h.shadowRoot.querySelector("svg");
      const t = document.createElement("template");
      t.innerHTML = stored.svg;
      const ref = t.content.querySelector("svg");
      const digest = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))).map((b) => b.toString(16).padStart(2, "0")).join("");
      return {
        ok: root.innerHTML === ref.innerHTML,
        storedHashOk: (await digest(stored.svg)) === stored.svg_hash,
        panelGroups: root.querySelectorAll('g[role="group"]').length,
        storedPanels: stored.panels.length,
        viewBox: root.getAttribute("viewBox"),
        panels: stored.panels,
        renderer: stored.renderer_version,
      };
    },
    { api: API, editionId, pageNumber },
  );
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
// Opt-in host check: every context the journey opens records the host of each request it makes.
const seenHosts = new Map(); // host -> request count
if (CHECK_HOSTS) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const context = await newContext(...a);
    context.on("request", (req) => {
      const u = new URL(req.url());
      if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol)) return; // data:, blob:, about: leave no machine
      seenHosts.set(u.host, (seenHosts.get(u.host) ?? 0) + 1);
    });
    return context;
  };
}
try {
  await runJourney();
  if (CHECK_HOSTS) {
    const allowed = new Set([new URL(WEB).host, new URL(API).host]);
    const hosts = [...seenHosts.entries()].map(([h, n]) => `${h} x${n}`).join(", ") || "none";
    const other = [...seenHosts.keys()].filter((h) => !allowed.has(h));
    check("no request to a host other than --web and --api", other.length === 0 && seenHosts.size > 0, `allowed: ${[...allowed].join(", ")}; seen: ${hosts}${other.length ? `; NOT ALLOWED: ${other.join(", ")}` : ""}`);
  }
} catch (error) {
  check("journey ran to the end", false, error instanceof Error ? error.message.split("\n")[0] : String(error));
} finally {
  await browser.close();
  report.finished_at = new Date().toISOString();
  report.passed = report.checks.length > 0 && report.checks.every((c) => c.ok);
  writeFileSync(path.join(OUT, "journey-report.json"), JSON.stringify(report, null, 2));
  console.log(`\n${report.passed ? "JOURNEY PASSED" : "JOURNEY FAILED"} — report: ${path.join(OUT, "journey-report.json")}`);
  process.exitCode = report.passed ? 0 : 1;
}

/**
 * Times read from the edition document (the database), in seconds. These are the truth for "how long
 * did it take"; the journey's own polling times (report.timings.observed_*) include the 3 s poll step,
 * the browser and the time the journey spent before it looked. Null when a stamp is not there (yet).
 */
function dbTimings(edition) {
  const at = (v) => (v ? Date.parse(v) : null);
  const secs = (from, to) => (from !== null && to !== null && !Number.isNaN(from) && !Number.isNaN(to) ? Math.round(((to - from) / 1000) * 10) / 10 : null);
  const t = edition.timings ?? {};
  const created = at(edition.created_at);
  const generateStarted = at(t.generate_started_at);
  const drawingStarted = at(t.drawing_started_at);
  const firstPage = at(t.first_page_at);
  const finished = at(edition.finished_at);
  return {
    source: "edition document (created_at, finished_at, timings.*)",
    stamps: { created_at: edition.created_at ?? null, generate_started_at: t.generate_started_at ?? null, drawing_started_at: t.drawing_started_at ?? null, first_page_at: t.first_page_at ?? null, finished_at: edition.finished_at ?? null },
    generate_to_first_page_accepted_s: secs(created, firstPage),
    generate_to_finished_s: secs(created, finished),
    generate_to_drawing_started_s: secs(created, drawingStarted),
    job_start_to_first_page_accepted_s: secs(generateStarted, firstPage),
    queue_wait_s: secs(created, generateStarted),
  };
}

async function runJourney() {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await signContextIn(desktop, SESSION, WEB);
  const page = await desktop.newPage();

  const EXISTING = arg("edition");
  let bookId;
  let edition;
  const tGen = Date.now();
  if (EXISTING) {
    // Re-verify an existing edition (after a fix/redraw) without generating again.
    edition = await api(`/editions/${EXISTING}`);
    bookId = edition.book_id;
    report.book_id = bookId;
    report.reverified_existing_edition = true;
  } else {
    // 1. Upload through the UI.
    const t0 = Date.now();
    await page.goto(`${WEB}/upload`);
    await page.setInputFiles('input[type="file"]', PDF);
    await page.waitForURL(/\/books\/[0-9a-f]{24}/, { timeout: 5 * 60_000 });
    bookId = page.url().match(/books\/([0-9a-f]{24})/)[1];
    report.book_id = bookId;
    report.timings.upload_to_book_page_s = (Date.now() - t0) / 1000;
    await page.getByRole("button", { name: "Generate manga" }).waitFor({ timeout: 5 * 60_000 });
    await shot(page, "01-book-parsed");

    // 2. Generate. A paid button takes a press only once it has been still for 400 ms (the press guard): wait for that.
    await page.locator('button[data-paid="ready"]', { hasText: "Generate manga" }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Generate manga" }).click();
    for (;;) {
      const list = await api(`/books/${bookId}/editions`);
      if (list.length) {
        edition = list[0];
        break;
      }
      await sleep(1000);
    }
  }
  report.edition_id = edition.id;
  report.job_id = edition.job_id;
  check("Generate created an edition with a generate job", Boolean(edition.id && edition.job_id));
  check("edition policy records the harness and no image models", edition.policy?.image_models === "none" && /agent-worker/.test(edition.policy?.harness ?? ""), JSON.stringify(edition.policy));

  // 3. Wait for page 1, then read while the rest are drawn.
  let firstPageAt = null;
  const stageLog = [];
  const deadline = Date.now() + TIMEOUT_MS;
  let state;
  for (;;) {
    state = await api(`/editions/${edition.id}`);
    const stage = `${state.status} ${state.job?.stage ?? ""} ${state.job?.done ?? 0}/${state.job?.total ?? 0}`;
    if (stageLog.at(-1)?.stage !== stage) stageLog.push({ t: (Date.now() - tGen) / 1000, stage });
    const accepted = state.pages.filter((p) => p.status === "accepted").map((p) => p.page_number);
    if (!firstPageAt && accepted.includes(1)) firstPageAt = Date.now();
    const readable = accepted.filter((n) => n <= READ_PAGES).length >= Math.min(READ_PAGES, state.page_total || READ_PAGES);
    const finished = ["complete", "completed_with_failures", "failed", "cancelled"].includes(state.status);
    if ((!FULL && readable) || finished || Date.now() > deadline) break;
    await sleep(3000);
  }
  report.stage_log = stageLog;
  // The journey's own polling clock (3 s steps, plus the browser). It is NOT the database time:
  // see report.db_timings below, which the report prints beside it.
  report.timings.observed_generate_to_first_page_s = firstPageAt ? (firstPageAt - tGen) / 1000 : null;
  report.timings.generate_to_first_page_s = report.timings.observed_generate_to_first_page_s; // kept for older readers
  check("page 1 was drawn", Boolean(firstPageAt) || EXISTING, EXISTING ? "existing edition" : `${report.timings.generate_to_first_page_s}s after Generate`);
  await page.reload();
  await shot(page, "02-book-progress");

  // 4. Desktop reader: consecutive pages, exact artifact, geometry.
  const readable = state.pages.filter((p) => p.status === "accepted").map((p) => p.page_number).slice(0, FULL ? 999 : READ_PAGES);
  for (const n of readable) {
    await page.goto(`${WEB}/books/${bookId}/read?edition=${edition.id}&page=${n}`);
    await page.waitForFunction(() => Array.from(document.querySelectorAll("div")).some((d) => d.shadowRoot?.querySelector("svg")), null, { timeout: 30_000 });
    await sleep(400);
    const m = await readerMatchesStored(page, edition.id, n);
    check(`page ${n}: reader shows the exact persisted SVG`, m.ok && m.storedHashOk, `renderer ${m.renderer}`);
    check(`page ${n}: authored panel geometry present`, m.panelGroups === m.storedPanels && m.storedPanels > 0, `${m.panelGroups} panel groups / ${m.storedPanels} stored panels`);
    await shot(page, `03-desktop-page-${String(n).padStart(2, "0")}`);
  }
  // Keyboard reading: → from the first page moves to the next page in the URL.
  await page.goto(`${WEB}/books/${bookId}/read?edition=${edition.id}&page=1`);
  await sleep(800);
  await page.keyboard.press("ArrowRight");
  await sleep(800);
  check("→ turns to the next page (URL keeps the page)", /[?&]page=2(\b|&|$)/.test(page.url()), page.url());
  // Failed pages are shown honestly, never blank or faked.
  for (const failed of state.pages.filter((p) => p.status === "failed")) {
    await page.goto(`${WEB}/books/${bookId}/read?edition=${edition.id}&page=${failed.page_number}`);
    await sleep(1200);
    const body = await page.locator("main, body").first().innerText();
    check(`failed page ${failed.page_number} is shown as failed with its reason`, /could not be drawn/i.test(body), failed.error ?? "");
    await shot(page, `03-desktop-failed-page-${failed.page_number}`);
  }
  // Sources drawer on the first page.
  await page.goto(`${WEB}/books/${bookId}/read?edition=${edition.id}&page=${readable[0] ?? 1}`);
  await sleep(800);
  const sourcesBtn = page.getByRole("button", { name: /sources/i }).first();
  if (await sourcesBtn.count()) {
    await sourcesBtn.click();
    await sleep(500);
    const drawer = await page.locator("#source-drawer").innerText().catch(() => "");
    check("sources drawer lists PDF pages and fidelity labels", /PDF page/i.test(drawer) && /(Quoted|Paraphrased|Dramatized|metaphor)/i.test(drawer));
    await shot(page, "04-desktop-sources");
  } else {
    check("sources drawer button exists", false);
  }

  // 5. Phone: panel mode frames the stored panels.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await signContextIn(phone, SESSION, WEB);
  const mp = await phone.newPage();
  await mp.goto(`${WEB}/books/${bookId}/read?edition=${edition.id}&page=${readable[0] ?? 1}`);
  await mp.waitForFunction(() => Array.from(document.querySelectorAll("div")).some((d) => d.shadowRoot?.querySelector("svg")), null, { timeout: 30_000 });
  await sleep(1500);
  const first = await readerMatchesStored(mp, edition.id, readable[0] ?? 1);
  const ordered = [...first.panels].sort((a, b) => a.order - b.order);
  for (let i = 0; i < Math.min(ordered.length, 5); i += 1) {
    const vb = (await readerMatchesStored(mp, edition.id, readable[0] ?? 1)).viewBox.split(/\s+/).map(Number);
    const b = ordered[i].bbox;
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    // The stored panel is fully inside the camera, and the camera is tight on at least one axis.
    const inside = b.x >= vb[0] - 1 && b.y >= vb[1] - 1 && b.x + b.w <= vb[0] + vb[2] + 1 && b.y + b.h <= vb[1] + vb[3] + 1;
    const tight = vb[2] <= b.w * 1.15 + 60 || vb[3] <= b.h * 1.15 + 60;
    const frames = inside && tight && cx >= vb[0] && cy >= vb[1];
    check(`phone panel mode frames stored panel ${i + 1}`, frames, `viewBox ${vb.map((v) => Math.round(v)).join(" ")}`);
    await shot(mp, `05-phone-panel-${i + 1}`);
    await mp.mouse.click(360, 420); // right third: next panel
    await sleep(1500); // let the camera finish its move before measuring
  }

  // 6. Finish: wait for the whole book when asked, then audit the evidence.
  if (FULL) {
    while (!["complete", "completed_with_failures", "failed", "cancelled"].includes(state.status) && Date.now() < deadline) {
      await sleep(5000);
      state = await api(`/editions/${edition.id}`);
    }
    report.timings.observed_generate_to_finished_s = (Date.now() - tGen) / 1000;
    report.timings.generate_to_finished_s = report.timings.observed_generate_to_finished_s; // kept for older readers
  }
  const receipts = await api(`/editions/${edition.id}/receipts`);
  const allowedModels = new Set(["MiniMax-M3", "MiniMax-M3.1-Flash-Preview", "MiniMax-M2.7-highspeed", "MiniMax-M2.7"]);
  const goals = new Set(["BOOK_UNDERSTANDING", "ADAPTATION_PLAN", "MANGA_PAGE"]);
  check(REPLAY ? "every call is a receipted replay goal on an allowed model name (no model was called)" : "every model call is a receipted harness goal on an allowed MiniMax model", receipts.calls.length > 0 && receipts.calls.every((c) => c.provider === (REPLAY ? "replay" : "minimax") && allowedModels.has(c.model) && goals.has(c.goal_type)), `${receipts.calls.length} calls`);
  const egressHosts = Object.keys(receipts.worker_egress ?? {});
  if (REPLAY) check("worker egress: none (the replay worker makes no outbound request)", egressHosts.length === 0, JSON.stringify(receipts.worker_egress));
  else check("worker egress: only the MiniMax API (zero image-model calls)", egressHosts.length > 0 && egressHosts.every((h) => h.startsWith("api.minimax.io/")), JSON.stringify(receipts.worker_egress));
  const accepted = state.pages.filter((p) => p.status === "accepted").length;
  const failed = state.pages.filter((p) => p.status === "failed").length;
  const pageCalls = receipts.calls.filter((c) => c.goal_type === "MANGA_PAGE" && c.state === "SUCCEEDED").length;
  check("every accepted page has a successful MANGA_PAGE receipt", pageCalls >= accepted, `${pageCalls} successful page calls, ${accepted} accepted pages`);
  if (["complete", "completed_with_failures"].includes(state.status)) {
    const cov = state.coverage;
    check("edition status is honest", state.status === "complete" ? failed === 0 && cov.lost_to_failed_pages.length === 0 : failed > 0 || cov.core_not_conveyed.length > 0, `${state.status}, ${accepted} accepted, ${failed} failed`);
    check("no required claim silently lost (every core/supporting claim planned or omitted with a reason)", Array.isArray(cov.required_not_planned) && cov.required_not_planned.length === 0 && cov.omitted_by_plan.every((o) => (o.reason ?? "").trim().length > 0), `conveyed ${cov.conveyed.length}/${cov.claims_total}, omitted ${cov.omitted_by_plan.length}, lost ${cov.lost_to_failed_pages.length}, required not planned ${cov.required_not_planned?.length}`);
    check("every core claim conveyed or accounted for", cov.core_not_conveyed.every((c) => cov.lost_to_failed_pages.includes(c)), `core not conveyed: ${cov.core_not_conveyed.join(",") || "none"}`);
    // Claims that were never extracted cannot show up as lost: every part of the book must have claims.
    check("every section of the book has claims (nothing adapted with nothing to convey)", Array.isArray(cov.sections_without_claims) && cov.sections_without_claims.length === 0, `sections without claims: ${(cov.sections_without_claims ?? ["(not reported)"]).join(",") || "none"}`);
  }
  state = await api(`/editions/${edition.id}`); // fresh read: the stamps may have landed after the last poll
  report.db_timings = dbTimings(state);
  report.edition = { status: state.status, page_total: state.page_total, accepted, failed, totals: state.totals, coverage: state.coverage, policy: state.policy };
  report.receipts_summary = {
    calls: receipts.calls.length,
    by_goal: receipts.calls.reduce((acc, c) => ({ ...acc, [c.goal_type]: (acc[c.goal_type] ?? 0) + 1 }), {}),
    totals: receipts.totals,
    worker_egress: receipts.worker_egress,
  };
}
