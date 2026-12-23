/**
 * Is a manga that was drawn on a person's own key the same as one on the site's key (`--mode both`)? Both runs send here what
 * they left: the rows of the manga in the database, and what the provider was asked. Only ids, times, whose key it was and the
 * price of a token may differ. Both draw one page at a time, since a page is told of the page before it only when that one is ready.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { inFolder } from "./processes.mjs";

const TABLES = { editions: "_id", book_understandings: "_id", edition_artifacts: "kind", edition_pages: "page_number" }; // and what puts the rows in order
/** The fields that may differ, by the end of their path. */
const MAY_DIFFER = {
  ids: /(^|\.)(_id|\w+_id|run_id|started_by|\$oid)$/,
  times: /(^|\.)(\$date|at|\w+_at|latency_ms|model_ms|ms|active_seconds)$/,
  "whose key": /(^|\.)(lane|pair|own_key_calls|own_key_cost_usd|cost_basis)$/,
};
/** The call that comes too late (fake-provider.mjs) counts as a turn. On an own key there is none. */
const TOO_LATE = "one turn more on the site's key, cut off after the accepted answer";

/**
 * US dollars for a million tokens. On the site's key the worker counts the cost, at MiniMax-M3's prices, and rounds it to a millionth
 * of a dollar. On an own key the server counts it, at the price of the model (backend/app/pairs.py), and does not round.
 */
const PRICES = [{ input: 0.3, output: 1.2, cache_read: 0.06 }, { input: 0.15, output: 0.6, cache_read: 0.015 }];
const ROUNDING_USD = 0.00001;
const COST = /(^|\.)cost_usd$/;
/** Is the cost at `path` that of the tokens beside it? A receipt has them in `tokens`, the totals of a manga in fields of their own. */
function isOfItsTokens(run, path, price) {
  const row = path.slice(0, -"cost_usd".length);
  const tokens = Object.keys(price).map((kind) => [run.get(`${row}tokens.${kind}`) ?? run.get(`${row}${kind}_tokens`), price[kind]]);
  return tokens.every(([count]) => Number.isInteger(count)) && Math.abs(run.get(path) - tokens.reduce((sum, [count, usd]) => sum + count * usd, 0) / 1e6) < ROUNDING_USD;
}

/** What a run left, small enough to send: a long text as its hash, and `word`, which is another in each run, as WORD. */
export function whatIsLeft({ word, calls }) {
  const short = (value) => {
    if (typeof value !== "string") return value;
    const text = value.replaceAll(word, "WORD");
    return text.length > 100 ? createHash("sha256").update(text).digest("hex") : text;
  };
  const rowsOf = (table) =>
    readFileSync(inFolder("dump", `${table}.json`), "utf8").trim().split("\n").map((line) => JSON.parse(line, (_, value) => short(value))).filter((row) => row._id !== "own-key-proof");
  return { asked: calls.filter((call) => !call.tooLate).map(({ goal, asked }) => `${goal}: ${asked}`), rows: Object.fromEntries(Object.keys(TABLES).map((table) => [table, rowsOf(table)])) };
}

function* leaves(value, path = "") {
  if (value === null || typeof value !== "object") yield [path, value];
  else for (const [name, inner] of Object.entries(value)) yield* leaves(inner, path ? `${path}.${name}` : name);
}

/** How many of `mine` are in `theirs` too, each counted once. */
function shared(mine, theirs) {
  const left = [...theirs];
  return mine.filter((one) => left.includes(one) && left.splice(left.indexOf(one), 1)).length;
}

/** Prints the numbers of both, and answers whether they are the same. */
export function areTheSame(direct, own) {
  const fields = (run) => {
    const all = new Map();
    for (const [table, order] of Object.entries(TABLES)) {
      const rows = [...run.rows[table]].sort((a, b) => (a[order] > b[order] ? 1 : -1));
      rows.forEach((row, i) => [...leaves(row)].forEach(([path, value]) => all.set(`${table}.${i}.${path}`, value)));
    }
    return all;
  };
  const [a, b] = [fields(direct), fields(own)];
  const paths = [...new Set([...a.keys(), ...b.keys()])];
  const same = (path) => a.has(path) && b.has(path) && a.get(path) === b.get(path);
  const priced = (path) => COST.test(path) && isOfItsTokens(a, path, PRICES[0]) && isOfItsTokens(b, path, PRICES[1]);
  const differ = paths.filter((path) => !same(path));
  const names = (some) => [...new Set(some.map((path) => path.split(".").filter((name) => !/^\d+$/.test(name)).slice(-2).join(".")))].join(", ");
  const allowed = Object.entries(MAY_DIFFER).map(([why, form]) => [why, differ.filter((path) => form.test(path))]);
  allowed.push(["the price of a token", differ.filter(priced)]);
  allowed.push([TOO_LATE, differ.filter((path) => path.endsWith(".turns") && a.get(path) === b.get(path) + 1)]);
  const wrong = differ.filter((path) => !allowed.some(([, paths]) => paths.includes(path)));

  const pages = ({ rows }) => rows.edition_pages.map(({ page_number, status, spec, svg_hash, svg, texts, panels }) => JSON.stringify([page_number, status, spec, svg_hash, svg, texts, panels]));
  const totals = ({ rows }) => rows.editions[0].totals;
  const samePages = shared(pages(direct), pages(own));
  const sameQuestions = shared(direct.asked, own.asked);
  const lines = [
    ["", "site's key", "own key", ""],
    ["pages", pages(direct).length, pages(own).length, `${samePages} the same: picture, texts and panels`],
    ["questions to the provider", direct.asked.length, own.asked.length, `${sameQuestions} the same, letter by letter`],
    ...["calls", "input_tokens", "output_tokens"].map((name) => [name, totals(direct)[name], totals(own)[name], totals(direct)[name] === totals(own)[name] ? "the same" : "NOT THE SAME"]),
    ["cost_usd", totals(direct).cost_usd, totals(own).cost_usd, priced("editions.0.totals.cost_usd") ? "each at its own price" : "NOT THE COST OF THE TOKENS"],
    ["fields in the database", a.size, b.size, `${paths.filter(same).length} the same`],
  ].map((row) => row.map(String));
  for (const row of lines) console.log(`${row[0].padEnd(26)}${row[1].padStart(12)}${row[2].padStart(12)}  ${row[3]}`.trimEnd());
  for (const [why, paths] of allowed.filter(([, paths]) => paths.length > 0)) console.log(`They differ as they may, ${why}: ${paths.length} fields (${names(paths)})`);
  for (const path of wrong) console.log(`PROBLEM: ${path} is ${JSON.stringify(a.get(path))} on the site's key and ${JSON.stringify(b.get(path))} on an own key`);
  return wrong.length === 0 && samePages === pages(direct).length && samePages > 0 && sameQuestions === direct.asked.length && sameQuestions === own.asked.length;
}
