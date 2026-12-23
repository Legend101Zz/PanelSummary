#!/usr/bin/env node
/**
 * The proof that a person's own key stays out of our side. README.md says what it does and what it cannot see.
 *
 *   node scripts/own-key-proof/run.mjs [--mode direct|own-key|both] [--story NAME|all] [--plant NAME|all]
 *        [--mongo-url mongodb://127.0.0.1:27017] [--python python3] [--keep]
 *
 * It starts the real API, job runner and worker with a fake provider, draws one manga, stops them, and searches what they
 * received and wrote. The last line is PASS (exit 0) or FAIL (exit 1). With a planted key it must be FAIL.
 */
import "./local-only.mjs"; // first: this process does not leave the machine either

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { framesOf, refusal, startProvider } from "./fake-provider.mjs";
import { drawOneManga, WAYS } from "./person.mjs";
import { clearUp, inFolder, interrupt, interrupted, openFolder, otherRuns, problems, stop } from "./processes.mjs";
import { look, NAMES, places, plants, printHits, printTable, readGuards } from "./report.mjs";
import { areTheSame, whatIsLeft } from "./same.mjs";
import { BOOK, PAGES, PYTHON, randomText, REPLAY, theStack, ticketsOnTheWire } from "./stack.mjs";
import { inThePage, stopAt, STORIES } from "./stories.mjs";

const TIME_LIMIT_S = 900; // on a busy machine a run has taken 489 s
const PLANT_ENDS_AT = "page 6"; // a planted key is found in a part of a manga too
const CAUGHT = "The planted key was found where it was put";

const { values: options } = parseArgs({
  options: {
    mode: { type: "string", default: "direct" },
    "pages-at-once": { type: "string" },
    plant: { type: "string" },
    story: { type: "string" },
    "provider-echoes": { type: "boolean", default: false },
    "mongo-url": { type: "string" },
    python: { type: "string", default: PYTHON },
    keep: { type: "boolean", default: false },
  },
});

const word = randomText(18); // the harmless word that must be found everywhere
const siteKey = randomText(36);
const userKey = randomText(36);
const ownKey = options.mode === "own-key";
const PLANTS = plants({ ownKey });
const { startServers, runPython, readOutcomes, endAndDump } = theStack({ word, siteKey, ownKey, python: options.python, mongoUrl: options["mongo-url"] });
if (options["provider-echoes"]) options.story = "echoes"; // its short name
const started = Date.now();

// ---------------------------------------------------------------- the run

/** The plants that go into the worker's log, and to the provider on the wrong key. `ids`: the runs whose outcome is read afterwards. */
async function plantInTheWorker(servers, { worker, onTheWire, ids }) {
  if (options.plant === "log") await worker(`runs/${userKey}`); // its address goes into the log line of the request
  if (options.plant === "ticket") await worker(`runs/${encodeURIComponent(/relay-v1\|[^"]+/.exec(onTheWire)[0])}`);
  if (options.plant === "site-key") {
    // The first goal once more, as if the runner had forgotten that it is on a person's own key.
    const { relay: _none, ...goal } = JSON.parse(Buffer.from(/ \/internal\/v2\/relay-runs [^]*?\r\n\r\n([^]*?)(\n>>> |$)/.exec(onTheWire)[1], "latin1"));
    await worker("runs", { method: "POST", body: JSON.stringify({ ...goal, run_id: `${word}-again` }) }, servers.wire);
    ids.add(`${word}-again`);
  }
}

async function prove(story) {
  openFolder(word, { keep: options.keep });
  const provider = await startProvider({ replay: REPLAY, record: inFolder("provider-received.txt"), word, trouble: story?.trouble });
  const servers = await startServers(provider, { open: Boolean(options.story), pagesAtOnce: options["pages-at-once"] ?? story?.pagesAtOnce });
  const who = options.story ? "member" : "owner";
  const { manga, stops } = await drawOneManga({ servers, provider, runPython, book: BOOK, pages: PAGES, word, userKey, ownKey, plant: options.plant, story, who });
  await readOutcomes(servers, (found) => plantInTheWorker(servers, found));
  await stop("tab");
  const inTheDatabase = options.plant === "database" ? [`--plant=${userKey}`] : [];
  const rowsInDatabase = await endAndDump(provider, inTheDatabase);

  const recording = readFileSync(inFolder("api-received.txt"));
  for (const way of WAYS) if (!recording.includes(`${word}-${way}`)) problems.push(`the recording of the API has no ${way}`);
  const strangers = provider.calls.filter(({ key }) => ![userKey, siteKey].includes(key)).length; // which of the two it may have is in places()
  if (strangers) problems.push(`${strangers} calls came to the provider without a key of this run`);
  const asTold = stops.map(({ code, said }) => [code, said]);
  if (JSON.stringify(asTold) !== JSON.stringify(story?.stops ?? [])) problems.push("the run did not stop where it should, or with other words");
  const amiss = story?.check?.();
  if (amiss) problems.push(amiss);
  const { pdfProcesses, goals, known } = readGuards({ ownKey });

  const texts = { word, user: userKey, site: siteKey, ...(ownKey && { ticket: ticketsOnTheWire() }) };
  const results = places({ rowsInDatabase, ownDatabase: !options["mongo-url"], ownKey }).map((place) => look(place, texts));
  printTable(results);
  printHits(results);
  console.log(`\nThe manga: ${manga.status}, ${manga.pages_accepted} of ${PAGES} pages, ${provider.calls.length} calls to the fake provider.`);
  for (const [code, said] of asTold) console.log(`It stopped on the way with ${code}. The person read: ${said}`);
  console.log(`The guards in the API, the runner, the worker, ${goals} processes of goals and ${pdfProcesses} PDF processes noted these known things, and what is a PROBLEM below:`);
  for (const line of known) console.log(`  ${line}`);
  for (const problem of problems) console.log(`PROBLEM: ${problem}`);

  const wrong = results.filter((result) => result.wrong.length > 0);
  if (options.plant) {
    const { key, place } = PLANTS[options.plant];
    const there = results.find((result) => result.name === place)?.hits[key].length > 0;
    const onlyThePlant = problems.length === 0 && wrong.every((result) => result.wrong.join() === NAMES[key]);
    if (there && onlyThePlant) console.log(`${CAUGHT} (${place}), and nothing else is wrong.`);
    else console.log(there ? "The planted key was found, but something else is wrong too." : "The planted key was NOT found where it was put.");
  }
  process.send?.(whatIsLeft({ word, calls: provider.calls })); // to `--mode both`
  return wrong.length === 0 && problems.length === 0;
}

