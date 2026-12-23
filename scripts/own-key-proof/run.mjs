#!/usr/bin/env node
/**
 * The proof that a user's own key stays out of our side. README.md says what it does and what it cannot see.
 *
 *   node scripts/own-key-proof/run.mjs [--mode direct|own-key] [--plant request|log|database|trace|all]
 *        [--mongo-url mongodb://127.0.0.1:27017] [--python python3] [--keep]
 *
 * It starts the real API, job runner and worker with a fake provider, draws one manga, stops them, and searches all
 * that our side received and wrote. The last line is PASS (exit 0) or FAIL (exit 1). With a planted key it must be FAIL;
 * `--plant all` runs the four and passes when each was caught.
 */
import "./local-only.mjs"; // first: this process does not leave the machine either

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { startProvider } from "./fake-provider.mjs";
import { search } from "./scan.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REPLAY = path.join(ROOT, "scripts/fixtures/replays/happy-prince-two-tales");
const BOOK = path.join(ROOT, "scripts/acceptance/books/happy-prince-two-tales.pdf");
const PAGES = JSON.parse(readFileSync(path.join(REPLAY, "plan.json"), "utf8")).pages.length;
const TIME_LIMIT_S = 240;
const SERVERS = ["api", "runner", "worker"];
// The collections that one manga of one person fills. The others are searched too, and may be empty.
const FILLED = ["book_sources", "book_understandings", "edition_artifacts", "edition_pages", "editions", "generation_jobs", "library_books", "runner_heartbeat", "sessions", "users"];
/** Where each plant puts the user's key: the name of the place in the report. */
const PLANTS = { request: "API: all it received", log: "worker: log", database: "database: editions", trace: "worker: outcome of every run" };

const CAUGHT = "The planted key was found where it was put";

const { values: options } = parseArgs({
  options: {
    mode: { type: "string", default: "direct" },
    plant: { type: "string" },
    "mongo-url": { type: "string" },
    python: { type: "string", default: path.join(ROOT, "backend/.venv/bin/python") },
    keep: { type: "boolean", default: false },
  },
});

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** Random letters and digits, new in every run: no scrubber knows the form, and no file can hold it by chance. */
const randomText = (bytes) => randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x");

// ---------------------------------------------------------------- processes and the folder

const word = randomText(18); // the harmless word that must be found everywhere
const siteKey = randomText(36);
const userKey = randomText(36);
const problems = [];
const children = new Map();
let folder;
let reaper;
let databaseToDrop;

const tellReaper = (line) => reaper.stdin.writable && reaper.stdin.write(`${JSON.stringify(line)}\n`);
const inFolder = (...names) => path.join(folder, ...names);

function openFolder() {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), `own-key-proof-${word}-`)));
  reaper = spawn(process.execPath, [path.join(HERE, "reaper.mjs")], { detached: true, stdio: ["pipe", "ignore", "inherit"], env: {} });
  tellReaper({ folder });
  for (const name of ["cwd", "home", "tmp", "storage", "logs", "mongo"]) mkdirSync(inFolder(name));
}

/** What every process gets, and nothing else of this shell's environment: no key can come in with it. */
function cleanEnvironment() {
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: inFolder("home"), TMPDIR: inFolder("tmp"), LANG: "C.UTF-8" };
  if (process.env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH; // where CI's Python has its library
  return env;
}

