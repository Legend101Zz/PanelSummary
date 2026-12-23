/**
 * Looks for a key in files, also when it is written in another way or cut in parts.
 * It reads bytes, so it does not matter what kind of file it is. What it cannot find is in README.md.
 */
import { readFileSync } from "node:fs";

/** A piece of the key counts when it has at least this many of its characters, one after the other. */
const PIECE = 8;
const MIN_KEY = 16; // the pieces of a shorter key would be in many files by chance

/**
 * The base64 text of the key when `before` other bytes stand in front of it, without the characters at both ends that
 * also depend on the bytes around it.
 */
function base64Inside(bytes, before, encoding) {
  const text = Buffer.concat([Buffer.alloc(before), bytes]).toString(encoding);
  return text.slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6));
}

/** Every way to write the key that is searched for: its name, its text, and how much of the text makes a piece. */
function written(key) {
  const bytes = Buffer.from(key);
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  const list = [
    ["as it is", key, PIECE],
    ["reversed", [...key].reverse().join(""), PIECE],
    ...["base64", "base64url"].flatMap((encoding) =>
      [0, 1, 2].map((before) => [`${encoding}, offset ${before}`, base64Inside(bytes, before, encoding), Math.ceil((PIECE * 8) / 6)]),
    ),
    ["hex", hex.join(""), PIECE * 2],
    ["hex, capitals", hex.join("").toUpperCase(), PIECE * 2],
    ["hex with spaces", hex.join(" "), PIECE * 3 - 1],
    ["byte numbers", [...bytes].join(","), PIECE * 3],
    ["percent-encoded", encodeURIComponent(key), PIECE],
    ["percent-encoded, every character", hex.map((pair) => `%${pair}`).join(""), PIECE * 3],
    ["percent-encoded, every character, capitals", hex.map((pair) => `%${pair.toUpperCase()}`).join(""), PIECE * 3],
    ["JSON-escaped", JSON.stringify(key).slice(1, -1), PIECE],
    ["the last 8 characters", key.slice(-8), PIECE],
  ];
  const seen = new Set();
  return list
    .filter(([, text]) => !seen.has(text) && seen.add(text)) // many keys look the same in several of them
    .map(([name, text, piece]) => ({ name, bytes: Buffer.from(text), piece }));
}

function checked(key) {
  if (typeof key !== "string" || key.length < MIN_KEY) throw new Error(`a key to search for must be a text of at least ${MIN_KEY} characters`);
  return key;
}

export function forms(key) {
  return written(checked(key)).map((form) => form.bytes);
}

function wholeForms(data, all) {
  const hits = [];
  for (const { name, bytes } of all) {
    for (let at = data.indexOf(bytes); at >= 0; at = data.indexOf(bytes, at + 1)) hits.push({ form: name, at, end: at + bytes.length });
  }
  // The last 8 characters are also in the whole key: only the longest hit at a place counts.
  return hits.filter((hit) => !hits.some((other) => other !== hit && other.at <= hit.at && other.end >= hit.end && other.end - other.at > hit.end - hit.at));
}

/** One walk over the data for all pieces of all forms at once: a table of the first two bytes says where to look closer. */
function pieces(data, all) {
  const byStart = new Map();
  const possible = new Uint8Array(65536);
  for (const { name, bytes, piece } of all) {
    for (let from = 0; from + piece <= bytes.length; from += 1) {
      const part = bytes.subarray(from, from + piece);
      const start = part.readUInt32BE(0);
      possible[start >>> 16] = 1;
      byStart.set(start, [...(byStart.get(start) ?? []), { name, part }]);
    }
  }
  const hits = [];
  for (let at = 0; at + 4 <= data.length; at += 1) {
    if (possible[(data[at] << 8) | data[at + 1]] === 0) continue;
    const found = byStart.get(data.readUInt32BE(at))?.find(({ part }) => data.subarray(at, at + part.length).equals(part));
    if (!found) continue;
    const last = hits.at(-1);
    if (!last || last.end < at) hits.push({ form: `a piece of it (${found.name})`, at, end: at + found.part.length });
    else last.end = at + found.part.length; // the next piece of the same place
  }
  return hits;
}

/** Every place where the key is. The pieces are looked for only in a file that does not have a whole form. */
export function search(paths, key) {
  const all = written(checked(key));
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("nothing to search: the list of files is empty");
  return paths.flatMap((file) => {
    const data = readFileSync(file); // the whole file at once: nothing can hide between two blocks
    const whole = wholeForms(data, all);
    const hits = whole.length > 0 ? whole : pieces(data, all);
    return hits.sort((a, b) => a.at - b.at).map(({ form, at }) => ({ file, form, at }));
  });
}
