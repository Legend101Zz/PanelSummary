/**
 * Node loads this before the program itself (node --import): the harness, and the real worker, whose code is not changed.
 *
 * 1. The program does not leave this machine through Node's own network: a connection, a name lookup or a datagram to
 *    anywhere else throws. With PROOF_MAY_REACH ("8123,8124") only these ports of this machine are open, so no log and no
 *    copy can go to another local program. What another process does is not held back, only noted (3).
 * 2. With PROOF_PROVIDER, a request to MiniMax goes to that address instead, as it is. The worker has no setting for the
 *    provider's address, and must not get one: it could send the site's key to a wrong place.
 *    In the same way the file in which the agent library stores a login goes into the run's folder, where it is searched.
 *    The worker gives it a fixed name in /tmp (goal-runtime.ts).
 * 3. With PROOF_GUARD_LOG, what this file refuses or cannot see into is noted there, one line of JSON each: a refused
 *    connection, what Node's permission system refuses, a thread, another process, native code. report.mjs says
 *    which notes are known; any other fails the run. Every path that the program gives to node:fs goes into a second file
 *    (names-*.txt), so a name is searched too when its file is gone.
 *
 * A goal on a person's own key runs in a Node process of its own, which the worker starts. That process and its threads load this
 * file too, with files of their own for their notes and names. The process may reach only the ports in PROOF_GOALS_MAY_REACH, a
 * thread none. They do not get PROOF_PROVIDER: a goal that asks the provider itself is refused.
 */
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import inspector from "node:inspector";
import module, { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";
import v8 from "node:v8";
import workerThreads from "node:worker_threads";

const { appendFileSync, writeSync } = fs; // as they are now, for the guard's own lines
const { PROOF_FOLDER, PROOF_MAY_REACH, PROOF_GOALS_MAY_REACH = "", PROOF_PROVIDER, PROOF_GUARD_LOG, PROOF_WORD } = process.env;
const PROVIDER = "https://api.minimax.io";
const LOCAL = new Set(["127.0.0.1", "localhost", "::1"]);
const ports = PROOF_MAY_REACH?.split(",").map(Number);

/** Who asked: the first line of the stack that is neither Node's own nor of this file. */
function caller() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const stack = String(new Error().stack).split("\n").slice(1);
  Error.stackTraceLimit = limit;
  return stack.find((line) => !/node:|local-only\.mjs/.test(line))?.trim().replace(/^at /, "");
}

let tested; // while the guard tests itself: the notes of the test
function note(kind, what, more) {
  if (tested) tested.push(kind);
  else if (PROOF_GUARD_LOG) appendFileSync(PROOF_GUARD_LOG, `${JSON.stringify({ note: `${kind}: ${what}`, from: caller(), ...more })}\n`);
}
function refuse(what) {
  note("refused", what);
  if (!tested) writeSync(2, `own-key proof: REFUSED ${what}\n`); // at once, and not through a console that the program can change
  throw Object.assign(new Error(`own-key proof: ${what} is not allowed here`), { code: "PROOF_REFUSED" });
}

// ---------------------------------------------------------------- 1. the network

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]; // net.connect() hands its arguments over in a list
  const to = first !== null && typeof first === "object" ? first : /^\d+$/.test(first) ? { port: first, host: args[1] } : { path: first };
  if (to.path) {
    // tsx asks for one in its temporary folder, for its watch mode. In the run's own folder nobody else can listen.
    if (PROOF_FOLDER && to.path.startsWith(PROOF_FOLDER + path.sep)) return connect.apply(this, args);
    refuse(`the socket file ${to.path}`);
  }
  const host = typeof to.host === "string" ? to.host : "localhost";
  if (!LOCAL.has(host) || (ports && !ports.includes(Number(to.port)))) refuse(`a connection to ${host}:${to.port}`);
  return connect.apply(this, args);
};
for (const names of [dns, dns.promises]) {
  for (const name of Object.keys(names).filter((key) => /^(lookup|resolve|reverse)/.test(key))) {
    const original = names[name];
    names[name] = (host, ...rest) => (LOCAL.has(host) ? original.call(names, host, ...rest) : refuse(`a lookup of ${host}`));
  }
  // A Resolver asks a name server of its own choice.
  for (let methods = names.Resolver.prototype; methods !== Object.prototype; methods = Object.getPrototypeOf(methods)) {
    for (const name of Object.getOwnPropertyNames(methods).filter((key) => /^(resolve|reverse)/.test(key))) methods[name] = (host) => refuse(`a lookup of ${host}`);
  }
}
for (const name of ["send", "connect"]) dgram.Socket.prototype[name] = () => refuse("a datagram");