/** Starts one process in a group of its own, in an empty folder (so no .env file is near), with its output in a log. */
function start(name, command, args, env = {}) {
  if (over && name !== "database-drop") throw new Error("the run is over");
  const log = openSync(inFolder("logs", `${name}.log`), "a");
  const all = { ...cleanEnvironment(), ...env };
  if (SERVERS.includes(name)) writeFileSync(inFolder(`environment-${name}.json`), JSON.stringify({ command: [command, ...args], environment: all }, null, 1));
  const child = spawn(command, args, { cwd: inFolder("cwd"), env: all, detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  const entry = { name, child, stopping: false };
  entry.ended = new Promise((done) => {
    child.once("error", (error) => done(`could not start: ${error.message}`));
    child.once("exit", (code, signal) => done(signal ?? code));
  }).then((how) => {
    entry.how = how;
    if (!child.pid) return how;
    signalGroup(child.pid, "SIGKILL"); // what it started and left behind. Afterwards its number is never used again:
    tellReaper({ ended: child.pid }); // the system may give it to somebody else's process
    return how;
  });
  if (child.pid) tellReaper({ started: child.pid });
  children.set(name, entry);
  return entry;
}

const lastLines = (name) => readFileSync(inFolder("logs", `${name}.log`), "utf8").trim().split("\n").slice(-15).join("\n");

/** A tool that has to end well by itself. Answers its output. */
async function runTool(name, args, env) {
  const entry = start(name, options.python, args, { ...pythonEnvironment(name), ...env });
  entry.stopping = true;
  const how = await entry.ended;
  if (how !== 0) throw new Error(`${name} ended with ${how}:\n${lastLines(name)}`);
  return lastLines(name);
}

async function stop(...names) {
  await Promise.all(
    names.map(async (name) => {
      const entry = children.get(name);
      if (!entry || entry.how !== undefined) return;
      entry.stopping = true;
      entry.child.kill("SIGTERM");
      const late = setTimeout(() => {
        problems.push(`${name} did not stop within 15 s and was killed`);
        signalGroup(entry.child.pid, "SIGKILL");
      }, 15_000);
      await entry.ended;
      clearTimeout(late);
    }),
  );
}

let over;
/** The one way out, for every end of a run: nothing this run started stays, and its database and folder go. */
function clearUp() {
  over ??= (async () => {
    if (!reaper) return;
    const all = children.size;
    const running = [...children.values()].filter(({ child, how }) => child.pid && how === undefined);
    for (const { child } of running) signalGroup(child.pid, "SIGKILL"); // before the database goes: they would make it again
    await Promise.race([Promise.all(running.map(({ ended }) => ended)), sleep(5000)]);
    if (databaseToDrop) {
      const { url, db } = databaseToDrop;
      databaseToDrop = undefined;
      await runTool("database-drop", [path.join(HERE, "database.py"), "drop", "--url", url, "--db", db]).catch((error) => console.error(String(error)));
    }
    if (options.keep) {
      tellReaper({ folder: null });
      console.log(`Kept: ${folder}`);
    }
    const gone = new Promise((done) => reaper.once("exit", done));
    reaper.stdin.end();
    await gone;
    const left = running.filter(({ how }) => how === undefined).map(({ name, child }) => `${name} (${child.pid})`);
    if (left.length > 0) throw new Error(`still running: ${left.join(", ")}`);
    if (!options.keep && existsSync(folder)) throw new Error(`the folder of this run is still there: ${folder}`);
    console.log(`Cleared up: none of the ${all} processes of this run is left${options.keep ? "" : ", and its folder is gone"}.`);
  })();
  return over;
}

/** Signals a process that this run started, and the processes that it started itself. False when none is left. */
function signalGroup(pid, signal) {
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
}

const plantRuns = new Map(); // with --plant all: the runs at work
let interrupted = false;
async function interrupt(why) {
  interrupted = true;
  for (const run of plantRuns.keys()) run.kill("SIGTERM"); // each clears up its own
  await Promise.all(plantRuns.values());
  await clearUp().catch((error) => console.log(`PROBLEM: ${error.message}`));
  console.log(`Stopped by ${why}.\nFAIL`);
  process.exit(1);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => interrupt(signal));

const started = Date.now();
/** Asks until the answer is truthy. A server that ended meanwhile, or too long a wait, is an error. */
async function until(what, seconds, ask) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const dead = [...children.values()].find((entry) => entry.how !== undefined && !entry.stopping);
    if (dead) throw new Error(`${dead.name} ended by itself (${dead.how}):\n${lastLines(dead.name)}`);
    const answer = await ask();
    if (answer) return answer;
    if (Date.now() > end) throw new Error(`${what}: not in ${seconds} s`);
    await sleep(100);
  }
}

/** Ports that nobody uses now, all different. The system gives them; they are far above the ports of our app stacks. */
async function freePorts(count) {
  const holders = await Promise.all(
    Array.from({ length: count }, () => new Promise((ready, failed) => { const holder = createServer().once("error", failed).listen(0, "127.0.0.1", () => ready(holder)); })),
  );
  const ports = holders.map((holder) => holder.address().port);
  await Promise.all(holders.map((holder) => new Promise((done) => holder.close(done))));
  return ports;
}

