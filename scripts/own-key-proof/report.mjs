/**
 * What a run looks at when the servers have ended, and the report about it: every place that is searched, what must be
 * there, and what the guards noted.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { inFolder, problems, SERVERS } from "./processes.mjs";
import { search, searchSignatures } from "./scan.mjs";

// The collections that one manga of one person fills. The others are searched too, and may be empty.
const FILLED = ["book_sources", "book_understandings", "edition_artifacts", "edition_pages", "editions", "generation_jobs", "library_books", "runner_heartbeat", "sessions", "users"];
/** What each plant puts where: a key (one of NAMES), and the name of the place in the report. */
export const plants = ({ ownKey }) => ({
  request: { key: "user", place: "API: all it received" },
  log: { key: "user", place: "worker: log" },
  database: { key: "user", place: "database: editions" },
  trace: { key: "user", place: "worker: outcome of every run" },
  ...(ownKey && {
    ticket: { key: "ticket", place: "worker: log" },
    "site-key": { key: "site", place: "OUTSIDE: all the provider received" },
  }),
});

const PYTHON = /^(api|runner|session(-\w+)?|database-\w+|child-\d+)$/;
const WORKER = /^(worker|goal-\d+)$/;
/**
 * What the unchanged product does that the guards refuse or cannot see into, and why that is no way out for a key.
 * Everything else that a guard notes fails the run.
 */
const KNOWN = [
  {
    server: /^worker$/,
    what: "a wait for the disk, refused",
    note: /^refused: fsyncSync$/,
    from: /\/node_modules\/sonic-boom\/index\.js:/,
    why: "the writer of the log asks the system to put the log on the disk. That writes nothing new",
  },
  {
    server: /^worker$/,
    what: "the process of a goal on a person's own key",
    note: /^process: \S.* --max-old-space-size=\d+ \/.*\/apps\/agent-worker\/src\/relay-child\.mjs$/,
    why: "the worker's own code, with a guard of its own",
  },
  {
    server: /^goal-\d+$/,
    what: "the thread that watches over it",
    note: /^thread: file:\/\/\/.*\/apps\/agent-worker\/src\/relay-watch\.mjs$/,
    why: "it ends the process when the worker is gone, and has a guard of its own",
  },
  { server: WORKER, what: "the thread of tsx", note: /^thread: file:\/\/\/.*\/node_modules\/tsx\/dist\/esm\/index\.mjs\?\d+$/, why: "tsx makes JavaScript of the worker's TypeScript in it" },
  { server: WORKER, what: "native code, resvg", note: /^native code: .*\/node_modules\/@resvg\/resvg-js-[^/]+\/[^/]+\.node$/, why: "makes the pictures of the pages" },
  { server: WORKER, what: "native code, clipboard", note: /^native code: .*\/node_modules\/@mariozechner\/clipboard-[^/]+\/[^/]+\.node$/, why: "the agent library loads it for its terminal, which the worker does not have" },
  {
    server: PYTHON,
    what: "native code of Python packages",
    note: /^native code: .*\/site-packages\/(bson|httptools|pydantic_core|pymongo|pymupdf|uvloop|watchfiles|websockets)\/[^ ]+\.so$/,
    why: "they read, check and pack data. Only uvloop sends, and it is guarded; only pymupdf could write a file unseen",
  },
  {
    server: /^child-\d+$/,
    what: "the C library and its prctl, in a PDF process",
    note: /^(native code: None|C function: prctl)$/,
    from: /^_end_with_the_parent \(.*\/backend\/app\/pdf_child\.py:\d+\)$/,
    why: "on Linux it asks the system to end this process with its parent",
  },
  { server: /^(api|runner)$/, what: "a PDF process", note: /^process: \S.* -m app\.pdf_child [\d ]+$/, why: "reads the PDF, with a guard of its own" },
];

const lines = (file) => readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).length;
const requests = (file) => readFileSync(file, "latin1").split("\n>>> ").length - 1; // in a recording
/** Everything in a folder, folders too, with its whole path. */
const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? [file + path.sep, ...walk(file)] : [file];
  });

/**
 * Every place that is searched. `shows` is a text that only the real work of the server writes there (the harmless word
 * alone could come from the guard); it can be a list. `expected` are the keys that this place must have: everywhere else none
 * may be. A ticket for the relay is a key too: it may only be where the runner gives it to the worker, and the worker to the API.
 */
