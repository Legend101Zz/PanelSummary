// Presses every paid button of the book page and gets no answer, a refusal or a late answer, and checks that the page never says something
// false about money: never that a drawing "did not start" or that nothing was spent unless the server refused the press, never a "Stopping"
// on a run nobody stopped, never a second paid request. It needs ONLY the web server (no API, no database, no seed, no model):
//
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:3139 npx next dev -p 3130      (any web server of this worktree will do)
//   LOOK_URL=http://localhost:3130 LOOK_API=http://localhost:3139 node scripts/look/press-check.mjs [--only press,stop,...] [--widths 390,1440] [--out <dir>] [--jobs 3]
//
// Env: LOOK_URL (the web server, default http://localhost:3100), LOOK_API (the origin the page asks for its data, default http://localhost:8000: set it
// to the NEXT_PUBLIC_API_URL the web server was started with), LOOK_OUT (pictures of the cases that failed; default the temp dir).
//
// Every answer of the API is faked in the browser (route.fulfill / route.abort), one fake world for each case, so a case can count what the page
// asked for. A write is never continued; a request that no fake answers is a FAIL that names it. Each case starts from a fresh browser context.
// The page's own waits (the 400 ms of the press guard, the looks every 5 s, the loads every 2 s, the 15 s the editions may take) run on
// Playwright's fake clock (page.clock): the page is loaded on the real clock, then the clock is paused and moved by the script, so the 10 s of a check
// cost a fraction of a second. The real clock runs only while the page loads and, a few milliseconds at a time, while the script waits for an answer to be
// drawn (settle): no case needs it for a wait of the page. (README.md says so too.)
//
// The cases (--only takes their names; the default is all):
//   press        every paid button (Generate, Continue, Resume, Retry failed pages, Draw the pages, Draw this page again) x four answers:
//                no answer, a 500, a 409 with the run found, accepted with a reload that fails
//   once         a double click, and Enter and Space held down, send one request
//   refusal      a real refusal (422 with a reason): the server's sentence, and the button comes back
//   stop         Stop refused, with no answer, accepted with a failed reload, accepted late; then the next run: no old message, no "Stopping"
//   editions     the editions request fails or never answers: no Generate is offered, Try again recovers
//   second-tab   a newer part exists: Continue is answered 409, the newer part is shown, nothing is sent twice
//   phone        390 px, scrolled down: the bar says why its paid button is off
//   estimate     after Continue, the result of the new part is not compared with the estimate of the old one
//   late-read    an older read of the edition arriving after a newer one does not take the page back
//   reader       the reader's "Retry failed pages" on a page that could not be drawn: no answer, a 500, a 409 with a run, accepted with a
//                reload that fails, a refusal, and a double click; and the stray tap after a page turn (the press guard of the reader's Retry
//                failed pages and Resume drawing): a tap in the right third of page 2 turns to page 3, whose button is pressed at once (refused,
//                nothing sent, the "Press again to ..." line), then again once it has been still for 400 ms (one request)
//   free         a member's page (free pages, step 3b): every state with its words, at most one orange control, no price and no word of our MiniMax
//                account; what a refused press shows for each code; the reasons that end while the page is open; and what the page does NOT ask.
//                With --shots <dir> each state is also a picture, light and dark
//
// The words are the ones of frontend/lib/words.ts, read from the file when the script starts (a constant it cannot find stops the run).
// Last line: PASSED|FAILED: N ok, M failed. Screenshots: <dir>
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orderedPool } from "./lib.mjs";
import { launchChrome } from "./kit.mjs";
const require = createRequire(new URL("../../package.json", import.meta.url));

// ---------------------------------------------------------------------------- arguments
const die = (line) => {
  console.error(line);
  console.log("FAILED: 0 ok, 1 failed. " + line);
  process.exit(2);
};
const OPTIONS = new Set(["--only", "--widths", "--out", "--jobs", "--shots"]);
const argv = process.argv.slice(2);
const opt = {};
for (let i = 0; i < argv.length; i++) {
  if (!OPTIONS.has(argv[i])) die(`press-check: I do not know ${argv[i]}.`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) die(`press-check: ${argv[i]} needs a value.`);
  opt[argv[i].slice(2)] = argv[++i];
}
const CASES = ["press", "once", "refusal", "stop", "editions", "second-tab", "phone", "estimate", "late-read", "reader", "free"];
// --only press,stop; for a single case of one: --only press:generate/no-answer (the name of a case, a colon, a part of its label)
const picks = (opt.only ? opt.only.split(",").map((x) => x.trim()).filter(Boolean) : CASES).map((x) => x.split(":"));
const only = picks.map(([n]) => n);
for (const n of only) if (!CASES.includes(n)) die(`press-check: --only knows ${CASES.join(", ")}, not "${n}".`);
const wanted = (name, label) => picks.some(([n, sub]) => n === name && (sub === undefined || label.includes(sub)));
const WIDTHS = (opt.widths ?? "390,1440").split(",").map((x) => Number(x.trim()));
if (WIDTHS.some((x) => !Number.isInteger(x) || x < 300 || x > 3000)) die(`press-check: --widths takes whole numbers of pixels, like 390,1440, not "${opt.widths}".`);
const JOBS = Number(opt.jobs ?? 3);
if (!Number.isInteger(JOBS) || JOBS < 1 || JOBS > 8) die(`press-check: --jobs takes a whole number from 1 to 8, not "${opt.jobs}".`);
const WEB = (process.env.LOOK_URL ?? "http://localhost:3100").replace(/\/+$/, "");
const API = (process.env.LOOK_API ?? "http://localhost:8000").replace(/\/+$/, "");
const WEB_ORIGIN = new URL(WEB).origin;
const API_ORIGIN = new URL(API).origin;
const OUT = join(opt.out ?? process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "press") + "/";
mkdirSync(OUT, { recursive: true });
const SHOTS = opt.shots ?? null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// ---------------------------------------------------------------------------- the words (frontend/lib/words.ts)
const WORDS_TS = readFileSync(new URL("../../frontend/lib/words.ts", import.meta.url), "utf8");
function word(name) {
  const m = new RegExp(`^export const ${name} = ("(?:[^"\\\\]|\\\\.)*");`, "m").exec(WORDS_TS);
  if (!m) die(`press-check: lib/words.ts has no one-line constant ${name}: the script reads it by name. Update the script.`);
  return JSON.parse(m[1]);
}
/** A member of the PAID_AGAIN object of words.ts ("Press again to ..."), read by name. */
function againWord(key) {
  const body = /^export const PAID_AGAIN = \{\n([\s\S]*?)\n\}( as const)?;/m.exec(WORDS_TS)?.[1] ?? die("press-check: lib/words.ts has no PAID_AGAIN object: the script reads its members by name. Update the script.");
  const m = new RegExp(`^\\s*${key}: ("(?:[^"\\\\]|\\\\.)*"),?$`, "m").exec(body);
  if (!m) die(`press-check: PAID_AGAIN in lib/words.ts has no one-line member ${key}. Update the script.`);
  return JSON.parse(m[1]);
}
const W = {
  againRetry: againWord("retry"),
  againResume: againWord("resume"),
  loading: word("START_LOADING"),
  unsure: word("START_UNSURE"),
  none: word("START_NONE"),
  found: word("START_FOUND"),
  barLoading: word("START_BAR_LOADING"),
  barFound: word("START_BAR_FOUND"),
  barUnsure: word("START_BAR_UNSURE"),
  barNone: word("START_BAR_NONE"),
  newerShown: word("NEWER_PART_SHOWN"),
  stopUnsure: word("STOP_UNSURE"),
};

