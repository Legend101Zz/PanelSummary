/** Runs on a person's own key: their route, their places, and the process that each of them gets. No model is called. */
import { ChildProcess, execFileSync, fork, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir, totalmem } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";

import type { GoalTrace } from "@panelsummary/agent-runtime";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answerOf, goal as runtimeGoal, OUR_KEY, relayError, ticketFor, twoServers } from "../../../packages/agent-runtime/test/two-servers.js";
import { egressSnapshot } from "../src/egress.js";
import { executeRelayGoal, sendable } from "../src/relay-run.js";
import { executeDefinition, type GoalOutcome, type GoalRequest } from "../src/run-goal.js";
import { buildServer, type ServerOptions } from "../src/server.js";

const TOKEN = "k".repeat(40);
const TICKET = ticketFor(1);
const FLASH = "MiniMax-M3.1-Flash-Preview";
const relay = { pair: "minimax-flash", ticket: TICKET };
const body = (run_id: string, more: object = {}) => ({ run_id, goal_type: "MANGA_PAGE", input: {}, model: FLASH, ...more });

const apps: ReturnType<typeof buildServer>[] = [];
function server(options: Partial<ServerOptions> = {}) {
  const app = buildServer({ token: TOKEN, maxConcurrentRuns: 4, maxRelayRuns: 4, ...options });
  apps.push(app);
  const post = (url: string, payload: unknown, authorization = `Bearer ${TOKEN}`) =>
    app.inject({ method: "POST", url: `/internal/v2/${url}`, headers: { authorization, "content-type": "application/json" }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
  return { app, post };
}
beforeEach(() => void vi.stubEnv("RELAY_URL", "http://127.0.0.1:9"));
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function freePort(): Promise<number> {
  const taken = createServer();
  await new Promise<void>((ready) => taken.listen(0, "127.0.0.1", ready));
  const { port } = taken.address() as AddressInfo;
  await new Promise((closed) => taken.close(closed));
  return port;
}

const done: GoalOutcome = { state: "SUCCEEDED", result: { value: "x" }, trace: undefined as never };
/** Goals that end only when they are told to. */
function held() {
  const started: string[] = [];
  let release!: () => void;
  const over = new Promise<void>((ready) => (release = ready));
  return { started, release, execute: async (request: GoalRequest) => (started.push(request.run_id), await over, done) };
}

describe("two routes", () => {
  it("each takes its own kind of run only, and starts nothing else", async () => {
    const ours = vi.fn(async () => done);
    const own = vi.fn(async () => done);
    const { post } = server({ execute: ours, executeRelay: own });

    for (const wrong of [relay, null, {}, false]) {
      const refused = await post("runs", body("a", { relay: wrong }));
      expect([refused.statusCode, refused.json().error.code]).toEqual([400, "BAD_REQUEST"]);
    }
    for (const wrong of [undefined, null, {}, { pair: "minimax-flash" }, { pair: "other", ticket: TICKET }, { ...relay, url: "http://127.0.0.1:1" }, { ...relay, ticket: OUR_KEY }]) {
      const refused = await post("relay-runs", body("b", { relay: wrong }));
      expect([refused.statusCode, refused.json().error.code]).toEqual([400, "BAD_REQUEST"]);
      expect(refused.body).not.toMatch(/relay-v1|made-up/);
    }
    for (const model of [undefined, "MiniMax-M3"]) expect((await post("relay-runs", body("b", { relay, model }))).statusCode).toBe(400);
    expect([ours.mock.calls.length, own.mock.calls.length]).toEqual([0, 0]);

    expect((await post("runs", body("a"))).json()).toMatchObject({ run_id: "a", state: "SUCCEEDED" });
    expect((await post("relay-runs", body("b", { relay }))).json()).toMatchObject({ run_id: "b", state: "SUCCEEDED" });
    expect([ours.mock.calls.length, own.mock.calls.length]).toEqual([1, 1]);
    // An own-key run does not get what a run on our key made, nor the other way round.
    expect((await post("relay-runs", body("a", { relay }))).statusCode).toBe(409);
    expect((await post("runs", body("b"))).statusCode).toBe(409);
    expect([ours.mock.calls.length, own.mock.calls.length]).toEqual([1, 1]);
  });

  it.each([undefined, "", "http://relay.example.org:8000", "https://api.minimax.io"])("own keys are closed with RELAY_URL %s, as in a worker from before", async (address) => {
    vi.stubEnv("MINIMAX_API_KEY", OUR_KEY);
    vi.stubEnv("RELAY_URL", address);
    const own = vi.fn(async () => done);
    const { app, post } = server({ executeRelay: own });
    const closed = await post("relay-runs", body("a", { relay }));
    const unknown = await post("no-such-route", {});
    expect([closed.statusCode, closed.json()]).toEqual([404, { ...unknown.json(), message: "Route POST:/internal/v2/relay-runs not found" }]);
    expect(own).not.toHaveBeenCalled();
    expect((await app.inject({ url: "/readyz" })).statusCode).toBe(200);
  });

  it("needs the token", async () => {
    const { post } = server({ executeRelay: async () => done });
    expect((await post("relay-runs", body("a", { relay }), "Bearer wrong")).statusCode).toBe(401);
  });

  it("is ready as before", async () => {
    vi.stubEnv("MINIMAX_API_KEY", undefined);
    const { app } = server();
    const ready = await app.inject({ url: "/readyz" });
    expect([ready.statusCode, ready.json()]).toEqual([503, { ready: false, active_runs: 0 }]);
  });

  it("writes no ticket into its log or an answer, also when the request is broken", async () => {
    let log = "";
    const logger = { level: "trace", stream: new Writable({ write: (text, _coding, next) => ((log += text), next()) }) };
    const { post } = server({ logger, executeRelay: async () => { throw new Error(`a fault that quotes ${TICKET}`); } });
    const answers = await Promise.all([
      post("relay-runs", body("a", { relay })),
      post("relay-runs", body("b", { relay: { ...relay, pair: "x" } })),
      post("runs", body("c", { relay })),
      post("relay-runs", `${JSON.stringify(body("d", { relay })).slice(0, -1)},,`),
      post("relay-runs", `"${TICKET}`),
    ]);
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 400, 400, 400, 400]);
    expect(answers[0]!.json()).toMatchObject({ state: "FAILED", error: { code: "WORKER_ERROR" } });
    expect(log).toContain("/internal/v2/relay-runs");
    expect(log + answers.map((answer) => answer.body).join()).not.toContain("5555555");
  });
});

