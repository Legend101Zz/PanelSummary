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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { startProvider } from "./fake-provider.mjs";
import { clearUp, freePorts, inFolder, interrupt, interrupted, openFolder, plantRuns, problems, runTool, setLastTask, start, stop, until } from "./processes.mjs";
import { recordWire } from "./wire.mjs";
import { look, NAMES, places, PLANTS, printHits, printTable, readGuards } from "./report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REPLAY = path.join(ROOT, "scripts/fixtures/replays/happy-prince-two-tales");
const BOOK = path.join(ROOT, "scripts/acceptance/books/happy-prince-two-tales.pdf");
const PAGES = JSON.parse(readFileSync(path.join(REPLAY, "plan.json"), "utf8")).pages.length;
const TIME_LIMIT_S = 240;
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

/** Random letters and digits, new in every run: no scrubber knows the form, and no file can hold it by chance. */
const randomText = (bytes) => randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x");

const word = randomText(18); // the harmless word that must be found everywhere
const siteKey = randomText(36);
const userKey = randomText(36);
const started = Date.now();

// ---------------------------------------------------------------- the servers

const guard = (name, mayReach) => ({ PROOF_FOLDER: inFolder(), PROOF_MAY_REACH: mayReach.join(","), PROOF_GUARD_LOG: inFolder(`guard-${name}.json`), PROOF_WORD: word });
let mongo; // { url, db, port }
let wire; // the recorder between the runner and the worker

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

const runPython = (name, args, env) => runTool(name, options.python, args, { ...pythonEnvironment(name), ...env });