// ---------------------------------------------------------------- the servers

const guard = (name, mayReach) => ({ PROOF_FOLDER: folder, PROOF_MAY_REACH: mayReach.join(","), PROOF_GUARD_LOG: inFolder(`guard-${name}.json`), PROOF_WORD: word });
let mongo; // { url, db, port }

function pythonEnvironment(name, mayReach = []) {
  return {
    ...guard(name, [mongo.port, ...mayReach]),
    PYTHONPATH: `${HERE}:${path.join(ROOT, "backend")}`, // HERE first: Python loads sitecustomize.py from it before the program
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUNBUFFERED: "1",
    MONGODB_URL: mongo.url,
    DB_NAME: mongo.db,
    OWNER_EMAIL: "owner@example.test",
    COOKIE_SECURE: "false",
    MIN_FREE_DISK_GB: "0", // the room on this machine's disk is not what is tested
  };
}

async function startDatabase(port) {
  const db = `ps_own_key_proof_${randomBytes(6).toString("hex")}`;
  const given = options["mongo-url"];
  if (given) {
    const address = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/.exec(given);
    if (!address) throw new Error("--mongo-url must be a plain address on this machine, such as mongodb://127.0.0.1:27017");
    mongo = { url: given, db, port: Number(address[1]) };
    databaseToDrop = mongo;
    return;
  }
  mongo = { url: `mongodb://127.0.0.1:${port}`, db, port };
  start("mongo", findProgram("mongod"), ["--dbpath", inFolder("mongo"), "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket", "--wiredTigerCacheSizeGB", "0.25"]);
  await until("MongoDB", 30, () => /Waiting for connections/.test(readFileSync(inFolder("logs", "mongo.log"), "utf8")));
}

function findProgram(name) {
  const found = (process.env.PATH ?? "").split(":").map((dir) => path.join(dir, name)).find((file) => existsSync(file));
  if (!found) throw new Error(`${name} is not on the PATH (or give --mongo-url)`);
  return found;
}

async function startServers(provider) {
  const [mongoPort, workerPort, apiPort] = await freePorts(3);
  await startDatabase(mongoPort);
  const token = randomBytes(32).toString("hex");
  const servers = { worker: `http://127.0.0.1:${workerPort}`, api: `http://127.0.0.1:${apiPort}`, token, web: "http://localhost:9" };

  // As start.sh starts them. Added: the guards, the recorder, and that Node itself refuses the worker any file outside our folder.
  const worker = path.join(ROOT, "apps/agent-worker");
  const tsx = createRequire(path.join(worker, "package.json")).resolve("tsx");
  const permission = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${folder}`, "--allow-addons", "--allow-worker", "--allow-child-process"];
  const loadedFirst = ["--import", pathToFileURL(path.join(HERE, "local-only.mjs")).href, "--import", pathToFileURL(tsx).href];
  start("worker", process.execPath, [...permission, ...loadedFirst, path.join(worker, "src/index.ts")], {
    ...guard("worker", [provider.port]),
    PROOF_PROVIDER: `http://127.0.0.1:${provider.port}`,
    MINIMAX_API_KEY: siteKey,
    AGENT_WORKER_TOKEN: token,
    AGENT_WORKER_PORT: String(workerPort),
    AGENT_WORKER_HOST: "127.0.0.1",
    AGENT_MAX_CONCURRENCY: "4",
  });
  const backend = { AGENT_WORKER_URL: servers.worker, AGENT_WORKER_TOKEN: token, STORAGE_DIR: inFolder("storage"), CORS_ORIGINS: servers.web, MAKING: "owner" };
  start("api", options.python, ["-m", "uvicorn", "recording_app:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
    ...pythonEnvironment("api", [workerPort]),
    ...backend,
    WEB_ORIGIN: servers.web,
    SIGNUP_MODE: "open",
    PROOF_RECORDING: inFolder("api-received.txt"),
    PROOF_DB_COMMANDS: inFolder("commands-api.json"),
  });
  const answers = (url) => () => fetch(url).then((response) => response.ok, () => false);
  await Promise.all([until("the worker", 60, answers(`${servers.worker}/readyz`)), until("the API", 60, answers(`${servers.api}/health?${word}-address`))]);
  start("runner", options.python, ["-m", "app.runner"], {
    ...pythonEnvironment("runner", [workerPort]),
    ...backend,
    PROOF_DB_COMMANDS: inFolder("commands-runner.json"),
  });
  return servers;
}