describe("places", () => {
  it("own-key runs have their own number of them, and neither kind waits for the other", async () => {
    const ours = held();
    const own = held();
    const { app, post } = server({ execute: ours.execute, executeRelay: own.execute, maxRelayRuns: 2 });
    const running = [...["a", "b"].map((id) => post("relay-runs", body(id, { relay }))), ...["c", "d", "e", "f"].map((id) => post("runs", body(id)))];
    await vi.waitFor(() => expect([own.started.length, ours.started.length]).toEqual([2, 4]));
    for (const [url, payload] of [["relay-runs", body("g", { relay })], ["runs", body("h")]] as const) {
      const full = await post(url, payload);
      expect([full.statusCode, full.json().error.code]).toEqual([429, "AT_CAPACITY"]);
    }
    own.release();
    await Promise.all(running.slice(0, 2));
    expect((await post("relay-runs", body("i", { relay }))).statusCode).toBe(200); // free again
    expect((await post("runs", body("j"))).statusCode).toBe(429); // those of the others are still taken
    ours.release();
    await Promise.all(running);
    expect((await app.inject({ url: "/readyz" })).json().active_runs).toBe(0);
  });
});

const folder = mkdtempSync(path.join(tmpdir(), "relay-runs-"));
afterAll(() => rmSync(folder, { recursive: true }));
let files = 0;
const watch = pathToFileURL(path.resolve(import.meta.dirname, "../src/relay-watch.mjs"));
/** A program to run in place of relay-child.mjs. Like that, it has the watch, so nothing is left of it when a test fails. */
function child(code: string): URL {
  const file = path.join(folder, `${(files += 1)}.mjs`);
  writeFileSync(file, `import { Worker } from "node:worker_threads"; const watch = new Worker(new URL("${watch}")); ${code}`);
  return pathToFileURL(file);
}
/** What a process has to load before relay-child.mjs, so that this function runs there in the place of our goals. All the rest is the real one. */
function goalInstead(executeGoal: string): URL {
  const goal = `data:text/javascript,${encodeURIComponent(`export const executeGoal = ${executeGoal};`)}`;
  const hooks = `export const resolve = (name, context, next) => (name.endsWith("/run-goal.ts") ? { url: ${JSON.stringify(goal)}, shortCircuit: true } : next(name, context));`;
  const file = path.join(folder, `${(files += 1)}.mjs`);
  writeFileSync(file, `import { register } from "node:module"; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)});`);
  return pathToFileURL(file);
}
const request = { ...body("t"), relay } as unknown as GoalRequest;
/** What a program in place of relay-child.mjs says is heard here: `process.send({ asked: <word> })`. */
const heard = (word: string) => egressSnapshot()[word] ?? 0;
const realTimeout = globalThis.setTimeout;
/** Waits in real time, also while the clock of the test stands still. */
async function until(what: () => boolean) {
  while (!what()) await new Promise((ready) => realTimeout(ready, 10));
}
/** The number of the real process that a worker has started. Behind the name of its program stands nothing. */
function childOf(worker: number): number {
  const shown = execFileSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,args="]).toString();
  return Number(new RegExp(`^ *(\\d+) +${worker} .*relay-child\\.mjs$`, "m").exec(shown)![1]);
}
const isThere = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const TOO_MUCH = { state: "FAILED", error: { code: "OWN_KEY_BAD_ANSWER", message: "the answer took too much memory" } };
const FAULT = { state: "FAILED", error: { code: "RUNTIME_ERROR", message: "the goal failed inside the worker" } };

