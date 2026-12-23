// The pure parts of the look scripts' running: no browser, no seed, no file here, so each can be tested alone
// (frontend/scripts/look-lib.test.ts). Used by shift-check.mjs, run-set.mjs and kit.mjs.

// ---------------------------------------------------------------------------- shift-check
/** The pages shift-check.mjs measures (its --pages). run-set.mjs measures them in two checks: `shift` the book page, `shift-pages` the others. */
export const SHIFT_PAGES = ["shelf", "welcome", "book", "reader", "upload", "settings", "404"];

/**
 * The book page's own height in one row of shift-check, from the row's two measured loads ({ gap, gen } each: gap is null when the load
 * found no .top, gen is null when it never drew "Generate manga"). Each load must have what the row measures: a row fails when EITHER load
 * lacks it, not only when both do. Only the private and the
 * not-drawn book's rows for a guest and a member (the not-found screen) may have no .top; only the
 * owner's not-drawn row and the writer's free-ready one need "Generate manga". The worse load counts. Returns { gap, genMove, gapMissing, genMissing, gapBad, genBad }.
 */
export function bookHeightVerdict(loads, { state, who, gapMax, genMax }) {
  const known = (x) => x !== null && x !== undefined;
  const gaps = loads.map((l) => l.gap).filter(known);
  const moves = loads.map((l) => l.gen?.move).filter(known);
  const gap = gaps.length ? Math.max(...gaps) : null;
  const genMove = moves.length ? Math.max(...moves) : null;
  const gapMissing = !((state === "private" || state === "not-drawn") && who !== "owner") && gaps.length < loads.length;
  const genMissing = ((state === "not-drawn" && who === "owner") || state === "free-ready") && moves.length < loads.length;
  return { gap, genMove, gapMissing, genMissing, gapBad: gapMissing || (gap !== null && gap > gapMax), genBad: genMissing || (genMove !== null && genMove > genMax) };
}

/**
 * Whether Generate may be pressed for real (journey-check.mjs), from what GET /status told the site owner: null only when the server says that
 * its worker is reachable, holds no key and replays saved answers. Everything else is one line that says why not: a press could cost money.
 */
export function workerProblem(status) {
  const w = status?.worker;
  if (w?.reachable === true && w.key_set === false && w.replay === true) return null;
  return `the replay worker does not answer (GET /status says worker: ${JSON.stringify(w ?? null)}): a press of Generate could cost money. Start the stack with PANELSUMMARY_REPLAY_WORKER, as README.md says`;
}

/** A skeleton against the page it stands for, in px ({ skeleton, real }, null when not found). Returns { ok, diff, missing: null | "skeleton" | "page" }. */
export function skeletonVerdict({ skeleton, real }, limit) {
  const missing = skeleton === null || skeleton === undefined ? "skeleton" : real === null || real === undefined ? "page" : null;
  const diff = missing ? null : skeleton - real;
  return { ok: !missing && Math.abs(diff) <= limit, diff, missing };
}

// ---------------------------------------------------------------------------- the second stack
/** The API of the first stack. A script that seeds against any other API must be told which database that API uses. */
export const FIRST_API = "http://localhost:8000";
/** The two stacks that run side by side (README.md, "A second stack"): each one's API and the port of its own MongoDB. */
const STACKS = [
  { api: FIRST_API, mongo: "27018" },
  { api: "http://localhost:8010", mongo: "27019" },
];

/**
 * One plain line when a script that would seed is not aimed at one stack: another API than the first with no database named
 * (SEED_MONGODB_URL: the seed would then write the first stack's data), or a database that belongs to another stack than the API (a
 * SEED_MONGODB_URL left over in the shell: the seed would write the other stack's data, under a run that may be going on there). Null when
 * it is safe to seed. Decided from the environment alone, before any database is touched.
 */
export function seedTargetProblem(env) {
  const api = (env.LOOK_API ?? FIRST_API).replace(/\/+$/, "");
  const database = env.SEED_MONGODB_URL ?? "";
  if (database === "") {
    if (api === FIRST_API) return null;
    return `look: LOOK_API is ${api}, not ${FIRST_API}, and SEED_MONGODB_URL is not set: a seed would overwrite the first stack's data. Set SEED_MONGODB_URL (the second stack: mongodb://127.0.0.1:27019) and run again. Nothing was seeded.`;
  }
  const port = /^mongodb:\/\/[^/?]*:(\d+)/.exec(database)?.[1];
  const owner = STACKS.find((s) => s.mongo === port);
  if (!owner || owner.api === api) return null;
  return `look: LOOK_API is ${api}, but SEED_MONGODB_URL names port ${port}, the database of the stack at ${owner.api}: a seed would overwrite that stack's data. Set both for the same stack and run again. Nothing was seeded.`;
}

// ---------------------------------------------------------------------------- what run-set runs
/** Names that stand for every check of one script (run-set --only). */
export const CHECK_GROUPS = { book: "book-check.mjs" };

/**
 * The checks `--only` asks for, in the order of the list: `only` is the names given (null: every check that is not optional). A name is a
 * check's own, or a group's (CHECK_GROUPS). Returns { chosen, unknown }: unknown is the first name that is neither, and then nothing is chosen.
 */
