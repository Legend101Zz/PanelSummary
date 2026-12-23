/**
 * A goal on a person's own key, in a thread of its own. Two reasons:
 * - The answers can be invented by that person. The checks and the drawing of a goal are made for a model's answers: one word of
 *   10,000 letters keeps them busy for a minute and a half, a certain name for ever. Here that stops only this goal, and it is ended.
 * - Our key is not in the thread at all, so nothing in it can use the key by mistake, the agent library included.
 */
import { Worker } from "node:worker_threads";

import { countEgress } from "./egress.js";
import type { GoalOutcome, GoalRequest } from "./run-goal.js";

/** The thread says every 5 s that it is alive. A real goal is never busy for more than a second or two, but on a crowded machine
 * its start alone has taken 24 s. */
const SILENCE_MS = 60_000;
/** A goal ends itself after 12 minutes, and at once when it is told to stop. A thread that has not done so by now is ended from here. */
const LONGEST_MS = 13 * 60_000;
const STOP_MS = 10_000;
/** What JavaScript may keep in a thread; a real goal has about 150 MB. */
const MEMORY_MB = 512;

type Message = { alive: true } | { asked: string } | { outcome: GoalOutcome };

export function executeRelayGoal(request: GoalRequest, signal?: AbortSignal, code = new URL("./relay-thread.mjs", import.meta.url)): Promise<GoalOutcome> {
  return new Promise((resolve) => {
    const { RELAY_URL, TMPDIR } = process.env;
    const thread = new Worker(code, {
      workerData: request,
      env: { ...(RELAY_URL ? { RELAY_URL } : {}), ...(TMPDIR ? { TMPDIR } : {}) },
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB },
    });
    const end = (outcome: GoalOutcome) => {
      clearTimeout(silence);
      clearTimeout(late);
      signal?.removeEventListener("abort", stop);
      void thread.terminate();
      resolve(outcome);
    };
    const fail = (code: string, message: string) => end(signal?.aborted ? { state: "CANCELLED", error: { code: "CANCELLED", message: "cancelled" } } : { state: "FAILED", error: { code, message } });
    const tooLate = () => fail("TIMEOUT", "timeout");
    let late = setTimeout(tooLate, LONGEST_MS);
    const stop = () => {
      thread.postMessage("stop");
      clearTimeout(late);
      late = setTimeout(tooLate, STOP_MS);
    };
    const silence = setTimeout(() => fail("OWN_KEY_BAD_ANSWER", "the answer kept the goal busy for too long"), SILENCE_MS);
    signal?.addEventListener("abort", stop);
    thread.on("message", (message: Message) => {
      silence.refresh();
      if ("asked" in message) countEgress(message.asked);
      if ("outcome" in message) end(message.outcome);
    });
    thread.on("error", (error: NodeJS.ErrnoException) =>
      error.code === "ERR_WORKER_OUT_OF_MEMORY" ? fail("OWN_KEY_BAD_ANSWER", "the answer took too much memory") : fail("RUNTIME_ERROR", "the goal failed inside the worker"),
    );
    thread.on("exit", () => fail("RUNTIME_ERROR", "the goal failed inside the worker"));
  });
}
