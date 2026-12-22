// Proof that launching Chrome through chrome-quiet.sh lets browser.close() end at once. Two browsers start in the same second (that is when
// Google's updaters race), open about:blank, A is held 30 s and B 90 s (the updater wakes ~19 s after Chrome starts), then both are closed.
// FAIL when either browser.close() takes over 10 s. Not part of run-set.mjs. From the repo root:
//   node scripts/look/quiet-launch-check.mjs           (launchChrome(): must pass)
//   node scripts/look/quiet-launch-check.mjs --plain   (channel: "chrome", the old way: the before picture; it may or may not stall)
import { createRequire } from "node:module";
import { launchChrome } from "./kit.mjs";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

const PLAIN = process.argv.includes("--plain");
const CLOSE_LIMIT_MS = 10_000;
const HOLD_MS = { A: 30_000, B: 90_000 };
const results = [];
const fail = (m) => results.push("FAIL " + m);
const ok = (m) => results.push("ok   " + m);
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
console.log(`launch: ${PLAIN ? 'channel: "chrome" (plain, the old way)' : "launchChrome() (through chrome-quiet.sh)"}`);

const launch = () => (PLAIN ? chromium.launch({ channel: "chrome", headless: true }) : launchChrome());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function one(name, hold, browser) {
  const page = await browser.newPage();
  await page.goto("about:blank");
  console.log(`[${secs()} s] ${name}: open on about:blank, held ${hold / 1000} s`);
  await sleep(hold);
  const t = Date.now();
  await browser.close();
  const took = Date.now() - t;
  console.log(`[${secs()} s] ${name}: browser.close() took ${(took / 1000).toFixed(1)} s`);
  (took > CLOSE_LIMIT_MS ? fail : ok)(`${name} close ${(took / 1000).toFixed(1)} s (limit ${CLOSE_LIMIT_MS / 1000} s)`);
}

try {
  const [a, b] = await Promise.all([launch(), launch()]);
  console.log(`[${secs()} s] both launched`);
  await Promise.all([one("A", HOLD_MS.A, a), one("B", HOLD_MS.B, b)]);
} catch (e) {
  fail(`error: ${e?.message ?? e}`);
}
for (const r of results) console.log(r);
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `${failed} FAIL` : "all ok");
process.exit(failed ? 1 : 0);
