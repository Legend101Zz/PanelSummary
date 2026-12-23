// A thread in the process of an own-key goal (relay-child.mjs). An invented answer can keep the rest of the process busy for ever;
// this goes on, and ends the process when the worker is gone, or when the process has grown too big. A real page takes up to 600 MB.
const LARGEST = 1024 * 2 ** 20;
const worker = process.ppid;
setInterval(() => {
  if (process.ppid !== worker || process.memoryUsage.rss() > LARGEST) process.kill(process.pid, "SIGKILL");
}, 1_000);