// ---------------------------------------------------------------------------- the false words (the page's own sentences, read from the source)
// What the page may say only when the server refused the press: that a drawing did not start, could not be started, or that nothing was spent.
// The sentences are read from the files that hold them, so a rewording that the script does not know of cannot slip past it: the script dies
// when one of them is gone (update it), and every refusal case asserts that FALSE_WORDS matches the sentence the page showed.
const SRC = (path) => readFileSync(new URL(`../../frontend/${path}`, import.meta.url), "utf8");
const BOOK_LOGIC = SRC("components/book/bookLogic.ts");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A sentence of the source as an expression: a `${...}` in it matches any word. */
const sentenceRe = (lit) => lit.split(/\$\{[^}]*\}/).map(escapeRe).join("\\S*");
function refusalSentences() {
  const body = /export function actionErrorText[\s\S]*?\n}\n/.exec(BOOK_LOGIC)?.[0] ?? die("press-check: frontend/components/book/bookLogic.ts has no actionErrorText: the script reads the refusal sentences from it. Update the script.");
  const what = /const what =([\s\S]*?);\n\s*const next =/.exec(body)?.[1] ?? die("press-check: actionErrorText has no `what` any more. Update the script.");
  const next = /const next =([\s\S]*?);\n\s*\/\/ No connection/.exec(body)?.[1] ?? die("press-check: actionErrorText has no `next` any more. Update the script.");
  const lits = (src) => [...src.matchAll(/(["`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]);
  const mine = lits(what).filter((s) => /did not start|could not be (started|resumed|drawn again)/i.test(s)); // not the Stop's "could not be stopped"
  const nothing = lits(next).filter((s) => /nothing was/i.test(s)).map((s) => /Nothing was started and nothing was spent\./.exec(s)?.[0]).filter(Boolean);
  const title = (file) => /title="([^"]*did not start[^"]*)"/.exec(SRC(file))?.[1] ?? die(`press-check: ${file} has no title that says "did not start" any more. Update the script.`);
  const all = [...mine, ...nothing, title("components/book/EstimateCard.tsx"), title("components/book/Parts.tsx")];
  if (mine.length < 4 || nothing.length < 1) die(`press-check: actionErrorText should name four refusals (generate, approve, redraw, resume) and "Nothing was started and nothing was spent."; I read ${mine.length} and ${nothing.length}. Update the script.`);
  return all;
}
const REFUSAL_SENTENCES = refusalSentences();
const FALSE_WORDS = new RegExp([...REFUSAL_SENTENCES.map(sentenceRe), "did not start", "could not be (started|resumed|drawn again)", "nothing was (started|spent)", "not started"].join("|"), "i");
/** How long the book page waits for the editions (components/book/pageState.ts): read from the source. */
const STALL_MS = Number(/^export const EDITIONS_STALL_MS = (\d+);/m.exec(SRC("components/book/pageState.ts"))?.[1] ?? die("press-check: components/book/pageState.ts has no one-line constant EDITIONS_STALL_MS: the script reads it by name. Update the script."));
/** What the page says when the browser could not reach the server (frontend/lib/api.ts): a raw error that must never stand in the place of a check. */
const OFFLINE_MESSAGE = (() => {
  const m = /^const OFFLINE_MESSAGE = ("(?:[^"\\]|\\.)*");/m.exec(SRC("lib/api.ts"));
  return m ? JSON.parse(m[1]) : die("press-check: lib/api.ts has no one-line constant OFFLINE_MESSAGE: the script reads it by name. Update the script.");
})();
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------- the fake world of one case
const B = "b".repeat(24);
const E1 = "1".repeat(24);
const E2 = "2".repeat(24);
const SECTIONS = [["s1", "One", 1, 4], ["s2", "Two", 5, 8], ["s3", "Three", 9, 12]].map(([id, title, a, b]) => ({ id, title, page_start: a, page_end: b, word_count: 300 }));
const T0 = "2026-12-18T00:00:00Z";
const TOTALS = { calls: 1, failed_calls: 0, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.04, model_ms: 1 };
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1500"><rect width="1000" height="1500" fill="#eee"/></svg>';

const job = (id, cancel = false) => ({ id, kind: "generate", status: "running", stage: "drawing", done: 0, total: 3, message: "", error: null, cancel_requested: cancel, events: [], created_at: T0, finished_at: null });
/** An edition as GET /editions/{id} sends it. `pages` is the status of each page. */
function detail(id, status, jobId, pages, extra = {}) {
  const active = ["queued", "understanding", "planning", "drawing"].includes(status);
  return {
    id, book_id: B, status, page_total: pages.length, pages_accepted: pages.filter((x) => x === "accepted").length, pages_failed: pages.filter((x) => x === "failed").length,
    coverage: {}, totals: TOTALS, policy: {}, error: null, provider_stop: null, job_id: jobId, created_at: T0, finished_at: null, scope: { section_ids: ["s1"] },
    job: active && jobId ? job(jobId) : null, has_plan: true, plan_omitted: null, active_seconds: 300,
    draw_estimate_usd: status === "awaiting_plan_review" ? { low: 0.1, high: 0.2 } : null,
    own_draw_estimate_usd: status === "awaiting_plan_review" ? { low: 0.05, high: 0.1 } : null,
    book: { title: "Sample", author: "A", logline: "l", kind: "x", sections: SECTIONS.map((s) => ({ id: s.id, title: s.title })), cast: [], claims: [] },
    pages: pages.map((s, i) => ({ page_number: i + 1, section_id: "s1", status: s, attempts: 1, beat: `beat ${i + 1}`, error: null })),
    ...extra,
  };
}
const withJob = (e, j) => ({ ...e, job: j });
/** An edition as GET /books/{id}/editions sends it (edition_view in editions.py): the fields of the detail view without its job, plan, book and pages. */
const listView = ({ job: _job, has_plan: _plan, plan_omitted: _omitted, book: _book, pages: _pages, ...e }) => e;

/**
 * One fake world: the book, its editions (newest first), and what the page may ask. `spec`: { eds, canContinue, words, limits, write, read }.
 * `write(rec)` answers a request that writes: { abort: true } | { status, body }. `read[id]()` may answer a read of an edition by itself.
 */
function makeWorld(spec) {
  const w = {
    eds: [...(spec.eds ?? [])], // a copy: a case changes its world, and the same spec serves the next width
    canContinue: spec.canContinue ?? false,
    words: spec.words ?? 900,
    limits: spec.limits ?? { max_pdf_pages: 100, max_source_words: 50000 },
    pagesFollowEdition: spec.pagesFollowEdition ?? false, // the reader's cases: a page is as the edition says (failed, pending), not always drawn
    listAnswer: spec.list ?? null, // null: the editions; else () => array | "abort" | 500 | "hang"
    read: spec.read ?? {},
    down: new Set(), // edition ids whose read gets no answer
    write: spec.write ?? (async () => ({ abort: true })),
    gate: null, // a promise that holds every write until it is released
    posts: [],
    gets: [],
    unfaked: [],
    stray: [],
    offsite: 0,
    inflight: 0,
    estimates: [],
    // a member's world: `me` and `book` are laid over the owner's answers; `start` is the estimate's `free`, (scope) => FreeStart | null
    me: spec.me ?? {},
    book: spec.book ?? {},
    start: spec.start ?? (() => null),
    wants: spec.wants ?? { low: 4, high: 6 },
    meDown: spec.meDown ?? false, // GET /auth/me answers 503
    estimateAnswer: spec.estimateAnswer ?? (() => null), // (scope) => null: the estimate; 503; "hang"; or a promise: the estimate of that moment, sent when it resolves
  };
  /** The paid requests: every write that is not a Stop. */
  w.paid = () => w.posts.filter((p) => !p.path.endsWith("/cancel"));
  w.hold = () => {
    let release;
    w.gate = new Promise((r) => (release = r));
    w.release = () => {
      w.gate = null;
      release();
    };
  };
  w.put = (e) => {
    const i = w.eds.findIndex((x) => x.id === e.id);
    if (i >= 0) w.eds[i] = e;
    else w.eds.unshift(e);
    return e;
  };
  /** The run a press starts: what the world is after the server took it. Returns the edition that the answer names. */
  w.starts = (kind) => {
    if (kind === "generate") return w.put(detail(E2, "drawing", "j9", ["pending", "pending"], { scope: null }));
    if (kind === "continue") return w.put(detail(E2, "drawing", "j9", ["pending", "pending"], { scope: { section_ids: ["s2"] } }));
    // another tab drew the next part, and it is finished
    if (kind === "continue-newer") return w.put(detail(E2, "complete", "j2x", ["accepted", "accepted"], { scope: { section_ids: ["s2"] } }));
    const cur = w.eds.find((e) => e.id === E1);
    const pages = kind === "redraw" ? ["pending", "accepted"] : kind === "approve" ? ["pending", "pending"] : ["accepted", "pending", "pending"];
    return w.put(detail(E1, "drawing", "j2", pages, { scope: cur?.scope }));
  };
  w.parts = () => {
    const newest = w.eds[0];
    const used = new Set(w.eds.flatMap((e) => e.scope?.section_ids ?? []));
    const done = newest && (newest.status === "complete" || newest.status === "completed_with_failures");
    return { book_id: B, parts: [], remaining: SECTIONS.filter((s) => !used.has(s.id)), can_continue: w.canContinue && !!done, continue_from: newest?.id ?? null };
  };
  w.preflight = (scope) => {
    const ids = scope ? scope.split(",") : null;
    const words = ids ? SECTIONS.filter((s) => ids.includes(s.id)).reduce((n, s) => n + s.word_count, 0) : w.words;
    const within = words <= w.limits.max_source_words;
    const two = ids?.includes("s2");
    return {
      book_id: B, scope: null, pdf_pages: 12, source_words: words, sections: 3, estimated_manga_pages: w.wants, free: w.start(scope),
      estimated_cost_usd: { low: two ? 0.8 : 0.1, high: two ? 1.2 : 0.2, basis: "x", basis_short: "x" },
      estimated_minutes: { first_page: { low: 1, high: 2 }, total: { low: two ? 20 : 4, high: two ? 30 : 6 } },
      limits: w.limits, within_limits: within, blocking_reasons: within ? [] : [`${words - w.limits.max_source_words} words over the limit.`],
    };
  };
  return w;
}

function bookOf(w) {
  w.wasDrawn ||= w.eds.some((e) => e.pages?.[0]?.status === "accepted"); // once drawn, a page 1 that is drawn again changes nothing
  return {
    id: B, title: "Sample book", author: "A", status: "parsed", error: null, page_count: 12, word_count: w.words, section_count: 3, parser: "x", parse_job_id: null,
    created_at: T0, owner_handle: "sample_owner", visibility: "public", undrawn: !w.wasDrawn, mine: true, can_edit: true, can_make: true, can_see_source: true, sections: SECTIONS, page_words: Array(12).fill(75), latest_edition: null, ...w.book,
  };
}
const ME = { user: { id: "u", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner", default_visibility: "public", welcomed: true, handle_can_change_on: null }, signup: "owner", google: true, can_make: true, can_delete: false };

// ---------------------------------------------------------------------------- the browser and the cases
const browser = await launchChrome();
const sizeOf = (width) => ({ width, height: width <= 820 ? 844 : 900 });

/** The results of every case, in the order they were asked for. */
const ALL = [];
const strays = [];
const unfaked = [];
const writesAnswered = { n: 0 };

/**
 * One case: a fresh browser context with its own fake world. `body(S)` runs the case. Resolves to { label, lines: [[passed, message]], shot }.
 */
async function runCase(label, spec, width, body) {
  const lines = [];
  const check = (cond, msg) => lines.push([!!cond, msg]);
  const w = makeWorld(spec);
  const ctx = await browser.newContext({ viewport: sizeOf(width), serviceWorkers: "block", reducedMotion: "reduce", ...(spec.tz ? { timezoneId: spec.tz } : {}) });
  const cors = { "access-control-allow-origin": WEB_ORIGIN, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, OPTIONS", "content-type": "application/json" };
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const m = req.method();
    if (url.origin !== API_ORIGIN) {
      // the page's own files may be read; nothing else leaves the browser, and no write ever does
      if ((m === "GET" || m === "HEAD") && url.origin === WEB_ORIGIN) return route.continue().catch(() => {});
      if (m === "GET" || m === "HEAD") w.offsite++;
      else w.stray.push(`${m} ${url.origin}${url.pathname}`);
      return route.abort().catch(() => {});
    }
    const json = (status, body) => route.fulfill({ status, headers: cors, body: JSON.stringify(body) }).catch(() => {});
    if (m === "OPTIONS") return json(200, {});
    const p = url.pathname;
    if (m !== "GET") {
      const rec = { n: w.posts.length + 1, method: m, path: p, body: req.postData() };
      w.posts.push(rec);
      writesAnswered.n++;
      if (w.gate) await w.gate;
      const a = await w.write(rec);
      return a.abort ? route.abort("connectionfailed").catch(() => {}) : json(a.status, a.body);
    }
    w.gets.push(p + url.search);
    w.inflight++;
    try {
      const mm = /^\/editions\/([^/]+)$/.exec(p);
      if (p === "/auth/me") return await (w.meDown ? json(503, { detail: "Bad gateway" }) : json(200, { ...ME, ...w.me }));
      if (p === `/books/${B}`) return await json(200, bookOf(w));
      if (p === "/status") return await json(200, { api: "ok", limits: w.limits, plan_review_default: false });
      if (p === `/books/${B}/parts`) return await json(200, w.parts());
      if (p === `/books/${B}/preflight`) {
        w.estimates.push(url.search || "(whole)");
        const scope = url.searchParams.get("section_ids");
        const body = w.preflight(scope);
        const a = w.estimateAnswer(scope);
        if (typeof a === "number") return await json(a, { detail: "Bad gateway" });
        if (a !== null) {
          w.inflight--; // held, or never answered: the script does not wait for it
          await (a === "hang" ? new Promise(() => {}) : a);
          w.inflight++;
        }
        return await json(200, body);
      }
      if (p === `/books/${B}/editions`) {
        const a = w.listAnswer ? w.listAnswer() : w.eds;
        if (a === "abort") return await route.abort("connectionfailed").catch(() => {});
        if (a === "hang") {
          w.inflight--; // it never answers: the script does not wait for it
          await new Promise(() => {});
        }
        return await (typeof a === "number" ? json(a, { detail: "Bad gateway" }) : json(200, a.map(listView)));
      }
      if (mm) {
        const id = mm[1];
        const own = w.read[id];
        const v = own ? await own() : w.down.has(id) ? "abort" : (w.eds.find((e) => e.id === id) ?? 404);
        if (v === "abort") return await route.abort("connectionfailed").catch(() => {});
        return await (typeof v === "number" ? json(v, { detail: "Bad gateway" }) : json(200, v));
      }
      const pg = /^\/editions\/([^/]+)\/pages\/(\d+)$/.exec(p);
      if (pg) {
        const st = w.pagesFollowEdition ? (w.eds.find((e) => e.id === pg[1])?.pages[+pg[2] - 1]?.status ?? "accepted") : "accepted";
        const drawn = st === "accepted";
        const error = st === "failed" ? { message: "The drawing model returned a page with no panels." } : null;
        return await json(200, { page_number: +pg[2], section_id: "s1", status: st, beat: "b", svg: drawn ? SVG : null, svg_hash: drawn ? "h" : null, renderer_version: "1", panels: [], texts: [], claims: [], claim_details: [], speakers: {}, sources: [], error });
      }
      w.unfaked.push(`GET ${p}`);
      return await json(404, { detail: "no fake answer" });
    } finally {
      if (w.inflight > 0) w.inflight--;
    }
  });
  // ---- every moment: a watcher that is in the page from the first paint and sends every sentence of the false words that is on the screen at any
  // moment (text, and the attributes that are read out), so a flash of "did not start" between two looks of the script is seen. The script
  // fails the case for any hit while the case does not allow them (S.falseWordsAllowed).
  w.hits = [];
  w.noneHits = []; // START_NONE or its phone-bar line, on the screen at any moment
  await ctx.exposeFunction("__falseHit", (text) => void w.hits.push(text));
  await ctx.exposeFunction("__noneHit", (text) => void w.noneHits.push(text));
  await ctx.addInitScript(
    ({ src, none }) => {
      const re = new RegExp(src, "i");
      const sent = new Set();
      const sentNone = new Set();
      const say = (t) => {
        const m = re.exec(t);
        if (!m) return;
        const at = Math.max(0, m.index - 30);
        const around = t.slice(at, m.index + m[0].length + 30).replace(/\s+/g, " ");
        if (!sent.has(around)) {
          sent.add(around);
          window.__falseHit(around);
        }
      };
      const look = (records) => {
        const seen = document.body ? document.body.innerText.replace(/\s+/g, " ") : "";
        for (const n of none) if (seen.includes(n) && !sentNone.has(n)) (sentNone.add(n), window.__noneHit(n));
        say(document.body ? document.body.innerText : "");
        for (const el of document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')) say(el.textContent ?? "");
        for (const r of records) if (r.type === "attributes" && r.target instanceof Element) for (const a of ["title", "aria-label", "aria-description", "alt"]) say(r.target.getAttribute(a) ?? "");
      };
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    },
    { src: FALSE_WORDS.source, none: [W.none, W.barNone] },
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).split("\n")[0]));

  const S = { w, page, width, lines, check, label, narrow: width <= 820 };
  // ---- time: the page loads on the real clock, then the clock is paused and moved by the script
  S.settle = async () => {
    await sleep(10);
    for (let i = 0; i < 400 && w.inflight > 0; i++) await sleep(5);
    // a round trip through the page's own message loop (not faked): what the answers started has been done
    await page.evaluate(() => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); })).catch(() => {});
    await sleep(10);
  };
  S.tick = async (ms, step = 500) => {
    for (let t = 0; t < ms; t += step) {
      await page.clock.runFor(Math.min(step, ms - t));
      await S.settle();
    }
  };
  S.initScripts = []; // scripts that run in the page before its own, after the fake clock (a case adds one before S.load)
  S.load = async (path = `/books/${B}`, selector = "main[data-state]") => {
    await page.clock.install({ time: Date.now() });
    for (const content of S.initScripts) await page.addInitScript({ content });
    await page.goto(WEB + path, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(selector, { timeout: 90000 });
    await S.settle();
    // The clock runs on while the script reads it: on a busy machine more than 400 ms can pass before it is stopped, and Playwright refuses that. The
    // refused call has stopped the clock where it was, so read the time again and try once more. (Not further ahead than 400 ms: the clock can fall
    // back by as much as it was moved ahead, see retryReady.)
    for (let tries = 1; ; tries++) {
      const now = await page.evaluate(() => Date.now());
      try {
        await page.clock.pauseAt(now + 400);
        break;
      } catch (e) {
        if (tries === 4 || !String(e).includes("Cannot fast-forward to the past")) throw e;
      }
    }
    await S.settle();
  };
  S.eventually = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) return v;
      await sleep(30);
      await S.settle();
    }
  };
  // ---- what is on the page
  S.text = async () => norm(await page.evaluate(() => document.body.innerText));
  S.note = async () => {
    const t = await page.evaluate(() => document.querySelector("#start-note")?.innerText ?? null);
    return t === null ? null : norm(t);
  };
  S.bar = async () => {
    const t = await page.evaluate(() => document.querySelector("[data-bar]")?.innerText ?? null);
    return t === null ? null : norm(t);
  };
  S.alerts = async () => (await page.evaluate(() => [...document.querySelectorAll('[role="alert"], #start-note')].map((e) => e.innerText))).map(norm).filter(Boolean);
  S.state = () => page.evaluate(() => document.querySelector("main")?.dataset.state ?? null);
  S.paid = () => page.locator("button[data-paid]").evaluateAll((bs) => bs.map((b) => ({ text: (b.innerText || b.textContent || "").trim(), off: b.disabled || b.getAttribute("aria-disabled") === "true", ready: b.getAttribute("data-paid") === "ready" })));
  S.paidOn = async () => (await S.paid()).filter((b) => !b.off);
  S.button = (text) => page.locator("button[data-paid]").filter({ hasText: text }).first();
  S.ready = async () => {
    for (let i = 0; i < 24; i++) {
      const bs = await S.paid();
      if (bs.length && bs.every((b) => b.ready)) return true;
      await S.tick(500);
    }
    return false;
  };
  S.beats = async () => {
    const sw = page.getByRole("switch", { name: /Show page beats/ });
    await sw.waitFor({ timeout: 20000 });
    await sw.evaluate((el) => {
      if (!el.checked) el.click();
    });
    await S.settle();
  };
  /** A real mouse press at the middle of an element. */
  S.press = async (locator) => {
    await locator.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await S.settle();
    // the guard counts 400 ms from the last time the button moved (an estimate that arrived above it, a font that loaded): let the clock run past that and
    // press only a button that says ready. That is the guard's rule, tested by book-check.mjs --guard, not a fault of the page
    // (a button that is off takes no press and needs no wait, and the time of a check must not run on for it)
    const off = await locator.evaluate((el) => el.disabled || el.getAttribute("aria-disabled") === "true");
    if (!off) {
      await S.tick(500, 250);
      for (let i = 0; i < 8 && (await locator.getAttribute("data-paid")) !== "ready"; i++) await S.tick(500, 250);
    }
    const box = await locator.boundingBox();
    if (!box) throw new Error("the button has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await S.settle();
  };
  /** A real press at every paid button on the page (the one that is off takes none). */
  S.pressAll = async () => {
    const n = await page.locator("button[data-paid]").count();
    for (let i = 0; i < n; i++) await S.press(page.locator("button[data-paid]").nth(i)).catch(() => {});
  };
  // ---- invariants: a promise that must hold at every point the case looks
  const invs = [];
  S.always = (name, fn, { held = false } = {}) => invs.push({ name, fn, held, n: 0, bad: null });
  S.sample = async (tag, { held = false } = {}) => {
    await S.settle();
    for (const inv of invs) {
      if (inv.held && !held) continue;
      inv.n++;
      const bad = await inv.fn();
      if (bad && !inv.bad) inv.bad = `${tag}: ${bad}`;
    }
  };
  S.end = () => {
    for (const inv of invs) if (inv.n > 0 || inv.held === false) check(!inv.bad && inv.n > 0, `${inv.name} (looked ${inv.n} times)${inv.bad ? ` -- ${inv.bad}` : inv.n === 0 ? " -- never looked" : ""}`);
  };
  // the promises that every case that presses a paid button keeps (a refusal case switches the first one off)
  S.falseWordsAllowed = false;
  S.noneForbidden = false; // a case in which the server made the run sets this: the check must never end with START_NONE
  S.always("the page never says that a drawing did not start, or that nothing was spent, unless the server refused", async () => {
    if (S.falseWordsAllowed) return null;
    const said = [await S.text(), ...(await page.evaluate(() => [...document.querySelectorAll('[role="status"], [role="alert"]')].map((e) => e.textContent)))].map(norm);
    const hit = said.map((t) => FALSE_WORDS.exec(t)).find(Boolean);
    return hit ? `it says "${hit[0]}"` : null;
  });

  let shot = false;
  try {
    await body(S);
    await S.sample("at the end of the case");
    S.end();
    // the watcher's hits, whenever they were made (a binding's call may still be on its way: one more round trip)
    await S.settle();
    const hits = w.hits;
    if (S.noneForbidden) S.check(w.noneHits.length === 0, `at no moment does the page say "We looked twice and found no new drawing" (a run was made: ${w.noneHits.length ? `it said: "${w.noneHits[0]}"` : "watched on every change of the page"})`);
    S.check(S.falseWordsAllowed || hits.length === 0, `at no moment, from the first paint to the end, the page says that a drawing did not start or that nothing was spent (watched on every change of the page${S.falseWordsAllowed ? "; this case is a refusal: the server said no, so the words are true" : ""})${!S.falseWordsAllowed && hits.length ? ` -- it said: "${hits[0]}"` : ""}`);
  } catch (e) {
    check(false, `the case stopped: ${String(e).split("\n").slice(0, 2).join(" | ")}`);
  }
  check(errors.length === 0, `the page threw no error${errors.length ? ": " + errors[0] : ""}`);
  if (w.stray.length) {
    check(false, `a request that writes was aimed at another host: ${w.stray.join(", ")}`);
    strays.push(...w.stray);
  }
  if (w.unfaked.length) {
    check(false, `no fake answers: ${[...new Set(w.unfaked)].join(", ")}`);
    unfaked.push(...w.unfaked);
  }
  if (lines.some(([ok]) => !ok)) {
    try {
      await page.screenshot({ path: `${OUT}${label.replace(/[^\w.-]+/g, "-")}.png`, fullPage: true, timeout: 10000 });
      shot = true;
    } catch {
      /* no picture */
    }
  }
  await ctx.close().catch(() => {});
  return { label, lines, shot };
}

// ---------------------------------------------------------------------------- the six paid buttons
/**
 * Each paid button: its words, the state of the book it is pressed in, and how the run looks once the server has it.
 * `bar`: on a phone the button sits in the bottom bar (the bar's own line says what the check does) only in the chooser (Generate) and in the plan review.
 */
const KINDS = {
  generate: { label: "Generate manga", eds: () => [], path: /\/books\/[^/]+\/editions$/ },
  continue: { label: "Continue", eds: () => [detail(E1, "complete", "j1", ["accepted", "accepted"])], canContinue: true, beats: true, path: /\/books\/[^/]+\/editions$/ },
  resume: { label: "Resume drawing", eds: () => [detail(E1, "cancelled", "j1", ["accepted", "pending", "pending"])], beats: true, path: /\/resume$/ },
  retry: { label: "Retry failed pages", eds: () => [detail(E1, "completed_with_failures", "j1", ["accepted", "accepted", "failed"])], canContinue: true, beats: true, path: /\/resume$/ },
  approve: { label: "Draw the pages", eds: () => [detail(E1, "awaiting_plan_review", "j1", ["pending", "pending"])], bar: true, path: /\/approve-plan$/ },
  redraw: { label: "Draw this page again", eds: () => [detail(E1, "complete", "j1", ["accepted", "accepted"])], beats: true, path: /\/pages\/\d+\/redraw$/ },
};
const kindSpec = (k, extra = {}) => ({ eds: KINDS[k].eds(), canContinue: !!KINDS[k].canContinue, ...extra });
const SENTENCE = "This edition is not waiting for a plan review.";
const answerBody = (run) => ({ edition: run, job: null, already_running: false });

/** Opens the book page in the state of paid button `k`, ready to be pressed. */
async function openFor(S, k) {
  await S.load();
  if (KINDS[k].beats) await S.beats();
  const ready = await S.ready();
  S.check(ready, `every paid button is ready (the guard has let go) before the press: ${(await S.paid()).map((b) => b.text).join(" | ")}`);
  const bs = await S.paid();
  S.check(bs.some((b) => b.text.includes(KINDS[k].label)) && bs.every((b) => !b.off), `the paid buttons of this page are all on before the press (${bs.length}: ${bs.map((b) => b.text).join(" | ")})`);
}

