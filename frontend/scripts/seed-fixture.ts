/**
 * Seed the disposable fixture database for frontend work.
 *
 *   export _ZO_DOCTOR=0
 *   export SEED_BOOKS_DIR=<folder with the three PDFs below>
 *   # from the repository root:
 *   apps/agent-worker/node_modules/.bin/tsx frontend/scripts/seed-fixture.ts \
 *     --storage <dir> [--state drawing|drawing-start|done|cancelled|complete|provider-stop|review|failed|empty|feed|free-...] [--with-unreadable] [--with-reading] [--with-visitor-books] [--with-saves] [--new-writer]
 *
 * SEED_BOOKS_DIR (required for every state but "empty", which writes no book): the folder that holds the three PDFs the
 * fixture parses, by these names: happy-prince-and-other-tales.pdf, civil-disobedience.pdf, happy-prince-two-tales.pdf
 * (the public-domain texts, made into PDFs outside this repository). The seed stops with one line when the variable is
 * not set or a file is not there.
 *
 * What it writes (the database ps_frontend_fixture, on mongodb://127.0.0.1:27018 (the first stack) or, with
 * SEED_MONGODB_URL=mongodb://127.0.0.1:27019, the second stack; the Python side refuses any other address, before it
 * connects):
 * - "The Happy Prince and Other Tales" (the real PDF, parsed by the backend's
 *   own parser) with one edition of 8 planned pages: pages 1-6 accepted
 *   (rendered now by @panelsummary/manga-render from its Happy Prince
 *   fixture), page 7 failed with a reason, page 8 pending.
 * - "Civil Disobedience", parsed, with no edition yet.
 * - with --with-unreadable, a third book "jataka-tales-scan.pdf" (a PDF with no text layer): its
 *   status is "failed" with the backend's own reading error, and it has no edition. It is the one private book.
 * - with --with-reading, a book "happy-prince-two-tales.pdf" still being read: status "parsing", its parse job running under a
 *   far-future lease (a job runner never adopts it), no source, no edition. The book page shows "Reading the PDF".
 * - with --with-visitor-books, two more books for scripts/look/visitor-check.mjs, each with its own source, parse job, edition,
 *   generate job and pages (copies of the Happy Prince run, so they show the same state as that book, with new ids):
 *   "Private Fixture Tales" (private, with an edition and a job: its book, edition, job and reader addresses must be a 404 for
 *   everyone but Sample Owner) and "Stopped Fixture Tales" (public, its run stopped by the model service: failed edition with a
 *   provider_stop, pages 1-6 drawn, 7 and 8 never tried). Their PDFs are the Happy Prince file with a few bytes added, so the
 *   hash differs (a person holds one book per PDF). Not combined with --state empty.
 * - with --with-saves, each of the three people has saved every public manga of the others that has its first page: the shelf's second
 *   row. With --state free-out all three have one, for in that state Sample Writer has made a manga too.
 * - with --new-writer, Sample Writer has never been here: the app asks them for their handle, as after a first sign-in.
 *
 * The fixture's source references (units u01..u12 on pages 1..6) are
 * re-pointed at the real PDF: each fixture unit is matched to the PDF page
 * that shares the most word 4-grams with the lines quoted from it, and to
 * the parsed unit that covers that page.
 *
 * Start the backend with STORAGE_DIR=<dir> so it can serve the PDF pages.
 * --state drawing   (default) edition still drawing, job running
 * --state done      edition completed_with_failures, coverage computed
 * --state cancelled edition cancelled part-way
 * --state complete  the plan cut to the 6 pages the fixture can render, all accepted: edition
 *                   complete, job succeeded, coverage computed
 * --state provider-stop  edition failed with provider_stop PROVIDER_LIMIT while drawing page 7:
 *                   pages 1-6 accepted, 7 and 8 pending (never tried), job failed
 * --state drawing-start  edition drawing, no page drawn yet: pages 1-4 drawing (four at once), 5-8
 *                   pending. Reseed --state drawing while the book page is open to see page 1 arrive.
 * --state review    the plan waits for review (plan review on): edition awaiting_plan_review, all 8
 *                   pages pending, the generate job succeeded after the plan. Nothing is drawn.
 * --state failed    the run failed before any page: the understanding step failed twice (as the job runner records a
 *                   crash: "RuntimeError: understanding failed after 2 attempts: ..."), no plan, no pages, job failed
 * --state empty     no books at all: the empty shelf (not combined with --with-unreadable)
 * --state feed      a feed to look at: the state "done", and beside Happy Prince eleven more public manga by four people (the three below and
 *                   "Sample Maker", who has no session), one of them with one page only. Sample Reader saved three. Sample Writer also has a
 *                   private one and one that the site owner hid. Their pages are those of the two saved runs in scripts/fixtures/replays, a
 *                   few of them for each manga (FEED), drawn now by the renderer
 *
 * A member's free pages (the stack must run with MAKING=open, as ./start.sh does; signInAs(context, "writer")). Sample Writer's own books are
 * "Writer Fixture Essay" (not drawn) and "Writer Fixture Tales" (a copy of the Happy Prince run, drawn with free pages):
 * --state free-ready    the essay can be drawn: 10 of 10 free pages left
 * --state free-queued   the essay waits in line behind Sample Owner's Happy Prince, which is being drawn (as in the state "drawing")
 * --state free-out      0 of 10 left: the tales are done (6 pages), the essay can't be drawn (OUT OF INK)
 * --state free-out-mid  the tales stopped at page 7, when the free pages were used up
 * --state free-day      everybody's money of the day is used up: the tales stopped at page 7 for it, the essay can't be drawn today, and 4 of 10
 *                       are left. It ends at the next 00:00 UTC, as on the real site
 *
 * A run "at work" belongs to its lane and has a lease of LEASE_HOURS, so no job runner takes it up while somebody looks at it. The lease ends,
 * else the run would keep the free lane closed on this database for good (backend/app/lanes.py). After it, the runner of the stack goes on
 * with the run: the fixture stack has the replay worker (scripts/look/README.md), so that costs nothing.
 *
 * Every book belongs to Sample Owner but the writer's two; all are public except the unreadable scan. A book whose first page is drawn is in
 * the feed, as the server puts it there; of the others only their makers and the site owner know.
 *
 * Every run wipes its collections first (what is counted of free pages too) and uses stable ids, so a state replaces the
 * previous one and URLs survive a reseed. Nothing here calls a model.
 *
 * Every run (also "empty") also writes three signed-in people, "Sample Owner" (role owner, handle sample_owner),
 * "Sample Reader" (role member, handle sample) and "Sample Writer" (role member, handle writer; owns a book in the free states only), a session
 * for each, and the three cookie tokens to .dev/fixture-sessions.json at the repository root:
 * {"cookie": "ps_session", "owner": "<token>", "member": "<token>", "writer": "<token>"}
 * (mode 600, git-ignored; the same tokens on every reseed while the file holds all three people; the tokens are never printed). scripts/look/session.mjs reads it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isAcceptable, renderPage } from "../../packages/manga-render/src/index.ts";
import type { MangaPageSpec, SourceRef } from "../../packages/manga-render/src/contracts.ts";
import { BOOK, PAGES, PLAN, UNDERSTANDING } from "../../packages/manga-render/test/fixtures/happy-prince.ts";

const REPO = path.resolve(__dirname, "../..");
const PYTHON = path.join(REPO, "backend/.venv/bin/python");
const HELPER = path.join(__dirname, "seed_fixture_db.py");
/** The three PDFs the fixture parses, by file name, in the folder SEED_BOOKS_DIR. */
const BOOK_FILES = { prince: "happy-prince-and-other-tales.pdf", civil: "civil-disobedience.pdf", twoTales: "happy-prince-two-tales.pdf" } as const;