export function selectChecks(checks, only) {
  if (only === null) return { chosen: checks.filter((c) => !c.optional), unknown: null };
  const unknown = only.find((n) => !(n in CHECK_GROUPS) && !checks.some((c) => c.name === n));
  if (unknown !== undefined) return { chosen: [], unknown };
  return { chosen: checks.filter((c) => only.includes(c.name) || only.some((n) => CHECK_GROUPS[n] === c.args[0])), unknown: null };
}

// ---------------------------------------------------------------------------- running things side by side
/**
 * Runs `fn(item, index)` over `items` with at most `limit` running at once. `onResult(value, index)` is called for each result in the order of
 * `items`, as soon as every result before it is in (so a printed list keeps its order while the work overlaps). Resolves to the results in
 * order. If `fn` throws, nothing new is started, the ones running finish, and the first error is thrown.
 */
export async function orderedPool(items, limit, fn, onResult = () => {}) {
  const results = new Array(items.length);
  const done = new Array(items.length).fill(false);
  let next = 0;
  let flushed = 0;
  let failure = null;
  const flush = () => {
    while (flushed < items.length && done[flushed]) {
      onResult(results[flushed], flushed);
      flushed++;
    }
  };
  const worker = async () => {
    while (failure === null && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
        done[i] = true;
        flush();
      } catch (e) {
        failure ??= e;
      }
    }
  };
  const width = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  await Promise.all(Array.from({ length: width }, worker));
  if (failure !== null) throw failure;
  return results;
}

/** `--jobs`: a whole number from 1 to 8. Returns the number, or a string that says what is wrong. */
export function parseJobs(text, fallback) {
  if (text === null || text === undefined) return fallback;
  if (!/^\d+$/.test(String(text)) || Number(text) < 1 || Number(text) > 8) return `--jobs takes a whole number from 1 to 8, not "${text}".`;
  return Number(text);
}

// ---------------------------------------------------------------------------- what a check printed
/**
 * Reads a check's output. A check passes only when it printed a result line that says it passed, at least one check ran, none failed, and
 * (when the exit code is known) it exited with 0. Returns { result: "PASS" | "FAIL", passed, failed, why }.
 *
 * The result lines the look scripts print:
 *   `ALL CHECKS PASSED` / `SOME CHECKS FAILED`            book-check, pickup-check, edge-check (lines `ok   ...` and `FAIL ...`)
 *   `PASSED: N ok, M FAIL.` / `FAILED: N ok, M failed.`   upload, account, visitor, settings
 *   `N PASS, M FAIL`                                       shots
 *   `N ok, M FAIL`                                         reader, errors
 *   `R rows, F failed`                                     shift (R rows, so R - F passed)
 */
export function readResult(text, exitCode = null) {
  const lines = String(text).split("\n").map((l) => l.replace(/\s+$/, ""));
  let verdict = null; // { pass: boolean, passed?: number, failed?: number }
  for (const line of lines) {
    let m;
    if (line === "ALL CHECKS PASSED") verdict = { pass: true };
    else if (line === "SOME CHECKS FAILED") verdict = { pass: false };
    else if ((m = /^(PASSED|FAILED): (\d+) ok, (\d+) (?:FAIL|failed)\b/.exec(line))) verdict = { pass: m[1] === "PASSED", passed: Number(m[2]), failed: Number(m[3]) };
    else if ((m = /^(\d+) PASS, (\d+) FAIL$/.exec(line))) verdict = { pass: Number(m[2]) === 0, passed: Number(m[1]), failed: Number(m[2]) };
    else if ((m = /^(\d+) ok, (\d+) FAIL\b/.exec(line))) verdict = { pass: Number(m[2]) === 0, passed: Number(m[1]), failed: Number(m[2]) };
    else if ((m = /^(\d+) rows, (\d+) failed\b/.exec(line))) verdict = { pass: Number(m[2]) === 0, passed: Number(m[1]) - Number(m[2]), failed: Number(m[2]) };
  }
  const okLines = lines.filter((l) => /^(ok|PASS)\s/.test(l)).length;
  const failLines = lines.filter((l) => /^FAIL\b/.test(l)).length;
  const passed = verdict?.passed ?? okLines;
  const failed = Math.max(verdict?.failed ?? 0, failLines);
  const out = (result, why) => ({ result, passed, failed, why });
  if (verdict === null) return out("FAIL", "no result line");
  if (passed + failed === 0) return out("FAIL", "no checks ran");
  if (!verdict.pass) return out("FAIL", "the check says it failed");
  if (failed > 0) return out("FAIL", `${failed} FAIL line(s)`);
  if (exitCode !== null && exitCode !== 0) return out("FAIL", `exit code ${exitCode}`);
  return out("PASS", "");
}