// ---------------------------------------------------------------------------- case 1: the matrix
// The answers the page's own path meets. "409" is the page's 409 path (a run is going: the read finds it), not what the server always says:
// the server answers a Generate with a run going 200 `already_running` and a Resume of a running edition 200 with it (editions.py), and those
// are the "already-running" answers. The lost answers: the run was made and the answer was lost ("run-made"), and the read of it is down for 4 s too.
const ANSWERS = ["no-answer", "500", "409", "accepted-reload-fails", "no-answer-run-made", "no-answer-run-made-read-down", "409-nothing", "409-read-down"];
/** Which answers the six buttons are pressed with: Continue's 409 is its own (a newer part), so it has no "409-nothing" and no "409-read-down"; only Generate and Resume have "already-running". */
const answersFor = (k) => [...ANSWERS.filter((a) => k !== "continue" || !a.startsWith("409-")), ...(k === "generate" || k === "resume" ? ["already-running"] : [])];
/** Generate and Continue make a new edition (the page looks in the list); the others make a new job of the same edition (the page reads that edition). */
const MAKES_EDITION = new Set(["generate", "continue"]);

function writeFor(w, k, answer) {
  return async (rec) => {
    if (rec.path.endsWith("/cancel")) return { status: 503, body: { detail: "Bad gateway" } };
    if (answer === "no-answer") return { abort: true };
    if (answer === "500") return { status: 500, body: { detail: "Internal Server Error" } };
    if (answer === "409") {
      w.starts(k === "continue" ? "continue-newer" : k);
      return { status: 409, body: { detail: k === "continue" ? "This book already has a newer part. Reload the page to see it." : SENTENCE } };
    }
    if (answer === "no-answer-run-made") {
      w.starts(k);
      return { abort: true };
    }
    if (answer === "no-answer-run-made-read-down") {
      const run = w.starts(k);
      w.down.add(run.id);
      return { abort: true };
    }
    if (answer === "409-nothing") return { status: 409, body: { detail: SENTENCE } };
    if (answer === "409-read-down") {
      // the server refused and nothing is going, and the read that the page makes after a 409 does not answer
      if (MAKES_EDITION.has(k)) w.listAnswer = () => "abort";
      else w.down.add(E1);
      return { status: 409, body: { detail: SENTENCE } };
    }
    if (answer === "already-running") {
      // editions.py: Generate with a run going answers 200 with that run (`already_running`); Resume of a running edition answers 200 with it
      const run = w.starts(k);
      return { status: 200, body: { edition: run, job: run.job, already_running: k === "generate" } };
    }
    const run = w.starts(k);
    w.down.add(run.id);
    return { status: 200, body: answerBody(run) };
  };
}

async function pressCase(S, k, answer) {
  const { w } = S;
  const K = KINDS[k];
  await openFor(S, k);
  const phoneBar = S.narrow && K.bar;
  // the server refused (Continue's newer part, a 409 that finds nothing): "did not start" is true then; where it made the run, START_NONE is false
  if ((answer === "409" && k === "continue") || answer === "409-nothing") S.falseWordsAllowed = true;
  if (answer === "no-answer-run-made" || answer === "no-answer-run-made-read-down" || answer === "already-running") S.noneForbidden = true;
  // promises that hold at every look: one paid request at most; while a check holds the page, every paid button is off
  S.always("at most ONE paid request left the page", async () => (w.paid().length > 1 ? `${w.paid().length} paid requests: ${w.paid().map((p) => p.path).join(", ")}` : null));
  S.always("every paid button is off while the request is out and while the check lasts", async () => {
    const on = await S.paidOn();
    return on.length ? `on: ${on.map((b) => b.text).join(" | ")}` : null;
  }, { held: true });
  S.always("what a check says is the words of lib/words.ts, or the server's own sentence", async () => {
    const t = await S.note();
    return t === null || [W.loading, W.unsure, W.none, W.found].includes(t) ? null : `the note says "${t}"`;
  });

  w.hold();
  w.write = writeFor(w, k, answer);
  await S.press(S.button(K.label));
  await S.sample("while the request is out", { held: true });
  S.check(w.paid().length === 1 && K.path.test(w.paid()[0]?.path ?? ""), `the press sends one request, to the button's own endpoint (sent: ${w.paid().map((p) => p.path.replace(/[0-9a-f]{24}/g, "<id>")).join(", ") || "none"})`);
  // a second press of the same button, a second one at once, and a press at every other paid button, while the request is out
  await S.pressAll();
  await S.pressAll();
  await S.sample("after more presses while the request is out", { held: true });
  S.check(w.paid().length === 1, `more presses while the request is out send nothing (paid requests: ${w.paid().length})`);
  // the request stays out for 10 s of the page's time: every paid button stays off, and nothing more is sent
  for (let i = 0; i < 5; i++) {
    await S.tick(2000, 1000);
    await S.sample(`the request has been out for ${(i + 1) * 2} s`, { held: true });
  }
  S.check(w.paid().length === 1 && (await S.paidOn()).length === 0, `10 s with no answer: still ONE paid request and every paid button is off (paid ${w.paid().length}, on: ${(await S.paidOn()).map((b) => b.text).join(" | ") || "none"})`);
  w.release();
  await S.settle();

  if (answer === "no-answer" || answer === "500") {
    const first = await S.eventually(async () => (await S.note()) === W.unsure);
    await S.sample("after the answer that is no answer", { held: true });
    S.check(first, `the words are START_UNSURE, not "did not start": "${await S.note()}"`);
    if (answer === "500") S.check(!(await S.text()).includes("Internal Server Error"), "the 500's own sentence is not shown as if it were a refusal");
    if (phoneBar) S.check((await S.bar())?.includes(W.barUnsure), `the phone bar says START_BAR_UNSURE: "${await S.bar()}"`);
    await S.pressAll();
    await S.tick(3000);
    await S.sample("3 s after: before the second look", { held: true });
    S.check((await S.note()) === W.unsure && (await S.paidOn()).length === 0, "before the second look the check goes on: the same words, every paid button still off");
    await S.tick(3000);
    const none = await S.eventually(async () => (await S.note()) === W.none);
    await S.sample("6 s after: the second look has ended the check");
    S.check(none, `the second look ends the check, with START_NONE: "${await S.note()}"`);
    const on = await S.paid();
    S.check(on.length > 0 && on.every((b) => !b.off), `after the second look every paid button is on again (${on.map((b) => `${b.text}:${b.off ? "off" : "on"}`).join(" | ")})`);
    if (phoneBar) S.check((await S.bar())?.includes(W.barNone), `the phone bar says START_BAR_NONE: "${await S.bar()}"`);
    S.check(w.paid().length === 1, "no second request was sent by the page itself, whatever the looks found");
    if (answer === "no-answer") {
      // the run turns up later: the page, which still looks now and then, shows it and drops the words
      w.starts(k);
      await S.tick(7000);
      const shown = await S.eventually(async () => ["drawing", "ready1"].includes(await S.state()) && (await S.note()) === null);
      await S.sample("the run was found 7 s later");
      S.check(shown, `a run that turns up is shown and the words of the check are gone (state ${await S.state()}, note ${await S.note()})`);
      S.check((await S.alerts()).length === 0, `no alert stays after the run is found: ${JSON.stringify(await S.alerts())}`);
    }
    return;
  }

  const runShown = async () => ["drawing", "ready1"].includes(await S.state()) && (await S.note()) === null;

  if (answer === "no-answer-run-made") {
    // the run was made and the answer was lost: the first look finds it. The page never says that it found nothing.
    const shown = await S.eventually(runShown);
    await S.sample("after the lost answer: the look at once finds the run");
    S.check(shown, `the run was made, the answer was lost: the run is shown, with no words of a check (state ${await S.state()}, note ${await S.note()})`);
    S.check((await S.alerts()).length === 0, `and no refusal or error stays on the page: ${JSON.stringify(await S.alerts())}`);
    await S.tick(12000);
    await S.sample("12 s later");
    S.check(w.paid().length === 1 && (await S.note()) === null, `12 s later still ONE request, and no words of a check (paid ${w.paid().length}, note ${await S.note()})`);
    return;
  }
  if (answer === "no-answer-run-made-read-down") {
    // the run was made and the answer was lost, and the run cannot be read for 4 s. Generate and Continue find it in the list and cannot load it:
    // "The drawing has started" (the page knows). The others cannot read their edition at all: "no clear answer", and a look the server did not answer is no look.
    const words = MAKES_EDITION.has(k) ? W.loading : W.unsure;
    const first = await S.eventually(async () => (await S.note()) === words);
    await S.sample("after the lost answer, the read is down", { held: true });
    S.check(first, `the run was made, the read is down: the words are ${MAKES_EDITION.has(k) ? "START_LOADING" : "START_UNSURE"}, not START_NONE: "${await S.note()}"`);
    if (phoneBar) S.check((await S.bar())?.includes(MAKES_EDITION.has(k) ? W.barLoading : W.barUnsure), `the phone bar says ${MAKES_EDITION.has(k) ? "START_BAR_LOADING" : "START_BAR_UNSURE"}: "${await S.bar()}"`);
    for (let i = 0; i < 4; i++) {
      await S.tick(1000, 500);
      await S.sample(`${i + 1} s with the read down`, { held: true });
    }
    S.check((await S.note()) === words && (await S.paidOn()).length === 0, `4 s later the same words, every paid button still off (note "${await S.note()}")`);
    await S.pressAll();
    w.down.clear();
    let shown = false;
    for (let i = 0; i < 16 && !shown; i++) {
      await S.tick(500, 500);
      shown = await runShown();
    }
    await S.sample("the read is back");
    S.check(shown, `the read is back: the run is shown and the words are gone (state ${await S.state()}, note ${await S.note()})`);
    S.check((await S.alerts()).length === 0 && w.paid().length === 1, `no alert, and still ONE paid request (${w.paid().length})`);
    return;
  }
  if (answer === "already-running") {
    // the server's own answer for a run that is going: 200 with that run. The page shows it and says nothing of a check.
    const shown = await S.eventually(runShown);
    await S.sample("after the 200 with the run that is going");
    S.check(shown, `the server answered 200 with the run that is going: it is shown, with no words of a check (state ${await S.state()}, note ${await S.note()})`);
    S.check((await S.alerts()).length === 0 && w.paid().length === 1, `no refusal, no error, ONE request (paid ${w.paid().length}, ${JSON.stringify(await S.alerts())})`);
    return;
  }
  if (answer === "409-nothing") {
    // a 409 and the read finds nothing: the refusal stands, and the page shows what it read. "Did not start" is true here.
    const sentence = SENTENCE;
    const said = await S.eventually(async () => (await S.text()).includes(sentence));
    await S.sample("after the 409 that finds nothing");
    S.check(said, `the refusal stands: the server's sentence is on the page ("${sentence}")`);
    S.check(FALSE_WORDS.test(await S.text()), `and the words of this refusal are the ones this script treats as false for a press that was not refused (FALSE_WORDS matches what the page says for a refused ${k}: "${(await S.alerts()).join(" | ")}")`);
    S.check((await S.note()) === null && (await S.paidOn()).length === (await S.paid()).length, "no check holds the page: every paid button is on");
    S.check(await S.eventually(async () => (await S.state()) !== "drawing"), `the page shows what it read (no run: state ${await S.state()})`);
    await S.tick(9000);
    S.check(w.paid().length === 1, `nothing was sent twice (paid ${w.paid().length})`);
    return;
  }
  if (answer === "409-read-down") {
    // a 409 and the read does not answer: a run may be going, so the page looks and does not state the refusal
    const first = await S.eventually(async () => (await S.note()) === W.unsure);
    await S.sample("after the 409, the read does not answer", { held: true });
    S.check(first, `the read after a 409 does not answer: START_UNSURE, not the refusal: "${await S.note()}"`);
    S.check(!(await S.text()).includes(SENTENCE), "and the server's refusal sentence is not on the page");
    for (let i = 0; i < 4; i++) {
      await S.tick(1000, 500);
      await S.sample(`${i + 1} s with the read down`, { held: true });
    }
    S.check((await S.note()) === W.unsure && (await S.paidOn()).length === 0, `4 s later the same words, every paid button still off (note "${await S.note()}")`);
    w.down.clear();
    w.listAnswer = null;
    await S.tick(12000, 1000);
    const none = await S.eventually(async () => (await S.note()) === W.none);
    S.check(none, `the read is back and finds nothing, twice: the check ends with START_NONE: "${await S.note()}"`);
    S.check((await S.paid()).every((b) => !b.off) && w.paid().length === 1, `the buttons are on again and ONE request was sent (paid ${w.paid().length})`);
    return;
  }

  if (answer === "409") {
    if (k === "continue") {
      const shown = await S.eventually(async () => (await S.text()).includes(W.newerShown));
      await S.sample("after the 409");
      S.check(shown, "a 409 for Continue, with the newer part found, says NEWER_PART_SHOWN");
      S.check((await S.page.locator(`main a[href*="edition=${E2}"]`).count()) > 0, "the newer part is the edition the page shows (the read link names it)");
      await S.tick(9000);
      await S.sample("9 s after the 409");
      S.check(w.paid().length === 1, `nothing was sent twice (paid requests: ${w.paid().length})`);
      return;
    }
    const shown = await S.eventually(async () => ["drawing", "ready1"].includes(await S.state()) && (await S.note()) === null);
    await S.sample("after the 409");
    S.check(shown, `a 409 and a run that is found: the run is shown, with no words of a check (state ${await S.state()}, note ${await S.note()})`);
    S.check((await S.alerts()).length === 0, `and no refusal or error stays on the page: ${JSON.stringify(await S.alerts())}`);
    await S.tick(8000);
    await S.sample("8 s after the 409");
    S.check((await S.alerts()).length === 0 && w.paid().length === 1, `8 s later still no refusal and still ONE request (paid requests: ${w.paid().length})`);
    return;
  }

  // accepted, and the page cannot load the run
  const loading = await S.eventually(async () => (await S.note()) === W.loading);
  await S.sample("accepted, the reload fails", { held: true });
  S.check(loading, `accepted and not loaded: START_LOADING ("The drawing has started"), not "did not start": "${await S.note()}"`);
  if (phoneBar) S.check((await S.bar())?.includes(W.barLoading), `the phone bar says START_BAR_LOADING: "${await S.bar()}"`);
  await S.pressAll();
  const gets0 = w.gets.length;
  await S.tick(5000);
  await S.sample("5 s later, still not loaded", { held: true });
  S.check((await S.note()) === W.loading && w.gets.slice(gets0).filter((g) => g.includes(`/editions/${w.eds[0].id}`)).length >= 2, "the page asks for the run again and again (every 2 s) and goes on saying START_LOADING");
  w.down.clear();
  await S.tick(3000);
  const shown = await S.eventually(async () => ["drawing", "ready1"].includes(await S.state()) && (await S.note()) === null);
  await S.sample("the run loads");
  S.check(shown, `the run loads: it is shown and the words are gone (state ${await S.state()}, note ${await S.note()})`);
  S.check((await S.alerts()).length === 0 && w.paid().length === 1, `no alert, and still ONE paid request (${w.paid().length})`);
}

// ---------------------------------------------------------------------------- case 1b: a double click, a held key
async function onceCase(S, k, how) {
  const { w } = S;
  await openFor(S, k);
  S.always("at most ONE paid request left the page", async () => (w.paid().length > 1 ? `${w.paid().length} paid requests` : null));
  w.write = async () => ({ abort: true });
  const btn = S.button(KINDS[k].label);
  await btn.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await S.tick(500, 250);
  for (let i = 0; i < 8 && (await btn.getAttribute("data-paid")) !== "ready"; i++) await S.tick(500, 250);
  if (how === "double-click") {
    const box = await btn.boundingBox();
    await S.page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  } else {
    await btn.focus();
    if (how === "enter-held") {
      // a held Enter repeats keydown: each one is a click
      for (let i = 0; i < 6; i++) await S.page.keyboard.down("Enter");
      await S.page.keyboard.up("Enter");
    } else {
      // a held Space clicks once, on keyup, in the browser: holding it down proves nothing. Two quick presses are what can send twice.
      await S.page.keyboard.press(" ");
      await S.page.keyboard.press(" ");
    }
  }
  await S.sample("after the press");
  await S.tick(2000);
  await S.sample("2 s later");
  S.check(w.paid().length === 1, `${how === "double-click" ? "a double click" : how === "enter-held" ? "Enter held down" : "Space pressed twice at once"} sends exactly ONE request (${w.paid().length})`);
}

// ---------------------------------------------------------------------------- case 2: a real refusal
async function refusalCase(S, k) {
  const { w } = S;
  await openFor(S, k);
  S.falseWordsAllowed = true; // the server said no: "did not start" is true here
  S.always("at most ONE paid request left the page for one press", async () => (w.paid().length > 2 ? `${w.paid().length} paid requests` : null));
  const REASON = "This selection has 20,000 words.";
  w.write = async () => ({ status: 422, body: { detail: REASON } });
  const gets0 = w.gets.length;
  await S.press(S.button(KINDS[k].label));
  const said = await S.eventually(async () => (await S.text()).includes(REASON));
  // a read of the run is any read of an edition (not a page's picture) or of the list of editions, from the press to the refusal on the screen (the clock does not run in between)
  const reads = w.gets.slice(gets0).filter((g) => (g.startsWith("/editions/") && !g.includes("/pages/")) || g === `/books/${B}/editions`);
  S.check(said, `the server's own sentence is on the page: "${REASON}"`);
  S.check(w.paid().length === 1 && reads.length === 0, `one request, and no read of the run to look for: a 422 proves that nothing started (paid ${w.paid().length}, reads of an edition or of the list: ${reads.length}${reads.length ? ` ${reads.join(", ")}` : ""})`);
  const refusalSaid = (await S.alerts()).join(" | ");
  S.check(FALSE_WORDS.test(refusalSaid), `the refusal of ${k} is in the words this script treats as false for a press that was not refused (FALSE_WORDS matches "${refusalSaid}"), so a rewording cannot go unseen`);
  S.check((await S.note()) === null, `no check starts after a refusal (note: ${await S.note()})`);
  const bs = await S.paid();
  S.check(bs.length > 0 && bs.every((b) => !b.off), `the button is given back: every paid button is on (${bs.map((b) => `${b.text}:${b.off ? "off" : "on"}`).join(" | ")})`);
  await S.tick(1000);
  await S.press(S.button(KINDS[k].label));
  S.check(w.paid().length === 2, `a press after the refusal goes out again (paid ${w.paid().length})`);
  await S.sample("after the second press");
}

