// Runs the gate's look checks, some of them side by side, and prints one summary line for each. From the repo root, against the fixture
// stack (README.md in this folder), with SEED_BOOKS_DIR set:
//
//   node scripts/look/run-set.mjs [--only shots,reader,...] [--jobs 2] [--out <dir>]
//
//   --only   the checks to run, by name (default: all; `--only list` prints the names, "(alone)" after a check that runs alone); they run in
//            the order of the list below. `book` names every check that runs book-check.mjs, alone or beside other names
//   --jobs   how many checks that only read may run at once (1 to 8, default 2)
//   --out    where each check's output goes, as <out>/<name>.txt (default: a new folder in the temp dir); pictures go under <out>/pictures/
//
// What may run together. Every check below is a command line of its own (the commands the gate was run with). A check that only READS the
// fixture database, in the same seed state, runs beside others up to --jobs. A check that reseeds, lets a write through (`upload-send`), reads the page frame by frame (`slide-choose`: lost frames fail it falsely),
// measures swipes (`feed`) or time (`intro`) or opens the file chooser (`upload`: beside others the chooser did not open), runs alone: nothing else runs while it does. The run seeds the state a check needs before it starts, never while another check runs.
// Each check has a time limit; one that is still running then is killed and is a FAIL. Each check's output is read for its result line: a
// check that printed none, or ran zero checks, or exited with another code than 0 is a FAIL. A check that fails while others were running is
// run once more alone: the summary line says both results, the summary lists such reruns, and it counts as a FAIL only if it fails alone too.
// A check that passed only alone is still a finding: the line `rerun-passes: none` (or `rerun-passes: shots, errors`, each name with its first
// FAIL line underneath) is printed directly before the last line, always.
//
// The run always ends on the plain `done` seed (also on a signal; a check that is stopped is asked to end first, so no seed is left running, and
// the database is on `done` only when the check that left it there passed), and its last line is `RUN-SET END pass` or `RUN-SET END fail`; the exit
// code is 1 on any FAIL. Safety: this script opens no page itself; every check keeps its own rule that aborts requests that write, and the
// exceptions are the ones README.md lists ("The safety rule"; `upload-send` and `journey` are the ones that let writes through, and run only
// when named). The second stack: set LOOK_URL, LOOK_API and SEED_MONGODB_URL (README.md).
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { endSeeds, seedFixture } from "./kit.mjs";
import { CHECK_GROUPS, SHIFT_PAGES, endGroup, firstFailLine, nextStep, parseJobs, readResult, seedTargetProblem, selectChecks, stateAfter, summarize, summaryLine } from "./lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const H = "1299c0bd0f84fc7722eeb820"; // Happy Prince
const C = "fa51abc2f62e287bf07874c3"; // Civil Disobedience
const READING = "bdb96b664a9ad530bf66e4fb";
const MIN = 60_000; // milliseconds

/** The seeds a check can need: the plain `done` state, `done` with something saved from the feed, and that with the two visitor books. */
const SEEDS = { done: ["--state", "done"], saves: ["--state", "done", "--with-saves"], visitor: ["--state", "done", "--with-visitor-books", "--with-saves"] };

/**
 * Every check, in the order they run. { name, args (after `node scripts/look/`; "{out}" is this check's picture folder), seed, exclusive, limit,
 * leaves }. `seed` is the state it reads, or "own" when it seeds by itself. `exclusive`: it reseeds, lets a write through, reads the page frame by frame (`slide-choose`)
 * opens the file chooser (`upload`) or measures (`feed`, `intro`), so it runs alone.
 * `leaves`: the state it leaves the database in, when that is known (shift-check ends on `done`). `writes`: it adds to the database.
 * `seed: "none"`: it needs no database state (press), so no seed is made for it and it leaves the state as it was.
 * `optional`: not run unless named with --only (it needs something the plain run does not have).
 */
