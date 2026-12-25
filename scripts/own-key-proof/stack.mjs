/**
 * The servers of the proof: the real API, job runner and worker, each with its guard, a database of their own, and the
 * recorder on the wire. run.mjs draws a manga on them from Node; scripts/look/own-key-check.mjs does it in a real browser.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { freePorts, inFolder, problems, runTool, setLastTask, start, stop, until } from "./processes.mjs";
import { recordWire } from "./wire.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "../..");
export const REPLAY = path.join(ROOT, "scripts/fixtures/replays/happy-prince-two-tales");
export const BOOK = path.join(ROOT, "scripts/acceptance/books/happy-prince-two-tales.pdf");
export const PAGES = JSON.parse(readFileSync(path.join(REPLAY, "plan.json"), "utf8")).pages.length;
export const PYTHON = path.join(ROOT, "backend/.venv/bin/python");

/** Random letters and digits, new in every run: no scrubber knows the form, and no file can hold it by chance. */
export const randomText = (bytes) => randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x");

/** The signature of each ticket for the relay that the runner gave to the worker. No other part of a ticket is a secret. */
export function ticketsOnTheWire() {
  const found = readFileSync(inFolder("wire-asked.txt"), "latin1").matchAll(/"relay-v1\|[^"]*\|([0-9a-f]{64})"/g);
  const signatures = [...new Set(Array.from(found, (match) => match[1]))];
  if (signatures.length === 0) problems.push("no ticket was seen on the wire");
  return signatures;
}

/**
 * `word`: the harmless word that must be found everywhere. `ownKey`: whether a person may draw on a key of their own. `web`: the
 * address of the site that the API lets in. `mongoUrl`: a database server that is there already.
 */
export function theStack({ word, siteKey, ownKey, python = PYTHON, mongoUrl, web = "http://localhost:9" }) {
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

  const runPython = (name, args, env) => runTool(name, python, args, { ...pythonEnvironment(name), ...env });

  async function startDatabase(port) {
    const db = `ps_own_key_proof_${randomBytes(6).toString("hex")}`;
    const given = mongoUrl;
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
    const servers = { worker: `http://127.0.0.1:${workerPort}`, api: `http://127.0.0.1:${apiPort}`, token, web };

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
    start("api", python, ["-m", "app.serve", "recording_app:app", "--host", "127.0.0.1", "--port", String(apiPort)], {
      ...pythonEnvironment("api", [wire.port]),
      ...backend,
      WEB_ORIGIN: servers.web,
      SIGNUP_MODE: "open",
      PROOF_RECORDING: inFolder("api-received.txt"),
      PROOF_DB_COMMANDS: inFolder("commands-api.json"),
    });
    const answers = (url) => () => fetch(url).then((response) => response.ok, () => false);
    await Promise.all([until("the worker", 60, answers(`${servers.worker}/readyz`)), until("the API", 60, answers(`${servers.api}/health?${word}-address`))]);
    start("runner", python, ["-m", "app.runner"], {
      ...pythonEnvironment("runner", [wire.port]),
      ...backend,
      PROOF_DB_COMMANDS: inFolder("commands-runner.json"),
      ...(pagesAtOnce && { PAGE_CONCURRENCY: String(pagesAtOnce) }),
    });
    return servers;
  }

  const count = (text, pattern) => [...text.matchAll(pattern)].length;

  /** What the worker keeps of every run, read from the worker itself. Which runs there were is on the wire. `more`: is asked before the outcomes are read. */
  async function readOutcomes(servers, more) {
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
    await more?.({ worker, onTheWire, ids });
    const outcomes = [];
    for (const id of ids) outcomes.push(await worker(`runs/${id}`));
    writeFileSync(inFolder("outcomes.json"), outcomes.map((outcome) => `${JSON.stringify(outcome)}\n`).join(""));
    if (outcomes.some((outcome) => !outcome.state)) problems.push("the worker no longer has the outcome of every run");
  }

  /** Stops them all and writes the database out as text. `inTheDatabase`: more arguments for database.py. Answers how many rows each collection has. */
  async function endAndDump(provider, inTheDatabase = []) {
    await stop("runner", "worker", "api");
    await provider.close();
    await wire.close();
    const dumped = await runPython("database-dump", [path.join(HERE, "database.py"), "dump", "--url", mongo.url, "--db", mongo.db, "--out", inFolder("dump"), "--word", word, ...inTheDatabase]);
    await stop("mongo");
    return JSON.parse(dumped.split("\n").at(-1));
  }

  return { startServers, runPython, readOutcomes, endAndDump };
}