// ---------------------------------------------------------------------------- case 3: Stop
const P3 = ["pending", "pending", "pending"];
const D = (status, j, pages = P3, cancel = false) => withJob(detail(E1, status, j, pages, { scope: null }), j ? job(j, cancel) : null);
const stopButton = (S) => S.page.getByRole("button", { name: /^Stop/ }).first();
const stopWords = async (S) => norm(await stopButton(S).innerText().catch(() => ""));
const STOPPING = /Stopping after the pages in progress/;
const COULD_NOT_STOP = /could not be stopped/;

async function stopCase(S, which) {
  const { w } = S;
  const state = which === "review-accepted-reload-fails" ? D("awaiting_plan_review", "j1", ["pending", "pending"]) : D("drawing", "j1");
  w.eds = [state];
  await S.load();
  await stopButton(S).waitFor({ timeout: 30000 });
  await S.tick(500);
  const stops = () => w.posts.filter((p) => p.path.endsWith("/cancel")).length;
  const REASON = "Edition not found";
  if (which === "refused") {
    w.write = async () => ({ status: 404, body: { detail: REASON } });
    await stopButton(S).click();
    const said = await S.eventually(async () => (await S.text()).includes(`Drawing could not be stopped. ${REASON}`));
    S.check(said, "a refused Stop says that the drawing could not be stopped, with the server's sentence");
    S.check(/^Stop/.test(await stopWords(S)) && !/Stopping/.test(await stopWords(S)), `and Stop is back (${await stopWords(S)})`);
    S.check(!STOPPING.test(await S.text()), "the page does not say that it is stopping");
    return;
  }
  if (which === "no-answer") {
    w.write = async () => ({ abort: true });
    await stopButton(S).click();
    const said = await S.eventually(async () => (await S.text()).includes(W.stopUnsure));
    S.check(said, "a Stop with no answer says STOP_UNSURE (the drawing may not have stopped)");
    S.check(!COULD_NOT_STOP.test(await S.text()), "and does not say that it could not be stopped");
    S.check(!/Stopping/.test(await stopWords(S)), `and Stop is back (${await stopWords(S)})`);
    await stopButton(S).click();
    await S.settle();
    S.check(stops() === 2, `Stop may be pressed again, and sends again (${stops()} Stop requests)`);
    return;
  }
  if (which === "accepted-reload-fails") {
    w.write = async () => {
      w.eds = [D("drawing", "j1", P3, true)];
      w.down.add(E1);
      return { status: 200, body: { id: E1, status: "drawing", job_id: "j1" } };
    };
    await stopButton(S).click();
    const stopping = await S.eventually(async () => STOPPING.test(await S.text()));
    S.check(stopping, "a Stop that the server took, with a reload that fails: the page says that it is stopping");
    S.check(!(await S.text()).includes(W.stopUnsure) && !COULD_NOT_STOP.test(await S.text()), "and says nothing about a Stop that failed");
    S.check(/Stopping/.test(await stopWords(S)), `and Stop shows ${await stopWords(S)}`);
    await S.tick(4000);
    S.check(STOPPING.test(await S.text()) && stops() === 1, `4 s later it still does (one Stop request: ${stops()})`);
    w.eds = [D("cancelled", "j1", P3, true)];
    w.down.clear();
    await S.tick(4000);
    const ended = await S.eventually(async () => (await S.state()) === "stopped");
    S.check(ended && !STOPPING.test(await S.text()), `when the reads work again the run is shown as stopped (state ${await S.state()})`);
    return;
  }
  if (which === "review-accepted-reload-fails") {
    w.write = async () => {
      w.eds = [D("cancelled", "j1", ["pending", "pending"])];
      w.down.add(E1);
      return { status: 200, body: { id: E1, status: "cancelled", job_id: "j1" } };
    };
    await stopButton(S).click();
    const stopped = await S.eventually(async () => (await S.state()) === "stopped");
    S.check(stopped, `Stop in the plan review, accepted, the reload fails: the page takes the new state from the answer (state ${await S.state()})`);
    S.check((await S.alerts()).length === 0, `and says nothing wrong: ${JSON.stringify(await S.alerts())}`);
    return;
  }
  if (which === "accepted-late") {
    w.hold();
    w.write = async () => {
      w.eds = [D("drawing", "j1", P3, true)];
      return { status: 200, body: { id: E1, status: "drawing", job_id: "j1" } };
    };
    await stopButton(S).click();
    await S.settle();
    const out = await S.eventually(async () => /Stopping/.test(await stopWords(S)));
    S.check(out, `while the request is out Stop says Stopping (${await stopWords(S)})`);
    await S.tick(9000);
    S.check(/Stopping/.test(await stopWords(S)) && stops() === 1 && (await S.alerts()).length === 0, `9 s later it still does, and no error shows (${await stopWords(S)}; ${stops()} request)`);
    w.release();
    await S.tick(1000);
    S.check(STOPPING.test(await S.text()) && !COULD_NOT_STOP.test(await S.text()), "when the late answer comes the page says that it is stopping");
    w.eds = [D("cancelled", "j1", P3, true)];
    await S.tick(4000);
    S.check(await S.eventually(async () => (await S.state()) === "stopped"), `and the run ends as stopped (state ${await S.state()})`);
    return;
  }
  if (which === "half") {
    // Approve got no answer; the plan's job is stopped by a Stop that met it half way: the drawing goes on as a new job nobody asked to stop
    w.eds = [D("awaiting_plan_review", "j1", ["pending", "pending"])];
    await S.page.reload();
    await S.page.waitForSelector("main[data-state]");
    await S.settle();
    w.write = async (rec) => {
      if (!rec.path.endsWith("/cancel")) return { abort: true };
      w.eds = [D("drawing", "j2", ["pending", "pending"])];
      return { status: 200, body: { id: E1, status: "queued", job_id: "j1" } };
    };
    await S.tick(600);
    await S.press(S.button("Draw the pages"));
    const held = await S.eventually(async () => (await S.note()) === W.unsure);
    S.check(held, "the plan's Draw the pages got no answer: the page is looking");
    await S.page.getByRole("button", { name: "Stop", exact: true }).click();
    await S.settle();
    for (const secs of [1, 6, 12]) {
      await S.tick(secs === 1 ? 1000 : secs === 6 ? 5000 : 6000);
      const text = await S.text();
      const stop = await stopWords(S);
      S.check(!STOPPING.test(text) && !/Stopping/.test(stop), `${secs} s after Stop: a run nobody stopped does not say Stopping (Stop reads "${stop}")`);
    }
    S.check((await S.state()) === "drawing" && !COULD_NOT_STOP.test(await S.text()) && !(await S.text()).includes(W.stopUnsure), `the drawing is shown as drawing, with no Stop error (state ${await S.state()})`);
    return;
  }
  if (which.startsWith("elsewhere")) {
    // Stop is accepted (or fails); before this page reads again the run ends and another tab starts it again
    const answer = { "elsewhere-accepted": { status: 200, body: { id: E1, status: "drawing", job_id: "j1" } }, "elsewhere-404": { status: 404, body: { detail: REASON } }, "elsewhere-503": { status: 503, body: { detail: "Bad gateway" } } }[which];
    w.eds = [D("drawing", "j1", ["accepted", "pending", "pending"])];
    await S.page.reload();
    await S.page.waitForSelector("main[data-state]");
    await S.settle();
    w.write = async () => {
      w.eds = [D("drawing", "j2", ["accepted", "pending", "pending"])];
      return answer;
    };
    await S.tick(600);
    await stopButton(S).click();
    await S.tick(1000);
    for (const [at, t] of [[1, 0], [9, 8000]]) {
      if (t) await S.tick(t);
      const text = await S.text();
      S.check(!STOPPING.test(text) && !/Stopping/.test(await stopWords(S)), `${at} s after Stop (${which}): "Stopping" is not on a run that nobody stopped (Stop reads "${await stopWords(S)}")`);
    }
    if (which === "elsewhere-404") S.check((await S.text()).includes(`Drawing could not be stopped. ${REASON}`), "a Stop that the server refused still says so, whatever run is going now");
    if (which === "elsewhere-503") S.check((await S.text()).includes(W.stopUnsure), "a Stop with no clear answer still says STOP_UNSURE");
    return;
  }
}

/** Stop failed, the run ended by itself, the person starts it again: the old Stop error does not come back. */
async function staleStopCase(S, variant) {
  const { w } = S;
  const V = {
    retry: { stop: { status: 503, body: { detail: "Bad gateway" } }, ended: ["completed_with_failures", ["accepted", "accepted", "failed"]], label: "Retry failed pages", beats: false },
    resume: { stop: { abort: true }, ended: ["cancelled", ["accepted", "pending", "pending"]], label: "Resume drawing", beats: false },
    redraw: { stop: { status: 503, body: { detail: "Bad gateway" } }, ended: ["complete", ["accepted", "accepted", "accepted"]], label: "Draw this page again", beats: true },
    continue: { stop: { status: 503, body: { detail: "Bad gateway" } }, ended: ["complete", ["accepted", "accepted", "accepted"]], label: "Continue", beats: false, canContinue: true },
    // the plan that waits for review is not polled: nothing on the page shows that the Stop failed run is over, only the press that starts the next one
    approve: { stop: { status: 503, body: { detail: "Bad gateway" } }, ended: null, label: "Draw the pages", beats: false },
  }[variant];
  w.canContinue = !!V.canContinue;
  w.eds = [variant === "approve" ? D("awaiting_plan_review", "j1", ["pending", "pending"]) : D("drawing", "j1", ["accepted", "pending", "pending"])];
  await S.load();
  await stopButton(S).waitFor({ timeout: 30000 });
  await S.tick(800);
  w.write = async (rec) => {
    if (rec.path.endsWith("/cancel")) return V.stop;
    const run = V.label === "Continue" ? w.starts("continue") : w.put(D("drawing", "j2", ["accepted", "pending", "pending"]));
    return { status: 200, body: { edition: run, job: null, already_running: false } };
  };
  await stopButton(S).click();
  const said = await S.eventually(async () => (await S.text()).includes(W.stopUnsure));
  S.check(said, "the Stop that failed says STOP_UNSURE");
  await S.tick(6000);
  if (V.ended) {
    w.eds = [D(V.ended[0], "j1", V.ended[1])];
    await S.tick(3000);
    S.check(await S.eventually(async () => !(await S.text()).includes(W.stopUnsure)), `the run has ended by itself: the Stop error of that run goes (state ${await S.state()})`);
  } else {
    S.check((await S.text()).includes(W.stopUnsure), "nothing on the page says the plan is over: the Stop error stays until the next run is pressed");
  }
  if (V.beats) await S.beats();
  await S.ready();
  await S.press(S.button(V.label));
  await S.tick(4000);
  const text = await S.text();
  S.check(!text.includes(W.stopUnsure) && !COULD_NOT_STOP.test(text), `after ${V.label} the old Stop error is not back`);
  S.check(!STOPPING.test(text) && !/Stopping/.test(await stopWords(S).catch(() => "")), `and the new run does not say Stopping`);
  await S.tick(8000);
  const later = await S.text();
  S.check(!later.includes(W.stopUnsure) && !STOPPING.test(later), "8 s later neither is back");
}

// ---------------------------------------------------------------------------- case 4: the editions request fails
async function editionsCase(S, which) {
  const { w } = S;
  const E = detail(E1, "complete", "j1", ["accepted", "accepted"]);
  w.eds = [];
  let up = false;
  let mode = "abort";
  w.listAnswer = () => (up ? (which === "found" ? [E] : []) : mode === "hang" ? "hang" : mode === "500" ? 500 : "abort");
  w.read[E1] = async () => E;
  if (which === "hang") mode = "hang";
  if (which === "500") mode = "500";
  if (which === "hang") {
    // The page gives up on the editions EDITIONS_STALL_MS (15 s) after it first draws the book: it arms its timer then. With the clock held, that
    // happens 2 to 4 s of the page's time after the pause (the page commits the book only as the fake clock runs), which is why the message came
    // later than 15 s after the book's answer. So the script reads when the page armed its 15 s timer (a wrapper of setTimeout, put in after the fake
    // clock) and asserts the message at 15 s after that, and not before.
    S.initScripts.push(`(() => {
      const st = window.setTimeout;
      window.__stall = { set: null };
      window.setTimeout = function (fn, ms, ...a) {
        if (ms === ${STALL_MS} && window.__stall.set === null) window.__stall.set = Date.now();
        return st.call(this, fn, ms, ...a);
      };
    })();`);
  }
  await S.load(`/books/${B}`, "main");
  if (which === "hang") {
    const TICK = 500;
    const MSG = "The book could not be loaded.";
    let seenAt = null;
    let early = null;
    let paidSeen = 0;
    for (let i = 0; i < 80 && seenAt === null; i++) {
      await S.tick(TICK, TICK);
      const now = await S.page.evaluate(() => Date.now());
      const set = await S.page.evaluate(() => window.__stall.set);
      paidSeen += (await S.paid()).length;
      if ((await S.text()).includes(MSG)) {
        seenAt = now;
        if (set === null || now - set < STALL_MS) early = `${now - (set ?? now)} ms after the timer was armed`;
      }
    }
    const armed = await S.page.evaluate(() => window.__stall.set);
    S.check(paidSeen === 0, "while the editions are still awaited there is no paid button, at any tick");
    S.check(armed !== null, "the page armed its 15 s wait for the editions");
    S.check(seenAt !== null && !early && seenAt - armed <= STALL_MS + TICK, `the page gives up on the editions ${STALL_MS / 1000} s after it armed the wait, not before and at most one tick (${TICK} ms) after (${seenAt === null ? "never within 40 s" : early ?? `${seenAt - armed} ms`})`);
  }
  const msg = await S.eventually(async () => (await S.text()).includes("The book could not be loaded."));
  S.check(msg, `the editions request ${which === "hang" ? "never answers (within 40 s)" : "fails"}: the page says that the book could not be loaded`);
  S.check((await S.paid()).length === 0 && !(await S.text()).includes("Generate manga"), "and no Generate is offered (a book that may have a manga must not offer a new one)");
  const again = S.page.getByRole("button", { name: "Try again" });
  S.check((await again.count()) === 1, "Try again is offered");
  if (which === "still-down") {
    await again.click();
    await S.tick(1000);
    S.check((await S.text()).includes("The book could not be loaded.") && !(await S.text()).includes("Generate manga"), "Try again while the server is still down: the same words, still no Generate");
    return;
  }
  up = true;
  mode = "abort";
  if (which === "hang") w.listAnswer = () => (which === "found" ? [E] : []);
  await again.click();
  await S.settle();
  if (which === "found") {
    S.check(await S.eventually(async () => (await S.state()) === "finished"), `Try again, the server is back, the book has a manga: the manga is shown (state ${await S.state()})`);
    S.check(!(await S.text()).includes("Generate manga"), "and no Generate is offered");
  } else {
    S.check(await S.eventually(async () => (await S.state()) === "before"), `Try again, the server is back, the book has none: the page is shown (state ${await S.state()})`);
    S.check((await S.text()).includes("Generate manga"), "and Generate is offered now");
  }
  S.check(w.paid().length === 0, "nothing paid was sent by any of it");
}

// ---------------------------------------------------------------------------- case 5: the second tab
async function secondTabCase(S, which) {
  const { w } = S;
  const part1 = detail(E1, "complete", "j1", ["accepted", "accepted"], { scope: { section_ids: ["s1"] } });
  const part2 = detail(E2, "complete", "j2x", ["accepted", "accepted"], { scope: { section_ids: ["s2"] } });
  w.eds = [part1];
  w.canContinue = true;
  const SAYS = "This book already has a newer part. Reload the page to see it.";
  w.write = async () => {
    // another tab drew part 2 meanwhile
    w.eds = which === "editions-unreadable" ? [part2, part1] : [part2, part1];
    if (which === "part-unreadable") w.down.add(E2);
    if (which === "editions-unreadable") w.listAnswer = () => "abort";
    return { status: 409, body: { detail: SAYS } };
  };
  await S.load();
  S.falseWordsAllowed = true; // the server refused: "did not start" is true
  S.always("at most ONE paid request left the page", async () => (w.paid().length > 1 ? `${w.paid().length} paid requests` : null));
  S.check(await S.ready(), "Continue is ready");
  await S.press(S.button("Continue"));
  if (which === "part-unreadable" || which === "editions-unreadable") {
    const said = await S.eventually(async () => (await S.text()).includes(SAYS));
    S.check(said, `the newer part cannot be read: the server's own sentence stands ("${SAYS}")`);
    S.check(!(await S.text()).includes(W.newerShown), "and the page does not say that the newer part is shown");
    const said409 = (await S.alerts()).join(" | ");
    S.check(FALSE_WORDS.test(said409), `the refusal of Continue is in the words this script treats as false for a press that was not refused (FALSE_WORDS matches "${said409}")`);
  } else {
    const shown = await S.eventually(async () => (await S.text()).includes(W.newerShown));
    S.check(shown, "the 409 says NEWER_PART_SHOWN");
    S.check((await S.page.locator(`main a[href*="edition=${E2}"]`).count()) > 0, "the newer part is the one the page shows (the read link names it)");
    S.check(!(await S.text()).includes(SAYS), "and not the server's \"Reload the page\" sentence (the page is already there)");
  }
  await S.tick(10000);
  S.check(w.paid().length === 1, `10 s later nothing was sent twice (paid requests: ${w.paid().length})`);
}