const guard = (name, book, seedState, expect, ...more) => ({ name, args: ["book-check.mjs", name, book, "--guard", seedState, "--expect", expect, ...more], seed: "own", exclusive: true, limit: 12 * MIN });
export const CHECKS = [
  // layout shift in two checks: the book page in its six states, and every other page shift-check knows
  { name: "shift", args: ["shift-check.mjs", "--pages", "book"], seed: "own", exclusive: true, limit: 60 * MIN, leaves: "done" },
  { name: "shift-pages", args: ["shift-check.mjs", "--pages", SHIFT_PAGES.filter((p) => p !== "book").join(",")], seed: "own", exclusive: true, limit: 60 * MIN, leaves: "done" },
  guard("guard-before", C, "done", "before"),
  guard("guard-choose", C, "done", "choose", "--choose"),
  guard("guard-review", H, "review", "review"),
  guard("guard-stopped", H, "cancelled", "stopped"),
  guard("guard-partial", H, "done", "partial", "--beats"),
  guard("guard-failed", H, "failed", "run-failed"),
  guard("guard-continue", H, "complete", "finished", "--continue"),
  guard("guard-reading", READING, "done", "reading", "--with-reading", "--steady"),
  guard("guard-cost", H, "complete", "finished", "--beats", "--cost"),
  guard("scroll-review", H, "review", "review", "--scroll"),
  guard("scroll-choose", C, "done", "choose", "--choose", "--scroll", "--long-chooser"),
  { name: "edge", args: ["edge-check.mjs"], seed: "own", exclusive: true, limit: 20 * MIN },
  { name: "shots", args: ["shots.mjs", "--fixture", "--out", "{out}"], seed: "done", exclusive: false, limit: 20 * MIN },
  { name: "bc-partial", args: ["book-check.mjs", "bc-partial", H, "--expect", "partial"], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "bc-before", args: ["book-check.mjs", "bc-before", C, "--expect", "before"], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "bc-choose", args: ["book-check.mjs", "bc-choose", C, "--expect", "choose", "--choose"], seed: "done", exclusive: false, limit: 15 * MIN },
  // a member's page with free pages: the fixture's book under a member's answers (the words, case by case, are in press-check.mjs --only free)
  ...[["before", C, "before"], ["one-a-day", C, "before"], ["ink-pages", C, "ink"], ["ink-day", C, "ink"], ["line", H, "queued"], ["line-closed", H, "queued"], ["ran-out", H, "stopped"], ["day-cap", H, "stopped"]].map(([state, book, expect]) => ({
    name: `bc-member-${state}`, args: ["book-check.mjs", `bc-member-${state}`, book, "--member", state, "--expect", expect], seed: "done", exclusive: false, limit: 15 * MIN,
  })),
  { name: "line-choose", args: ["book-check.mjs", "line-choose", C, "--expect", "choose", "--choose", "--line"], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "line-nolimits", args: ["book-check.mjs", "line-nolimits", C, "--expect", "choose", "--choose", "--no-limits", "--line"], seed: "done", exclusive: false, limit: 15 * MIN },
  // reads the page frame by frame: frames lost on a busy machine fail it falsely, so nothing runs beside it (it reseeds nothing)
  { name: "slide-choose", args: ["book-check.mjs", "slide-choose", C, "--expect", "choose", "--choose", "--slide"], seed: "done", exclusive: true, limit: 15 * MIN },
  { name: "pickup", args: ["pickup-check.mjs", "pickup", `${H},${C}`], seed: "done", exclusive: false, limit: 15 * MIN },
  // the volume a member saved from the feed, on the shelf's second row
  { name: "pickup-saved", args: ["pickup-check.mjs", "pickup-saved", H, "--as", "member", "--saved"], seed: "saves", exclusive: false, limit: 15 * MIN },
  // runs alone: beside other checks its Enter on "Choose a PDF" did not open the file chooser (both PR B full runs), and it passed alone each time
  { name: "upload", args: ["upload-check.mjs", "upload"], seed: "done", exclusive: true, limit: 15 * MIN },
  { name: "reader", args: ["reader-check.mjs", "reader", H], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "account", args: ["account-check.mjs", "--out", "{out}"], seed: "done", exclusive: false, limit: 20 * MIN },
  // the script answers every write itself, or drops it
  { name: "answers", args: ["answers-check.mjs", "--out", "{out}"], seed: "done", exclusive: false, limit: 20 * MIN },
  { name: "settings", args: ["settings-check.mjs", "settings"], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "errors", args: ["errors-check.mjs", "errors"], seed: "done", exclusive: false, limit: 15 * MIN },
  { name: "visitor", args: ["visitor-check.mjs", "--out", "{out}"], seed: "visitor", exclusive: false, limit: 20 * MIN },
  // the shelf in Chrome (WebKit is run by hand: it needs the browser download, see README.md)
  { name: "shelf", args: ["shelf-check.mjs", "--require-lamp", "--out", "{out}"], seed: "saves", exclusive: false, limit: 40 * MIN },
  // runs alone: it measures swipes and motion
  { name: "feed", args: ["feed-check.mjs", "--out", "{out}"], seed: "done", exclusive: true, limit: 20 * MIN },
  // runs alone: it measures how long each scene of the film is on. One of its parts asks the stack, the others fake the API's answers
  { name: "intro", args: ["intro-check.mjs", "--out", "{out}"], seed: "done", exclusive: true, limit: 25 * MIN },
  // fakes every API answer in the browser: it needs only the web server, no database state (seed "none": nothing is seeded for it)
  { name: "press", args: ["press-check.mjs", "--out", "{out}"], seed: "none", exclusive: false, limit: 15 * MIN },
  // a new member's whole way with the replay worker: it lets that way's writes through and needs a stack with MAKING=open (README.md)
  { name: "journey", args: ["journey-check.mjs", "--out", "{out}"], seed: "own", exclusive: true, writes: true, leaves: "done", limit: 60 * MIN, optional: true },
  { name: "upload-send", args: ["upload-check.mjs", "upload-send", "--upload"], seed: "done", exclusive: true, writes: true, limit: 20 * MIN, optional: true },
];