// ---------------------------------------------------------------- 2. the provider

const fetchAsItIs = globalThis.fetch;
if (PROOF_PROVIDER) {
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin !== PROVIDER) return fetchAsItIs(input, init);
    const there = new URL(url.pathname + url.search, PROOF_PROVIDER);
    return fetchAsItIs(input instanceof Request ? new Request(there, input) : there, init);
  };
}

// ---------------------------------------------------------------- 3. what is noted

/** What another guard, for a process or a thread of this program, is told. `name`: of its files. */
const forAnother = (name, mayReach) => ({ PROOF_FOLDER, PROOF_WORD, PROOF_GUARD_LOG: path.join(PROOF_FOLDER, `guard-${name}.json`), PROOF_MAY_REACH: mayReach });
const withoutOurs = (environment) => Object.fromEntries(Object.entries(environment).filter(([name]) => !name.startsWith("PROOF_")));

/**
 * Another Node program that this one starts gets a guard too. (Node itself hands the rules of its permission system on.) Its
 * command, its environment and what it prints go into files, to be searched. Answers the name of its files.
 */
let goals = 0;
function guardTheProgram(options) {
  const name = `goal-${(goals += 1)}`;
  const given = Object.fromEntries(options.envPairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]));
  const environment = { ...withoutOurs(given), ...forAnother(name, PROOF_GOALS_MAY_REACH) };
  options.envPairs = Object.entries(environment).map(([key, value]) => `${key}=${value}`);
  appendFileSync(path.join(PROOF_FOLDER, `environment-${name}.json`), JSON.stringify({ command: [options.file, ...options.args.slice(1)], environment }));
  options.args = [options.args[0], "--import", import.meta.url, ...options.args.slice(1)];
  return name;
}

function noteThreadsAndProcesses() {
  const { spawn } = childProcess.ChildProcess.prototype; // spawn, exec, execFile, fork and cluster all come here
  childProcess.ChildProcess.prototype.spawn = function (options) {
    const command = [options.file, ...(options.args ?? []).slice(1)].join(" ");
    const name = options.file === process.execPath ? guardTheProgram(options) : undefined;
    try {
      return spawn.call(this, options);
    } finally {
      note("process", command, name && { guard: `guard-${name}.json` });
      if (name) for (const output of [this.stdout, this.stderr]) output?.on("data", (text) => appendFileSync(path.join(PROOF_FOLDER, `output-${name}.txt`), text));
    }
  };
  for (const [owner, name] of [[childProcess, "spawnSync"], [childProcess, "execSync"], [childProcess, "execFileSync"], [process, "execve"]]) {
    const original = owner[name];
    if (!original) continue; // execve is not in every version
    owner[name] = function (command, args, ...rest) {
      note("process", [command, ...(Array.isArray(args) ? args : [])].join(" "));
      return original.call(this, command, args, ...rest);
    };
  }
  const { SHARE_ENV } = workerThreads;
  const ourName = path.basename(PROOF_GUARD_LOG).slice("guard-".length, -".json".length);
  let threads = 0;
  workerThreads.Worker = class Worker extends workerThreads.Worker {
    constructor(program, options) {
      const name = `${ourName}-thread-${(threads += 1)}`;
      note("thread", program, { guard: `guard-${name}.json` });
      const given = !options?.env || options.env === SHARE_ENV ? process.env : options.env;
      super(program, { ...options, env: { ...withoutOurs(given), ...forAnother(name, "") } });
    }
  };
  const { register } = module; // its hooks run in a thread
  module.register = function (specifier, parent, ...rest) {
    const from = parent?.parentURL ?? parent;
    note("thread", typeof from === "string" ? new URL(specifier, from) : specifier);
    return register.call(this, specifier, parent, ...rest);
  };
  const { dlopen } = process;
  process.dlopen = function (target, file, ...rest) {
    note("native code", file);
    return dlopen.call(this, target, file, ...rest);
  };
}

const namesFile = PROOF_GUARD_LOG?.replace(/guard-([^/]*)\.json$/, "names-$1.txt");
const names = new Set();
function addName(file) {
  if (typeof file !== "string" && !(file instanceof URL) && !Buffer.isBuffer(file)) return; // the number of an open file
  const name = String(file);
  if (names.has(name)) return;
  names.add(name);
  appendFileSync(namesFile, `${name}\n`);
}
const LOGINS = "/tmp/panelsummary-agent-no-stored-auth.json"; // and its lock, which has a longer name
const inOurFolder = (file) => (typeof file === "string" && file.startsWith(LOGINS) ? path.join(PROOF_FOLDER, "tmp", path.basename(file)) : file);
const noteRefusal = (what, error) => error?.code === "ERR_ACCESS_DENIED" && note("refused", error.resource ? `${what} of ${error.resource}` : what);