// ---------------------------------------------------------------------------- case 6: the phone bar
async function phoneBarCase(S, which) {
  const { w } = S;
  const bar = async () => (await S.bar()) ?? "";
  const toBottom = async () => {
    await S.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await S.settle();
  };
  const inView = () => S.page.evaluate(() => { const r = document.querySelector("[data-bar]")?.getBoundingClientRect(); return !!r && r.bottom <= innerHeight + 1 && r.top >= 0; });
  S.always("at most ONE paid request left the page", async () => (w.paid().length > 1 ? `${w.paid().length} paid requests` : null));
  if (which.startsWith("generate")) {
    w.eds = [];
    if (which === "generate-limit") {
      w.limits = { max_pdf_pages: 100, max_source_words: 500 };
    }
    w.write = async () => ({ abort: true });
    await S.load();
    if (which === "generate-limit") {
      // the book is over the limit: the chooser opens by itself, with nothing chosen
      await S.eventually(async () => (await S.bar()) !== null);
      await toBottom();
      await S.ready();
      const b = await bar();
      S.check(/No section chosen/.test(b), `nothing chosen: the bar says "No section chosen": "${b}"`);
      const gen = (await S.paid()).find((x) => x.text.includes("Generate manga"));
      S.check(gen?.off, "and Generate manga is off");
      await S.page.locator("main input[type=checkbox]").nth(0).evaluate((el) => el.click());
      await S.page.locator("main input[type=checkbox]").nth(1).evaluate((el) => el.click());
      await S.tick(1000);
      const over = await bar();
      S.check(/100 words over the limit\./.test(over), `two sections of 300 words against 500: the bar says how far over: "${over}"`);
      S.check((await S.paid()).find((x) => x.text.includes("Generate manga"))?.off, "and Generate manga is off");
      return;
    }
    await S.page.getByText("Draw only part of the book").click();
    await S.settle();
    await S.page.locator("main input[type=checkbox]").nth(0).evaluate((el) => el.click());
    await S.tick(1000);
    await S.ready();
    await toBottom();
    S.check(await inView(), "the bar is on the screen, scrolled to the bottom");
    S.check((await S.paid()).length === 1, "Generate manga is the one paid button, and it is in the bar");
    await S.press(S.button("Generate manga"));
    const unsure = await S.eventually(async () => (await bar()).includes(W.barUnsure));
    S.check(unsure, `no answer: the bar says why its button is off: "${await bar()}"`);
    S.check((await S.paid()).every((b) => b.off), "and Generate manga is off");
    S.check(await inView(), "and the bar is still on the screen");
    await S.tick(6000);
    S.check((await bar()).includes(W.barNone), `after the second look the bar says START_BAR_NONE: "${await bar()}"`);
    S.check((await S.paid()).every((b) => !b.off), "and Generate manga is on again");
    await S.tick(6500);
    S.check(!(await bar()).includes(W.barNone) && (await S.note()) === W.none, `6 s later the bar's line has gone and the note still says START_NONE (bar: "${await bar()}")`);
    return;
  }
  // the plan review: Draw the pages
  w.eds = [detail(E1, "awaiting_plan_review", "j1", ["pending", "pending"])];
  w.write = async () => ({ abort: true });
  await S.load();
  await S.ready();
  await toBottom();
  const before = await bar();
  S.check(/Draw the pages/.test(before), `the plan review's bar holds Draw the pages: "${before}"`);
  await S.press(S.button("Draw the pages"));
  const unsure = await S.eventually(async () => (await bar()).includes(W.barUnsure));
  S.check(unsure, `no answer: the bar says why Draw the pages is off: "${await bar()}"`);
  S.check((await S.paid()).every((b) => b.off), "and Draw the pages is off");
  const rect = await S.page.evaluate(() => { const n = document.querySelector("#start-note")?.getBoundingClientRect(); return n ? { top: n.top, bottom: n.bottom } : null; });
  S.check(rect !== null, `the note is in the page too (${rect ? Math.round(rect.top) : "-"} px from the top of the screen: behind the bar or above it, so the bar must say it)`);
  await S.tick(6000);
  S.check((await bar()).includes(W.barNone) && (await S.paid()).every((b) => !b.off), `after the second look: "${await bar()}", and Draw the pages is on again`);
  await S.tick(6500);
  S.check(!(await bar()).includes(W.barNone) && /Draw the pages/.test(await bar()), `6 s later the bar's line has gone, the button stays: "${await bar()}"`);
}

