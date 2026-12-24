/**
 * Clears up after a run, however the run ends. run.mjs starts this first and tells it, one line of JSON each, what it
 * makes: { folder }, { started: pid }, { ended: pid }. When run.mjs is done, or is killed (kill -9 too), the pipe between
 * them closes. Then every process that has not ended is killed by its number, with the processes it started itself, and
 * the folder goes.
 */
import { rmSync } from "node:fs";

let told = "";
process.stdin.setEncoding("utf8").on("data", (text) => (told += text));
process.stdin.on("end", () => {
  const pids = new Set();
  let folder;
  for (const line of told.split("\n").filter(Boolean)) {
    const { started, ended, ...rest } = JSON.parse(line);
    if (started) pids.add(started);
    if (ended) pids.delete(ended);
    if ("folder" in rest) folder = rest.folder;
  }
  for (const pid of pids) {
    try {
      process.kill(-pid, "SIGKILL"); // minus: the group that run.mjs made for this one process
    } catch {
      // it has ended by itself
    }
  }
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
