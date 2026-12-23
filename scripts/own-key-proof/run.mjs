#!/usr/bin/env node
/**
 * The proof that a person's own key stays out of our side. README.md says what it does and what it cannot see.
 *
 *   node scripts/own-key-proof/run.mjs [--mode direct|own-key|both] [--story NAME|all] [--plant NAME|all]
 *        [--mongo-url mongodb://127.0.0.1:27017] [--python python3] [--keep]
 *
 * It starts the real API, job runner and worker with a fake provider, draws one manga, stops them, and searches what they
 * received and wrote. The last line is PASS (exit 0) or FAIL (exit 1). With a planted key it must be FAIL.
 */
import "./local-only.mjs"; // first: this process does not leave the machine either

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { framesOf, refusal, startProvider } from "./fake-provider.mjs";
import { drawOneManga, WAYS } from "./person.mjs";
import { clearUp, freePorts, inFolder, interrupt, interrupted, openFolder, otherRuns, problems, runTool, setLastTask, start, stop, until } from "./processes.mjs";
import { look, NAMES, places, plants, printHits, printTable, readGuards } from "./report.mjs";
import { areTheSame, whatIsLeft } from "./same.mjs";
import { stopAt, STORIES } from "./stories.mjs";
import { recordWire } from "./wire.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REPLAY = path.join(ROOT, "scripts/fixtures/replays/happy-prince-two-tales");
const BOOK = path.join(ROOT, "scripts/acceptance/books/happy-prince-two-tales.pdf");
const PAGES = JSON.parse(readFileSync(path.join(REPLAY, "plan.json"), "utf8")).pages.length;
const TIME_LIMIT_S = 900; // on a busy machine a run has taken 489 s
const PLANT_ENDS_AT = "page 6"; // a planted key is found in a part of a manga too
const CAUGHT = "The planted key was found where it was put";