/**
 * The plant `trace`: the provider repeats the key, and the worker keeps it. On the site's key in an error. On a person's own key in
 * a page, and the tab is one that does not see it (tab.mjs, `blind`).
 */
const repeatsTheKey = ({ goal }) => {
  if (goal !== "page 2") return undefined;
  if (!ownKey) return () => refusal(400, "invalid_request_error", `invalid request: ${userKey} cannot be used here`);
  return (good, { body, next, bytes }) => ({ frames: framesOf(body, inThePage(next, userKey), bytes, 1e9) }); // in one frame
};

/** Several runs of this script, two at a time, each with one more pair of arguments. `isRight` looks at the exit code, the output and the message of each. */
async function proveEach(option, values, isRight, more = []) {
  const args = [...process.argv.slice(1).filter((arg, i, all) => arg !== option && all[i - 1] !== option && !arg.startsWith(`${option}=`)), ...more];
  const waiting = [...values];
  const wrong = [];
  const oneAfterTheOther = async () => {
    for (let value = waiting.shift(); value && !interrupted; value = waiting.shift()) {
      const child = spawn(process.execPath, [...args, option, value], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
      const closed = new Promise((done) => child.once("close", done));
      otherRuns.set(child, closed);
      let output = "";
      let message;
      child.once("message", (sent) => (message = sent));
      child.stdout.setEncoding("utf8").on("data", (text) => (output += text));
      const code = await closed;
      otherRuns.delete(child);
      console.log(output);
      if (!isRight({ value, code, output, message })) wrong.push(value);
    }
  };
  await Promise.all([oneAfterTheOther(), oneAfterTheOther()]);
  if (interrupted) return false;
  console.log(`${option}: ${values.length - wrong.length} of ${values.length} runs ended as they must.${wrong.length ? ` Not: ${wrong.join(", ")}.` : ""}`);
  return wrong.length === 0;
}

async function main() {
  if (!["direct", "own-key", "both"].includes(options.mode)) throw new Error("--mode is direct, own-key or both");
  for (const [name, all] of [["plant", PLANTS], ["story", STORIES]]) {
    if (![undefined, "all", ...Object.keys(all)].includes(options[name])) throw new Error(`--${name} is one of ${Object.keys(all).join(", ")}, all`);
  }
  if (options.story && (!ownKey || options.plant)) throw new Error("--story is for --mode own-key, without a plant");
  if (options.plant === "all") return proveEach("--plant", Object.keys(PLANTS), ({ code, output }) => code === 1 && output.includes(CAUGHT));
  if (options.story === "all") return proveEach("--story", Object.keys(STORIES), ({ code }) => code === 0);
  if (options.mode === "both") {
    const left = {};
    const passed = await proveEach("--mode", ["direct", "own-key"], ({ value, code, message }) => (left[value] = message) && code === 0, ["--pages-at-once", "1"]);
    return passed && areTheSame(left.direct, left["own-key"]);
  }
  setTimeout(() => interrupt(`its time limit of ${TIME_LIMIT_S} s`), TIME_LIMIT_S * 1000).unref();
  const story = options.plant ? stopAt(PLANT_ENDS_AT, options.plant === "trace" ? repeatsTheKey : undefined) : STORIES[options.story]?.(userKey);
  console.log(`own-key proof: mode ${options.mode}${options.plant ? `, with a planted ${options.plant}` : ""}${story?.what ? `. The story: ${story.what}` : ""}\n`);
  return prove(story);
}

let passed = false;
try {
  passed = await main();
} catch (error) {
  if (!interrupted) console.log(`PROBLEM: ${error.message}`);
}
if (interrupted) await new Promise(() => {}); // interrupt() ends this process
await clearUp().catch((error) => {
  passed = false;
  console.log(`PROBLEM: ${error.message}`);
});
console.log(`Time: ${Math.round((Date.now() - started) / 1000)} s`);
console.log(passed ? "PASS" : "FAIL");
process.exit(passed ? 0 : 1);
