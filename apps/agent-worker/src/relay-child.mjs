// The process of one goal on a person's own key: see relay-run.ts, which starts it and hears these messages.
import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

import { register } from "tsx/esm/api";

const request = new Promise((ready) => process.once("message", ready));
const stop = new AbortController();
process.on("message", (message) => message === "stop" && stop.abort());
// A restart of the worker can send these to all of its processes. The worker lets its runs finish first: the person has paid for the
// answer that this one waits for. When the worker is gone, relay-watch.mjs ends it.
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => {});
setInterval(() => process.send({ alive: true }), 5_000); // it says nothing while something keeps the process busy
new Worker(new URL("./relay-watch.mjs", import.meta.url));
try {
  writeFileSync("/proc/self/oom_score_adj", "1000"); // when the machine has no memory left, Linux ends this process first
} catch {
  // not on Linux
}

register(); // what the worker's start does for the worker only
const { installEgressRecorder } = await import("./egress.ts");
const { sendable } = await import("./relay-run.ts");
const { executeGoal } = await import("./run-goal.ts");
installEgressRecorder((asked) => process.send({ asked }));
process.send({ outcome: sendable(await executeGoal(await request, stop.signal)) });