export function places({ rowsInDatabase, ownDatabase, ownKey }) {
  for (const name of FILLED) if (!(name in rowsInDatabase)) problems.push(`the database has no collection ${name}`);
  const place = (name, file, shows, more) => ({ name, files: [inFolder(file)], count: lines, shows, expected: [], ...more });
  const tickets = ownKey ? ["ticket"] : [];
  const list = [
    place("API: all it received", "api-received.txt", ownKey ? ["%PDF-", '{"t":"data"', "/internal/relay/v1/messages"] : "%PDF-", { count: requests, expected: tickets }),
    place("API: log", "logs/api.log", "POST /upload"),
    place("API: sent to the database", "commands-api.json", '"insert": "library_books"'),
    place("runner: log", "logs/runner.log", ownKey ? "Choosing what goes on each page" : "MiniMax is working on the plan"),
    place("runner: sent to the database", "commands-runner.json", '"update": "edition_pages"'),
    place("worker: log", "logs/worker.log", ownKey ? '"url":"/internal/v2/relay-runs"' : '"url":"/internal/v2/runs"'),
    place("worker: outcome of every run", "outcomes.json", '"stop_reason":"accepted"'),
    place("receipts, as exported", "receipts.json", '"cost_basis"'),
    ...Object.entries(rowsInDatabase).map(([name, rows]) =>
      place(`database: ${name}`, `dump/${name}.json`, undefined, { count: () => rows, mayBeEmpty: !FILLED.includes(name) }),
    ),
    place("runner: asked the worker", "wire-asked.txt", "User-Agent: python-httpx", { count: requests, expected: tickets }),
    place("worker: answered the runner", "wire-answered.txt", '"stop_reason":"accepted"', { count: requests }),
    place("API: its environment", "environment-api.json", "AGENT_WORKER_TOKEN"),
    place("runner: its environment", "environment-runner.json", "AGENT_WORKER_TOKEN"),
    place("worker: its environment", "environment-worker.json", "AGENT_WORKER_TOKEN", { expected: ["site"] }),
  ];
  // The process of each goal on a person's own key: its command, its environment and what it printed.
  const goals = readdirSync(inFolder()).filter((name) => /^(environment|output)-goal-\d+\./.test(name)).map((name) => inFolder(name));
  if (ownKey) list.push({ name: "goals: environment and output", files: goals, count: () => goals.length, shows: "relay-child.mjs", expected: [] });
  if (ownDatabase) list.push(place("database: log", "logs/mongo.log", "Connection accepted"));
  const all = walk(inFolder());
  writeFileSync(inFolder("names-at-the-end.txt"), all.map((file) => `${path.relative(inFolder(), file)}\n`).join(""));
  const names = [...all.filter((file) => /^names-.*\.txt$/.test(path.basename(file))), inFolder("names-at-the-end.txt")];
  for (const server of SERVERS) if (!names.includes(inFolder(`names-${server}.txt`))) problems.push(`the ${server} has no list of file names`);
  list.push({ name: "names of files, opened or left", files: names, count: () => names.reduce((sum, file) => sum + lines(file), 0), shows: "storage/pdfs/", expected: [] });
  const outside = place("OUTSIDE: all the provider received", "provider-received.txt", "/anthropic/v1/messages", { count: requests, expected: [ownKey ? "user" : "site"], noWord: true });
  const known = new Set([...list, outside].flatMap((one) => one.files));
  // Not the database's own files: they are compressed. Its rows are searched above, as text.
  const others = all.filter((file) => !file.endsWith(path.sep) && !known.has(file) && !file.startsWith(inFolder("mongo") + path.sep));
  list.push({ name: "every other file they wrote", files: others, count: () => others.length, shows: "%PDF-", expected: [] });
  return [...list, outside];
}

export const NAMES = { user: "user's key", site: "site's key", ticket: "ticket" };
const keysOf = (result) => Object.keys(NAMES).filter((key) => key in result.hits);

