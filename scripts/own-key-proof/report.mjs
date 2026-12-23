/**
 * What a run looks at when the servers have ended, and the report about it: every place that is searched, what must be
 * there, and what the guards noted.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { inFolder, problems, SERVERS } from "./processes.mjs";
import { search } from "./scan.mjs";

// The collections that one manga of one person fills. The others are searched too, and may be empty.
const FILLED = ["book_sources", "book_understandings", "edition_artifacts", "edition_pages", "editions", "generation_jobs", "library_books", "runner_heartbeat", "sessions", "users"];
/** Where each plant puts the user's key: the name of the place in the report. */
export const PLANTS = { request: "API: all it received", log: "worker: log", database: "database: editions", trace: "worker: outcome of every run" };

const lines = (file) => readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).length;
const requests = (file) => readFileSync(file, "latin1").split("\n>>> ").length - 1; // in a recording
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

/**
 * Every place that is searched. `shows` is a text that only the real work of the server writes there (the harmless word
 * alone could come from the guard). `expected` are the keys that this place must have: everywhere else none may be.
 */
export function places({ rowsInDatabase, ownDatabase }) {
  for (const name of FILLED) if (!(name in rowsInDatabase)) problems.push(`the database has no collection ${name}`);
  const place = (name, file, shows, more) => ({ name, files: [inFolder(file)], count: lines, shows, expected: [], ...more });
  const list = [
    place("API: all it received", "api-received.txt", "%PDF-", { count: requests }),
    place("API: log", "logs/api.log", "POST /upload"),
    place("API: sent to the database", "commands-api.json", '"insert": "library_books"'),
    place("runner: log", "logs/runner.log", "MiniMax is working on the plan"),
    place("runner: sent to the database", "commands-runner.json", '"update": "edition_pages"'),
    place("worker: log", "logs/worker.log", '"url":"/internal/v2/runs"'),
    place("worker: outcome of every run", "outcomes.json", '"stop_reason":"accepted"'),
    place("receipts, as exported", "receipts.json", '"cost_basis"'),
    ...Object.entries(rowsInDatabase).map(([name, rows]) =>
      place(`database: ${name}`, `dump/${name}.json`, undefined, { count: () => rows, mayBeEmpty: !FILLED.includes(name) }),
    ),
    place("API: its environment", "environment-api.json", "AGENT_WORKER_TOKEN"),
    place("runner: its environment", "environment-runner.json", "AGENT_WORKER_TOKEN"),
    place("worker: its environment", "environment-worker.json", "AGENT_WORKER_TOKEN", { expected: ["site"] }),
  ];
  if (ownDatabase) list.push(place("database: log", "logs/mongo.log", "Connection accepted"));
  const outside = place("OUTSIDE: all the provider received", "provider-received.txt", "/anthropic/v1/messages", { count: requests, expected: ["site"], noWord: true });
  const known = new Set([...list, outside].flatMap((one) => one.files));
  // Not the database's own files: they are compressed. Its rows are searched above, as text.
  const others = walk(inFolder()).filter((file) => !known.has(file) && !file.startsWith(inFolder("mongo") + path.sep));
  list.push({ name: "every other file they wrote", files: others, count: () => others.length, shows: "%PDF-", expected: [] });
  return [...list, outside];
}

export const NAMES = { user: "user's key", site: "site's key" };

/** Searches one place. `texts`: the harmless word and the two keys. */
export function look(place, texts) {
  const present = place.files.filter((file) => existsSync(file));
  const bytes = present.reduce((sum, file) => sum + statSync(file).size, 0);
  const result = { ...place, bytes, rows: 0, hits: { word: [], user: [], site: [] }, wrong: [] };
  if (present.length < place.files.length || bytes === 0) return { ...result, notSearched: true, wrong: [bytes ? "A FILE IS MISSING" : "NOTHING HERE"] };
  result.rows = place.count(place.files[0]);
  for (const [name, text] of Object.entries(texts)) result.hits[name] = search(place.files, text);
  if (result.rows === 0 && !place.mayBeEmpty) result.wrong.push("NO ROWS");
  if (result.hits.word.length === 0 && !place.noWord) result.wrong.push("BLIND");
  if (place.shows && !place.files.some((file) => readFileSync(file).includes(place.shows))) result.wrong.push(`NOT THE REAL THING, no ${place.shows}`);
  for (const key of ["user", "site"]) if (result.hits[key].length > 0 !== place.expected.includes(key)) result.wrong.push(NAMES[key]);
  return result;
}

export function printTable(results) {
  const key = (result, name) => {
    if (result.notSearched) return "not searched";
    const [found, expected] = [result.hits[name].length, result.expected.includes(name)];
    return `${found ? `found ${found}x` : "no"}${found > 0 === expected ? "" : expected ? " (EXPECTED)" : " (NOT EXPECTED)"}`;
  };
  const rows = [
    ["place", "bytes", "rows", "known word", NAMES.user, NAMES.site, ""],
    ...results.map((result) => {
      const seen = result.noWord ? "-" : result.hits.word.length ? "found" : "NOT FOUND";
      return [result.name, result.bytes.toLocaleString("en"), String(result.rows), seen, key(result, "user"), key(result, "site"), result.wrong.length ? `WRONG: ${result.wrong.join(", ")}` : "ok"];
    }),
  ];
  const width = rows[0].map((_, i) => Math.max(...rows.map((row) => row[i].length)));
  const print = (row) => console.log(row.map((cell, i) => (i === 1 || i === 2 ? cell.padStart(width[i]) : cell.padEnd(width[i]))).join("  ").trimEnd());
  print(rows[0]);
  print(width.map((n) => "-".repeat(n)));
  rows.slice(1).forEach(print);
}

/** Where an unexpected key is: the file, how it is written there, and the text before it. */
export function printHits(results) {
  for (const result of results) {
    for (const key of ["user", "site"].filter((name) => !result.expected.includes(name))) {
      for (const { file, form, at } of result.hits[key].slice(0, 3)) {
        const before = readFileSync(file).subarray(Math.max(0, at - 70), at).toString("latin1").replace(/[^ -~]+/g, " ");
        console.log(`  ${NAMES[key]} in ${path.relative(inFolder(), file)} at byte ${at}, ${form}, after: ...${before}`);
      }
    }
  }
}

/** Each server's guard has tested itself, refused nothing since, and saw no file written that is not searched. */
export function readGuards() {
  const files = readdirSync(inFolder()).filter((name) => name.startsWith("guard-"));
  for (const name of [...SERVERS, "pdf"]) if (!files.includes(`guard-${name}.json`)) problems.push(`the ${name} had no guard`);
  let refused = 0;
  for (const file of files) {
    const notes = readFileSync(inFolder(file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    if (notes[0].guard !== "tested itself") problems.push(`${file}: the guard did not test itself first`);
    if (file === "guard-api.json" && notes[1]?.guard !== "tested the event loop") problems.push("the API's event loop had no guard");
    for (const note of notes.filter((one) => !one.guard)) {
      if (note.refused) refused += 1;
      problems.push(note.refused ? `${file}: REFUSED ${note.refused}` : `${file}: a file that nobody searches was written: ${note.wrote_outside}`);
    }
  }
  return refused;
}