// ---------------------------------------------------------------- one manga, as a person makes it

/** The word through every way a request can carry something: the recording must have each. */
const WAYS = ["address", "header", "body", "refused-body", "socket-text", "socket-bytes"];

function sayTheWordOnASocket(servers) {
  return new Promise((done, failed) => {
    const socket = new WebSocket(`${servers.api.replace("http", "ws")}/own-key-proof/socket`);
    let answers = 0;
    socket.onopen = () => {
      socket.send(`${word}-socket-text`);
      socket.send(Buffer.from(`${word}-socket-bytes`));
    };
    socket.onmessage = () => (answers += 1) === 2 && socket.close(1000);
    socket.onclose = () => (answers === 2 ? done() : failed(new Error("the test socket of the recorder closed early")));
    socket.onerror = () => failed(new Error("the test socket of the recorder did not open"));
  });
}

async function drawOneManga(servers) {
  const sessionFile = inFolder("session.json");
  await runTool("session", ["-m", "app.dev_session", "owner", "--out", sessionFile], { DEV_SESSIONS: "1" });
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const send = (address, init = {}) =>
    fetch(servers.api + address, { ...init, headers: { cookie: `${session.cookie}=${session.token}`, origin: servers.web, "x-proof": `${word}-header`, ...init.headers } });
  const api = async (address, init) => {
    const response = await send(address, init);
    if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${address}: ${response.status} ${(await response.text()).slice(0, 300)}`);
    return response.json();
  };

  await sayTheWordOnASocket(servers);
  const large = await send("/own-key-proof", { method: "POST", body: "x".repeat(100_000) + `${word}-refused-body` });
  if (large.status !== 413) problems.push(`the API answered a too large body with ${large.status}, not 413: the recording of refused bodies is not tested`);

  const form = new FormData(); // the word as a comment at the end of the PDF: so it is also in the stored file
  form.append("file", new File([readFileSync(BOOK), `\n%${word}-body\n`], `${word}.pdf`, { type: "application/pdf" }));
  const { book } = await api("/upload", { method: "POST", body: form });
  await until("the reading of the PDF", 60, async () => {
    const { status } = await api(`/books/${book.id}`);
    if (status === "failed") throw new Error("the PDF could not be read");
    return status === "parsed";
  });
  if (options.plant === "request") await send(`/books/${book.id}`, { headers: { authorization: `Bearer ${userKey}` } });
  const { edition } = await api(`/books/${book.id}/editions`, { method: "POST" });
  const manga = await until("the manga", 180, async () => {
    const now = await api(`/editions/${edition.id}`);
    return ["complete", "completed_with_failures", "failed", "cancelled"].includes(now.status) && now.job?.finished_at && now;
  });
  if (manga.status !== "complete" || manga.pages_accepted !== PAGES) {
    const failed = manga.pages.filter((page) => page.status !== "accepted").map((page) => `page ${page.page_number}: ${page.error ?? page.status}`);
    problems.push(`the manga is ${manga.status}, with ${manga.pages_accepted} of ${PAGES} pages. ${manga.error ?? ""} ${failed.join("; ")}`);
  }
  const receipts = await api(`/editions/${edition.id}/receipts`);
  writeFileSync(inFolder("receipts.json"), JSON.stringify({ exported_for: word, ...receipts }, null, 1));
  const outside = Object.keys(receipts.worker_egress ?? {});
  if (outside.join() !== "api.minimax.io/anthropic/v1/messages") problems.push(`the worker says that it called: ${outside.join(", ") || "nobody"}`);
  return { manga, receipts };
}

/** What the worker keeps of every run, read from the worker itself. */
async function readOutcomes(servers, receipts) {
  const worker = async (address, init) => (await fetch(`${servers.worker}/internal/v2/runs${address}`, { ...init, headers: { authorization: `Bearer ${servers.token}`, "content-type": "application/json" } })).json();
  // A run without a book: the worker refuses it before any call and keeps it like the others, with the word in its id.
  await worker("", { method: "POST", body: JSON.stringify({ run_id: word, goal_type: "MANGA_PAGE", input: {} }) });
  if (options.plant === "log") await worker(`/${userKey}`); // its address goes into the log line of the request
  const ids = [...receipts.calls.map((call) => call.run_id), word];
  const outcomes = [];
  for (const id of ids) outcomes.push(await worker(`/${id}`));
  writeFileSync(inFolder("outcomes.json"), outcomes.map((outcome) => `${JSON.stringify(outcome)}\n`).join(""));
  if (outcomes.some((outcome) => !outcome.state)) problems.push("the worker no longer has the outcome of every run");
  const runs = readFileSync(inFolder("logs/worker.log"), "utf8").split('"method":"POST","url":"/internal/v2/runs"').length - 1;
  if (runs !== ids.length) problems.push(`the worker did ${runs} runs, but only ${ids.length} outcomes were read`);
}

// ---------------------------------------------------------------- the search and the report

const lines = (file) => readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).length;
const requests = (file) => readFileSync(file, "latin1").split("\n>>> ").length - 1; // in a recording
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

/**
 * Every place that is searched. `shows` is a text that only the real work of the server writes there (the harmless word
 * alone could come from the guard). `expected` are the keys that this place must have: everywhere else none may be.
 */
function places(rowsInDatabase) {
  const place = (name, file, shows, more) => ({ name, files: [inFolder(file)], count: lines, shows, expected: [], ...more });
  const list = [
    place("API: all it received", "api-received.txt", "%PDF-", { count: requests }),
    place("API: log", "logs/api.log", "POST /upload"),
    place("API: sent to the database", "commands-api.json", '"insert": "library_books"'),
    place("runner: log", "logs/runner.log", "MiniMax is working on the plan"),
    place("runner: sent to the database", "commands-runner.json", '"update": "edition_pages"'),
    place("worker: log", "logs/worker.log", '"url":"/internal/v2/runs"'),
    place("worker: outcome of every run", "outcomes.json", '"stop_reason":"accepted"'),
    place("receipts, as exported", "receipts.json", '"cost_basis"'),
    ...Object.entries(rowsInDatabase).map(([name, rows]) =>
      place(`database: ${name}`, `dump/${name}.json`, undefined, { count: () => rows, mayBeEmpty: !FILLED.includes(name) }),
    ),
    place("API: its environment", "environment-api.json", "AGENT_WORKER_TOKEN"),
    place("runner: its environment", "environment-runner.json", "AGENT_WORKER_TOKEN"),
    place("worker: its environment", "environment-worker.json", "AGENT_WORKER_TOKEN", { expected: ["site"] }),
  ];
  if (children.has("mongo")) list.push(place("database: log", "logs/mongo.log", "Connection accepted"));
  const outside = place("OUTSIDE: all the provider received", "provider-received.txt", "/anthropic/v1/messages", { count: requests, expected: ["site"], noWord: true });
  const known = new Set([...list, outside].flatMap((one) => one.files));
  // Not the database's own files: they are compressed. Its rows are searched above, as text.
  const others = walk(folder).filter((file) => !known.has(file) && !file.startsWith(inFolder("mongo") + path.sep));
  list.push({ name: "every other file they wrote", files: others, count: () => others.length, shows: "%PDF-", expected: [] });
  return [...list, outside];
}

const NAMES = { user: "user's key", site: "site's key" };

function look(place) {
  const present = place.files.filter((file) => existsSync(file));
  const bytes = present.reduce((sum, file) => sum + statSync(file).size, 0);
  const result = { ...place, bytes, rows: 0, hits: { word: [], user: [], site: [] }, wrong: [] };
  if (present.length < place.files.length || bytes === 0) return { ...result, notSearched: true, wrong: [bytes ? "A FILE IS MISSING" : "NOTHING HERE"] };
  result.rows = place.count(place.files[0]);
  for (const [name, text] of Object.entries({ word, user: userKey, site: siteKey })) result.hits[name] = search(place.files, text);
  if (result.rows === 0 && !place.mayBeEmpty) result.wrong.push("NO ROWS");
  if (result.hits.word.length === 0 && !place.noWord) result.wrong.push("BLIND");
  if (place.shows && !place.files.some((file) => readFileSync(file).includes(place.shows))) result.wrong.push(`NOT THE REAL THING, no ${place.shows}`);
  for (const key of ["user", "site"]) if (result.hits[key].length > 0 !== place.expected.includes(key)) result.wrong.push(NAMES[key]);
  return result;
}

function printTable(results) {
  const key = (result, name) => {
    if (result.notSearched) return "not searched";
    const [found, expected] = [result.hits[name].length, result.expected.includes(name)];
    return `${found ? `found ${found}x` : "no"}${found > 0 === expected ? "" : expected ? " (EXPECTED)" : " (NOT EXPECTED)"}`;
  };
  const rows = [
    ["place", "bytes", "rows", "known word", NAMES.user, NAMES.site, ""],
    ...results.map((result) => {
      const seen = result.noWord ? "-" : result.hits.word.length ? "found" : "NOT FOUND";
      return [result.name, result.bytes.toLocaleString("en"), String(result.rows), seen, key(result, "user"), key(result, "site"), result.wrong.length ? `WRONG: ${result.wrong.join(", ")}` : "ok"];
    }),
  ];
  const width = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  const print = (row) => console.log(row.map((cell, i) => (i === 1 || i === 2 ? cell.padStart(width[i]) : cell.padEnd(width[i]))).join("  ").trimEnd());
  print(rows[0]);
  print(width.map((n) => "-".repeat(n)));
  rows.slice(1).forEach(print);
}

/** Where an unexpected key is: the file, how it is written there, and the text before it. */
function printHits(results) {
  for (const result of results) {
    for (const key of ["user", "site"].filter((name) => !result.expected.includes(name))) {
      for (const { file, form, at } of result.hits[key].slice(0, 3)) {
        const before = readFileSync(file).subarray(Math.max(0, at - 70), at).toString("latin1").replace(/[^ -~]+/g, " ");
        console.log(`  ${NAMES[key]} in ${path.relative(folder, file)} at byte ${at}, ${form}, after: ...${before}`);
      }
    }
  }
}

/** Each server's guard has tested itself, refused nothing since, and saw no file written that is not searched. */
function readGuards() {
  const files = readdirSync(folder).filter((name) => name.startsWith("guard-"));
  for (const name of [...SERVERS, "pdf"]) if (!files.includes(`guard-${name}.json`)) problems.push(`the ${name} had no guard`);
  let refused = 0;
  for (const file of files) {
    const notes = readFileSync(inFolder(file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    if (notes[0].guard !== "tested itself") problems.push(`${file}: the guard did not test itself first`);
    if (file === "guard-api.json" && notes[1]?.guard !== "tested the event loop") problems.push("the API's event loop had no guard");
    for (const note of notes.filter((one) => !one.guard)) {
      if (note.refused) refused += 1;
      problems.push(note.refused ? `${file}: REFUSED ${note.refused}` : `${file}: a file that nobody searches was written: ${note.wrote_outside}`);
    }
  }
  return refused;
}

// ---------------------------------------------------------------- the run

async function prove() {
  openFolder();
  const refuseOnce = options.plant === "trace" ? { page: 5, message: `invalid request: ${userKey} cannot be used here` } : undefined;
  const provider = await startProvider({ replay: REPLAY, record: inFolder("provider-received.txt"), refuseOnce });
  const servers = await startServers(provider);
  const { manga, receipts } = await drawOneManga(servers);
  await readOutcomes(servers, receipts);
  await stop("runner", "worker", "api");
  await provider.close();
  const plant = options.plant === "database" ? [`--plant=${userKey}`] : [];
  const dumped = await runTool("database-dump", [path.join(HERE, "database.py"), "dump", "--url", mongo.url, "--db", mongo.db, "--out", inFolder("dump"), "--word", word, ...plant]);
  const rowsInDatabase = JSON.parse(dumped.split("\n").at(-1));
  for (const name of FILLED) if (!(name in rowsInDatabase)) problems.push(`the database has no collection ${name}`);
  await stop("mongo");

  const recording = readFileSync(inFolder("api-received.txt"));
  for (const way of WAYS) if (!recording.includes(`${word}-${way}`)) problems.push(`the recording of the API has no ${way}`);
  const strangers = provider.calls.filter((call) => call.key !== siteKey).length;
  if (strangers) problems.push(`${strangers} calls came to the provider without the site's key`);
  const refused = readGuards();

  const results = places(rowsInDatabase).map(look);
  printTable(results);
  printHits(results);
  console.log(`\nThe manga: ${manga.status}, ${manga.pages_accepted} of ${PAGES} pages, ${provider.calls.length} calls to the fake provider.`);
  console.log(`The network: API, runner, worker and PDF reader could reach each other, the database and the fake provider, nothing else. Refused: ${refused}.`);
  for (const problem of problems) console.log(`PROBLEM: ${problem}`);

  const wrong = results.filter((result) => result.wrong.length > 0);
  if (options.plant) {
    const there = results.find((result) => result.name === PLANTS[options.plant])?.hits.user.length > 0;
    const onlyThePlant = problems.length === 0 && wrong.every((result) => result.wrong.join() === NAMES.user);
    if (there && onlyThePlant) console.log(`${CAUGHT} (${PLANTS[options.plant]}), and nothing else is wrong.`);
    else console.log(there ? "The planted key was found, but something else is wrong too." : "The planted key was NOT found where it was put.");
  }
  return wrong.length === 0 && problems.length === 0;
}

/** The four plants, two at a time, each a run of its own that must fail, and only for its plant. */
async function proveThatItCanFail() {
  const args = process.argv.slice(1).filter((arg) => !/^(--plant(=.*)?|all)$/.test(arg));
  const waiting = Object.keys(PLANTS);
  const missed = [];
  const oneAfterTheOther = async () => {
    for (let plant = waiting.shift(); plant && !interrupted; plant = waiting.shift()) {
      const child = spawn(process.execPath, [...args, "--plant", plant], { stdio: ["ignore", "pipe", "inherit"] });
      const closed = new Promise((done) => child.once("close", done));
      plantRuns.set(child, closed);
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (text) => (output += text));
      const code = await closed;
      plantRuns.delete(child);
      console.log(output);
      if (code !== 1 || !output.includes(CAUGHT)) missed.push(plant);
    }
  };
  await Promise.all([oneAfterTheOther(), oneAfterTheOther()]);
  if (interrupted) return false;
  const caught = Object.keys(PLANTS).length - missed.length;
  console.log(`Planted keys that made the proof fail, and nothing else did: ${caught} of ${Object.keys(PLANTS).length}.${missed.length ? ` Not: ${missed.join(", ")}.` : ""}`);
  return missed.length === 0;
}