async function startDatabase(port) {
  const db = `ps_own_key_proof_${randomBytes(6).toString("hex")}`;
  const given = options["mongo-url"];
  if (given) {
    const address = /^mongodb:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/.exec(given);
    if (!address) throw new Error("--mongo-url must be a plain address on this machine, such as mongodb://127.0.0.1:27017");
    mongo = { url: given, db, port: Number(address[1]) };
    setLastTask("database-drop", () => runPython("database-drop", [path.join(HERE, "database.py"), "drop", "--url", given, "--db", db]));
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
  const permission = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${inFolder()}`, "--allow-addons", "--allow-worker", "--allow-child-process"];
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
  // The API and the runner do not talk to the worker itself, but to the recorder of the wire.
  wire = await recordWire({ to: workerPort, asked: inFolder("wire-asked.txt"), answered: inFolder("wire-answered.txt") });
  servers.wire = `http://127.0.0.1:${wire.port}`;
  const backend = { AGENT_WORKER_URL: servers.wire, AGENT_WORKER_TOKEN: token, STORAGE_DIR: inFolder("storage"), CORS_ORIGINS: servers.web, MAKING: "owner" };
  start("api", options.python, ["-m", "uvicorn", "recording_app:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
    ...pythonEnvironment("api", [wire.port]),
    ...backend,
    WEB_ORIGIN: servers.web,
    SIGNUP_MODE: "open",
    PROOF_RECORDING: inFolder("api-received.txt"),
    PROOF_DB_COMMANDS: inFolder("commands-api.json"),
  });
  const answers = (url) => () => fetch(url).then((response) => response.ok, () => false);
  await Promise.all([until("the worker", 60, answers(`${servers.worker}/readyz`)), until("the API", 60, answers(`${servers.api}/health?${word}-address`))]);
  start("runner", options.python, ["-m", "app.runner"], {
    ...pythonEnvironment("runner", [wire.port]),
    ...backend,
    PROOF_DB_COMMANDS: inFolder("commands-runner.json"),
  });
  return servers;
}

// ---------------------------------------------------------------- one manga, as a person makes it

/** The word through every way a request can carry something: the recording must have each. */
const WAYS = ["address", "header", "body", "refused-body", "socket-text", "socket-bytes", "socket-unread"];

async function sayTheWordOnSockets(servers) {
  const address = `${servers.api.replace("http", "ws")}/own-key-proof`;
  await new Promise((done, failed) => {
    const socket = new WebSocket(`${address}/deaf-socket`); // it reads nothing, and closes after a moment
    socket.onopen = () => socket.send(`${word}-socket-unread`);
    socket.onclose = done;
    socket.onerror = () => failed(new Error("the deaf test socket of the recorder did not open"));
  });
  await new Promise((done, failed) => {
    const socket = new WebSocket(`${address}/socket`);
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
  await runPython("session", ["-m", "app.dev_session", "owner", "--out", sessionFile], { DEV_SESSIONS: "1" });
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const send = (address, init = {}) =>
    fetch(servers.api + address, { ...init, headers: { cookie: `${session.cookie}=${session.token}`, origin: servers.web, "x-proof": `${word}-header`, ...init.headers } });
  const api = async (address, init) => {
    const response = await send(address, init);
    if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${address}: ${response.status} ${(await response.text()).slice(0, 300)}`);
    return response.json();
  };

  await sayTheWordOnSockets(servers);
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
  const worker = async (address, init, server = servers.worker) => (await fetch(`${server}/internal/v2/runs${address}`, { ...init, headers: { authorization: `Bearer ${servers.token}`, "content-type": "application/json" } })).json();
  // A run without a book: the worker refuses it before any call and keeps it like the others, with the word in its id.
  // It goes the runner's way, so the word is on the wire too.
  await worker("", { method: "POST", body: JSON.stringify({ run_id: word, goal_type: "MANGA_PAGE", input: {} }) }, servers.wire);
  if (options.plant === "log") await worker(`/${userKey}`); // its address goes into the log line of the request
  const ids = [...receipts.calls.map((call) => call.run_id), word];
  const outcomes = [];
  for (const id of ids) outcomes.push(await worker(`/${id}`));
  writeFileSync(inFolder("outcomes.json"), outcomes.map((outcome) => `${JSON.stringify(outcome)}\n`).join(""));
  if (outcomes.some((outcome) => !outcome.state)) problems.push("the worker no longer has the outcome of every run");
  const runs = readFileSync(inFolder("logs/worker.log"), "utf8").split('"method":"POST","url":"/internal/v2/runs"').length - 1;
  if (runs !== ids.length) problems.push(`the worker did ${runs} runs, but only ${ids.length} outcomes were read`);
}

// ---------------------------------------------------------------- the run

async function prove() {
  openFolder(word, { keep: options.keep });
  const refuseOnce = options.plant === "trace" ? { page: 5, message: `invalid request: ${userKey} cannot be used here` } : undefined;
  const provider = await startProvider({ replay: REPLAY, record: inFolder("provider-received.txt"), refuseOnce });
  const servers = await startServers(provider);
  const { manga, receipts } = await drawOneManga(servers);
  await readOutcomes(servers, receipts);
  await stop("runner", "worker", "api");
  await provider.close();
  await wire.close();
  const plant = options.plant === "database" ? [`--plant=${userKey}`] : [];
  const dumped = await runPython("database-dump", [path.join(HERE, "database.py"), "dump", "--url", mongo.url, "--db", mongo.db, "--out", inFolder("dump"), "--word", word, ...plant]);
  const rowsInDatabase = JSON.parse(dumped.split("\n").at(-1));
  await stop("mongo");

  const recording = readFileSync(inFolder("api-received.txt"));
  for (const way of WAYS) if (!recording.includes(`${word}-${way}`)) problems.push(`the recording of the API has no ${way}`);
  const strangers = provider.calls.filter((call) => call.key !== siteKey).length;
  if (strangers) problems.push(`${strangers} calls came to the provider without the site's key`);
  const { pdfProcesses, known } = readGuards();

  const texts = { word, user: userKey, site: siteKey };
  const results = places({ rowsInDatabase, ownDatabase: !options["mongo-url"] }).map((place) => look(place, texts));
  printTable(results);
  printHits(results);
  console.log(`\nThe manga: ${manga.status}, ${manga.pages_accepted} of ${PAGES} pages, ${provider.calls.length} calls to the fake provider.`);
  console.log(`The guards in the API, the runner, the worker and ${pdfProcesses} PDF processes noted these known things, and what is a PROBLEM below:`);
  for (const line of known) console.log(`  ${line}`);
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
console.log(`Time: ${Math.round((Date.now() - started) / 1000)} s`);
console.log(passed ? "PASS" : "FAIL");
process.exit(passed ? 0 : 1);