// ---------------------------------------------------------------------------- the estimate after Continue
async function estimateCase(S) {
  const { w } = S;
  const part1 = detail(E1, "complete", "j1", ["accepted", "accepted"], { scope: { section_ids: ["s1"] }, totals: { ...TOTALS, cost_usd: 0.15 }, active_seconds: 300 });
  w.eds = [part1];
  w.canContinue = true;
  w.write = async () => {
    const run = detail(E2, "drawing", "j9", ["accepted", "pending"], { scope: { section_ids: ["s2"] } });
    w.eds = [run, part1];
    return { status: 200, body: { edition: run, job: null, already_running: false } };
  };
  await S.load();
  await S.ready();
  await S.press(S.button("Continue"));
  await S.tick(3000);
  S.check((await S.state()) === "drawing", `Continue drew part 2 on the same page (state ${await S.state()})`);
  w.eds = [detail(E2, "complete", "j9", ["accepted", "accepted"], { scope: { section_ids: ["s2"] }, totals: { ...TOTALS, cost_usd: 0.95 }, active_seconds: 1500 }), part1];
  await S.tick(5000);
  S.check(await S.eventually(async () => (await S.state()) === "finished"), `part 2 finished (state ${await S.state()})`);
  const toggle = S.page.getByRole("button", { name: "The estimate and the result" });
  await toggle.waitFor({ timeout: 20000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.evaluate((el) => el.click());
  await S.tick(1000);
  const text = await S.text();
  S.check(text.includes("Estimate before the run: $0.80 to $1.20.") && text.includes("Estimate before the run: 20 min to 30 min."), "the result of part 2 is compared with the estimate of part 2 ($0.80 to $1.20, 20 to 30 min)");
  S.check(!text.includes("Estimate before the run: $0.10 to $0.20.") && !text.includes("Estimate before the run: 4 min to 6 min."), "and not with the estimate of part 1 ($0.10 to $0.20, 4 to 6 min)");
}

// ---------------------------------------------------------------------------- an older read arriving after a newer one
async function lateReadCase(S, which) {
  const { w } = S;
  const P = ["accepted", "pending", "pending"];
  if (which === "after-resume") {
    // Stop, then Resume; the read that was asked for after Stop answers last, with "stopped"
    let hold = null;
    let release;
    w.eds = [D("drawing", "j1", P)];
    w.read[E1] = async () => {
      const v = w.eds[0];
      if (hold === "next") {
        hold = "held";
        await new Promise((r) => (release = r));
      }
      return v;
    };
    w.write = async (rec) => {
      if (rec.path.endsWith("/cancel")) {
        w.eds = [D("cancelled", "j1", P)];
        hold = "next";
        return { status: 200, body: w.eds[0] };
      }
      w.eds = [D("drawing", "j2", P)];
      return { status: 200, body: { edition: w.eds[0], job: null, already_running: false } };
    };
    await S.load();
    await stopButton(S).waitFor({ timeout: 30000 });
    await S.tick(900);
    await stopButton(S).click();
    await S.tick(3500);
    S.check(hold === "held" && (await S.state()) === "stopped", `after Stop one read is held, and the page shows the stop (state ${await S.state()}, hold ${hold})`);
    await S.ready();
    await S.press(S.button("Resume"));
    await S.tick(1500);
    S.check((await S.state()) === "drawing", `after Resume the page shows the new run (state ${await S.state()})`);
    release?.();
    await S.tick(6000);
    S.check((await S.state()) === "drawing" && (await S.page.locator('button[data-paid]:has-text("Resume")').count()) === 0, `the old answer arrives last: the page stays on the new run (state ${await S.state()})`);
    return;
  }
  // a poll asked for before Stop answers after it: "Stopping" must not go off for a moment
  let held = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  let hold = false;
  w.eds = [D("drawing", "j1", P)];
  w.read[E1] = async () => {
    const v = w.eds[0];
    if (hold && !held++) await gate;
    return v;
  };
  w.write = async () => {
    w.eds = [D("drawing", "j1", P, true)];
    return { status: 200, body: { id: E1, status: "drawing", job_id: "j1" } };
  };
  await S.load();
  await stopButton(S).waitFor({ timeout: 30000 });
  await S.tick(500);
  hold = true;
  for (let i = 0; i < 6 && !held; i++) await S.tick(500);
  S.check(held === 1, "a poll of the edition is out (asked for before Stop)");
  await S.page.evaluate(() => {
    window.__stops = [];
    new MutationObserver(() => {
      const b = [...document.querySelectorAll("main button")].find((x) => /^Stop/.test(x.innerText.trim()));
      const v = b ? b.innerText.trim() : "-";
      if (window.__stops.at(-1) !== v) window.__stops.push(v);
    }).observe(document.querySelector("main"), { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await stopButton(S).click();
  await S.tick(500);
  release();
  await S.tick(5000);
  const seen = await S.page.evaluate(() => window.__stops);
  const at = seen.findIndex((x) => /Stopping/.test(x));
  S.check(at >= 0 && seen.slice(at).every((x) => /Stopping/.test(x)), `after Stop the button says Stopping, and the poll's older answer does not take it back (it read: ${JSON.stringify(seen)})`);
}

// ---------------------------------------------------------------------------- the reader's Retry failed pages
// The reader is a second page with a paid button: page 3 of the edition could not be drawn, and "Retry failed pages" sends the resume request.
// The same promises as the book page's six buttons: one paid request at most, the button off while the request is out and while the reader does
// not know, and never "did not start" or "nothing was spent" unless the server refused.
const READER_PATH = `/books/${B}/read?edition=${E1}&page=3`;
const readerSpec = () => ({ eds: [detail(E1, "completed_with_failures", "j1", ["accepted", "accepted", "failed"])], pagesFollowEdition: true });
const retryButton = (S) => S.page.getByRole("button", { name: /^(Retry failed pages|Retrying)$/ });
const retryOn = async (S) => (await retryButton(S).count()) > 0 && !(await retryButton(S).first().isDisabled());
const retryText = async (S) => norm(await retryButton(S).first().innerText().catch(() => ""));
/**
 * The reader's Retry has the book page's press guard (ReaderPaidButton): a press under 400 ms after it settled sends nothing. The clock must run on
 * first, also when the button says ready already: right after S.load has stopped it, Playwright's clock can stand up to 400 ms back (a step that was
 * still under way sets it back), so the button says ready while the guard counts less than 400 ms and refuses the press. A real clock never goes
 * back. Then, as S.press: what arrived while the clock stood still is a move, so wait until the button says ready.
 */
const retryReady = async (S) => {
  await S.tick(500, 250);
  for (let i = 0; i < 12 && (await retryButton(S).first().getAttribute("data-paid")) !== "ready"; i++) await S.tick(250, 250);
};
/** A real mouse press at the middle of the button. */
const retryPress = async (S) => {
  const b = retryButton(S).first();
  await b.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await S.settle();
  if (await retryOn(S)) await retryReady(S); // a button that is off takes no press, and the time of a check must not run on for it
  const box = await b.boundingBox();
  if (!box) throw new Error("the button has no box");
  await S.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await S.settle();
};
/** A run is on the page: Retry is gone (the page is being drawn) and the reader's words of a check are gone. */
const readerShowsRun = async (S) => (await S.note()) === null && (await retryButton(S).count()) === 0 && /being drawn|waiting to be drawn|will appear here/.test(await S.text());

async function readerCase(S, answer) {
  const { w } = S;
  await S.load(READER_PATH, "text=Retry failed pages");
  S.check(await retryOn(S), "the reader of a page that could not be drawn offers Retry failed pages, and it is on");
  S.check((await S.text()).includes("This page could not be drawn"), "and says that the page could not be drawn");
  S.always("at most ONE paid request left the page", async () => (w.paid().length > (answer === "refusal" ? 2 : 1) ? `${w.paid().length} paid requests: ${w.paid().map((p) => p.path).join(", ")}` : null));
  S.always("what a check says is the words of lib/words.ts", async () => {
    const t = await S.note();
    return t === null || [W.loading, W.unsure, W.none].includes(t) ? null : `the note says "${t}"`;
  });
  S.always("no raw error text of the request is on the page", async () => {
    const t = await S.text();
    return new RegExp(`Internal Server Error|Failed to fetch|Could not start again|Bad gateway|connectionfailed|${escapeRe(OFFLINE_MESSAGE)}`, "i").test(t) ? "a raw error is on the page" : null;
  });
  if (answer === "refusal") S.falseWordsAllowed = true; // the server said no: "could not be resumed" is true here
  const held = async () => (await retryButton(S).count()) > 0 && !(await retryOn(S));

  if (answer === "refusal") {
    const REASON = "This edition has no pages to retry.";
    w.write = async () => ({ status: 422, body: { detail: REASON } });
    const gets0 = w.gets.length;
    await retryPress(S);
    const said = await S.eventually(async () => (await S.text()).includes(REASON));
    await S.sample("after the refusal");
    // a read of the run: any read of the edition or the list from the press to the refusal on the screen (a page of the reader is not one)
    const reads = w.gets.slice(gets0).filter((g) => (g.startsWith("/editions/") && !g.includes("/pages/")) || g === `/books/${B}/editions`);
    S.check(said, `the server's own sentence is on the page: "${REASON}"`);
    S.check(w.paid().length === 1 && /\/resume$/.test(w.paid()[0].path) && reads.length === 0, `one request, to the resume endpoint, and no read of the run (paid ${w.paid().length}, reads of the edition or the list: ${reads.length})`);
    S.check((await S.note()) === null, `no check starts after a refusal (note: ${await S.note()})`);
    S.check(await retryOn(S), "Retry failed pages is on again");
    await S.tick(1000);
    await retryPress(S);
    S.check(w.paid().length === 2, `a press after the refusal goes out again (paid ${w.paid().length})`);
    return;
  }
  if (answer === "double-click") {
    w.write = async () => ({ abort: true });
    await retryReady(S);
    const box = await retryButton(S).first().boundingBox();
    await S.page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await S.sample("after a double click");
    await S.tick(2000);
    S.check(w.paid().length === 1, `a double click sends exactly ONE request (${w.paid().length})`);
    return;
  }

  w.hold();
  w.write =
    answer === "no-answer"
      ? async () => ({ abort: true })
      : answer === "500"
        ? async () => ({ status: 500, body: { detail: "Internal Server Error" } })
        : answer === "409"
          ? async () => {
              w.starts("retry");
              return { status: 409, body: { detail: SENTENCE } };
            }
          : async () => {
              const run = w.starts("retry");
              w.down.add(run.id);
              return { status: 200, body: answerBody(run) };
            };
  await retryPress(S);
  S.check(w.paid().length === 1 && /\/resume$/.test(w.paid()[0]?.path ?? ""), `the press sends one request, to the resume endpoint (sent: ${w.paid().map((p) => p.path.replace(/[0-9a-f]{24}/g, "<id>")).join(", ") || "none"})`);
  S.check(await held(), "Retry is off while the request is out");
  await retryPress(S).catch(() => {});
  await retryPress(S).catch(() => {});
  S.check(w.paid().length === 1, `more presses while the request is out send nothing (paid requests: ${w.paid().length})`);
  await S.sample("while the request is out");
  w.release();
  await S.settle();

  if (answer === "no-answer" || answer === "500") {
    const first = await S.eventually(async () => (await S.note()) === W.unsure);
    await S.sample("after the answer that is no answer");
    S.check(first, `the words are START_UNSURE, not "did not start": "${await S.note()}"`);
    S.check(await held(), "Retry is off, and the note is what it points at");
    S.check((await retryButton(S).first().getAttribute("aria-describedby")) === "start-note", "the button that went off points at the note (aria-describedby)");
    S.check(/Retry failed pages/.test(await retryText(S)), `the button still says Retry failed pages: "${await retryText(S)}"`);
    await retryPress(S).catch(() => {});
    await S.tick(3000);
    S.check((await S.note()) === W.unsure && (await held()), "before the second look the check goes on: the same words, Retry still off");
    await S.tick(3000);
    const none = await S.eventually(async () => (await S.note()) === W.none);
    await S.sample("6 s after: the second look has ended the check");
    S.check(none, `the second look ends the check, with START_NONE: "${await S.note()}"`);
    S.check(await retryOn(S), "after the second look Retry is on again");
    S.check(w.paid().length === 1, "no second request was sent by the page itself, whatever the looks found");
    if (answer === "no-answer") {
      w.starts("retry"); // the run turns up later
      await S.tick(7000);
      const shown = await S.eventually(() => readerShowsRun(S));
      S.check(shown, `a run that turns up is shown and the words of the check are gone (note ${await S.note()})`);
      S.check((await S.alerts()).length === 0, `no alert stays after the run is found: ${JSON.stringify(await S.alerts())}`);
    }
    return;
  }
  if (answer === "409") {
    const shown = await S.eventually(() => readerShowsRun(S));
    S.check(shown, `a 409 and a run that is found: the run is shown, with no words of a check (note ${await S.note()})`);
    S.check((await S.alerts()).length === 0, `and no refusal or error stays on the page: ${JSON.stringify(await S.alerts())}`);
    await S.tick(8000);
    S.check((await S.alerts()).length === 0 && w.paid().length === 1, `8 s later still no refusal and still ONE request (${w.paid().length})`);
    return;
  }
  // accepted, and the reader cannot load the run
  const loading = await S.eventually(async () => (await S.note()) === W.loading);
  await S.sample("accepted, the reload fails");
  S.check(loading, `accepted and not loaded: START_LOADING ("The drawing has started"), not "did not start": "${await S.note()}"`);
  S.check(await held(), "Retry is off while the reader loads the run");
  await retryPress(S).catch(() => {});
  const gets0 = w.gets.length;
  await S.tick(5000);
  S.check((await S.note()) === W.loading && w.gets.slice(gets0).filter((g) => g.startsWith(`/editions/${w.eds[0].id}`) && !g.includes("/pages/")).length >= 2, "the reader asks for the run again and again (every 2 s) and goes on saying START_LOADING");
  w.down.clear();
  await S.tick(3000);
  const shown = await S.eventually(() => readerShowsRun(S));
  S.check(shown, `the run loads: it is shown and the words are gone (note ${await S.note()})`);
  S.check((await S.alerts()).length === 0 && w.paid().length === 1, `no alert, and still ONE paid request (${w.paid().length})`);
}

// ---------------------------------------------------------------------------- the reader's press guard: a stray tap after a page turn
// A tap in the right third of the stage turns the page 280 ms later (gestures.ts); page 3 could not be drawn (Retry failed pages) or was
// never drawn in a stopped edition (Resume drawing), and its button is in the middle of the stage, where the next tap of a quick reader
// lands. A press right after the button appears is refused: nothing is sent, and the line of the book page's guard (PAID_AGAIN) is under
// the button, which keeps the reader's own look (its classes) and stays on. Once it has been still for 400 ms (data-paid="ready"), one
// press sends one request, to the resume endpoint, and the line goes.
const STRAY_PATH = `/books/${B}/read?edition=${E1}&page=2`;
const straySpec = (kind) => ({
  eds: [kind === "retry" ? detail(E1, "completed_with_failures", "j1", ["accepted", "accepted", "failed"]) : detail(E1, "cancelled", "j1", ["accepted", "accepted", "pending"])],
  pagesFollowEdition: true,
});
async function strayCase(S, kind) {
  const { w, page } = S;
  const name = kind === "retry" ? "Retry failed pages" : "Resume drawing";
  const classes = kind === "retry" ? "btn btn-redpen" : "btn";
  const again = kind === "retry" ? W.againRetry : W.againResume;
  w.write = async () => ({ abort: true }); // the one press that is taken gets no answer: what follows is the other cases' business
  await S.load(STRAY_PATH, 'section[aria-label="Text of page 2"]');
  // a tap in the right third of the stage, at its middle height, on nothing that takes a press of its own
  const stage = await page.locator('[aria-roledescription="manga page"]').boundingBox();
  const at = { x: stage.x + (stage.width * 5) / 6, y: stage.y + stage.height / 2 };
  const free = await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest("button, a, input"), at);
  S.check(free, `the tap lands on the page, not on a control (${Math.round(at.x)},${Math.round(at.y)})`);
  await page.mouse.click(at.x, at.y);
  await S.tick(300); // the reader waits 280 ms for a second tap, then turns the page
  const button = page.getByRole("button", { name, exact: true });
  const shown = await S.eventually(async () => (await button.count()) === 1 && new URL(page.url()).searchParams.get("page") === "3");
  S.check(shown, `the tap turned to page 3, and its "${name}" is on the page (${page.url().replace(/^.*\/read/, "/read")})`);
  if (!shown) return;
  const look = () => button.evaluate((b) => ({ cls: b.className, off: b.disabled, dp: b.getAttribute("data-paid") }));
  const first = await look();
  S.check(first.cls === classes && !first.off && first.dp === "wait", `right after the page turn the button is the reader's own (class "${first.cls}"), on, and data-paid="${first.dp}" (wanted "${classes}", "wait")`);
  // the stray tap: a real mouse press at the middle of the button, at once
  const box = await button.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await S.settle();
  await S.sample("after the stray tap");
  const t0 = await page.evaluate(() => performance.now());
  const after = await look();
  S.check(w.paid().length === 0, `a press right after the page turn sends nothing (paid requests: ${w.paid().length})`);
  S.check((await S.text()).includes(again), `and the line "${again}" is on the page`);
  S.check(after.cls === classes && !after.off && /^(Retry failed pages|Resume drawing)$/.test(norm(await button.innerText())), `the button keeps its look and its name, and stays on (class "${after.cls}", off ${after.off})`);
  // once it has been still for 400 ms: one press, one request
  const ready = await S.ready();
  const waited = Math.round((await page.evaluate(() => performance.now())) - t0);
  S.check(ready, `the button is ready (data-paid="ready") ${waited} ms of the page's time after the refused press (400 ms after it last moved: the line under it moves it)`);
  const box2 = await button.boundingBox();
  await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await S.settle();
  await S.sample("after the second press");
  S.check(w.paid().length === 1 && /\/resume$/.test(w.paid()[0]?.path ?? ""), `the press after 400 ms sends ONE request, to the resume endpoint (sent: ${w.paid().map((p) => p.path.replace(/[0-9a-f]{24}/g, "<id>")).join(", ") || "none"})`);
  S.check(!(await S.text()).includes(again), "and the line is gone");
  await S.tick(2000);
  S.check(w.paid().length === 1, `2 s later still ONE request (${w.paid().length})`);
}

// ---------------------------------------------------------------------------- a member's page: free pages, the line, OUT OF INK
// The words are the table of the plan (step 3b, Task 6), written out here on purpose: a rewording of the page must be made in both places.
const DAY = 86_400_000;
/** The end of the day of the free pages: the next 00:00 UTC. */
const RESET = new Date((Math.floor(Date.now() / DAY) + 1) * DAY).toISOString().replace(".000", "");
const BACK = "(today|tomorrow) at \\d{1,2}:\\d{2}( am| pm)?";
/** The day ends on the reader's own today (00:00 UTC is an afternoon in Los Angeles): then nothing is "used up for today". */
const endsToday = (tz) => {
  const day = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(t);
  return day(new Date(RESET)) === day(new Date());
};
const budgetTitle = (tz) => `Free pages are used up for ${endsToday(tz) ? "now" : "today"}.`;
const FREE_CODES = {
  FREE_PAGES_OUT: { message: "You used your 10 free pages.", resets_at: null, title: "You used your 10 free pages." },
  FREE_RUN_TODAY: { message: "You can start one free manga a day, and you started one today.", resets_at: RESET, title: "You started a free manga today.", more: `You can start the next one ${BACK}\\.` },
  FREE_AGAIN_TODAY: { message: "You continued a free manga 5 times today. Try again tomorrow.", resets_at: RESET, title: "You continued a free manga 5 times today.", more: `You can continue ${BACK}\\.` },
  FREE_DAY_BUDGET: { message: "Free pages are used up for today.", resets_at: RESET, title: budgetTitle(), more: `They come back ${BACK}\\.` },
  ONE_RUN: { message: "You already have a manga being drawn. Wait until it is done, or stop it.", resets_at: null, title: "You already have a manga being drawn. Wait until it is done, or stop it." },
};
const no = (code) => ({ can_start: false, code, message: FREE_CODES[code].message, resets_at: FREE_CODES[code].resets_at });
const yes = { can_start: true, code: null, message: null, resets_at: null };
/** A reason that a later server gives and this page has no words for. */
const LATER = { can_start: false, code: "FREE_LATER_RULE", message: "New free manga start again on Monday.", resets_at: null };
/** A place where 00:00 UTC is 23:00 of the same day (all day but its last hour). */
const NEAR = "Atlantic/Cape_Verde";
const CLOSED_NOW = { can_start: false, code: null, message: null, resets_at: null };
const refuse = (code) => ({ status: 409, body: { detail: { code, message: FREE_CODES[code].message, resets_at: FREE_CODES[code].resets_at } } });
const USER = { id: "m", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null };
const member = (left = 6, more = {}) => ({ user: USER, signup: "open", making: "open", can_make: true, can_delete: true, free: { limit: 10, used: 10 - left, left, goes_on_left: 5, resets_at: RESET }, ...more });
/** A member's world. `start`: what the estimate says of a new manga. */
const memberSpec = (o = {}) => ({ me: member(o.left ?? 6, o.me), book: { owner_handle: "sample", ...o.book }, wants: o.wants ?? { low: 12, high: 24 }, start: o.start ?? (() => ({ pages: Math.min(o.left ?? 6, 24), ...yes })), eds: o.eds ?? [], canContinue: o.canContinue ?? false, ...o.world });
const A_ = "accepted", P_ = "pending", F_ = "failed", D_ = "drawing";
const mine = (status, pages, more = {}) => detail(E1, status, "j1", pages, { lane: "free", queue: null, go_on: ["queued", "understanding", "planning", "drawing"].includes(status) ? null : yes, failed_stage: status === "failed" ? "drawing" : null, ...more });
const halted = (code, resets_at = null) => ({ provider_stop: { code, at: T0, stage: "drawing", page: 5, resets_at }, failed_stage: "drawing" });
const KEPT = "You can close this page. Your place is kept.";
const CLOSED_LINE = "Making new manga is closed right now.";

/** Each state: the world, the page's state, its words, what must not be there, the paid buttons that are on the page, and the orange controls (1440 / 390 px). */
const FREE_STATES = {
  "before": { spec: memberSpec(), state: "before", paid: ["Generate manga"], orange: 1,
    has: ["Uses up to 6 of your free pages. This is a short manga of the whole book.", "Free pages cost you nothing.", /Draw with Free pages, 6 of 10 left/i, "The text of the book and pictures of its drawn pages go to MiniMax, an AI service.", 'New manga are public: once the first page is drawn, anyone can find them on this site. "Keep private" changes that.'], not: ["Change in Settings", "own key"] },
  "before-last-page": { spec: memberSpec({ left: 1 }), state: "before", paid: ["Generate manga"], orange: 1, has: ["Uses your last free page.", /Free pages, 1 of 10 left/], not: [] },
  "before-private": { spec: memberSpec({ book: { visibility: "private" } }), state: "before", paid: ["Generate manga"], orange: 1, has: ["go to MiniMax, an AI service."], not: ["New manga are public"] },
  "before-short-book": { spec: memberSpec({ wants: { low: 3, high: 5 }, start: () => ({ pages: 5, ...yes }) }), state: "before", paid: ["Generate manga"], orange: 1, has: ["Uses up to 5 of your free pages."], not: ["short manga"] },
  "one-a-day": { spec: memberSpec({ start: () => ({ pages: 6, ...no("FREE_RUN_TODAY") }) }), state: "before", paid: [], orange: 0, has: ["You started a free manga today.", new RegExp(`You can start the next one ${BACK}\\.`)], not: ["go to MiniMax", "Draw only part"] },
  "another-at-work": { spec: memberSpec({ start: () => ({ pages: 6, ...no("ONE_RUN") }) }), state: "before", paid: [], orange: 0, has: [FREE_CODES.ONE_RUN.message, "See my shelf"], not: ["go to MiniMax"] },
  "closed-while-open": { spec: memberSpec({ start: () => null }), state: "before", paid: [], orange: 0, has: [CLOSED_LINE], not: ["free pages", "Draw with"] },
  "choose": { spec: memberSpec(), state: "choose", choose: true, paid: ["Generate manga"], orange: 1, has: ["go to MiniMax, an AI service.", /Free pages, 6 of 10 left/], not: [] },
  "choose-budget": { spec: memberSpec({ start: (scope) => ({ pages: 6, ...(scope ? no("FREE_DAY_BUDGET") : yes) }) }), state: "choose", choose: true, paid: [], orange: 0, has: [budgetTitle()], not: ["OUT OF"] },
  "ink-pages": { spec: memberSpec({ left: 0, start: () => ({ pages: 0, ...no("FREE_PAGES_OUT") }) }), state: "ink", paid: [], orange: 0, ink: true, has: ["You used your 10 free pages.", "See my shelf"], not: ["own key", "Draw with"], meter: "0 of 10 free pages left" },
  "ink-day": { spec: memberSpec({ start: () => ({ pages: 6, ...no("FREE_DAY_BUDGET") }) }), state: "ink", paid: [], orange: 0, ink: true, has: [new RegExp(`${escapeRe(budgetTitle())} They come back ${BACK}\\.`), `You still have 6 free pages. We share a daily limit across everyone, and ${endsToday() ? "it is used up for now" : "today's is gone"}.`], not: [] },
  // the day ends at 23:00 for this reader, on their own today
  "ink-day-ends-today": { spec: memberSpec({ start: () => ({ pages: 6, ...no("FREE_DAY_BUDGET") }), world: { tz: NEAR } }), state: "ink", paid: [], orange: 0, ink: true, has: [new RegExp(`${escapeRe(budgetTitle(NEAR))} They come back ${endsToday(NEAR) ? "today" : "tomorrow"} at `), endsToday(NEAR) ? "and it is used up for now." : "and today's is gone."], not: [endsToday(NEAR) ? "used up for today" : "used up for now"] },
  // a code that this page does not know (a later server): its sentence, or a general one; never a page that breaks
  "code-unknown": { spec: memberSpec({ start: () => ({ pages: 6, ...LATER }) }), state: "before", paid: [], orange: 0, has: [LATER.message], not: ["go to MiniMax"] },
  "code-unknown-no-words": { spec: memberSpec({ start: () => ({ pages: 6, ...LATER, message: null }) }), state: "before", paid: [], orange: 0, has: ["This manga can't be drawn right now."], not: ["go to MiniMax"] },
  "stopped-code-unknown": { spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_], { go_on: LATER })] }), state: "stopped", paid: [], orange: 0, has: [LATER.message], not: ["Resume"] },
  "failed-no-page": { spec: memberSpec({ eds: [mine("failed", [], { has_plan: false, failed_stage: "plan", error: "Something went wrong on our side. The pages drawn so far stay. Try again later." })] }), state: "run-failed", paid: ["Try again"], orange: 1, has: ["No pages were drawn.", "omething went wrong on our side."], not: ["drawn so far stay"] },
  "line-3": { spec: memberSpec({ eds: [mine("queued", [], { has_plan: false, queue: { ahead: 3, closed: false } })] }), state: "queued", paid: [], orange: 0, stop: true, has: [`In line: 3 books ahead of yours. ${KEPT}`], not: ["Waiting to start"] },
  "line-1": { spec: memberSpec({ eds: [mine("queued", [], { has_plan: false, queue: { ahead: 1, closed: false } })] }), state: "queued", paid: [], orange: 0, stop: true, has: ["In line: 1 book ahead of yours."], not: [] },
  "line-next": { spec: memberSpec({ eds: [mine("queued", [], { has_plan: false, queue: { ahead: 0, closed: false } })] }), state: "queued", paid: [], orange: 0, stop: true, has: ["In line. Yours is next."], not: [] },
  "line-again-runner-died": { spec: memberSpec({ eds: [mine("drawing", [A_, A_, D_, P_], { queue: { ahead: 2, closed: false } })] }), state: "queued", paid: [], orange: 1, stop: true, has: ["In line: 2 books ahead of yours.", /Read the (2 )?drawn pages/], not: ["Drawing page", "Drawing now"] },
  "line-closed": { spec: memberSpec({ eds: [mine("drawing", [A_, A_, P_, P_], { queue: { ahead: 0, closed: true } })] }), state: "queued", paid: [], orange: 1, stop: true, has: [`${CLOSED_LINE} ${KEPT}`], not: ["In line:"] },
  "line-closed-own-book": { spec: memberSpec({ book: { can_make: false }, me: { can_make: false, making: "owner" }, eds: [mine("drawing", [A_, A_, P_, P_], { queue: { ahead: 0, closed: true } })] }), state: "queued", paid: [], orange: 1, stop: true, has: [`${CLOSED_LINE} ${KEPT}`], not: ["free pages"] },
  "drawing": { spec: memberSpec({ eds: [mine("drawing", [A_, A_, D_, P_])] }), state: "drawing", paid: [], orange: 1, stop: true, has: ["Drawing"], not: ["In line"] },
  "stopped-pages-out": { spec: memberSpec({ left: 0, eds: [mine("failed", [A_, A_, A_, A_, P_, P_], { ...halted("FREE_PAGES_OUT"), go_on: no("FREE_PAGES_OUT") })] }), state: "stopped", paid: [], orange: 0, has: ["Your free pages ran out after page 4. The 4 pages drawn so far stay. The other 2 wait."], not: ["Resume", "OUT OF"], meter: "0 of 10 free pages left" },
  "stopped-pages-out-none-drawn": { spec: memberSpec({ left: 0, eds: [mine("failed", [P_, P_], { ...halted("FREE_PAGES_OUT"), go_on: no("FREE_PAGES_OUT") })] }), state: "stopped", paid: [], orange: 0, ink: true, has: ["You used your 10 free pages."], not: ["after page", "Resume"] },
  "stopped-day": { spec: memberSpec({ eds: [mine("failed", [A_, A_, P_, P_], { ...halted("FREE_DAY_CAP", RESET), go_on: no("FREE_DAY_BUDGET") })] }), state: "stopped", paid: [], orange: 0, ink: true, has: [new RegExp(`${escapeRe(budgetTitle())} They come back ${BACK}\\.`), "You still have 6 free pages.", "The 2 pages drawn so far stay."], not: ["Resume"] },
  "stopped-day-over": { spec: memberSpec({ eds: [mine("failed", [A_, A_, P_, P_], { ...halted("FREE_DAY_CAP", "2026-12-18T00:00:00Z"), go_on: yes })] }), state: "stopped", paid: ["Resume drawing"], orange: 1, has: ["Free pages were used up for the day. The 2 pages drawn so far stay."], not: ["for today", "OUT OF"] },
  "stopped-not-working": { spec: memberSpec({ eds: [mine("failed", [A_, A_, P_, P_], halted("FREE_NOT_WORKING"))] }), state: "stopped", paid: ["Resume drawing"], orange: 1, has: ["PanelSummary can't draw right now. The pages drawn so far stay. Try again later."], not: ["MiniMax", "Technical detail"] },
  "stopped-by-you": { spec: memberSpec({ left: 1, eds: [mine("cancelled", [A_, P_, P_, P_])] }), state: "stopped", paid: ["Resume drawing"], orange: 1, has: ["You have 1 free page left, so Resume drawing draws 1 of the other 3."], not: [] },
  "stopped-five-times": { spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_], { go_on: no("FREE_AGAIN_TODAY") })] }), state: "stopped", paid: [], orange: 0, has: [new RegExp(`You continued a free manga 5 times today\\. You can continue ${BACK}\\. The pages drawn so far stay\\.`)], not: ["Resume"] },
  "stopped-another-at-work": { spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_], { go_on: no("ONE_RUN") })] }), state: "stopped", paid: [], orange: 0, has: [FREE_CODES.ONE_RUN.message, "See my shelf"], not: ["Resume"] },
  "stopped-closed": { spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_], { go_on: CLOSED_NOW })] }), state: "stopped", paid: [], orange: 0, has: [CLOSED_LINE], not: ["Resume"] },
  "partial": { spec: memberSpec({ eds: [mine("completed_with_failures", [A_, A_, F_])] }), state: "partial", paid: ["Retry failed pages"], orange: 1, has: ["could not be drawn", "Each page it draws uses one of your free pages."], not: [] },
  "partial-pages-out": { spec: memberSpec({ left: 0, eds: [mine("completed_with_failures", [A_, A_, F_], { go_on: no("FREE_PAGES_OUT") })] }), state: "partial", paid: [], orange: 1, has: ["could not be drawn", "You used your 10 free pages."], not: ["Retry failed pages"] },
  "failed-before-a-page": { spec: memberSpec({ eds: [mine("failed", [], { has_plan: false, failed_stage: "plan", error: null })] }), state: "run-failed", paid: ["Try again"], orange: 1, has: ["The run failed while planning the pages."], not: ["MiniMax", "Technical detail"] },
  "plan": { spec: memberSpec({ eds: [mine("awaiting_plan_review", [P_, P_, P_])] }), state: "review", paid: ["Draw the pages"], orange: 1, has: ["Uses up to 3 of your free pages. Free pages cost you nothing."], not: [] },
  "plan-pages-out": { spec: memberSpec({ left: 0, eds: [mine("awaiting_plan_review", [P_, P_, P_], { go_on: no("FREE_PAGES_OUT") })] }), state: "review", paid: [], orange: 0, has: ["You used your 10 free pages."], not: ["Draw the pages"] },
  "finished": { spec: memberSpec({ canContinue: true, eds: [mine("complete", [A_, A_, A_], { finished_at: "2026-12-18T01:00:00Z" })] }), state: "finished", beats: true, paid: ["Continue", "Draw this page again"], orange: 1, has: ["Free pages cost you nothing.", "Uses 1 of your free pages.", "Uses up to 6 of your free pages."], not: ["The estimate and the result"] },
  "finished-one-a-day": { spec: memberSpec({ canContinue: true, start: () => ({ pages: 6, ...no("FREE_RUN_TODAY") }), eds: [mine("complete", [A_, A_, A_], { go_on: no("FREE_AGAIN_TODAY") })] }), state: "finished", beats: true, paid: [], orange: 1, has: ["You started a free manga today.", "You continued a free manga 5 times today."], not: ["Draw this page again"] },
};
/** No price, no bill and no word of our MiniMax account on a member's page (the one sentence that names MiniMax says where the text goes). */
const NOT_A_MEMBERS = /\$\s?\d|\bbill\b|usage limit|credits|MiniMax (stopped|did not|was not)|the plan limit/i;
const flat = (t) => t.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
/** The controls in orange that can be pressed and are on the screen. */
const orangeOn = (S) => S.page.evaluate(() => [...document.querySelectorAll('main a[class*="primary"], main button[class*="primary"]')].filter((e) => e.getAttribute("aria-disabled") !== "true" && !e.disabled && e.getClientRects().length > 0 && getComputedStyle(e).visibility === "visible").map((e) => e.innerText.trim()));
async function freeShots(S, name) {
  if (!SHOTS) return;
  // the whole page in one screen, so the fixed bars of a phone are at its foot and cover nothing
  const size = sizeOf(S.width);
  await S.page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await S.page.setViewportSize({ width: size.width, height: Math.max(size.height, await S.page.evaluate(() => document.documentElement.scrollHeight)) });
  for (const theme of ["light", "dark"]) {
    await S.page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await S.settle();
    await S.page.screenshot({ path: join(SHOTS, `${name}-${S.width}-${theme}.png`) });
  }
  await S.page.setViewportSize(size);
}
async function freeStateCase(S, name, c) {
  await S.load();
  if (c.choose) {
    await S.page.getByRole("button", { name: "Draw only part of the book" }).click();
    await S.settle();
    await S.page.getByRole("checkbox").first().evaluate((el) => el.click());
    await S.tick(1000);
  }
  if (c.beats) await S.beats();
  await S.tick(1000);
  const t = flat(await S.text());
  S.check((await S.state()) === c.state, `the page's state is ${c.state} (${await S.state()})`);
  for (const x of c.has) S.check(x instanceof RegExp ? x.test(t) : t.includes(x), `it says ${x}`);
  for (const x of c.not) S.check(!t.includes(x), `it does not say "${x}"`);
  const wrong = NOT_A_MEMBERS.exec(t);
  S.check(!wrong, `no price and no word of our account with MiniMax${wrong ? `: "${wrong[0]}"` : ""}`);
  const paid = await S.paid();
  const names = [...new Set(paid.map((b) => c.paid.find((x) => b.text.includes(x)) ?? b.text))];
  S.check(names.length === c.paid.length && c.paid.every((x) => names.includes(x)), `the paid buttons on the page are [${c.paid.join(", ")}] (${names.join(", ") || "none"})`);
  const generate = await S.page.locator("button", { hasText: "Generate manga" }).count();
  S.check(generate === (c.paid.includes("Generate manga") ? 1 : 0), `${generate} button says Generate manga`);
  const orange = await orangeOn(S);
  S.check(orange.length === c.orange, `${c.orange} orange control${c.orange === 1 ? "" : "s"} (${orange.join(", ") || "none"})`);
  if (c.stop) S.check((await S.page.getByRole("button", { name: "Stop drawing" }).count()) === 1, "Stop drawing is there");
  if (c.ink) S.check((await S.page.evaluate(() => document.body.textContent.replace(/\s+/g, " "))).includes("OUT OF INK!"), "OUT OF INK! is drawn");
  if (c.meter) S.check((await S.page.getByRole("img", { name: c.meter }).count()) === 1, `the meter says "${c.meter}"`);
  const wide = await S.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  S.check(wide <= 0, `nothing is wider than the screen (${wide} px)`);
  await freeShots(S, name);
}