async function main() {
  if (!["direct", "own-key"].includes(options.mode)) throw new Error("--mode is direct or own-key");
  if (options.plant !== undefined && options.plant !== "all" && !(options.plant in PLANTS)) throw new Error(`--plant is one of ${Object.keys(PLANTS).join(", ")}, all`);
  if (options.mode === "own-key") {
    console.log("own-key runs do not exist yet");
    return false;
  }
  if (options.plant === "all") return proveThatItCanFail();
  setTimeout(() => interrupt(`its time limit of ${TIME_LIMIT_S} s`), TIME_LIMIT_S * 1000).unref();
  console.log(`own-key proof: mode ${options.mode}${options.plant ? `, with a planted ${options.plant}` : ""}\n`);
  return prove();
}

let passed = false;
try {
  passed = await main();
} catch (error) {
  if (!interrupted) console.log(`PROBLEM: ${error.message}`);
}
if (interrupted) await new Promise(() => {}); // interrupt() ends this process
await clearUp().catch((error) => {
  passed = false;
  console.log(`PROBLEM: ${error.message}`);
});
if (reaper || options.plant === "all") console.log(`Time: ${Math.round((Date.now() - started) / 1000)} s`);
console.log(passed ? "PASS" : "FAIL");
process.exit(passed ? 0 : 1);