/** Searches one place. `texts`: the harmless word, the two keys and, when there are any, the tickets' signatures. */
export function look(place, texts) {
  const present = place.files.filter((file) => existsSync(file));
  const bytes = present.reduce((sum, file) => sum + statSync(file).size, 0);
  const result = { ...place, bytes, rows: 0, hits: Object.fromEntries(Object.keys(texts).map((name) => [name, []])), wrong: [] };
  if (present.length < place.files.length || bytes === 0) return { ...result, notSearched: true, wrong: [bytes ? "A FILE IS MISSING" : "NOTHING HERE"] };
  result.rows = place.count(place.files[0]);
  for (const [name, text] of Object.entries(texts)) result.hits[name] = (Array.isArray(text) ? searchSignatures : search)(place.files, text);
  if (result.rows === 0 && !place.mayBeEmpty) result.wrong.push("NO ROWS");
  if (result.hits.word.length === 0 && !place.noWord) result.wrong.push("BLIND");
  for (const text of [place.shows ?? []].flat()) if (!place.files.some((file) => readFileSync(file).includes(text))) result.wrong.push(`NOT THE REAL THING, no ${text}`);
  for (const key of keysOf(result)) if (result.hits[key].length > 0 !== place.expected.includes(key)) result.wrong.push(NAMES[key]);
  return result;
}

export function printTable(results) {
  const key = (result, name) => {
    if (result.notSearched) return "not searched";
    const [found, expected] = [result.hits[name].length, result.expected.includes(name)];
    return `${found ? `found ${found}x` : "no"}${found > 0 === expected ? "" : expected ? " (EXPECTED)" : " (NOT EXPECTED)"}`;
  };
  const keys = keysOf(results[0]);
  const rows = [
    ["place", "bytes", "rows", "known word", ...keys.map((name) => NAMES[name]), ""],
    ...results.map((result) => {
      const seen = result.noWord ? "-" : result.hits.word.length ? "found" : "NOT FOUND";
      return [result.name, result.bytes.toLocaleString("en"), String(result.rows), seen, ...keys.map((name) => key(result, name)), result.wrong.length ? `WRONG: ${result.wrong.join(", ")}` : "ok"];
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
    for (const key of keysOf(result).filter((name) => !result.expected.includes(name))) {
      for (const { file, form, at } of result.hits[key].slice(0, 3)) {
        const before = readFileSync(file).subarray(Math.max(0, at - 70), at).toString("latin1").replace(/[^ -~]+/g, " ");
        console.log(`  ${NAMES[key]} in ${path.relative(inFolder(), file)} at byte ${at}, ${form}, after: ...${before}`);
      }
    }
  }
}

/**
 * Reads what the guards noted. Each server, each PDF process, and each goal's process and its thread must have had a guard that
 * tested itself. A note that is not in KNOWN is a problem. Answers the known ones, for the report.
 */
export function readGuards({ ownKey }) {
  const linesOf = (file) => readFileSync(inFolder(file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const files = new Set(readdirSync(inFolder()).filter((name) => name.startsWith("guard-")));
  for (const name of SERVERS) if (!files.has(`guard-${name}.json`)) problems.push(`the ${name} had no guard`);
  const known = new Map(); // each entry of KNOWN that was noted, with the server of each note
  let pdfProcesses = 0;
  let goals = 0;
  for (const file of files) {
    const [first, ...rest] = linesOf(file);
    const server = file.slice("guard-".length, -".json".length);
    if (first.guard !== "tested itself") problems.push(`${server}: the guard did not test itself first`);
    if (server === "api" && !rest.some((line) => line.guard === "tested the event loop")) problems.push("the API's event loop had no guard");
    for (const { note, from = "", pid, guard } of rest.filter((line) => line.note)) {
      const entry = KNOWN.find((one) => one.server.test(server) && one.note.test(note) && (!one.from || one.from.test(from)));
      if (!entry) problems.push(`${server}: the guard noted ${note}${from && `, asked by ${from}`}`);
      else known.set(entry, [...(known.get(entry) ?? []), server.replace(/^goal-\d+$/, "a goal").replace(/^child-\d+$/, "a PDF process")]);
      if (/ -m app\.pdf_child /.test(note)) {
        pdfProcesses += 1;
        if (!files.has(`guard-child-${pid}.json`)) problems.push(`${server}: the PDF process ${pid} had no guard`);
      }
      if (guard && !files.has(guard)) problems.push(`${server}: no guard for ${note} (${guard})`);
      if (/^guard-goal-\d+\.json$/.test(guard)) goals += 1;
    }
  }
  if (pdfProcesses === 0) problems.push("no PDF process was seen");
  if (goals > 0 !== ownKey) problems.push(`the worker started ${goals} processes for goals`);
  return { pdfProcesses, goals, known: [...known].map(([entry, servers]) => `${entry.what} (${[...new Set(servers)].map((server) => `${server} ${servers.filter((one) => one === server).length}x`).join(", ")}): ${entry.why}`) };
}