// ---------------------------------------------------------------------------- arguments
const stopLine = (line) => {
  console.error(line);
  console.log("RUN-SET END fail");
  process.exit(2);
};
const argv = process.argv.slice(2);
const KNOWN = new Set(["only", "jobs", "out"]);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith("--")) stopLine(`run-set: I do not know "${argv[i]}".`);
  if (!KNOWN.has(argv[i].slice(2))) stopLine(`run-set: I do not know ${argv[i]}.`);
  if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) stopLine(`run-set: ${argv[i]} needs a value.`);
  i++;
}
const option = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? null : argv[i + 1];
};
if (option("only") === "list") {
  console.log(CHECKS.map((c) => `${c.name}${c.exclusive ? " (alone)" : ""}${c.optional ? " (only when named)" : ""}`).join("\n"));
  console.log(Object.entries(CHECK_GROUPS).map(([name, script]) => `${name} (every check of ${script})`).join("\n"));
  process.exit(0);
}
const JOBS = parseJobs(option("jobs"), 2);
if (typeof JOBS === "string") stopLine(`run-set: ${JOBS}`);
const named = option("only") === null ? null : option("only").split(",").map((x) => x.trim()).filter(Boolean);
const { chosen, unknown } = selectChecks(CHECKS, named);
if (unknown !== null) stopLine(`run-set: --only knows ${[...CHECKS.map((c) => c.name), ...Object.keys(CHECK_GROUPS)].join(", ")}, not "${unknown}".`);
if (!chosen.length) stopLine("run-set: --only names no check.");
const needsSeed = chosen.some((c) => c.seed !== "none"); // `--only press` needs no database
if (needsSeed && !process.env.SEED_BOOKS_DIR) stopLine("run-set: set SEED_BOOKS_DIR to the folder that holds the three fixture PDFs (see README.md).");
if (needsSeed && seedTargetProblem(process.env)) stopLine(seedTargetProblem(process.env));
const OUT = resolve(option("out") ?? mkdtempSync(join(tmpdir(), "look-run-set-")));
mkdirSync(join(OUT, "pictures"), { recursive: true });