/** A function that does the same as before, and hands over the paths it gets and the refusals it meets. */
function watched(name, original) {
  const paths = /^(rename|link|symlink|copyFile|cp)(Sync)?$/.test(name) ? 2 : 1;
  const watching = function (...args) {
    for (let i = 0; i < paths && i < args.length; i += 1) addName((args[i] = inOurFolder(args[i])));
    const last = args.at(-1);
    if (typeof last === "function") {
      args[args.length - 1] = function (error, ...rest) {
        noteRefusal(name, error);
        return last.call(this, error, ...rest);
      };
    }
    try {
      const result = original.apply(this, args);
      if (result instanceof Promise) result.catch((error) => noteRefusal(name, error));
      return result;
    } catch (error) {
      noteRefusal(name, error);
      throw error;
    }
  };
  return Object.defineProperties(watching, Object.getOwnPropertyDescriptors(original));
}

function noteFiles() {
  for (const functions of [fs, fs.promises]) {
    for (const [name, value] of Object.entries(functions)) if (typeof value === "function" && /^[a-z]/.test(name)) functions[name] = watched(name, value);
  }
  // Not in node:fs, and refused by the same system: files with all that is in memory, a debugger's port, Node's inside.
  for (const [owner, name] of [[process.report, "writeReport"], [v8, "writeHeapSnapshot"], [inspector, "open"], [process, "binding"]]) owner[name] = watched(name, owner[name]);
  const sqlite = process.getBuiltinModule("node:sqlite");
  if (!sqlite) return;
  sqlite.DatabaseSync = class DatabaseSync extends sqlite.DatabaseSync {
    constructor(file, ...rest) {
      addName(file);
      try {
        super(file, ...rest);
      } catch (error) {
        noteRefusal("sqlite", error);
        throw error;
      }
    }
  };
}

if (PROOF_GUARD_LOG) {
  noteThreadsAndProcesses();
  noteFiles();
}
syncBuiltinESMExports();

// The guard tries itself before the program starts: each of these must leave a note, or nothing starts. The addresses
// belong to nobody (RFC 5737 and RFC 2606), and the programs and files do not exist.
const tests = {
  connection: () => net.connect(443, "192.0.2.1"),
  lookup: () => dns.promises.lookup("example.invalid"),
  "lookup by a resolver": () => new dns.Resolver().resolve4("example.invalid", () => {}),
  "lookup by a resolver with promises": () => new dns.promises.Resolver().resolve4("example.invalid"),
  datagram: () => dgram.createSocket("udp4").unref().send("x", 53, "192.0.2.1"),
  fetch: () => fetchAsItIs("https://192.0.2.1/"),
  ...(PROOF_GUARD_LOG && {
    process: () => childProcess.spawn("/nonexistent/program").on("error", () => {}),
    "process that is waited for": () => childProcess.execFileSync("/nonexistent/program"),
    thread: () => new workerThreads.Worker(0),
    file: () => fs.mkdirSync("/nonexistent/folder"),
    "file with a callback": () => new Promise((done) => fs.writeFile("/nonexistent/file", "", done)),
    "file with a promise": () => fs.promises.writeFile("/nonexistent/file", ""),
    "file of the memory": () => v8.writeHeapSnapshot("/nonexistent/file"),
    "file of a stream": () => new Promise((done) => fs.createWriteStream("/nonexistent/file").on("error", done)),
  }),
};
tested = [];
for (const [name, attempt] of Object.entries(tests)) {
  const before = tested.length;
  try {
    await attempt();
  } catch {
    // what counts is the note
  }
  if (tested.length === before) throw new Error(`own-key proof: the guard did not see a ${name}`);
}
tested = undefined;
if (PROOF_GUARD_LOG) {
  // A file with the known word in its name, gone at once: the search must find the word in the names.
  const file = path.join(PROOF_FOLDER, "tmp", `${PROOF_WORD}-name-${process.pid}-${workerThreads.threadId}`);
  fs.writeFileSync(file, "");
  fs.unlinkSync(file);
  appendFileSync(PROOF_GUARD_LOG, `${JSON.stringify({ guard: "tested itself", tests: Object.keys(tests).length })}\n`);
  console.log(`own-key proof: the guard is in place (${PROOF_WORD})`);
}