/** The book of the installed sample, for the state "feed". */
const ANDERSEN_PDF = path.join(REPO, "backend/samples/andersen/andersen-four-tales.pdf");

/** The paths of the three PDFs, from SEED_BOOKS_DIR. Stops the seed with one line when the variable is unset or a file is missing. */
function bookPaths(): Record<keyof typeof BOOK_FILES, string> {
  const names = Object.values(BOOK_FILES).join(", ");
  const dir = process.env.SEED_BOOKS_DIR;
  if (!dir) {
    console.error(`seed-fixture: set SEED_BOOKS_DIR to the folder that holds ${names}`);
    process.exit(2);
  }
  const paths = Object.fromEntries(Object.entries(BOOK_FILES).map(([k, f]) => [k, path.resolve(dir, f)])) as Record<keyof typeof BOOK_FILES, string>;
  const missing = Object.values(paths).filter((f) => !existsSync(f));
  if (missing.length) {
    console.error(`seed-fixture: SEED_BOOKS_DIR must hold ${names}; not found: ${missing.map((f) => path.basename(f)).join(", ")} (in ${path.resolve(dir)})`);
    process.exit(2);
  }
  return paths;
}

const STATES = ["drawing", "drawing-start", "done", "cancelled", "complete", "provider-stop", "review", "failed", "empty"] as const;
type State = (typeof STATES)[number];
/** The states of a member with free pages, and the state of Sample Owner's own manga in each. */
const FREE_STATES = { "free-ready": "done", "free-queued": "drawing", "free-out": "complete", "free-out-mid": "done", "free-day": "done" } as const satisfies Record<string, State>;
type FreeState = keyof typeof FREE_STATES;
const isFree = (state: string): state is FreeState => Object.hasOwn(FREE_STATES, state);

/** The sample people's ids (SAMPLE_IDS and MAKER_ID in seed_fixture_db.py). */
const OWNER_ID = "5a3b00000000000000000001";
const READER_ID = "5a3b00000000000000000002";
const WRITER_ID = "5a3b00000000000000000003";
const MAKER_ID = "5a3b00000000000000000004";

/** The manga of the state "feed", newest first. `pages`: the first and the last page of the saved run that it takes. */
const FEED: { title: string; maker: string; run: keyof typeof RUNS; pages: [number, number]; is?: "private" | "hidden"; saved?: true }[] = [
  { title: "The Emperor's New Clothes", maker: WRITER_ID, run: "andersen-18", pages: [1, 6], saved: true },
  { title: "A Christmas Tree in a Match", maker: WRITER_ID, run: "andersen-18", pages: [17, 18] },
  { title: "The Nightingale and the Rose", maker: MAKER_ID, run: "happy-prince-two-tales", pages: [15, 22], saved: true },
  { title: "The Little Match Girl", maker: OWNER_ID, run: "andersen-18", pages: [15, 18], saved: true },
  { title: "The Real Princess", maker: READER_ID, run: "andersen-18", pages: [13, 14] },
  { title: "The Window of the Seamstress", maker: WRITER_ID, run: "happy-prince-two-tales", pages: [5, 6], is: "private" },
  { title: "The Swineherd", maker: MAKER_ID, run: "andersen-18", pages: [7, 12] },
  { title: "The Garret", maker: WRITER_ID, run: "happy-prince-two-tales", pages: [7, 8], is: "hidden" },
  { title: "The Happy Prince and the Swallow", maker: WRITER_ID, run: "happy-prince-two-tales", pages: [1, 14] },
  { title: "Twenty Mattresses", maker: READER_ID, run: "andersen-18", pages: [14, 14] },
  { title: "Two Looms and No Cloth", maker: MAKER_ID, run: "andersen-18", pages: [2, 4] },
  { title: "The Pot That Sang", maker: OWNER_ID, run: "andersen-18", pages: [10, 12] },
  { title: "One Red Rose", maker: MAKER_ID, run: "happy-prince-two-tales", pages: [19, 21] },
];
/** The author of each saved run's book. */
const RUNS = { "andersen-18": "Hans Christian Andersen", "happy-prince-two-tales": "Oscar Wilde" } as const;
/** How long a seeded run "at work" is left alone by a job runner. */
const LEASE_HOURS = 2;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Stable 24-hex ids so URLs survive a reseed. */
function oid(name: string): string {
  return createHash("sha1").update(`ps-frontend-fixture:${name}`).digest("hex").slice(0, 24);
}