// ---------------------------------------------------------------------------- running one check
/** The checks that run now, by name, each with its child. */
const running = new Map();
// A check is asked to stop first (SIGTERM: it ends the seed it may have in flight), and killed after a few seconds if it does not.
const killGroup = (child) => endGroup(child, 3000);

/** Runs a check's command, writes its output to <out>/<name>.txt (a rerun to <name>.again.txt) and reads its result. Resolves to the entry. */
function runCheck(check, { rerun }) {
  return new Promise((done) => {
    const file = join(OUT, `${check.name}${rerun ? ".again" : ""}.txt`);
    const pictures = join(OUT, "pictures", check.name);
    mkdirSync(pictures, { recursive: true });
    const args = check.args.map((a) => a.replace("{out}", pictures));
    // The child writes straight into the file: a pipe would lose the end of what a script prints just before it calls process.exit().
    const fd = openSync(file, "w");
    const started = Date.now();
    const child = spawn(process.execPath, [join("scripts/look", args[0]), ...args.slice(1)], {
      cwd: ROOT,
      env: { ...process.env, LOOK_OUT: pictures, _ZO_DOCTOR: "0" },
      stdio: ["ignore", fd, fd],
      detached: true,
    });
    closeSync(fd);
    const record = { child, check, overlap: running.size > 0 };
    for (const other of running.values()) other.overlap = true;
    running.set(check.name, record);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, check.limit);
    const finish = (code, signal, spawnError) => {
      clearTimeout(timer);
      running.delete(check.name);
      const seconds = (Date.now() - started) / 1000;
      const note = spawnError ? `could not start: ${spawnError}` : timedOut ? `killed: still running after ${Math.round(check.limit / 1000)} s` : signal ? `killed by ${signal}` : `exit code ${code}`;
      appendFileSync(file, `\n[run-set] ${note} after ${Math.round(seconds)} s\n`);
      const text = readFileSync(file, "utf8");
      let read = readResult(text, spawnError || timedOut || signal ? 1 : code);
      if (timedOut || signal || spawnError) read = { ...read, result: "FAIL", why: note };
      done({ name: check.name, ...read, firstFail: read.result === "FAIL" ? firstFailLine(text, read.why) : "", seconds, overlap: record.overlap, file });
    };
    child.on("error", (e) => finish(null, null, e.message));
    child.on("close", (code, signal) => finish(code, signal, null));
  });
}

// ---------------------------------------------------------------------------- the run
let seedNow = null; // the state the database is in, when known
let touched = false; // a seed or a check has run: the run must end on the plain done seed
const entries = new Map(); // name -> entry
const note = (line) => console.log(line);
let ended = null;
let signalCode = 0;

async function seedState(state) {
  touched = true;
  const label = SEEDS[state].slice(1).join(" ");
  const seconds = await seedFixture(ROOT, SEEDS[state], { label });
  seedNow = state;
  note(`seeded ${label} (${Math.round(seconds)} s)`);
}