describe("the process of an own-key run", { timeout: 60_000 }, () => {
  it("has no key and no token of ours, shows no ticket, writes into no log, and has a limit of memory", async () => {
    vi.stubEnv("MINIMAX_API_KEY", OUR_KEY);
    vi.stubEnv("AGENT_WORKER_TOKEN", TOKEN);
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    process.execArgv.push("--no-warnings");
    const code = `
      import { fstatSync, statSync } from "node:fs";
      process.once("message", (request) => process.send({ outcome: {
        ticket: request.relay.ticket,
        env: Object.keys(process.env),
        shown: [...process.execArgv, ...process.argv.slice(2)],
        output: fstatSync(1).rdev === statSync("/dev/null").rdev,
      } }));`;
    const seen = (await executeRelayGoal(request, undefined, child(code)).finally(() => process.execArgv.pop())) as unknown as { env: string[] };
    expect({ ...seen, env: seen.env.filter((name) => !["TMPDIR", "__CF_USER_TEXT_ENCODING"].includes(name)) }).toEqual({
      ticket: TICKET,
      env: ["WORKER_PID", "RELAY_URL"],
      shown: ["--max-old-space-size=512"],
      output: true,
    });
  });

  it("is gone when its outcome is there", async () => {
    const { pid } = (await executeRelayGoal(request, undefined, child("process.send({ outcome: { pid: process.pid } });"))) as unknown as { pid: number };
    expect(isThere(pid)).toBe(false);
  });

  it("ends itself also when the worker was gone before the watch could look, and something keeps it busy", async () => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const left = fork(child("for (;;) {}"), [], { env: { WORKER_PID: String(gone) }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    try {
      await vi.waitFor(() => expect(left.signalCode).toBe("SIGKILL"), { timeout: 15_000, interval: 100 });
    } finally {
      left.kill("SIGKILL");
    }
  });

  it("is ended when it says nothing for a minute, and the worker works on meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const run = executeRelayGoal(request, undefined, child('watch.on("online", () => process.send({ asked: "busy" }, () => { for (;;) {} }))'));
    await until(() => heard("busy") === 1);
    await vi.advanceTimersByTimeAsync(59_900);
    expect(await Promise.race([run, "still running"])).toBe("still running");
    await vi.advanceTimersByTimeAsync(200);
    expect(await run).toMatchObject({ state: "FAILED", error: { code: "OWN_KEY_BAD_ANSWER" } });
  });

  it("is ended when it takes too much memory in JavaScript, bit by bit", async () => {
    expect(await executeRelayGoal(request, undefined, child("const all = []; for (;;) all.push(new Array(1e5).fill(1.5));"))).toEqual(TOO_MUCH);
  });

  // 1.5 GB and no more: without an end the system would stop it, and nobody would see that relay-watch.mjs does not look.
  const tooSmall = Math.min(totalmem(), process.constrainedMemory() || Infinity) < 3 * 2 ** 30;
  if (tooSmall) console.error("NOT TESTED: the limit of the memory outside JavaScript. This machine has less than 3 GB.");
  it.skipIf(tooSmall)("is ended when it takes too much memory outside JavaScript, as pictures do, and then only waits", async () => {
    const code = `
      const all = Array.from({ length: 75 }, () => Buffer.alloc(2e7, 1));
      setInterval(() => all.forEach((one) => { for (let i = 0; i < one.length; i += 4096) one[i] += 1; }), 200); // or a full machine puts it aside`;
    expect(await executeRelayGoal(request, undefined, child(code))).toEqual(TOO_MUCH);
  });

  it("says every 5 s that it is alive", async () => {
    const real = fork(path.resolve(import.meta.dirname, "../src/relay-child.mjs"), [], { env: { WORKER_PID: String(process.pid) }, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    try {
      const [first] = await once(real, "message", { signal: AbortSignal.timeout(50_000) }); // as a rule after 6 s; after 60 s it would be ended
      expect(first).toEqual({ alive: true });
    } finally {
      real.kill("SIGKILL");
    }
  });

  it.each(['process.once("message", (request) => { throw new Error(request.relay.ticket); })', "process.exit(0)", 'import("./nothing.mjs")', "process.abort()"])(
    "a fault in it fails the run without the text of the fault: %s",
    async (code) => {
      expect(await executeRelayGoal(request, undefined, child(code))).toEqual(FAULT);
    },
  );

  it("fails the run when it can't be started", async () => {
    const node = process.execPath;
    process.execPath = "/nonexistent/node";
    const run = executeRelayGoal(request);
    process.execPath = node;
    expect(await run).toEqual(FAULT);
  });

  it("fails the run when the worker has no more files to open", async () => {
    // What Node does then: no pid, no stderr, no send(), and both events a moment later.
    const spawned = vi.spyOn(ChildProcess.prototype as unknown as { spawn(): number }, "spawn").mockImplementation(function (this: ChildProcess) {
      process.nextTick(() => (this.emit("error", new Error("spawn EMFILE")), this.emit("close", -24, null)));
      return -24;
    });
    const run = executeRelayGoal(request);
    spawned.mockRestore();
    expect(await run).toEqual(FAULT);
  });

  it("is told to stop, and is ended when it does not hear that", async () => {
    const stop = new AbortController();
    const polite = executeRelayGoal(request, stop.signal, child('process.on("message", (message) => message === "stop" && process.send({ outcome: { state: "CANCELLED", said: 1 } }))'));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const deaf = executeRelayGoal(request, stop.signal, child("watch.on('online', () => { for (;;) {} })"));
    stop.abort();
    expect(await polite).toMatchObject({ state: "CANCELLED", said: 1 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await deaf).toEqual({ state: "CANCELLED", error: { code: "CANCELLED", message: "cancelled" } });
  });

  it("is ended a minute after its time is up, also when it says that it is alive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let outcome: GoalOutcome | undefined;
    const run = executeRelayGoal(request, undefined, child('setInterval(() => process.send({ asked: "tick" }), 1)')).then((it) => (outcome = it));
    const minutes = async (count: number) => {
      for (let i = 0; i < count * 6; i += 1) {
        const before = heard("tick");
        await until(() => heard("tick") > before);
        await vi.advanceTimersByTimeAsync(10_000);
      }
    };
    await minutes(12.5);
    expect(outcome).toBeUndefined();
    await minutes(0.5);
    expect(await run).toEqual({ state: "FAILED", error: { code: "TIMEOUT", message: "timeout" } });
  });

  it("sends no outcome that the worker would choke on, but says what it cost", () => {
    const trace = { cost_usd: 1 } as GoalTrace;
    const outcome = (letters: number) => ({ state: "SUCCEEDED", result: "x".repeat(letters), trace }) as const;
    expect(sendable(outcome(7_999_000))).toEqual(outcome(7_999_000));
    expect(sendable(outcome(8_000_000))).toEqual({ ...TOO_MUCH, trace });
  });

  it("asks that of the outcome of every goal", async () => {
    const large = goalInstead("async () => ({ state: 'SUCCEEDED', result: 'x'.repeat(8e6), trace: { cost_usd: 1 } })"); // no real one is so large
    const code = `await import("${large}"); await import("${new URL("../src/relay-child.mjs", import.meta.url)}");`;
    expect(await executeRelayGoal(request, undefined, child(code))).toEqual({ ...TOO_MUCH, trace: { cost_usd: 1 } });
  });
});

it("a fault after the answer was accepted is not quoted either", async () => {
  const two = await twoServers();
  const goal = {
    defaults: {},
    parseInput: () => ({}),
    prepare: () => ({ ...runtimeGoal(), skillName: "book-understanding", finalize: () => { throw new Error("WORDS"); } }),
  };
  const outcome = await executeDefinition(goal as never, { ...request, input: {} });
  await two.end();
  expect(outcome).toMatchObject({ state: "FAILED", error: { code: "RUNTIME_ERROR", message: "the goal failed inside the worker" } });
});

it("the process ends with its worker, also when that is killed while something keeps the process busy", async () => {
  // The real worker, as start.sh starts it, with one place, and the real program of a run. Only the goal is another one: it says a word
  // and is busy without end. No answer does that for sure, because each one that we know of is a fault that gets closed.
  const busy = goalInstead('() => new Promise(() => process.send({ asked: "busy" }, () => { for (;;) {} }))');
  const first = path.join(folder, `${(files += 1)}.mjs`);
  writeFileSync(
    first,
    `import { ChildProcess } from "node:child_process";
    const { spawn } = ChildProcess.prototype;
    ChildProcess.prototype.spawn = function (options) {
      if (options.args.at(-1).endsWith("relay-child.mjs")) options.args.splice(1, 0, "--import", "${busy}");
      return spawn.call(this, options);
    };`,
  );
  const port = await freePort();
  const env = { MINIMAX_API_KEY: OUR_KEY, AGENT_WORKER_TOKEN: TOKEN, AGENT_WORKER_PORT: String(port), RELAY_URL: process.env.RELAY_URL!, RELAY_MAX_CONCURRENCY: "1", TMPDIR: tmpdir() };
  const worker = spawn(process.execPath, ["--import", pathToFileURL(first).href, "--import", import.meta.resolve("tsx"), path.resolve(import.meta.dirname, "../src/index.ts")], { env, stdio: "ignore" });
  let pid: number | undefined;
  try {
    const real = (url: string, payload?: object) => fetch(`http://127.0.0.1:${port}${url}`, { method: payload ? "POST" : "GET", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: payload && JSON.stringify(payload) });
    await vi.waitFor(async () => expect((await real("/readyz")).status).toBe(200), { timeout: 60_000, interval: 200 });
    real("/internal/v2/relay-runs", body("first", { relay })).catch(() => {});
    await vi.waitFor(async () => expect(((await (await real("/internal/v2/egress")).json()) as { hosts: object }).hosts).toMatchObject({ busy: 1 }), { timeout: 60_000, interval: 200 });
    pid = childOf(worker.pid!);
    expect((await real("/internal/v2/relay-runs", body("second", { relay }))).status).toBe(429);

    expect(isThere(pid)).toBe(true);
    worker.kill("SIGKILL");
    await vi.waitFor(() => expect(isThere(pid!)).toBe(false), { timeout: 20_000, interval: 100 });
  } finally {
    worker.kill("SIGKILL");
    if (pid && isThere(pid)) process.kill(pid, "SIGKILL"); // it would be busy for ever
  }
}, 180_000);

describe("a real goal through the relay", () => {
  const REPLAY = path.resolve(import.meta.dirname, "../../../scripts/fixtures/replays/happy-prince-two-tales");
  const saved = (file: string) => JSON.parse(readFileSync(path.join(REPLAY, file), "utf8"));
  const understanding = saved("understanding.json");
  const units: { id: string; section_id: string }[] = saved("units.json");
  const book = {
    title: understanding.title,
    author: understanding.author ?? "",
    page_count: 26,
    sections: understanding.sections.map((section: { id: string; title: string }) => ({ ...section, unit_ids: units.filter((unit) => unit.section_id === section.id).map((unit) => unit.id), page_start: 1, page_end: 26 })),
    units,
  };
  const goal = { run_id: "real", goal_type: "BOOK_UNDERSTANDING", thinking: "low", model: FLASH, input: { book } };

  let two: Awaited<ReturnType<typeof twoServers>>;
  beforeEach(async () => void (two = await twoServers()));
  afterEach(() => two.end());

  it("is drawn in its process, with the outcome that one on our key has", async () => {
    const answer = () => ({ text: answerOf([{ thinking: "hm" }, { tool: "submit_understanding", args: JSON.stringify({ candidate_json: JSON.stringify(understanding) }) }]) });
    two.answers.minimax = answer;
    two.answers.relay = answer;
    const { app, post } = server();
    const [ours, own] = await Promise.all([post("runs", goal), post("relay-runs", { ...goal, run_id: "real-own", relay })]);
    const same = ({ trace, ...outcome }: any) => ({ ...outcome, run_id: "", started_at: "", finished_at: "", trace: { ...trace, run_id: "", session_id: "", latency_ms: 0, tool_calls: trace.tool_calls.map((call: object) => ({ ...call, ms: 0 })) } });
    expect(ours.json().state).toBe("SUCCEEDED");
    expect(same(own.json())).toEqual(same(ours.json()));
    expect(own.body).not.toContain("relay-v1");

    expect(two.relay.map((got) => got.headers["x-api-key"])).toEqual([TICKET]);
    expect(two.minimax.map((got) => got.headers["x-api-key"])).toEqual([OUR_KEY]);
    expect(two.relay[0]!.text).toBe(two.minimax[0]!.text);
    // What the process asked for stands in the worker's list too.
    expect((await app.inject({ url: "/internal/v2/egress", headers: { authorization: `Bearer ${TOKEN}` } })).json().hosts).toEqual(egressSnapshot());
    expect(egressSnapshot()).toMatchObject({ [`127.0.0.1:${two.relayPort}/internal/relay/v1/messages`]: 1 });
  }, 60_000);

  it.each([
    // The schema refuses it, and the library puts it into its error text, each number on a line of its own behind 4,000 spaces.
    ["lists in lists", undefined, `{"candidate_json":${"[".repeat(2000)}${"1,".repeat(120_000)}1${"]".repeat(2000)}}`],
    ["memory that is filled in one step", "globalThis.all = [...new Uint8Array(1.5e8)];", ""],
  ])("dies alone of %s: the worker and the run on our key beside it live on", async (_name, code, args) => {
    two.answers.relay = () => ({ text: answerOf([{ tool: "submit_understanding", args }], { piece: 10_000 }) });
    let answered!: () => void;
    const later = new Promise<void>((ready) => (answered = ready));
    two.answers.minimax = () => ({ text: (async function* () { await later; yield answerOf([{ tool: "submit_understanding", args: JSON.stringify({ candidate_json: JSON.stringify(understanding) }) }]); })() });
    const { app, post } = server(code ? { executeRelay: (request, signal) => executeRelayGoal(request, signal, child(code)) } : {});

    const ours = post("runs", goal);
    await vi.waitFor(() => expect(two.minimax).toHaveLength(1), 30_000);
    const own = (await post("relay-runs", { ...goal, run_id: "real-own", relay })).json();
    expect(own).toMatchObject({ state: "FAILED", error: { code: "OWN_KEY_BAD_ANSWER", message: "the answer took too much memory" } });
    answered();
    expect((await ours).json().state).toBe("SUCCEEDED");
    expect((await app.inject({ url: "/readyz" })).json()).toEqual({ ready: true, active_runs: 0 });
  }, 60_000);

  it("is stopped at the address for every run, and hangs up at once", async () => {
    two.answers.relay = () => ({ text: (async function* () { for (;;) { yield ": waiting\n\n"; await new Promise((ready) => setTimeout(ready, 50)); } })() });
    const { post } = server();
    const run = post("relay-runs", { ...goal, relay });
    await vi.waitFor(() => expect(two.relay).toHaveLength(1), 30_000);
    expect((await post("runs/real/cancel", {})).json()).toMatchObject({ run_id: "real", state: "CANCELLED", trace: { stop_reason: "cancelled" } });
    await vi.waitFor(() => expect(two.relay[0]!.closed).toBe(true));
    expect((await run).json().state).toBe("CANCELLED");
  }, 60_000);

  it.each(["SIGTERM", "SIGINT"] as const)("goes on after a %s to its process: a restart of the worker sends one to all, and the answer is paid for", async (signal) => {
    let answered!: () => void;
    const later = new Promise<void>((ready) => (answered = ready));
    two.answers.relay = () => ({ text: (async function* () { await later; yield answerOf([{ tool: "submit_understanding", args: JSON.stringify({ candidate_json: JSON.stringify(understanding) }) }]); })() });
    const { post } = server();
    const run = post("relay-runs", { ...goal, relay });
    await vi.waitFor(() => expect(two.relay).toHaveLength(1), 30_000);
    process.kill(childOf(process.pid), signal);
    await new Promise((ready) => setTimeout(ready, 500));
    answered();
    expect((await run).json().state).toBe("SUCCEEDED");
  }, 60_000);

  it("asks nothing when it is stopped before its process is ready", async () => {
    const { post } = server();
    const run = post("relay-runs", { ...goal, relay });
    await new Promise((ready) => setTimeout(ready, 50));
    expect((await post("runs/real/cancel", {})).json().state).toBe("CANCELLED");
    expect((await run).json().state).toBe("CANCELLED");
    expect(two.relay).toHaveLength(0);
  }, 60_000);

  it("meets the guard in front of the tools as well", async () => {
    const [figure, ...cast] = understanding.cast;
    const named = (name: string) => ({ text: answerOf([{ tool: "submit_understanding", args: JSON.stringify({ candidate_json: JSON.stringify({ ...understanding, cast: [{ ...figure, name }, ...cast] }) }) }]) });
    two.answers.relay = (_got, all) => named(all.length === 1 ? `${figure.name}+` : figure.name);
    const own = (await server().post("relay-runs", { ...goal, relay })).json();
    expect(own).toMatchObject({ state: "SUCCEEDED", trace: { tool_calls: [{ note: "errors=1 NAME_SIGNS" }, {}] } });
    expect(two.relay[1]!.text).toContain("has one of the signs + * ? { |");
  }, 60_000);

  it("fails with a code of the list and no word of the provider", async () => {
    two.answers.relay = () => relayError(401, "authentication_error", "WORDS of a stranger");
    const failed = await server().post("relay-runs", { ...goal, relay });
    expect(failed.json()).toMatchObject({
      state: "FAILED",
      error: { code: "OWN_KEY_WRONG", message: "authentication_error: the provider does not accept the key", provider_type: "authentication_error", http_status: 401 },
      trace: { stop_reason: "provider_error" },
    });
    expect(failed.body).not.toMatch(/WORDS|relay-v1/);
  }, 60_000);
});
