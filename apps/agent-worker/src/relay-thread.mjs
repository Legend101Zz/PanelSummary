// The thread of one goal on a person's own key: see relay-run.ts, which starts it and hears these messages.
import { parentPort, workerData } from "node:worker_threads";

import { register } from "tsx/esm/api";

setInterval(() => parentPort.postMessage({ alive: true }), 5_000); // it says nothing while something keeps the thread busy
const stop = new AbortController();
parentPort.on("message", () => stop.abort());

register(); // what the worker's start does for its own thread only
const { installEgressRecorder } = await import("./egress.ts");
const { executeGoal } = await import("./run-goal.ts");
installEgressRecorder((asked) => parentPort.postMessage({ asked }));
parentPort.postMessage({ outcome: await executeGoal(workerData, stop.signal) });
