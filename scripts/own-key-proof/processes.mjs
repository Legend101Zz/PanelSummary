/**
 * The processes of one run and their folder: start, wait, stop, and leave nothing behind, however the run ends.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export const SERVERS = ["api", "runner", "worker"];
/** Everything that went wrong, for the report. One entry makes the run fail. */
export const problems = [];
const children = new Map();
let folder;
let keepFolder;
let reaper;

const tellReaper = (line) => reaper.stdin.writable && reaper.stdin.write(`${JSON.stringify(line)}\n`);
export const inFolder = (...names) => path.join(folder, ...names);

export function openFolder(word, { keep }) {
  keepFolder = keep;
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

/**
 * Starts one process in a group of its own, in an empty folder (so no .env file is near), with its output in a log. With
 * `talks` it has no log: this process writes to its input and reads all that it prints.
 */
export function start(name, command, args, env = {}, { talks = false } = {}) {
  if (over && name !== lastTask?.name) throw new Error("the run is over");
  const log = talks ? undefined : openSync(inFolder("logs", `${name}.log`), "a");
  const all = { ...cleanEnvironment(), ...env };
  if (SERVERS.includes(name)) writeFileSync(inFolder(`environment-${name}.json`), JSON.stringify({ command: [command, ...args], environment: all }, null, 1));
  const child = spawn(command, args, { cwd: inFolder("cwd"), env: all, detached: true, stdio: talks ? "pipe" : ["ignore", log, log] });
  if (!talks) closeSync(log);
  const entry = { name, child, stopping: false };
  entry.ended = new Promise((done) => {
    child.once("error", (error) => done(`could not start: ${error.message}`));
    child.once(talks ? "close" : "exit", (code, signal) => done(signal ?? code)); // "close": all that it printed is read too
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

const lastLines = (name) => {
  const log = inFolder("logs", `${name}.log`);
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").slice(-15).join("\n") : "(it has no log)";
};

/** Holds a server, so that it does nothing until the promise of `meanwhile` is settled. */
export async function hold(name, meanwhile) {
  const { pid } = children.get(name).child;
  signalGroup(pid, "SIGSTOP");
  try {
    return await meanwhile();
  } finally {
    signalGroup(pid, "SIGCONT");
  }
}

/** A tool that has to end well by itself. Answers its output. */
export async function runTool(name, command, args, env) {
  const entry = start(name, command, args, env);
  entry.stopping = true;
  const how = await entry.ended;
  if (how !== 0) throw new Error(`${name} ended with ${how}:\n${lastLines(name)}`);
  return lastLines(name);
}

/** Asks these processes to end. One that has ended before, or that ends with an error now, is a problem. */
export async function stop(...names) {
  await Promise.all(
    names.map(async (name) => {
      const entry = children.get(name);
      if (!entry) return;
      if (entry.how !== undefined) return problems.push(`${name} ended by itself (${entry.how}) before it was asked to`);
      entry.stopping = true;
      entry.child.kill("SIGTERM");
      const late = setTimeout(() => {
        problems.push(`${name} did not stop within 15 s and was killed`);
        signalGroup(entry.child.pid, "SIGKILL");
      }, 15_000);
      const how = await entry.ended;
      clearTimeout(late);
      if (how !== 0 && how !== "SIGTERM") problems.push(`${name} ended with ${how} when it was asked to stop`);
    }),
  );
}

let lastTask;
/** What clearUp() does after the servers and before the folder goes: `task` may start the process `name`. */
export const setLastTask = (name, task) => (lastTask = { name, task });

let over;
/** The one way out, for every end of a run: nothing this run started stays, and its database and folder go. */
export function clearUp() {
  over ??= (async () => {
    if (!reaper) return;
    const all = children.size;
    const running = [...children.values()].filter(({ child, how }) => child.pid && how === undefined);
    for (const { child } of running) signalGroup(child.pid, "SIGKILL"); // before the database goes: they would make it again
    await Promise.race([Promise.all(running.map(({ ended }) => ended)), sleep(5000)]);
    if (lastTask) await lastTask.task().catch((error) => console.error(String(error)));
    if (keepFolder) {
      tellReaper({ folder: null });
      console.log(`Kept: ${folder}`);
    }
    const gone = new Promise((done) => reaper.once("exit", done));
    reaper.stdin.end();
    await gone;
    const left = running.filter(({ how }) => how === undefined).map(({ name, child }) => `${name} (${child.pid})`);
    if (left.length > 0) throw new Error(`still running: ${left.join(", ")}`);
    if (!keepFolder && existsSync(folder)) throw new Error(`the folder of this run is still there: ${folder}`);
    console.log(`Cleared up: none of the ${all} processes of this run is left${keepFolder ? "" : ", and its folder is gone"}.`);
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

/** Other runs of this script that are at work (`--plant all`), each with the promise of its end. */
export const otherRuns = new Map();
export let interrupted = false;
export async function interrupt(why) {
  interrupted = true;
  for (const run of otherRuns.keys()) run.kill("SIGTERM"); // each clears up its own
  await Promise.all(otherRuns.values());
  await clearUp().catch((error) => console.log(`PROBLEM: ${error.message}`));
  console.log(`Stopped by ${why}.\nFAIL`);
  process.exit(1);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => interrupt(signal));

/** Asks until the answer is truthy. A server that ended meanwhile, or too long a wait, is an error. */
export async function until(what, seconds, ask) {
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
export async function freePorts(count) {
  const holders = await Promise.all(
    Array.from({ length: count }, () => new Promise((ready, failed) => { const holder = createServer().once("error", failed).listen(0, "127.0.0.1", () => ready(holder)); })),
  );
  const ports = holders.map((holder) => holder.address().port);
  await Promise.all(holders.map((holder) => new Promise((done) => holder.close(done))));
  return ports;
}