async function main() {
  const pending = [...chosen];
  const total = chosen.length;
  const inFlight = new Set();
  let finishedCount = 0;
  const wake = { resolve: null };
  const woken = () => new Promise((r) => (wake.resolve = r));
  const startCheck = (check, rerun) => {
    if (check.seed !== "none") touched = true;
    if (check.seed === "own" || check.writes) seedNow = null; // it reseeds, or adds a book: the state is not known any more
    note(`start ${check.name}${rerun ? " (again, alone)" : ""}${running.size ? ` (with ${[...running.keys()].join(", ")})` : ""}`);
    const p = runCheck(check, { rerun }).then((entry) => {
      inFlight.delete(p);
      seedNow = stateAfter(check, entry.result, seedNow); // a check that leaves a state leaves it only when it passed; else it is not known
      if (rerun) {
        const first = entries.get(check.name);
        entries.set(check.name, { ...first, again: entry });
        finishedCount++;
        note(`[${finishedCount}/${total}] again alone: ${summaryLine({ ...entry, name: check.name })}`);
      } else {
        entries.set(check.name, entry);
        // a failure while others were running is run once more, alone, before the others behind it (it is counted when it ends again)
        if (entry.result === "FAIL" && entry.overlap && !check.exclusive) {
          note(`failed with others running, to run again alone: ${summaryLine(entry)}`);
          pending.unshift({ ...check, exclusive: true, rerun: true });
        } else {
          finishedCount++;
          note(`[${finishedCount}/${total}] ${summaryLine(entry)}`);
        }
      }
      wake.resolve?.();
    });
    inFlight.add(p);
  };

  for (;;) {
    if (signalCode) break;
    const step = nextStep({ pending, running: [...running.values()].map((r) => r.check), seedNow, jobs: JOBS });
    if (step.action === "done") break;
    if (step.action === "wait") {
      await woken();
      continue;
    }
    if (step.action === "seed") {
      try {
        await seedState(step.seed);
      } catch (e) {
        if (signalCode) break; // the run was stopped while it seeded: nothing failed, finish() seeds the done state
        // a second failure fails the check that needed it, with the reason; the run goes on with the rest
        const failed = pending.shift();
        note(`${e.message}`);
        entries.set(failed.name, { name: failed.name, result: "FAIL", passed: 0, failed: 0, seconds: 0, why: `seed failed: ${e.message}`.slice(0, 300), overlap: false });
        finishedCount++;
        note(`[${finishedCount}/${total}] ${summaryLine(entries.get(failed.name))}`);
        seedNow = null;
      }
      continue;
    }
    for (const c of step.checks) {
      pending.splice(pending.indexOf(c), 1);
      startCheck(c, !!c.rerun);
    }
  }
  while (inFlight.size) await Promise.race(inFlight);
}

/** The end of every run, however it ends: nothing running, the database on the plain done seed, then the summary and the last line. */
async function finish(crash) {
  await Promise.all([...running.values()].map(({ child }) => killGroup(child)));
  await endSeeds(); // a seed of this script still in flight (the one a check waits for) is ended before the last one starts
  let seedProblem = null;
  if (touched && seedNow !== "done") {
    try {
      await seedState("done");
    } catch (e) {
      seedProblem = `${e.message} (the fixture database may not be on the plain done seed: seed it by hand)`;
    }
  }
  const list = chosen.filter((c) => entries.has(c.name)).map((c) => entries.get(c.name));
  const missing = chosen.filter((c) => !entries.has(c.name)).map((c) => c.name);
  const { lines, pass, rerunPasses } = summarize(list);
  console.log("");
  console.log(`summary (${OUT}):`);
  for (const l of lines) console.log(l);
  if (missing.length) console.log(`not run: ${missing.join(", ")}`);
  if (crash) console.log(`run-set stopped: ${crash.message ?? crash}`);
  if (seedProblem) console.log(seedProblem);
  for (const l of rerunPasses) console.log(l);
  const ok = pass && !missing.length && !crash && !seedProblem && !signalCode;
  console.log(`RUN-SET END ${ok ? "pass" : "fail"}`);
  return ok;
}

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.on(signal, async () => {
    if (ended) return;
    console.error(`run-set: ${signal}: stopping what runs, then seeding the plain done state`);
    signalCode = code;
    ended = finish(null);
    await ended;
    process.exit(code);
  });
}

let crash = null;
try {
  await main();
} catch (e) {
  crash = e;
}
if (!ended) ended = finish(crash);
const ok = await ended;
process.exit(signalCode || (ok ? 0 : 1));