// ---------------------------------------------------------------------------- which checks may run together
/**
 * What the run-set does next. A check is { name, seed, exclusive }: `seed` is the fixture state it reads (a name such as "done"), or "own"
 * when it seeds by itself, or "none" when it needs no database state at all (press-check.mjs fakes every API answer): it starts in any state, beside any
 * check that is not exclusive, and no seed is made for it; `exclusive` means it reseeds, writes or measures the whole stack, so nothing else runs beside it.
 * `pending` is what is left, in order; `running` is what runs now; `seedNow` is the state the database is in (null when unknown).
 * Order is kept: the first pending check decides, so a check that must run alone is never starved by the ones behind it.
 * Returns { action: "start", checks } | { action: "seed", seed } | { action: "wait" } | { action: "done" }.
 */
export function nextStep({ pending, running, seedNow, jobs }) {
  if (!pending.length) return running.length ? { action: "wait" } : { action: "done" };
  if (running.some((c) => c.exclusive)) return { action: "wait" };
  const first = pending[0];
  const fits = (c) => c.seed === "none" || c.seed === seedNow;
  if (first.exclusive) {
    if (running.length) return { action: "wait" };
    if (first.seed !== "own" && first.seed !== "none" && first.seed !== seedNow) return { action: "seed", seed: first.seed };
    return { action: "start", checks: [first] };
  }
  if (!fits(first)) return running.length ? { action: "wait" } : { action: "seed", seed: first.seed };
  const room = Math.max(1, jobs) - running.length;
  const checks = [];
  for (const c of pending) {
    if (checks.length >= room || c.exclusive || !fits(c)) break;
    checks.push(c);
  }
  return checks.length ? { action: "start", checks } : { action: "wait" };
}

// ---------------------------------------------------------------------------- the summary
/** A check's own result, or its result alone when it was run again: the one that counts. */
export const finalOf = (entry) => entry.again ?? entry;

/** One summary line: name, result, how many checks passed and failed, seconds. A rerun says both results. */
export function summaryLine(entry) {
  const seconds = (e) => `${Math.round(e.seconds)} s`;
  const base = `${entry.name.padEnd(16)} ${entry.result} ${String(entry.passed).padStart(5)} passed ${String(entry.failed).padStart(3)} failed ${seconds(entry)}`;
  if (!entry.again) return entry.result === "FAIL" && entry.why ? `${base} (${entry.why})` : base;
  const a = entry.again;
  return `${base} (${entry.why || "failed"}) | run again alone: ${a.result} ${a.passed} passed ${a.failed} failed ${seconds(a)}${a.result === "FAIL" && a.why ? ` (${a.why})` : ""}`;
}

/** The first line of a failed check's output that says why: a FAIL line, else a line that names an error (`Error: ...`, `browserContext.newPage: ...`), else `why`. Cut at 300 characters. */
export function firstFailLine(text, why = "", limit = 300) {
  const lines = String(text).split("\n").map((l) => l.replace(/\s+$/, ""));
  const line = lines.find((l) => /^FAIL\b/.test(l)) ?? lines.find((l) => /^\S*(Error|Exception)\b|^[\w$]+\.[\w$]+: /.test(l)) ?? why;
  return String(line).slice(0, limit);
}

/**
 * The line, always printed directly before the last line of a run: the checks that failed beside others and passed when run alone
 * (`rerun-passes: shots, errors`, or `rerun-passes: none`), each with its first FAIL line underneath (cut at 300 characters).
 * Such a check does not fail the run, but it is a finding to look into: something in it depends on the load.
 */
export function rerunPassLines(entries) {
  const flaky = entries.filter((e) => e.again && e.again.result === "PASS");
  if (!flaky.length) return ["rerun-passes: none"];
  return [`rerun-passes: ${flaky.map((e) => e.name).join(", ")}`, ...flaky.map((e) => `  ${e.name}: ${String(e.firstFail || e.why || "failed").slice(0, 300)}`)];
}

/** The state the database is in after a check ended: what the check leaves, but only when it passed; unknown (null) when it did not. */
export function stateAfter(check, result, before) {
  if (check.leaves) return result === "PASS" ? check.leaves : null;
  return before;
}

/**
 * Ends a check's process group the polite way first: SIGTERM, so the script can end what it started (a seed in its own group), then
 * SIGKILL for whatever is left after `graceMs`. Only the group of a child this script started. Resolves when that is done.
 */
export async function endGroup(child, graceMs = 3000) {
  const send = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {}
    }
  };
  const over = () => child.exitCode !== null || child.signalCode !== null;
  if (over()) return;
  send("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, graceMs);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    if (over()) {
      clearTimeout(timer);
      resolve();
    }
  });
  send("SIGKILL"); // whatever of the group is left (a no-op when the group is gone)
}

/** The whole summary: a line per check in the order of `entries`, the reruns listed, and the verdict. */
export function summarize(entries) {
  const lines = entries.map(summaryLine);
  const reruns = entries.filter((e) => e.again);
  if (reruns.length)
    lines.push(`run again alone (${reruns.length}): ${reruns.map((e) => `${e.name} (${e.result} with others, ${e.again.result} alone)`).join(", ")}`);
  const pass = entries.length > 0 && entries.every((e) => finalOf(e).result === "PASS");
  return { lines, pass, rerunPasses: rerunPassLines(entries) };
}