const { values: options } = parseArgs({
  options: {
    mode: { type: "string", default: "direct" },
    "pages-at-once": { type: "string" },
    plant: { type: "string" },
    story: { type: "string" },
    "provider-echoes": { type: "boolean", default: false },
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
const ownKey = options.mode === "own-key";
const PLANTS = plants({ ownKey });
if (options["provider-echoes"]) options.story = "echoes"; // its short name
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

/** `open`: every signed-in person may make manga, and draw with a key of their own. Else the site owner only. */
async function startServers(provider, { open, pagesAtOnce }) {
  const [mongoPort, workerPort, apiPort] = await freePorts(3);
  await startDatabase(mongoPort);
  const token = randomBytes(32).toString("hex"); // between our servers
  const servers = { worker: `http://127.0.0.1:${workerPort}`, api: `http://127.0.0.1:${apiPort}`, token, web: "http://localhost:9" };

  // As start.sh starts them. Added: the guards, the recorder, and that Node itself refuses the worker any file outside our folder.
  // (The one in /proc is Linux's own: a goal's process says there that it is the first to end when the memory is full.)
  const worker = path.join(ROOT, "apps/agent-worker");
  const tsx = createRequire(path.join(worker, "package.json")).resolve("tsx");
  const permission = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${inFolder()}`, "--allow-fs-write=/proc/self/oom_score_adj", "--allow-addons", "--allow-worker", "--allow-child-process"];
  const loadedFirst = ["--import", pathToFileURL(path.join(HERE, "local-only.mjs")).href, "--import", pathToFileURL(tsx).href];
  start("worker", process.execPath, [...permission, ...loadedFirst, path.join(worker, "src/index.ts")], {
    ...guard("worker", [provider.port]),
    PROOF_PROVIDER: `http://127.0.0.1:${provider.port}`,
    PROOF_GOALS_MAY_REACH: String(apiPort), // a goal on a person's own key asks only our API
    MINIMAX_API_KEY: siteKey,
    AGENT_WORKER_TOKEN: token,
    AGENT_WORKER_PORT: String(workerPort),
    AGENT_WORKER_HOST: "127.0.0.1",
    AGENT_MAX_CONCURRENCY: "4",
    RELAY_URL: `${servers.api}/internal/relay`,
  });
  // The API and the runner do not talk to the worker itself, but to the recorder of the wire.
  wire = await recordWire({ to: workerPort, asked: inFolder("wire-asked.txt"), answered: inFolder("wire-answered.txt") });
  servers.wire = `http://127.0.0.1:${wire.port}`;
  const backend = { AGENT_WORKER_URL: servers.wire, AGENT_WORKER_TOKEN: token, STORAGE_DIR: inFolder("storage"), CORS_ORIGINS: servers.web, MAKING: open ? "open" : "owner", OWN_KEY: !ownKey ? "off" : open ? "open" : "owner" };
  start("api", options.python, ["-m", "app.serve", "recording_app:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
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
    ...(pagesAtOnce && { PAGE_CONCURRENCY: String(pagesAtOnce) }),
  });
  return servers;
}

// ---------------------------------------------------------------- what the worker keeps

const count = (text, pattern) => [...text.matchAll(pattern)].length;

/** What the worker keeps of every run, read from the worker itself. Which runs there were is on the wire. */
async function readOutcomes(servers) {
  const worker = async (address, init, server = servers.worker) =>
    (await fetch(`${server}/internal/v2/${address}`, { ...init, headers: { authorization: `Bearer ${servers.token}`, "content-type": "application/json" } })).json();
  const runsInTheLog = () => count(readFileSync(inFolder("logs/worker.log"), "utf8"), /"method":"POST","url":"\/internal\/v2\/(relay-)?runs"/g);
  let onTheWire;
  await until("each run of the worker on the wire", 30, () => {
    onTheWire = readFileSync(inFolder("wire-asked.txt"), "latin1");
    return count(onTheWire, /^POST \/internal\/v2\/(relay-)?runs HTTP/gm) === runsInTheLog();
  });
  const asked = Object.keys((await worker("egress")).hosts);
  const may = ownKey ? `${new URL(servers.api).host}/internal/relay/v1/messages` : "api.minimax.io/anthropic/v1/messages";
  if (asked.join() !== may) problems.push(`the worker says that it asked: ${asked.join(", ") || "nobody"}`);

  // A run without a book: the worker refuses it before any call and keeps it like the others, with the word in its id.
  // It goes the runner's way, so the word is on the wire too.
  await worker("runs", { method: "POST", body: JSON.stringify({ run_id: word, goal_type: "MANGA_PAGE", input: {} }) }, servers.wire);
  const ids = new Set(Array.from(onTheWire.matchAll(/"run_id": ?"([^"]+)"/g), (match) => match[1])).add(word);
  if (options.plant === "log") await worker(`runs/${userKey}`); // its address goes into the log line of the request
  if (options.plant === "ticket") await worker(`runs/${encodeURIComponent(/relay-v1\|[^"]+/.exec(onTheWire)[0])}`);
  if (options.plant === "site-key") {
    // The first goal once more, as if the runner had forgotten that it is on a person's own key.
    const { relay: _none, ...goal } = JSON.parse(Buffer.from(/ \/internal\/v2\/relay-runs [^]*?\r\n\r\n([^]*?)(\n>>> |$)/.exec(onTheWire)[1], "latin1"));
    await worker("runs", { method: "POST", body: JSON.stringify({ ...goal, run_id: `${word}-again` }) }, servers.wire);
    ids.add(`${word}-again`);
  }
  const outcomes = [];
  for (const id of ids) outcomes.push(await worker(`runs/${id}`));
  writeFileSync(inFolder("outcomes.json"), outcomes.map((outcome) => `${JSON.stringify(outcome)}\n`).join(""));
  if (outcomes.some((outcome) => !outcome.state)) problems.push("the worker no longer has the outcome of every run");
}

// ---------------------------------------------------------------- the run

/** The signature of each ticket for the relay that the runner gave to the worker. No other part of a ticket is a secret. */
function ticketsOnTheWire() {
  const found = readFileSync(inFolder("wire-asked.txt"), "latin1").matchAll(/"relay-v1\|[^"]*\|([0-9a-f]{64})"/g);
  const signatures = [...new Set(Array.from(found, (match) => match[1]))];
  if (signatures.length === 0) problems.push("no ticket was seen on the wire");
  return signatures;
}

async function prove(story) {
  openFolder(word, { keep: options.keep });
  const provider = await startProvider({ replay: REPLAY, record: inFolder("provider-received.txt"), word, trouble: story?.trouble });
  const servers = await startServers(provider, { open: Boolean(options.story), pagesAtOnce: options["pages-at-once"] ?? story?.pagesAtOnce });
  const who = options.story ? "member" : "owner";
  const { manga, stops } = await drawOneManga({ servers, provider, runPython, book: BOOK, pages: PAGES, word, userKey, ownKey, plant: options.plant, story, who });
  await readOutcomes(servers);
  await stop("tab");
  await stop("runner", "worker", "api");
  await provider.close();
  await wire.close();
  const inTheDatabase = options.plant === "database" ? [`--plant=${userKey}`] : [];
  const dumped = await runPython("database-dump", [path.join(HERE, "database.py"), "dump", "--url", mongo.url, "--db", mongo.db, "--out", inFolder("dump"), "--word", word, ...inTheDatabase]);
  const rowsInDatabase = JSON.parse(dumped.split("\n").at(-1));
  await stop("mongo");

  const recording = readFileSync(inFolder("api-received.txt"));
  for (const way of WAYS) if (!recording.includes(`${word}-${way}`)) problems.push(`the recording of the API has no ${way}`);
  const strangers = provider.calls.filter(({ key }) => ![userKey, siteKey].includes(key)).length; // which of the two it may have is in places()
  if (strangers) problems.push(`${strangers} calls came to the provider without a key of this run`);
  const asTold = stops.map(({ code, said }) => [code, said]);
  if (JSON.stringify(asTold) !== JSON.stringify(story?.stops ?? [])) problems.push("the run did not stop where it should, or with other words");
  const amiss = story?.check?.();
  if (amiss) problems.push(amiss);
  const { pdfProcesses, goals, known } = readGuards({ ownKey });

  const texts = { word, user: userKey, site: siteKey, ...(ownKey && { ticket: ticketsOnTheWire() }) };
  const results = places({ rowsInDatabase, ownDatabase: !options["mongo-url"], ownKey }).map((place) => look(place, texts));
  printTable(results);
  printHits(results);
  console.log(`\nThe manga: ${manga.status}, ${manga.pages_accepted} of ${PAGES} pages, ${provider.calls.length} calls to the fake provider.`);
  for (const [code, said] of asTold) console.log(`It stopped on the way with ${code}. The person read: ${said}`);
  console.log(`The guards in the API, the runner, the worker, ${goals} processes of goals and ${pdfProcesses} PDF processes noted these known things, and what is a PROBLEM below:`);
  for (const line of known) console.log(`  ${line}`);
  for (const problem of problems) console.log(`PROBLEM: ${problem}`);

  const wrong = results.filter((result) => result.wrong.length > 0);
  if (options.plant) {
    const { key, place } = PLANTS[options.plant];
    const there = results.find((result) => result.name === place)?.hits[key].length > 0;
    const onlyThePlant = problems.length === 0 && wrong.every((result) => result.wrong.join() === NAMES[key]);
    if (there && onlyThePlant) console.log(`${CAUGHT} (${place}), and nothing else is wrong.`);
    else console.log(there ? "The planted key was found, but something else is wrong too." : "The planted key was NOT found where it was put.");
  }
  process.send?.(whatIsLeft({ word, calls: provider.calls })); // to `--mode both`
  return wrong.length === 0 && problems.length === 0;
}

/**
 * The plant `trace`: the provider repeats the key, and the worker keeps it. On the site's key in an error. On a person's own key in
 * a page, and the tab is one that does not see it (tab.mjs, `blind`).
 */
const repeatsTheKey = ({ goal }) => {
  if (goal !== "page 2") return undefined;
  if (!ownKey) return () => refusal(400, "invalid_request_error", `invalid request: ${userKey} cannot be used here`);
  const inThePage = (next) => ({ ...next, answer: { ...next.answer, purpose: `${next.answer.purpose} ${userKey}` } });
  return (good, { body, next, bytes }) => ({ frames: framesOf(body, inThePage(next), bytes, 1e9) }); // in one frame
};

/** Several runs of this script, two at a time, each with one more pair of arguments. `isRight` looks at the exit code, the output and the message of each. */
async function proveEach(option, values, isRight, more = []) {
  const args = [...process.argv.slice(1).filter((arg, i, all) => arg !== option && all[i - 1] !== option && !arg.startsWith(`${option}=`)), ...more];
  const waiting = [...values];
  const wrong = [];
  const oneAfterTheOther = async () => {
    for (let value = waiting.shift(); value && !interrupted; value = waiting.shift()) {
      const child = spawn(process.execPath, [...args, option, value], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
      const closed = new Promise((done) => child.once("close", done));
      otherRuns.set(child, closed);
      let output = "";
      let message;
      child.once("message", (sent) => (message = sent));
      child.stdout.setEncoding("utf8").on("data", (text) => (output += text));
      const code = await closed;
      otherRuns.delete(child);
      console.log(output);
      if (!isRight({ value, code, output, message })) wrong.push(value);
    }
  };
  await Promise.all([oneAfterTheOther(), oneAfterTheOther()]);
  if (interrupted) return false;
  console.log(`${option}: ${values.length - wrong.length} of ${values.length} runs ended as they must.${wrong.length ? ` Not: ${wrong.join(", ")}.` : ""}`);
  return wrong.length === 0;
}

async function main() {
  if (!["direct", "own-key", "both"].includes(options.mode)) throw new Error("--mode is direct, own-key or both");
  for (const [name, all] of [["plant", PLANTS], ["story", STORIES]]) {
    if (![undefined, "all", ...Object.keys(all)].includes(options[name])) throw new Error(`--${name} is one of ${Object.keys(all).join(", ")}, all`);
  }
  if (options.story && (!ownKey || options.plant)) throw new Error("--story is for --mode own-key, without a plant");
  if (options.plant === "all") return proveEach("--plant", Object.keys(PLANTS), ({ code, output }) => code === 1 && output.includes(CAUGHT));
  if (options.story === "all") return proveEach("--story", Object.keys(STORIES), ({ code }) => code === 0);
  if (options.mode === "both") {
    const left = {};
    const passed = await proveEach("--mode", ["direct", "own-key"], ({ value, code, message }) => (left[value] = message) && code === 0, ["--pages-at-once", "1"]);
    return passed && areTheSame(left.direct, left["own-key"]);
  }
  setTimeout(() => interrupt(`its time limit of ${TIME_LIMIT_S} s`), TIME_LIMIT_S * 1000).unref();
  const story = options.plant ? stopAt(PLANT_ENDS_AT, options.plant === "trace" ? repeatsTheKey : undefined) : STORIES[options.story]?.(userKey);
  console.log(`own-key proof: mode ${options.mode}${options.plant ? `, with a planted ${options.plant}` : ""}${story?.what ? `. The story: ${story.what}` : ""}\n`);
  return prove(story);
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