/** The person comes back to this tab. */
const comeBack = (S) => S.page.evaluate(() => (document.dispatchEvent(new Event("visibilitychange")), window.dispatchEvent(new Event("focus"))));
const asksWho = (S) => S.w.gets.filter((g) => g === "/auth/me").length;
/** What has the focus: "body" when it fell to the page, else the words of the element. */
const focused = (S) => S.page.evaluate(() => (document.activeElement === document.body || !document.activeElement ? "body" : document.activeElement.textContent.replace(/\s+/g, " ").trim()));
/** A promise and the function that ends it. */
function gate() {
  let open;
  const shut = new Promise((r) => (open = r));
  return { shut, open };
}
const topOf = async (locator) => (await locator.boundingBox())?.y ?? null;
const estimates = (S) => S.w.estimates.length;
const readsOf = (S) => S.w.gets.filter((g) => g === `/editions/${E1}`).length;
/** A press that the server refuses with `code`, although what the page knew said yes. */
const refusedFlow = (kind, code) => {
  const starts = kind === "generate" || kind === "continue";
  const status = { resume: ["cancelled", [A_, A_, P_]], retry: ["completed_with_failures", [A_, A_, F_]], approve: ["awaiting_plan_review", [P_, P_]], redraw: ["complete", [A_, A_]], continue: ["complete", [A_, A_]] }[kind];
  return {
    spec: memberSpec({ left: code === "FREE_PAGES_OUT" ? 1 : 6, canContinue: kind === "continue", eds: status ? [mine(...status)] : [] }),
    body: async (S) => {
      const { w } = S;
      w.write = async () => refuse(code);
      await S.load();
      if (kind === "redraw") await S.beats();
      await S.ready();
      const label = KINDS[kind].label;
      const asked = estimates(S);
      const read = readsOf(S);
      if (code === "FREE_PAGES_OUT") w.me = member(0);
      await S.press(S.button(label));
      const shown = await S.eventually(async () => flat(await S.text()).includes(FREE_CODES[code].title));
      await S.sample("after the refusal");
      const t = flat(await S.text());
      S.check(shown, `the answer of the press is on the page: "${FREE_CODES[code].title}"`);
      if (FREE_CODES[code].more) S.check(new RegExp(FREE_CODES[code].more).test(t), `and when it ends (${FREE_CODES[code].more})`);
      S.check((await S.button(label).count()) === 0, `${label} is gone: the reason has its place`);
      S.check((await S.alerts()).some((a) => flat(a).includes(FREE_CODES[code].title)), "it is read out (role=alert)");
      S.check((await S.note()) === null, "no words of a check: the server said no");
      S.check(w.paid().length === 1, `one paid request (${w.paid().length})`);
      const at = flat(await focused(S));
      S.check(at.includes(FREE_CODES[code].title), `the focus is on the reason, not on the page ("${at.slice(0, 60)}")`);
      await S.tick(1000);
      if (starts) S.check(kind === "generate" ? estimates(S) > asked : true, `the estimate is read again after a refused Generate (${asked} -> ${estimates(S)})`);
      else {
        S.check(readsOf(S) > read, `the edition is read again (${read} -> ${readsOf(S)})`);
        S.check(estimates(S) === asked, `the estimate is not asked: it is about a new manga (${asked} -> ${estimates(S)})`);
      }
      await freeShots(S, `refused-${kind}-${code.toLowerCase().replaceAll("_", "-")}`);
      await S.tick(20000, 1000);
      const back = (await S.button(label).count()) > 0;
      if (code === "ONE_RUN" && kind !== "approve") S.check(back, "20 s later the server no longer gives the reason: the button is back");
      else if (code !== "ONE_RUN") S.check(!back, "20 s later the forecast still differs, and the answer of the press stands");
      S.check(w.paid().length === 1, `still one paid request (${w.paid().length})`);
    },
  };
};
const FREE_FLOWS = {
  "refused/generate-one-a-day": refusedFlow("generate", "FREE_RUN_TODAY"),
  "refused/generate-pages-out": refusedFlow("generate", "FREE_PAGES_OUT"),
  "refused/generate-budget": refusedFlow("generate", "FREE_DAY_BUDGET"),
  "refused/generate-one-run": refusedFlow("generate", "ONE_RUN"),
  "refused/continue-one-a-day": refusedFlow("continue", "FREE_RUN_TODAY"),
  "refused/resume-budget": refusedFlow("resume", "FREE_DAY_BUDGET"),
  "refused/resume-five-times": refusedFlow("resume", "FREE_AGAIN_TODAY"),
  "refused/resume-one-run": refusedFlow("resume", "ONE_RUN"),
  "refused/retry-pages-out": refusedFlow("retry", "FREE_PAGES_OUT"),
  "refused/approve-budget": refusedFlow("approve", "FREE_DAY_BUDGET"),
  "refused/redraw-five-times": refusedFlow("redraw", "FREE_AGAIN_TODAY"),
  // the 409's own answer, and an edition that cannot be read right after it: the refusal is still an answer
  "refused/resume-read-down": {
    spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_])] }),
    body: async (S) => {
      S.w.write = async () => refuse("FREE_DAY_BUDGET");
      await S.load();
      await S.ready();
      S.w.down.add(E1);
      await S.press(S.button("Resume drawing"));
      S.check(await S.eventually(async () => flat(await S.text()).includes(budgetTitle())), "the refusal is shown though the edition did not answer");
      S.check((await S.note()) === null, "and no check begins");
    },
  },
  // another reason than the forecast's: the press's own is on the page
  "refused/generate-differs": {
    spec: memberSpec({}),
    body: async (S) => {
      S.w.write = async () => refuse("FREE_DAY_BUDGET");
      await S.load();
      await S.ready();
      S.w.start = () => ({ pages: 6, ...no("FREE_RUN_TODAY") });
      await S.press(S.button("Generate manga"));
      await S.tick(1500);
      const t = flat(await S.text());
      S.check(t.includes(budgetTitle()), "the 409's own answer is on the page");
      S.check(!t.includes("You started a free manga today."), "not the estimate's");
    },
  },
  // the line moves on: only its words change
  "line-moves": {
    spec: memberSpec({ eds: [mine("queued", [], { has_plan: false, queue: { ahead: 12, closed: false } })] }),
    body: async (S) => {
      await S.load();
      await S.tick(1000);
      const stop = S.page.getByRole("button", { name: "Stop drawing" });
      const at = async () => JSON.stringify([await stop.boundingBox(), await S.page.getByText(KEPT).boundingBox()]);
      const first = await at();
      for (const [q, words] of [[{ ahead: 2, closed: false }, "In line: 2 books ahead of yours."], [{ ahead: 1, closed: false }, "In line: 1 book ahead of yours."], [{ ahead: 0, closed: false }, "In line. Yours is next."], [{ ahead: 0, closed: true }, CLOSED_LINE]]) {
        S.w.put(mine("queued", [], { has_plan: false, queue: q }));
        await S.tick(2500);
        S.check(flat(await S.text()).includes(words), `the page says "${words}" by itself`);
        S.check((await at()) === first, "nothing under the line moved");
        const live = await S.page.evaluate(() => [...document.querySelectorAll('[role="status"]')].map((e) => e.textContent).join(" "));
        S.check(live.includes(words), "and it is said once in the live region");
      }
      S.w.put(mine("drawing", [D_, P_]));
      await S.tick(2500);
      S.check((await S.state()) === "drawing", "its turn: the page draws");
    },
  },
  // the day ends while the page is open: the edition is asked again, and Resume comes back
  "day-ends": {
    spec: memberSpec({ eds: [mine("failed", [A_, A_, P_], { ...halted("FREE_DAY_CAP", RESET), go_on: no("FREE_DAY_BUDGET") })] }),
    body: async (S) => {
      const soon = new Date(Date.now() + 120_000).toISOString();
      const e = S.w.eds[0];
      S.w.put({ ...e, provider_stop: { ...e.provider_stop, resets_at: soon }, go_on: { ...e.go_on, resets_at: soon } });
      await S.load();
      await S.tick(5000);
      const read = readsOf(S);
      await S.tick(20000, 1000);
      S.check((await S.button("Resume drawing").count()) === 0, "before the day ends there is no Resume drawing");
      S.check(readsOf(S) === read, `and nothing is asked again and again (${read} -> ${readsOf(S)})`);
      S.w.put({ ...S.w.eds[0], go_on: yes });
      await S.tick(180000, 1000);
      S.check((await S.button("Resume drawing").count()) === 1, "the day has ended: Resume drawing is back");
      S.check(!/are used up for/.test(flat(await S.text())), "and nothing says any more that they are used up");
      S.check(estimates(S) === 0, `the estimate was never asked (${estimates(S)})`);
    },
  },
  // ---- a code this page does not know, on an open page: the next answer has it
  "code-unknown/open-tab": {
    spec: memberSpec({ eds: [mine("cancelled", [A_, A_, P_])] }),
    body: async (S) => {
      await S.load();
      await S.tick(6000);
      S.check((await S.button("Resume drawing").count()) === 1, "Resume drawing is there");
      S.w.put({ ...S.w.eds[0], go_on: LATER });
      await comeBack(S);
      await S.tick(1000);
      S.check((await S.state()) === "stopped", `the page stands (${await S.state()})`);
      S.check(flat(await S.text()).includes(LATER.message), "and says the server's sentence");
      S.check((await S.button("Resume drawing").count()) === 0, "in the place of Resume drawing");
    },
  },
  "code-unknown/active-run": {
    spec: memberSpec({ eds: [mine("drawing", [A_, D_, P_])] }),
    body: async (S) => {
      await S.load();
      S.w.put(mine("failed", [A_, P_, P_], { ...halted("FREE_LATER_STOP"), go_on: LATER }));
      await S.tick(2500);
      S.check((await S.state()) === "stopped", `the next poll brings a stop and a reason that are new: the page stands (${await S.state()})`);
      S.check(flat(await S.text()).includes(LATER.message), "and says the server's sentence");
    },
  },
  "code-unknown/refused": {
    spec: memberSpec(),
    body: async (S) => {
      S.w.write = async () => ({ status: 409, body: { detail: LATER } });
      await S.load();
      await S.ready();
      await S.press(S.button("Generate manga"));
      S.falseWordsAllowed = true; // the server refused: nothing was started
      await S.tick(1000);
      S.check((await S.state()) === "before" && flat(await S.text()).includes(LATER.message), "a refused press with it: the page stands and says the server's sentence");
    },
  },
  // ---- the answer about section 1 comes after section 2 was chosen: it says nothing about section 2
  "late-answer": {
    spec: memberSpec(),
    body: async (S) => {
      const { w } = S;
      const late = gate();
      let hold = false;
      w.start = (scope) => ({ pages: 6, ...(scope === "s1" && w.paid().length ? no("FREE_DAY_BUDGET") : yes) });
      w.estimateAnswer = (scope) => (hold && scope === "s1" ? late.shut : null);
      w.write = async () => ((hold = true), refuse("FREE_DAY_BUDGET"));
      await S.load();
      await S.page.getByRole("button", { name: "Draw only part of the book" }).click();
      await S.settle();
      const box = (i) => S.page.getByRole("checkbox").nth(i).evaluate((el) => el.click());
      await box(0);
      await S.tick(1000);
      await S.press(S.button("Generate manga"));
      await S.tick(500);
      S.check(flat(await S.text()).includes(budgetTitle()), "section 1: refused, and the reason is in the button's place");
      await box(0);
      await box(1);
      await S.tick(1000);
      S.check((await S.button("Generate manga").count()) === 1, "section 2: Generate manga is there");
      late.open();
      await S.tick(2000);
      const t = flat(await S.text());
      S.check((await S.button("Generate manga").count()) === 1, "the late answer about section 1 takes nothing away");
      S.check(!t.includes(budgetTitle()), "and its reason is not on the page");
      S.check(t.includes("Uses up to 6 of your free pages."), "the estimate of section 2 stays");
    },
  },
  // ---- nobody says who this is, and the estimate fails: the refusal says it
  "nobody-knows-who": {
    spec: memberSpec({ world: { meDown: true, estimateAnswer: () => 503 } }),
    body: async (S) => {
      S.w.write = async () => refuse("FREE_RUN_TODAY");
      await S.load();
      await S.tick(1000);
      await S.ready();
      await S.press(S.button("Generate manga"));
      await S.tick(1000);
      S.check(flat(await S.text()).includes(FREE_CODES.FREE_RUN_TODAY.title), "the reason of the refusal is on the page");
      S.check((await S.button("Generate manga").count()) === 0, "in the place of Generate manga");
      await S.tick(20000, 1000);
      S.check((await S.button("Generate manga").count()) === 0, "20 s later it still stands");
    },
  },
  "nobody-knows-who/slow-estimate": {
    spec: memberSpec({ start: () => ({ pages: 6, ...no("FREE_RUN_TODAY") }), world: { meDown: true } }),
    body: async (S) => {
      const slow = gate();
      S.w.estimateAnswer = () => slow.shut;
      await S.load();
      for (let i = 0; i < 6; i++) {
        S.check((await S.button("Generate manga").count()) === 0, `${i / 2} s: no Generate manga while it is not known whose page this is`);
        await S.tick(500);
      }
      slow.open();
      await S.tick(500);
      S.check(flat(await S.text()).includes(FREE_CODES.FREE_RUN_TODAY.title), "the estimate says it: the reason is there");
    },
  },
  // the site owner, before the first answers: the held place is as tall as the button that takes it
  "held-place": {
    spec: {},
    body: async (S) => {
      const slow = gate();
      S.w.meDown = true;
      S.w.estimateAnswer = () => slow.shut;
      await S.load();
      const keep = S.page.getByText("Keep private", { exact: true }).first();
      await S.tick(500);
      const held = await S.page.evaluate(() => document.querySelector('main span[data-reserve="generate"]')?.getBoundingClientRect().height ?? null);
      const before = await topOf(keep);
      slow.open();
      await S.tick(500);
      const button = await S.button("Generate manga").boundingBox();
      S.check(held !== null && button && Math.abs(held - button.height) < 0.5, `the place (${held} px) is as tall as the button (${button?.height} px)`);
      S.check(before !== null && Math.abs((await topOf(keep)) - before) < 1.5, `Keep private under it stays where it is, but for 1 px of the estimate box over it (${before} -> ${await topOf(keep)})`);
    },
  },
  // ---- an estimate that never answers ends as one that failed
  "estimate-never-answers": {
    spec: memberSpec({ world: { estimateAnswer: () => "hang" } }),
    body: async (S) => {
      await S.load();
      await S.tick(21000, 1000);
      const t = flat(await S.text());
      S.check(t.includes("Uses up to 6 of your free pages.") && t.includes("Free pages cost you nothing."), "after the 20 s of a read the page says what it knows");
      S.check((await S.button("Generate manga").count()) === 1, "and Generate manga is there: the server decides at the press");
    },
  },
  // ---- an old tab: the pages were used up in another one
  "old-tab": {
    spec: memberSpec(),
    body: async (S) => {
      await S.load();
      await S.tick(6000);
      const [who, asked] = [asksWho(S), estimates(S)];
      await S.tick(20000, 1000);
      S.check(asksWho(S) === who && estimates(S) === asked, "a page that is left alone asks nothing");
      S.w.me = member(0);
      S.w.start = () => ({ pages: 0, ...no("FREE_PAGES_OUT") });
      for (let i = 0; i < 4; i++) {
        await comeBack(S);
        await S.tick(250, 250);
      }
      S.check(asksWho(S) === who + 1 && estimates(S) === asked + 1, `back on the tab, four times in a second: one question for the numbers and one for the estimate (${asksWho(S) - who}, ${estimates(S) - asked})`);
      S.check((await S.state()) === "ink" && flat(await S.text()).includes("You used your 10 free pages."), "and the page says that no page is left");
      await S.tick(6000);
      await comeBack(S);
      await S.settle();
      S.check(asksWho(S) === who + 2, "some seconds later it asks again");
    },
  },
  // a part is chosen, and the other tab started a manga: the whole book's old yes does not come back with the choice either
  "old-tab/part": {
    spec: memberSpec(),
    body: async (S) => {
      await S.load();
      await S.page.getByRole("button", { name: "Draw only part of the book" }).click();
      await S.settle();
      await S.page.getByRole("checkbox").nth(0).evaluate((el) => el.click());
      await S.tick(6000);
      S.check((await S.button("Generate manga").count()) === 1, "a section is chosen: Generate manga is there");
      S.w.start = () => ({ pages: 6, ...no("FREE_RUN_TODAY") });
      await comeBack(S);
      await S.tick(1000);
      S.check((await S.button("Generate manga").count()) === 0 && flat(await S.text()).includes(FREE_CODES.FREE_RUN_TODAY.title), "back on the tab: the reason is there");
      await S.page.getByRole("radio", { name: "The whole book" }).evaluate((el) => el.click());
      await S.tick(1000);
      S.check((await S.button("Generate manga").count()) === 0 && flat(await S.text()).includes(FREE_CODES.FREE_RUN_TODAY.title), "and for the whole book too");
    },
  },
  "old-tab/finished": {
    spec: memberSpec({ canContinue: true, eds: [mine("complete", [A_, A_], { finished_at: "2026-12-18T01:00:00Z" })] }),
    body: async (S) => {
      await S.load();
      await S.beats();
      await S.tick(6000);
      S.check((await S.button("Continue with").count()) === 1, "Continue is there");
      S.w.me = member(0);
      S.w.start = () => ({ pages: 0, ...no("FREE_PAGES_OUT") });
      S.w.put({ ...S.w.eds[0], go_on: no("FREE_PAGES_OUT") });
      await comeBack(S);
      await S.tick(1000);
      S.check((await S.paid()).length === 0, `back on the tab: no paid button is left (${(await S.paid()).map((b) => b.text).join(", ") || "none"})`);
      S.check(flat(await S.text()).includes("You used your 10 free pages."), "and the page says why");
    },
  },
  // ---- making is closed: nothing is asked while nobody comes back
  "closed-is-quiet": {
    spec: memberSpec({ canContinue: true, start: () => null, eds: [mine("complete", [A_, A_], { go_on: CLOSED_NOW, finished_at: "2026-12-18T01:00:00Z" })] }),
    body: async (S) => {
      await S.load();
      await S.beats();
      await S.tick(6000);
      const [read, asked] = [readsOf(S), estimates(S)];
      await S.tick(60000, 1000);
      S.check(readsOf(S) === read && estimates(S) === asked, `a finished manga, 60 s: no question (edition ${readsOf(S) - read}, estimate ${estimates(S) - asked})`);
      S.w.start = () => ({ pages: 6, ...yes });
      S.w.put({ ...S.w.eds[0], go_on: yes });
      await comeBack(S);
      await S.tick(1000);
      S.check((await S.button("Draw this page again").count()) === 1 && (await S.button("Continue with").count()) === 1, "making is open again and the person comes back: the buttons are back");
    },
  },
  "closed-is-quiet/before": {
    spec: memberSpec({ start: () => null }),
    body: async (S) => {
      await S.load();
      await S.tick(6000);
      const asked = estimates(S);
      await S.tick(60000, 1000);
      S.check(estimates(S) === asked, `before a drawing, 60 s: no question (${estimates(S) - asked})`);
      S.w.start = () => ({ pages: 6, ...yes });
      await comeBack(S);
      await S.tick(1000);
      S.check((await S.button("Generate manga").count()) === 1, "the person comes back: Generate manga is there");
    },
  },
  // ---- Continue, while its estimate is on its way: off, and it says why
  "continue-checks": {
    spec: memberSpec({ canContinue: true, eds: [mine("complete", [A_, A_], { finished_at: "2026-12-18T01:00:00Z" })] }),
    body: async (S) => {
      const slow = gate();
      S.w.estimateAnswer = () => slow.shut;
      await S.load();
      await S.tick(1000);
      const b = S.button("Continue with");
      const at = await topOf(b);
      S.check((await b.getAttribute("aria-disabled")) === "true", "Continue is off");
      S.check(flat(await S.text()).includes("Checking your free pages."), "and the card says what it waits for");
      slow.open();
      await S.tick(1000);
      S.check((await b.getAttribute("aria-disabled")) !== "true" && !flat(await S.text()).includes("Checking your free pages."), "the estimate is here: Continue is on");
      S.check(Math.abs((await topOf(b)) - at) < 0.5, `and it did not move (${at} -> ${await topOf(b)})`);
    },
  },
  // ---- a member on the book of somebody else: no question about their free pages
  "book-of-another": {
    spec: memberSpec({ book: { owner_handle: "other", mine: false, can_edit: false, can_make: false, can_see_source: false }, eds: [{ ...mine("complete", [A_, A_], { finished_at: "2026-12-18T01:00:00Z" }), lane: undefined }] }),
    body: async (S) => {
      await S.load("/privacy", "main");
      await S.page.waitForFunction(() => !!window.next?.router);
      await S.settle();
      const who = asksWho(S);
      await S.page.evaluate((to) => window.next.router.push(to), `/books/${B}`);
      S.check(await S.eventually(async () => (await S.tick(250, 250), (await S.page.locator('main[data-page="visitor"]').count()) === 1), 60000), "the page of a book of somebody else is there");
      await S.tick(3000);
      await comeBack(S);
      await S.tick(1000);
      S.check(asksWho(S) === who, `opened from the app: who is signed in is not asked again (${asksWho(S) - who} more)`);
    },
  },
  // the site owner: none of it, and one question about who is signed in
  "site-owner": {
    spec: { eds: [detail(E1, "cancelled", "j1", ["accepted", "accepted", "pending"], { lane: "owner", go_on: null, queue: null })] },
    body: async (S) => {
      await S.load();
      await S.tick(3000);
      const t = flat(await S.text());
      S.check(!/free (page|manga)|OUT OF|Draw with|In line/i.test(t), "no word of free pages");
      S.check((await S.button("Resume drawing").count()) === 1, "Resume drawing is there");
      S.check(S.w.gets.filter((g) => g === "/auth/me").length <= 2, `the page does not ask for free pages (${S.w.gets.filter((g) => g === "/auth/me").length} questions; two in a development build)`);
    },
  },
};