function sha(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** A step of the Python helper takes about a second; one that is still running after this long is killed and named in the error, so a hang cannot stay silent. */
const PYTHON_LIMIT_MS = 60_000;

function python(args: string[], input?: string): string {
  const run = spawnSync(PYTHON, [HELPER, ...args], {
    cwd: path.join(REPO, "backend"),
    input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: PYTHON_LIMIT_MS,
    killSignal: "SIGKILL",
    env: { ...process.env, MONGODB_URL: process.env.SEED_MONGODB_URL ?? "mongodb://127.0.0.1:27018", DB_NAME: process.env.SEED_DB_NAME ?? "ps_frontend_fixture" },
  });
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw new Error(`seed_fixture_db.py ${args[0]} did not finish in ${PYTHON_LIMIT_MS / 1000} s (killed)`);
  if (run.status !== 0) throw new Error(`seed_fixture_db.py ${args[0]} failed:\n${run.stderr}`);
  return run.stdout;
}

/** One page of a saved plan. */
interface PlannedPage {
  page_number: number;
  section_id: string;
  beat: string;
  claims: string[];
  units: string[];
}
interface ParsedUnit {
  id: string;
  section_id: string;
  page_start: number;
  page_end: number;
  word_count: number;
  text: string;
}
interface ParsedSection {
  id: string;
  title: string;
  page_start: number;
  page_end: number;
  word_count: number;
  unit_ids: string[];
}
interface Parsed {
  source: {
    parser: string;
    page_count: number;
    title: string;
    author: string;
    sections: ParsedSection[];
    units: ParsedUnit[];
    word_count: number;
    content_hash: string;
  };
  page_texts: string[];
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

function shingles(s: string, n = 4): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}

// ---------------------------------------------------------------------------
// The two pages past the renderer fixture (page 7 fails, page 8 is pending).
// ---------------------------------------------------------------------------

const EXTRA_UNITS: Record<string, string> = {
  u13: "In the square below there stands a little match-girl. She has let her matches fall in the gutter",
  u14: "You are blind now, so I will stay with you always",
  u15: "said the Mathematical Master, \"you have never seen one.\"",
};

const EXTRA_CLAIMS = [
  { id: "c13", section_id: "s5", kind: "event", importance: "core", text: "The Prince gives his second sapphire eye to a little match-girl and is left blind.", unit: "u13" },
  { id: "c14", section_id: "s5", kind: "decision", importance: "core", text: "The Swallow gives up Egypt to stay with the blind Prince.", unit: "u14" },
  { id: "c15", section_id: "s1", kind: "fact", importance: "detail", text: "The Mathematical Master disapproves of the Charity Children dreaming of angels.", unit: "u15" },
];

const EXTRA_PLAN_PAGES = [
  { page_number: 7, section_id: "s5", beat: "The Prince gives his last eye to a little match-girl and is left blind.", claims: ["c13"], cast: ["prince", "swallow"], locations: ["square"], units: ["u13"], page_turn_hook: false },
  { page_number: 8, section_id: "s5", beat: "The Swallow decides to stay with the blind Prince instead of flying south.", claims: ["c14"], cast: ["swallow", "prince"], locations: ["square"], units: ["u14"], page_turn_hook: true },
];

const OMITTED = [{ claim: "c15", reason: "A side remark about the Charity Children; it does not move the story, so it was left out to keep the chapter tight." }];

// ---------------------------------------------------------------------------

function main() {
  const storage = arg("storage");
  if (!storage) throw new Error("--storage <dir> is required (the backend's STORAGE_DIR)");
  const asked = arg("state") ?? "drawing";
  const free = isFree(asked) ? asked : null;
  const feed = asked === "feed";
  const state: State = free ? FREE_STATES[free] : feed ? "done" : (asked as State);
  if (!(STATES as readonly string[]).includes(state)) throw new Error(`unknown --state ${asked} (one of ${[...STATES, "feed", ...Object.keys(FREE_STATES)].join(", ")})`);
  const people = { writer: { ...(process.argv.includes("--new-writer") ? { welcomed: false } : {}), ...(free === "free-out" || free === "free-out-mid" ? { free_pages_used: 10 } : free === "free-day" ? { free_pages_used: 6 } : {}) } };
  const withUnreadable = process.argv.includes("--with-unreadable");
  const withReading = process.argv.includes("--with-reading");
  const withVisitorBooks = process.argv.includes("--with-visitor-books");
  const withSaves = process.argv.includes("--with-saves");
  if (state === "empty") {
    if (withUnreadable || withReading || withVisitorBooks || withSaves) throw new Error("--state empty writes no books; leave out --with-unreadable, --with-reading, --with-visitor-books and --with-saves");
    // the collections are wiped and nothing is written: the empty shelf
    const out = JSON.parse(python(["insert"], JSON.stringify({ storage_dir: path.resolve(storage), books: [], people })));
    console.log(JSON.stringify({ ...out, state }, null, 2));
    return;
  }

  const { prince: HAPPY_PRINCE_PDF, civil: CIVIL_PDF, twoTales: TWO_TALES_PDF } = bookPaths();
  // "complete" is the book as the fixture can really draw it: the 6 rendered pages, no page 7 or 8.
  const sixPagesOnly = state === "complete";
  const prince = JSON.parse(python(["parse", HAPPY_PRINCE_PDF])) as Parsed;
  const civil = JSON.parse(python(["parse", CIVIL_PDF])) as Parsed;

  // --- 1. match fixture units to real PDF pages -----------------------------
  const tale = prince.source.sections[0]; // "The Happy Prince", pages 3-16
  const probes = new Map<string, string[]>();
  const addProbe = (unit: string | undefined, text: string) => {
    if (!unit) return;
    probes.set(unit, [...(probes.get(unit) ?? []), text]);
  };
  for (const page of PAGES) {
    for (const panel of page.panels) {
      for (const t of panel.text) if (t.source && (t.fidelity === "quote" || t.fidelity === "paraphrase")) addProbe(t.source.unit, t.text);
    }
  }
  for (const [unit, text] of Object.entries(EXTRA_UNITS)) addProbe(unit, text);

  const pageShingles = prince.page_texts.map((t) => shingles(t));
  const unitPage = new Map<string, number>();
  for (const [unit, texts] of probes) {
    const probe = shingles(texts.join(" \n "));
    let best = -1;
    let bestScore = 0;
    for (let p = tale.page_start; p <= tale.page_end; p++) {
      let score = 0;
      for (const s of probe) if (pageShingles[p - 1].has(s)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
    if (best > 0) unitPage.set(unit, best);
  }
  // units nobody quotes (u02 is only dramatized) take the page of their neighbour
  const allUnits = [...new Set([...UNDERSTANDING.sections.flatMap((s) => s.units), ...Object.keys(EXTRA_UNITS)])].sort();
  for (const u of allUnits) {
    if (unitPage.has(u)) continue;
    const i = allUnits.indexOf(u);
    const prev = allUnits.slice(0, i).reverse().find((x) => unitPage.has(x));
    const next = allUnits.slice(i + 1).find((x) => unitPage.has(x));
    unitPage.set(u, unitPage.get(prev ?? next ?? "") ?? tale.page_start);
  }
  const realUnit = (page: number) =>
    prince.source.units.find((u) => u.section_id === tale.id && u.page_start <= page && page <= u.page_end)?.id ?? tale.unit_ids[0];
  const remap = (ref: SourceRef): SourceRef => {
    const page = unitPage.get(ref.unit) ?? ref.page;
    return { unit: realUnit(page), page };
  };
  const remapUnitId = (unit: string) => realUnit(unitPage.get(unit) ?? tale.page_start);

  // --- 2. understanding + plan with real source refs ------------------------
  const understanding = structuredClone(UNDERSTANDING) as unknown as Record<string, unknown> & {
    sections: { id: string; title: string; summary: string; units: string[] }[];
    claims: { id: string; section_id: string; kind: string; importance: string; text: string; source: SourceRef[] }[];
  };
  if (!sixPagesOnly) {
    understanding.sections.push({ id: "s5", title: "The Second Eye", summary: "The Prince gives his last eye away and the Swallow stays with him.", units: ["u13", "u14"] });
    for (const c of EXTRA_CLAIMS) {
      const { unit, ...claim } = c;
      understanding.claims.push({ ...claim, source: [{ unit, page: 0 }] });
    }
  }
  understanding.claims = understanding.claims.map((c) => ({ ...c, source: c.source.map(remap) }));
  understanding.sections = understanding.sections.map((s) => ({ ...s, units: [...new Set(s.units.map(remapUnitId))] }));

  const pageTotal = sixPagesOnly ? PLAN.pages.length : PLAN.pages.length + EXTRA_PLAN_PAGES.length;
  const plan = {
    ...structuredClone(PLAN),
    pages: [...structuredClone(PLAN.pages), ...(sixPagesOnly ? [] : EXTRA_PLAN_PAGES)].map((p) => ({ ...p, units: [...new Set(p.units.map(remapUnitId))] })),
    omitted: sixPagesOnly ? [] : OMITTED,
    page_budget: { min: 6, max: 10, chosen: pageTotal },
  };

  // --- 3. render the six fixture pages --------------------------------------
  const specs: MangaPageSpec[] = PAGES.map((page) => {
    const spec = structuredClone(page);
    for (const panel of spec.panels) {
      panel.source = panel.source.map(remap);
      for (const t of panel.text) if (t.source) t.source = remap(t.source);
    }
    return spec;
  });
  const rendered = specs.map((spec) => {
    const result = renderPage(spec, BOOK, { idPrefix: `pg${spec.page_number}-` });
    if (!isAcceptable(result)) {
      const errors = result.issues.filter((i) => i.severity === "error");
      throw new Error(`fixture page ${spec.page_number} does not render cleanly: ${JSON.stringify(errors)}`);
    }
    return { spec, result };
  });

  // --- 4. documents ----------------------------------------------------------
  const princeBookId = oid("book:happy-prince");
  const civilBookId = oid("book:civil-disobedience");
  const editionId = oid("edition:happy-prince:1");
  const genJobId = oid("job:generate:happy-prince:1");
  const understandingId = oid("artifact:understanding");
  const planId = oid("artifact:plan");
  const minutes = (m: number) => ({ $ago: m * 60 });

  const receipt = (goal: string, runId: string, input: number, output: number, ms: number, ok = true) => ({
    goal_type: goal,
    run_id: runId,
    state: ok ? "SUCCEEDED" : "FAILED",
    provider: "minimax",
    model: "MiniMax-M3",
    thinking: "low",
    skill: goal === "MANGA_PAGE" ? "manga-page" : goal === "ADAPTATION_PLAN" ? "adaptation-plan" : "book-understanding",
    tokens: { input, output, cache_read: Math.round(input * 0.4), cache_write: 0 },
    cost_usd: 0,
    latency_ms: ms,
    turns: ok ? 4 : 9,
    submits: ok ? 1 : 3,
    tool_calls: ok ? 3 : 8,
    text_fallback_used: false,
    stop_reason: ok ? "submitted" : "max_submits",
    error: ok ? null : { code: "MAX_SUBMITS", message: "The page was rejected on every submit." },
    at: minutes(20),
  });

  const understandingReceipt = receipt("BOOK_UNDERSTANDING", `${editionId}-understanding-a1`, 48210, 7304, 96000);
  const planReceipt = receipt("ADAPTATION_PLAN", `${editionId}-plan-a1`, 31877, 3905, 51000);

  const failedError = {
    code: "MAX_SUBMITS",
    message:
      "The match-girl's line did not fit its balloon in panel 3, and the shortened version left the page without the moment the Prince goes blind.",
  };
  const cancelled = state === "cancelled";
  const done = state === "done";
  const complete = state === "complete";
  const providerStop = state === "provider-stop";
  // review: the run stopped after the plan, to be approved; drawing-start: the drawing began, no page is drawn yet
  const review = state === "review";
  const drawingStart = state === "drawing-start";
  const notDrawnYet = review || drawingStart;
  // failed: nothing came of the run, not even a plan
  const runFailed = state === "failed";
  const runError =
    "RuntimeError: understanding failed after 2 attempts: the book understanding did not pass the checks: section s3 has no claims.";
  // The provider's refusal, as the job runner records it (backend/app/jobs/generate.py, provider_stop_detail).
  const providerMessage = "usage limit exceeded (2056)";
  const providerReason = `MiniMax refused the request: ${providerMessage}. Nothing more was sent. Resume when the limit resets or after you add credits.`;

  const drawnPageDocs = [
    ...rendered.map(({ spec, result }, i) => ({
      _id: oid(`page:${spec.page_number}`),
      edition_id: editionId,
      page_number: spec.page_number,
      section_id: spec.section_id,
      beat: plan.pages[i].beat,
      claims: plan.pages[i].claims,
      units: plan.pages[i].units,
      status: "accepted",
      attempts: spec.page_number === 3 ? 2 : 1,
      spec,
      svg: result.svg,
      svg_hash: result.svg_hash,
      renderer_version: result.renderer_version,
      panels: result.panels,
      texts: result.texts,
      warnings: result.issues.filter((x) => x.severity === "warning"),
      receipts: [receipt("MANGA_PAGE", `${editionId}-page${spec.page_number}-a1`, 52000 + i * 1733, 7100 + i * 211, 140000 + i * 9000)],
      error: null,
      created_at: minutes(22),
      updated_at: minutes(18 - i * 2),
    })),
    ...(sixPagesOnly
      ? []
      : [
          {
            _id: oid("page:7"),
            edition_id: editionId,
            page_number: 7,
            section_id: "s5",
            beat: EXTRA_PLAN_PAGES[0].beat,
            claims: EXTRA_PLAN_PAGES[0].claims,
            units: plan.pages[6].units,
            // provider-stop: the limit hit while page 7 was being started, so it was never drawn
            status: providerStop ? "pending" : "failed",
            attempts: providerStop ? 0 : 2,
            spec: null,
            svg: null,
            svg_hash: null,
            renderer_version: null,
            panels: [],
            texts: [],
            warnings: [],
            receipts: providerStop
              ? []
              : [
                  receipt("MANGA_PAGE", `${editionId}-page7-a1`, 61200, 9800, 210000, false),
                  receipt("MANGA_PAGE", `${editionId}-page7-a2`, 63950, 10120, 225000, false),
                ],
            error: providerStop ? null : failedError,
            created_at: minutes(22),
            updated_at: minutes(providerStop ? 2 : 3),
          },
          {
            _id: oid("page:8"),
            edition_id: editionId,
            page_number: 8,
            section_id: "s5",
            beat: EXTRA_PLAN_PAGES[1].beat,
            claims: EXTRA_PLAN_PAGES[1].claims,
            units: plan.pages[7].units,
            status: done ? "failed" : "pending",
            attempts: done ? 2 : 0,
            spec: null,
            svg: null,
            svg_hash: null,
            renderer_version: null,
            panels: [],
            texts: [],
            warnings: [],
            receipts: [],
            error: done ? { code: "WORKER_ERROR", message: "The drawing service stopped answering while this page was being drawn." } : null,
            created_at: minutes(22),
            updated_at: minutes(1),
          },
        ]),
  ];

  // review and drawing-start: the same planned pages, none drawn (four drawing at once when the drawing has begun)
  const pageDocs = runFailed
    ? []
    : notDrawnYet
    ? drawnPageDocs.map((p) => ({
        ...p,
        status: drawingStart && p.page_number <= 4 ? "drawing" : "pending",
        attempts: drawingStart && p.page_number <= 4 ? 1 : 0,
        spec: null,
        svg: null,
        svg_hash: null,
        renderer_version: null,
        panels: [],
        texts: [],
        warnings: [],
        receipts: [] as ReturnType<typeof receipt>[],
        error: null,
        updated_at: minutes(drawingStart ? 1 : 22),
      }))
    : drawnPageDocs;

  const allReceipts = runFailed
    ? [
        receipt("BOOK_UNDERSTANDING", `${editionId}-understanding-a1`, 48210, 7304, 96000, false),
        receipt("BOOK_UNDERSTANDING", `${editionId}-understanding-a2`, 49102, 7511, 99000, false),
      ]
    : [understandingReceipt, planReceipt, ...pageDocs.flatMap((p) => p.receipts)];
  const totals = {
    calls: allReceipts.length,
    failed_calls: allReceipts.filter((r) => r.state !== "SUCCEEDED").length,
    input_tokens: allReceipts.reduce((s, r) => s + r.tokens.input, 0),
    output_tokens: allReceipts.reduce((s, r) => s + r.tokens.output, 0),
    cache_read_tokens: allReceipts.reduce((s, r) => s + r.tokens.cache_read, 0),
    cache_write_tokens: 0,
    cost_usd: 0,
    model_ms: allReceipts.reduce((s, r) => s + r.latency_ms, 0),
  };

  const accepted = pageDocs.filter((p) => p.status === "accepted");
  const conveyed = [...new Set(accepted.flatMap((p) => (p.spec as MangaPageSpec).claims))].sort();
  const planned = new Map(pageDocs.flatMap((p) => p.claims.map((c) => [c, p.page_number] as const)));
  // Same shape as finalize() in backend/app/jobs/generate.py; only finished editions have one.
  const omittedClaims = plan.omitted as { claim: string; reason: string }[];
  const isOmitted = (id: string) => omittedClaims.some((o) => o.claim === id);
  const coverage =
    done || complete
      ? {
          claims_total: understanding.claims.length,
          conveyed,
          lost_to_failed_pages: [...planned.keys()].filter((c) => !conveyed.includes(c)).sort(),
          omitted_by_plan: omittedClaims,
          not_planned: understanding.claims.map((c) => c.id).filter((c) => !planned.has(c) && !isOmitted(c)),
          required_not_planned: understanding.claims
            .filter((c) => (c.importance === "core" || c.importance === "supporting") && !planned.has(c.id) && !isOmitted(c.id))
            .map((c) => c.id),
          core_not_conveyed: understanding.claims.filter((c) => c.importance === "core" && !conveyed.includes(c.id) && !isOmitted(c.id)).map((c) => c.id),
          sections_without_claims: [],
        }
      : {};
  if (complete && (coverage as { core_not_conveyed?: string[] }).core_not_conveyed?.length) {
    throw new Error(`the complete fixture must convey every core claim: ${JSON.stringify(coverage)}`);
  }

  const events = [
    { at: minutes(24), stage: "queued", message: "Waiting for the generator" },
    { at: minutes(23.5), stage: "understanding", message: "MiniMax is working on the understanding (attempt 1)" },
    ...(runFailed
      ? [{ at: minutes(22.5), stage: "understanding", message: "MiniMax is working on the understanding (attempt 2)" }]
      : [
          { at: minutes(22.5), stage: "plan", message: "MiniMax is working on the plan (attempt 1)" },
          { at: minutes(22), stage: "drawing", message: `0 of ${pageTotal} pages ready` },
        ]),
    ...(notDrawnYet ? [] : [1, 2, 3, 4, 5, 6].map((n) => ({ at: minutes(18 - n * 2), stage: "drawing", message: `Page ${n} is ready (${n} of ${pageTotal})` }))),
    ...(complete || providerStop || notDrawnYet ? [] : [{ at: minutes(3), stage: "drawing", message: `Page 7 attempt 2 failed: ${failedError.message.slice(0, 200)}` }]),
  ].filter((e) => !(review && e.stage === "drawing"));

  const finishedMessage = runFailed
    ? "Failed"
    : review
    ? `Plan ready to review: ${pageTotal} pages`
    : complete
    ? `${accepted.length} of ${pageDocs.length} pages accepted`
    : providerStop
      ? "Stopped: the model provider refused the request"
      : done
        ? "6 of 8 pages accepted; 2 failed: pages 7, 8"
        : cancelled
          ? "Cancelled"
          : "";
  const jobStatus = complete || review ? "succeeded" : providerStop || runFailed ? "failed" : done ? "completed_with_failures" : cancelled ? "cancelled" : "running";
  const finished = done || cancelled || complete || providerStop || review || runFailed;
  const generateJob = {
    _id: genJobId,
    kind: "generate",
    book_id: princeBookId,
    edition_id: editionId,
    status: jobStatus,
    stage: finished ? jobStatus : "drawing",
    done: notDrawnYet || runFailed ? 0 : 6,
    total: runFailed ? 0 : pageTotal,
    message: finished ? finishedMessage : drawingStart ? `0 of ${pageTotal} pages ready` : `Page 6 is ready (6 of ${pageTotal})`,
    error: providerStop ? providerReason : runFailed ? runError : null,
    cancel_requested: cancelled,
    lane: "owner",
    started_by: OWNER_ID,
    lease_owner: finished ? null : "frontend-fixture",
    lease_expires_at: finished ? null : { $ahead: LEASE_HOURS * 3600 },
    attempts: 1,
    events: finished ? [...events, { at: minutes(1), stage: jobStatus, message: finishedMessage }] : events,
    created_at: minutes(24),
    started_at: minutes(24),
    finished_at: finished ? minutes(1) : null,
  };

  const policy = {
    understanding_model: "MiniMax-M3",
    understanding_thinking: "low",
    plan_model: "MiniMax-M3",
    plan_thinking: "low",
    page_model: "MiniMax-M3",
    page_thinking: "low",
    page_vision: true,
    page_attempts: 2,
    harness: "apps/agent-worker (Pi sealed session) -> MiniMax",
    image_models: "none",
    // review: the run waits after the plan (the owner turned plan review on)
    ...(review ? { review_plan: true } : {}),
  };

  const edition = {
    _id: editionId,
    book_id: princeBookId,
    status: review ? "awaiting_plan_review" : complete ? "complete" : providerStop || runFailed ? "failed" : done ? "completed_with_failures" : cancelled ? "cancelled" : "drawing",
    job_id: genJobId,
    lane: "owner",
    started_by: OWNER_ID,
    policy,
    understanding_id: runFailed ? null : understandingId,
    plan_id: runFailed ? null : planId,
    page_total: runFailed ? 0 : pageTotal,
    // like the real runner: pages_accepted counts up as each page is accepted (backend/app/jobs/generate.py),
    // pages_failed is written by finalize() and by a provider stop
    pages_accepted: accepted.length,
    pages_failed: done || complete || providerStop ? pageDocs.filter((p) => p.status === "failed").length : 0,
    coverage,
    totals,
    error: providerStop ? providerReason : runFailed ? runError : null,
    // what mark_failed stores for a refusal: provider_stop_detail() plus the stage and the page
    provider_stop: providerStop
      ? {
          code: "PROVIDER_LIMIT",
          type: "rate_limit_error",
          http_status: 429,
          message: providerMessage,
          at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
          stage: "drawing",
          page: 7,
        }
      : null,
    created_at: minutes(24),
    updated_at: minutes(1),
    finished_at: done || complete || providerStop || runFailed ? minutes(1) : null,
  };

  const artifacts = [
    {
      _id: understandingId,
      edition_id: editionId,
      kind: "understanding",
      schema_id: "book-understanding.v1",
      content: understanding,
      content_hash: sha(understanding),
      receipt: understandingReceipt,
      created_at: minutes(23),
    },
    {
      _id: planId,
      edition_id: editionId,
      kind: "plan",
      schema_id: "adaptation-plan.v1",
      content: plan,
      content_hash: sha(plan),
      receipt: planReceipt,
      created_at: minutes(22),
    },
  ];

  const bookDoc = (id: string, parsed: Parsed, filename: string, created: number) => ({
    doc: {
      _id: id,
      title: parsed.source.title,
      author: parsed.source.author,
      original_filename: filename,
      status: "parsed",
      error: null,
      page_count: parsed.source.page_count,
      word_count: parsed.source.word_count,
      section_count: parsed.source.sections.length,
      parser: parsed.source.parser,
      parse_job_id: oid(`job:parse:${id}`),
      created_at: minutes(created),
      updated_at: minutes(created - 1),
    },
    source: {
      _id: oid(`source:${id}`),
      book_id: id,
      parser: parsed.source.parser,
      content_hash: parsed.source.content_hash,
      title: parsed.source.title,
      author: parsed.source.author,
      page_count: parsed.source.page_count,
      word_count: parsed.source.word_count,
      sections: parsed.source.sections,
      units: parsed.source.units,
      created_at: minutes(created - 1),
    },
  });
  const parseJob = (bookId: string, parsed: Parsed, created: number) => {
    const message = `Parsed ${parsed.source.page_count} pages into ${parsed.source.sections.length} sections and ${parsed.source.units.length} source units`;
    return {
      _id: oid(`job:parse:${bookId}`),
      kind: "parse",
      book_id: bookId,
      edition_id: null,
      status: "succeeded",
      stage: "parsed",
      done: 0,
      total: 0,
      message,
      error: null,
      cancel_requested: false,
      lease_owner: null,
      lease_expires_at: null,
      attempts: 1,
      events: [
        { at: minutes(created), stage: "parsing", message: "Reading the PDF" },
        { at: minutes(created - 0.5), stage: "parsed", message },
        { at: minutes(created - 0.5), stage: "succeeded", message },
      ],
      created_at: minutes(created),
      started_at: minutes(created),
      finished_at: minutes(created - 0.5),
    };
  };

  // A scan: a PDF with no text layer. The parse job fails, the book keeps its file name as its title
  // (what the upload route does) and has no source and no edition. The PDF is a blank page made by the helper.
  const scanBookId = oid("book:jataka-tales-scan");
  const scanError = "The PDF has no extractable text."; // the parser's own words (backend/app/sources/pdf_source.py)
  const scanBook = {
    pdf_blank: true,
    doc: {
      _id: scanBookId,
      title: "jataka tales scan",
      author: "",
      original_filename: "jataka-tales-scan.pdf",
      status: "failed",
      error: scanError,
      page_count: 0,
      word_count: 0,
      section_count: 0,
      parser: "",
      parse_job_id: oid(`job:parse:${scanBookId}`),
      visibility: "private", // the one private fixture book (the seed gives every book Sample Owner as owner)
      created_at: minutes(5),
      updated_at: minutes(4),
    },
    source: null,
  };
  const scanParseJob = {
    ...parseJob(scanBookId, prince, 5),
    status: "failed",
    stage: "failed",
    message: scanError,
    events: [
      { at: minutes(5), stage: "parsing", message: "Reading the PDF" },
      { at: minutes(4.5), stage: "failed", message: scanError },
    ],
  };

  // A PDF still being read: the upload route made the book (title from the file name) and queued the parse job, which is
  // running. The lease is far in the future, so a job runner started for upload tests never adopts it.
  // (a real PDF, not the blank one: books are unique by PDF hash, and the scan uses the blank one)
  const readingBookId = oid("book:two-tales-reading");
  const readingBook = {
    pdf_source: TWO_TALES_PDF,
    doc: {
      ...scanBook.doc,
      _id: readingBookId,
      title: "happy prince two tales",
      original_filename: "happy-prince-two-tales.pdf",
      status: "parsing",
      error: null,
      visibility: "public",
      parse_job_id: oid(`job:parse:${readingBookId}`),
      created_at: minutes(2),
      updated_at: minutes(2),
    },
    source: null,
  };
  const readingParseJob = {
    ...parseJob(readingBookId, prince, 2),
    status: "running",
    stage: "parsing",
    message: "Reading the PDF",
    lease_owner: "frontend-fixture",
    lease_expires_at: { $ahead: 10 * 365 * 86400 },
    events: [{ at: minutes(2), stage: "parsing", message: "Reading the PDF" }],
    finished_at: null,
  };

  // Two more books for the visitor look check: copies of the Happy Prince run with new ids (see the head of this file).
  const PRIVATE_TITLE = "Private Fixture Tales";
  const STOPPED_TITLE = "Stopped Fixture Tales";
  const privateBookId = oid("book:private-fixture-tales");
  const stoppedBookId = oid("book:stopped-fixture-tales");
  const privateEditionId = oid("edition:private-fixture-tales:1");
  const stoppedEditionId = oid("edition:stopped-fixture-tales:1");
  type Stop = { error: string; message: string; provider_stop: Record<string, unknown> };
  const providerStopped: Stop = {
    error: `MiniMax refused the request: ${providerMessage}. Nothing more was sent. Resume when the limit resets or after you add credits.`,
    message: "Stopped: the model provider refused the request",
    provider_stop: { code: "PROVIDER_LIMIT", type: "rate_limit_error", http_status: 429, message: providerMessage, at: new Date(Date.now() - 2 * 60 * 1000).toISOString(), stage: "drawing", page: 7 },
  };
  /** A free run that stopped by itself at page 7, as the job runner records it (backend/app/jobs/free_run.py, stop). */
  const freeStopped = (code: "FREE_PAGES_OUT" | "FREE_DAY_CAP"): Stop => {
    const day = 86_400_000;
    const said = code === "FREE_PAGES_OUT" ? "You used your 10 free pages." : "Free pages are used up for today.";
    const resets_at = code === "FREE_PAGES_OUT" ? null : new Date((Math.floor(Date.now() / day) + 1) * day).toISOString();
    return { error: said, message: said, provider_stop: { code, at: new Date(Date.now() - 2 * 60 * 1000).toISOString(), stage: "drawing", page: 7, resets_at } };
  };
  /** A copy of the Happy Prince run with ids of its own: in the state of that run, or stopped after page 6. `whose`: a member's, drawn with free pages. */
  const copyOfTheRun = (tag: string, bookId: string, editionId: string, title: string, created: number, visibility: "public" | "private", stop: Stop | null, whose?: string) => {
      const jobId = oid(`job:generate:${tag}`);
      const understandingId2 = oid(`artifact:understanding:${tag}`);
      const planId2 = oid(`artifact:plan:${tag}`);
      const book = bookDoc(bookId, prince, "happy-prince-and-other-tales.pdf", created);
      book.doc.title = title;
      const doc = { ...book.doc, visibility, ...(whose ? { owner_id: whose } : {}) };
      const lane = whose ? { lane: "free", started_by: whose } : {};
      return {
        // the Happy Prince file with a marker added after its end: the same pages, another hash
        pdf_source: HAPPY_PRINCE_PDF,
        pdf_extra: `\n% fixture copy: ${tag}\n`,
        doc,
        source: book.source,
        job: parseJob(bookId, prince, created),
        generateJob: {
          ...structuredClone(generateJob),
          _id: jobId,
          book_id: bookId,
          edition_id: editionId,
          ...lane,
          ...(stop
            ? { status: "failed", stage: "failed", message: stop.message, error: stop.error, cancel_requested: false, lease_owner: null, lease_expires_at: null, finished_at: minutes(1) }
            : {}),
        },
        edition: {
          ...structuredClone(edition),
          _id: editionId,
          book_id: bookId,
          job_id: jobId,
          understanding_id: understandingId2,
          plan_id: planId2,
          ...lane,
          // what the job runner notes of every run now: the page says how long it took, and when page 1 was ready
          ...(whose ? { active_seconds: 21 * 60, timings: { generate_started_at: minutes(22), drawing_started_at: minutes(19), first_page_at: minutes(17), page_1_at: minutes(17) } } : {}),
          ...(stop ? { status: "failed", error: stop.error, coverage: {}, pages_failed: 0, finished_at: minutes(1), provider_stop: stop.provider_stop } : {}),
        },
        artifacts: artifacts.map((a) => ({ ...structuredClone(a), _id: a.kind === "plan" ? planId2 : understandingId2, edition_id: editionId })),
        pages: pageDocs.map((p) => ({
          ...structuredClone(p),
          _id: oid(`page:${tag}:${p.page_number}`),
          edition_id: editionId,
          // a stopped run: the pages that were not drawn were never tried
          ...(stop && p.status !== "accepted" ? { status: "pending", attempts: 0, error: null, receipts: [] } : {}),
        })),
      };
  };
  const visitorBooks = withVisitorBooks
    ? [
        copyOfTheRun("stopped-fixture-tales", stoppedBookId, stoppedEditionId, STOPPED_TITLE, 20, "public", providerStopped),
        copyOfTheRun("private-fixture-tales", privateBookId, privateEditionId, PRIVATE_TITLE, 25, "private", null),
      ]
    : [];

  // Sample Writer's own books, in the states with free pages (see the head of this file).
  const essayId = oid("book:writer-fixture-essay");
  const essayEditionId = oid("edition:writer-fixture-essay:1");
  const talesId = oid("book:writer-fixture-tales");
  const talesEditionId = oid("edition:writer-fixture-tales:1");
  const writerTales =
    free === "free-out" || free === "free-out-mid" || free === "free-day"
      ? [copyOfTheRun("writer-fixture-tales", talesId, talesEditionId, "Writer Fixture Tales", 40, "public", free === "free-out" ? null : freeStopped(free === "free-day" ? "FREE_DAY_CAP" : "FREE_PAGES_OUT"), WRITER_ID)]
      : [];
  const writerEssay = (() => {
    if (!free || free === "free-out-mid") return null;
    const book = bookDoc(essayId, civil, "civil-disobedience.pdf", 10);
    const waits = { _id: oid("job:generate:writer-fixture-essay"), book_id: essayId, lane: "free", started_by: WRITER_ID, created_at: minutes(1) };
    return {
      book: { pdf_source: CIVIL_PDF, pdf_extra: "\n% fixture copy: writer-fixture-essay\n", ...book, doc: { ...book.doc, title: "Writer Fixture Essay", owner_id: WRITER_ID } },
      parse: parseJob(essayId, civil, 10),
      // the rows a press of Generate makes: nothing has begun
      run:
        free === "free-queued"
          ? {
              edition: { _id: essayEditionId, book_id: essayId, status: "queued", job_id: waits._id, policy, lane: waits.lane, started_by: WRITER_ID, created_at: waits.created_at, updated_at: waits.created_at },
              job: { ...waits, kind: "generate", edition_id: essayEditionId, status: "queued", stage: "queued", message: "Queued", events: [] },
            }
          : null,
    };
  })();

  // The manga of the state "feed" (FEED): a few pages of a saved run each, as a finished run of their own.
  const parsedRuns = feed ? { "andersen-18": JSON.parse(python(["parse", ANDERSEN_PDF])) as Parsed, "happy-prince-two-tales": JSON.parse(python(["parse", TWO_TALES_PDF])) as Parsed } : null;
  const feedBooks = !parsedRuns
    ? []
    : FEED.map(({ title, maker, run, pages: [first, last], is }, i) => {
        const read = (file: string) => JSON.parse(readFileSync(path.join(REPO, "scripts/fixtures/replays", run, file), "utf8"));
        const [whole, wholePlan] = [read("understanding.json"), read("plan.json")];
        const tag = `feed:${title}`;
        const [bookId, editionId2, jobId] = [oid(`book:${tag}`), oid(`edition:${tag}`), oid(`job:generate:${tag}`)];
        const ago = 90 + i * 100; // its first page came then
        const planned = (wholePlan.pages as PlannedPage[]).filter((p) => first <= p.page_number && p.page_number <= last).map((p) => ({ ...p, page_number: p.page_number - first + 1 }));
        const claims = planned.flatMap((p) => p.claims);
        const book = { ...whole, title, sections: whole.sections.filter((s: { id: string }) => planned.some((p) => p.section_id === s.id)), claims: whole.claims.filter((c: { id: string }) => claims.includes(c.id)) };
        const artifact = (kind: string, content: object) => ({ ...structuredClone(artifacts.find((a) => a.kind === kind)!), _id: oid(`artifact:${kind}:${tag}`), edition_id: editionId2, content, content_hash: sha(content) });
        const [bookFacts, itsPlan] = [artifact("understanding", book), artifact("plan", { ...wholePlan, pages: planned, omitted: [], page_budget: { min: 1, max: planned.length, chosen: planned.length } })];
        const row = bookDoc(bookId, parsedRuns[run], run === "andersen-18" ? "andersen-four-tales.pdf" : BOOK_FILES.twoTales, ago + 30);
        const said = `${planned.length} of ${planned.length} pages accepted`;
        const lane = maker === OWNER_ID ? "owner" : "free";
        const ended = { status: "complete", finished_at: minutes(ago - 10), updated_at: minutes(ago - 10) };
        return {
          pdf_source: run === "andersen-18" ? ANDERSEN_PDF : TWO_TALES_PDF,
          pdf_extra: `\n% fixture copy: ${tag}\n`,
          doc: { ...row.doc, title, author: RUNS[run], owner_id: maker, visibility: is === "private" ? "private" : "public", ...(is === "hidden" ? { hidden_at: minutes(60) } : {}) },
          source: row.source,
          job: parseJob(bookId, parsedRuns[run], ago + 30),
          generateJob: {
            ...structuredClone(generateJob), _id: jobId, book_id: bookId, edition_id: editionId2, lane, started_by: maker, status: "succeeded", stage: "succeeded", done: planned.length, total: planned.length,
            message: said, error: null, events: [{ at: minutes(ago - 10), stage: "succeeded", message: said }], created_at: minutes(ago + 5), started_at: minutes(ago + 5), finished_at: minutes(ago - 10),
          },
          edition: {
            ...structuredClone(edition), _id: editionId2, book_id: bookId, job_id: jobId, lane, started_by: maker, ...ended, understanding_id: bookFacts._id, plan_id: itsPlan._id, page_total: planned.length, pages_accepted: planned.length,
            pages_failed: 0, created_at: minutes(ago + 5),
            coverage: { claims_total: book.claims.length, conveyed: [...new Set(claims)].sort(), lost_to_failed_pages: [], omitted_by_plan: [], not_planned: [], required_not_planned: [], core_not_conveyed: [], sections_without_claims: [] },
          },
          artifacts: [bookFacts, itsPlan],
          pages: planned.map((page, at) => {
            const spec = { ...(read(`judge/page-${String(first + at).padStart(2, "0")}.json`).spec as MangaPageSpec), page_number: page.page_number };
            const drawn = renderPage(spec, whole, { planned: page });
            return {
              ...structuredClone(drawnPageDocs[0]), _id: oid(`page:${tag}:${page.page_number}`), edition_id: editionId2, page_number: page.page_number, section_id: page.section_id, beat: page.beat, claims: page.claims, units: page.units, attempts: 1,
              spec, svg: drawn.svg, svg_hash: drawn.svg_hash, renderer_version: drawn.renderer_version, panels: drawn.panels, texts: drawn.texts, warnings: drawn.issues.filter((x) => x.severity === "warning"),
              created_at: minutes(ago + 3), updated_at: minutes(ago - at),
            };
          }),
        };
      });
  const copies = [...feedBooks, ...visitorBooks, ...writerTales];

  const payload = {
    storage_dir: path.resolve(storage),
    books: [
      // the shelf lists newest first: the scan was added last
      ...(withReading ? [readingBook] : []),
      ...(withUnreadable ? [scanBook] : []),
      ...(writerEssay ? [writerEssay.book] : []),
      ...copies.map(({ pdf_source, pdf_extra, doc, source }) => ({ pdf_source, pdf_extra, doc, source })),
      // the shelf lists newest first: Civil Disobedience was added after
      { pdf_source: CIVIL_PDF, ...bookDoc(civilBookId, civil, "civil-disobedience.pdf", 30) },
      { pdf_source: HAPPY_PRINCE_PDF, ...bookDoc(princeBookId, prince, "happy-prince-and-other-tales.pdf", 60) },
    ],
    generation_jobs: [parseJob(princeBookId, prince, 60), parseJob(civilBookId, civil, 30), ...(withUnreadable ? [scanParseJob] : []), ...(withReading ? [readingParseJob] : []), ...copies.flatMap((v) => [v.job, v.generateJob]), ...(writerEssay ? [writerEssay.parse] : []), ...(writerEssay?.run ? [writerEssay.run.job] : []), generateJob],
    editions: [edition, ...copies.map((v) => v.edition), ...(writerEssay?.run ? [writerEssay.run.edition] : [])],
    edition_artifacts: runFailed ? [] : [...artifacts, ...copies.flatMap((v) => v.artifacts)],
    edition_pages: [...pageDocs, ...copies.flatMap((v) => v.pages)],
    people,
    with_saves: withSaves,
    // the first one is the newest save
    ...(feed && !withSaves ? { saved: { member: feedBooks.filter((_, i) => FEED[i].saved).map((one) => one.doc._id) } } : {}),
    // the start that the run in line used; and the money of a day that is used up (free_daily_usd, backend/app/settings.py)
    started_today: free === "free-queued" ? ["writer"] : [],
    spent_today: free === "free-day" ? { [talesEditionId]: 10 } : {},
  };

  const out = JSON.parse(python(["insert"], JSON.stringify(payload)));
  const unitReport = [...unitPage.entries()].sort().map(([u, p]) => `${u}->p${p}/${realUnit(p)}`).join(" ");
  console.log(
    JSON.stringify(
      {
        ...out,
        state: asked,
        books: { happy_prince: princeBookId, civil_disobedience: civilBookId, ...(withUnreadable ? { jataka_tales_scan: scanBookId } : {}), ...(withReading ? { two_tales_reading: readingBookId } : {}), ...(withVisitorBooks ? { private_fixture_tales: privateBookId, stopped_fixture_tales: stoppedBookId } : {}) },
        edition: editionId,
        ...(writerEssay || writerTales.length ? { writer: { ...(writerEssay ? { essay: essayId } : {}), ...(writerTales.length ? { tales: talesId, tales_edition: talesEditionId } : {}) } } : {}),
        ...(withVisitorBooks ? { visitor_editions: { private_fixture_tales: privateEditionId, stopped_fixture_tales: stoppedEditionId } } : {}),
        pages: pageDocs.map((p) => `${p.page_number}:${p.status}`).join(" "),
        unit_pages: unitReport,
        warnings: notDrawnYet || runFailed ? 0 : rendered.reduce((s, r) => s + r.result.issues.filter((x) => x.severity === "warning").length, 0),
      },
      null,
      2,
    ),
  );
}

main();
