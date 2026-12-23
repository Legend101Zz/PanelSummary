/**
 * What a run looks at when the servers have ended, and the report about it: every place that is searched, what must be
 * there, and what the guards noted.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { inFolder, problems, SERVERS } from "./processes.mjs";
import { search } from "./scan.mjs";

// The collections that one manga of one person fills. The others are searched too, and may be empty.
const FILLED = ["book_sources", "book_understandings", "edition_artifacts", "edition_pages", "editions", "generation_jobs", "library_books", "runner_heartbeat", "sessions", "users"];
/** Where each plant puts the user's key: the name of the place in the report. */
export const PLANTS = { request: "API: all it received", log: "worker: log", database: "database: editions", trace: "worker: outcome of every run" };

const PYTHON = /^(api|runner|session|database-\w+|child-\d+)$/;
/**
 * What the unchanged product does that the guards refuse or cannot see into, and why that is no way out for a key.
 * Everything else that a guard notes fails the run.
 */
const KNOWN = [
  {
    server: /^worker$/,
    what: "a folder in /tmp, refused",
    note: /^refused: mkdirSync of \/tmp\/panelsummary-agent-no-stored-auth\.json\.lock$/,
    why: "the agent library locks a file of stored keys that does not exist. The name is always this one",
  },
  {
    server: /^worker$/,
    what: "a wait for the disk, refused",
    note: /^refused: fsyncSync$/,
    from: /\/node_modules\/sonic-boom\/index\.js:/,
    why: "the writer of the log asks the system to put the log on the disk. That writes nothing new",
  },
  { server: /^worker$/, what: "the thread of tsx", note: /^thread: file:\/\/\/.*\/node_modules\/tsx\/dist\/esm\/index\.mjs\?\d+$/, why: "tsx makes JavaScript of the worker's TypeScript in it" },
  { server: /^worker$/, what: "native code, resvg", note: /^native code: .*\/node_modules\/@resvg\/resvg-js-[^/]+\/[^/]+\.node$/, why: "makes the pictures of the pages" },
  { server: /^worker$/, what: "native code, clipboard", note: /^native code: .*\/node_modules\/@mariozechner\/clipboard-[^/]+\/[^/]+\.node$/, why: "the agent library loads it for its terminal, which the worker does not have" },
  {
    server: PYTHON,
    what: "native code of Python packages",
    note: /^native code: .*\/site-packages\/(bson|httptools|pydantic_core|pymongo|pymupdf|uvloop|watchfiles|websockets)\/[^ ]+\.so$/,
    why: "they read, check and pack data. Only uvloop sends, and it is guarded; only pymupdf could write a file unseen",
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
    place("runner: asked the worker", "wire-asked.txt", "User-Agent: python-httpx", { count: requests }),
    place("worker: answered the runner", "wire-answered.txt", '"stop_reason":"accepted"', { count: requests }),
    place("API: its environment", "environment-api.json", "AGENT_WORKER_TOKEN"),
    place("runner: its environment", "environment-runner.json", "AGENT_WORKER_TOKEN"),
    place("worker: its environment", "environment-worker.json", "AGENT_WORKER_TOKEN", { expected: ["site"] }),
  ];
  if (ownDatabase) list.push(place("database: log", "logs/mongo.log", "Connection accepted"));
  const all = walk(inFolder());
  writeFileSync(inFolder("names-at-the-end.txt"), all.map((file) => `${path.relative(inFolder(), file)}\n`).join(""));
  const names = [...all.filter((file) => /^names-.*\.txt$/.test(path.basename(file))), inFolder("names-at-the-end.txt")];
  for (const server of SERVERS) if (!names.includes(inFolder(`names-${server}.txt`))) problems.push(`the ${server} has no list of file names`);
  list.push({ name: "names of files, opened or left", files: names, count: () => names.reduce((sum, file) => sum + lines(file), 0), shows: "storage/pdfs/", expected: [] });
  const outside = place("OUTSIDE: all the provider received", "provider-received.txt", "/anthropic/v1/messages", { count: requests, expected: ["site"], noWord: true });
  const known = new Set([...list, outside].flatMap((one) => one.files));
  // Not the database's own files: they are compressed. Its rows are searched above, as text.
  const others = all.filter((file) => !file.endsWith(path.sep) && !known.has(file) && !file.startsWith(inFolder("mongo") + path.sep));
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

/**
 * Reads what the guards noted. Each server and each PDF process must have had a guard that tested itself. A note that is
 * not in KNOWN is a problem. Answers the known ones, for the report.
 */
export function readGuards() {
  const linesOf = (file) => readFileSync(inFolder(file), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const files = new Set(readdirSync(inFolder()).filter((name) => name.startsWith("guard-")));
  for (const name of SERVERS) if (!files.has(`guard-${name}.json`)) problems.push(`the ${name} had no guard`);
  const known = new Map(); // each entry of KNOWN that was noted, with the server of each note
  let pdfProcesses = 0;
  for (const file of files) {
    const [first, ...rest] = linesOf(file);
    const server = file.slice("guard-".length, -".json".length);
    if (first.guard !== "tested itself") problems.push(`${server}: the guard did not test itself first`);
    if (server === "api" && !rest.some((line) => line.guard === "tested the event loop")) problems.push("the API's event loop had no guard");
    for (const { note, from = "", pid } of rest.filter((line) => line.note)) {
      const entry = KNOWN.find((one) => one.server.test(server) && one.note.test(note) && (!one.from || one.from.test(from)));
      if (!entry) problems.push(`${server}: the guard noted ${note}${from && `, asked by ${from}`}`);
      else known.set(entry, [...(known.get(entry) ?? []), server]);
      if (!/ -m app\.pdf_child /.test(note)) continue;
      pdfProcesses += 1;
      if (!files.has(`guard-child-${pid}.json`)) problems.push(`${server}: the PDF process ${pid} had no guard`);
    }
  }
  if (pdfProcesses === 0) problems.push("no PDF process was seen");
  return { pdfProcesses, known: [...known].map(([entry, servers]) => `${entry.what} (${[...new Set(servers)].map((server) => `${server} ${servers.filter((one) => one === server).length}x`).join(", ")}): ${entry.why}`) };
}
