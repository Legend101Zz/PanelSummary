/**
 * A goal on a person's own key, in a process of its own. Two reasons:
 * - The answers can be invented by that person. The checks and the drawing of a goal are made for a model's answers: one word of
 *   10,000 letters keeps them busy for a minute and a half, a certain name for ever, and lists in lists fill the memory until
 *   Node aborts. Here that ends only this goal. (A thread is not enough: when it runs out of memory, the whole process can go.)
 * - Our key is not in the process at all, so nothing in it can use the key by mistake, the agent library included.
 */
import { fork } from "node:child_process";

import { countEgress } from "./egress.js";
import type { GoalOutcome, GoalRequest } from "./run-goal.js";

/** The process says every 5 s that it is alive. A real goal is never busy for more than a second or two, but on a crowded machine
 * its start alone has taken 24 s. */
const SILENCE_MS = 60_000;
/** A goal ends itself after 12 minutes, and at once when it is told to stop. A process that has not done so by now is ended from here. */
const LONGEST_MS = 13 * 60_000;
const STOP_MS = 10_000;
/** What JavaScript may keep; relay-watch.mjs looks at the whole process. */
const HEAP_MB = 512;
/** Of an outcome, in letters: five times the largest real page. */
const LARGEST_OUTCOME = 8_000_000;

type Message = { alive: true } | { asked: string } | { outcome: GoalOutcome };

const tooLarge = { code: "OWN_KEY_BAD_ANSWER", message: "the answer took too much memory" };

/** In the process: what it sends to the worker, which must not choke on it. */
export function sendable(outcome: GoalOutcome): GoalOutcome {
  return JSON.stringify(outcome).length > LARGEST_OUTCOME ? { state: "FAILED", error: tooLarge, trace: outcome.trace } : outcome;
}

/** Resolves when the process is gone, never before: only then is its place free. */
export function executeRelayGoal(request: GoalRequest, signal?: AbortSignal, program = new URL("./relay-child.mjs", import.meta.url)): Promise<GoalOutcome> {
  return new Promise((resolve) => {
    const { RELAY_URL, TMPDIR } = process.env;
    // The ticket goes through the channel: everybody on the machine can read the arguments of a process.
    const child = fork(program, [], {
      env: { WORKER_PID: String(process.pid), ...(RELAY_URL ? { RELAY_URL } : {}), ...(TMPDIR ? { TMPDIR } : {}) },
      execArgv: [`--max-old-space-size=${HEAP_MB}`],
      stdio: ["ignore", "ignore", "pipe", "ipc"], // what it writes can hold the person's words
    });
    child.on("error", () => {}); // it did not start: "close" comes too. Without files to open it has neither stderr nor send().
    let result: GoalOutcome | undefined;
    const end = (outcome: GoalOutcome) => {
      result ??= outcome;
      if (child.pid) child.kill("SIGKILL"); // without a number, Node can end the worker and all its processes instead
    };
    const fail = (error: { code: string; message: string }) => end(signal?.aborted ? { state: "CANCELLED", error: { code: "CANCELLED", message: "cancelled" } } : { state: "FAILED", error });
    const tooLate = () => fail({ code: "TIMEOUT", message: "timeout" });
    let late = setTimeout(tooLate, LONGEST_MS);
    const silence = setTimeout(() => fail({ code: "OWN_KEY_BAD_ANSWER", message: "the answer kept the goal busy for too long" }), SILENCE_MS);
    const stop = () => {
      child.send?.("stop", () => {});
      clearTimeout(late);
      late = setTimeout(tooLate, STOP_MS);
    };
    signal?.addEventListener("abort", stop);

    let written = "";
    child.stderr?.setEncoding("utf8").on("data", (text: string) => (written = (written + text).slice(-20_000)));
    child.on("close", (_code, by) => {
      // SIGKILL that is not ours comes from relay-watch.mjs, or from the system when it has no memory left.
      fail(by === "SIGKILL" || written.includes("out of memory") ? tooLarge : { code: "RUNTIME_ERROR", message: "the goal failed inside the worker" });
      clearTimeout(silence);
      clearTimeout(late);
      signal?.removeEventListener("abort", stop);
      resolve(result!);
    });
    child.on("message", (message: Message) => {
      silence.refresh();
      if ("asked" in message) countEgress(message.asked);
      if ("outcome" in message) end(message.outcome);
    });
    child.send?.(request, () => {}); // when it can't be sent, the process has ended
  });
}