// ---------------------------------------------------------------------------- the list of cases to run
const jobs = [];
const add = (label, spec, width, body) => wanted(label.split(" ")[0] === "estimate" ? "estimate" : label.split(" ")[0], label) && jobs.push({ label: `${label} @${width}`, spec, width, body });
for (const width of WIDTHS) {
  for (const name of [...new Set(only)]) {
    if (name === "press") for (const k of Object.keys(KINDS)) for (const a of answersFor(k)) add(`press ${k}/${a}`, kindSpec(k), width, (S) => pressCase(S, k, a));
    if (name === "once") for (const k of Object.keys(KINDS)) for (const how of ["double-click", "enter-held", "space-twice"]) add(`once ${k}/${how}`, kindSpec(k), width, (S) => onceCase(S, k, how));
    if (name === "refusal") for (const k of Object.keys(KINDS)) add(`refusal ${k}`, kindSpec(k), width, (S) => refusalCase(S, k));
    if (name === "stop") {
      for (const which of ["refused", "no-answer", "accepted-reload-fails", "accepted-late", "review-accepted-reload-fails", "half", "elsewhere-accepted", "elsewhere-404", "elsewhere-503"]) add(`stop ${which}`, {}, width, (S) => stopCase(S, which));
      for (const v of ["retry", "resume", "redraw", "continue", "approve"]) add(`stop then ${v}`, {}, width, (S) => staleStopCase(S, v));
    }
    if (name === "editions") for (const which of ["fails", "500", "hang", "still-down", "found"]) add(`editions ${which}`, {}, width, (S) => editionsCase(S, which));
    if (name === "second-tab") for (const which of ["part-shown", "part-unreadable", "editions-unreadable"]) add(`second-tab ${which}`, { canContinue: true }, width, (S) => secondTabCase(S, which));
    if (name === "phone" && width <= 820) for (const which of ["generate", "generate-limit", "review"]) add(`phone ${which}`, {}, width, (S) => phoneBarCase(S, which));
    if (name === "estimate") add("estimate after Continue", {}, width, (S) => estimateCase(S));
    if (name === "late-read") for (const which of ["after-resume", "poll-before-stop"]) add(`late-read ${which}`, {}, width, (S) => lateReadCase(S, which));
    if (name === "free") {
      for (const [state, c] of Object.entries(FREE_STATES)) add(`free state/${state}`, c.spec, width, (S) => freeStateCase(S, state, c));
      for (const [flow, c] of Object.entries(FREE_FLOWS)) add(`free ${flow}`, c.spec, width, c.body);
    }
    if (name === "reader") {
      for (const a of ["no-answer", "500", "409", "accepted-reload-fails", "refusal", "double-click"]) add(`reader retry/${a}`, readerSpec(), width, (S) => readerCase(S, a));
      for (const kind of ["retry", "resume"]) add(`reader stray-tap/${kind}`, straySpec(kind), width, (S) => strayCase(S, kind));
    }
  }
}

const started = Date.now();
const done = [];
await orderedPool(
  jobs,
  JOBS,
  (j) => runCase(j.label, j.spec, j.width, j.body),
  (r) => {
    done.push(r);
    for (const [ok, msg] of r.lines) console.log(`${ok ? "ok  " : "FAIL"} ${r.label}: ${msg}`);
  },
);
ALL.push(...done);
await browser.close();

const lines = done.flatMap((r) => r.lines);
// the run's own promises
const results = [...lines];
results.push([jobs.length > 0, `${jobs.length} cases ran (${(((Date.now() - started) / 1000) | 0)} s)`]);
results.push([unfaked.length === 0, `every request of the API had a fake answer${unfaked.length ? ": " + [...new Set(unfaked)].join(", ") : ""}`]);
results.push([strays.length === 0, `no write left the browser except as a fake's answer (${writesAnswered.n} writes answered by fakes, none continued)`]);
const bad = results.filter(([ok]) => !ok);
for (const [ok, msg] of results.slice(lines.length)) console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
const good = results.length - bad.length;
console.log(`\n${bad.length || lines.length === 0 ? "FAILED" : "PASSED"}: ${good} ok, ${bad.length + (lines.length === 0 ? 1 : 0)} failed. Screenshots: ${OUT}`);
process.exit(bad.length || lines.length === 0 ? 1 : 0);
