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

/**
 * The ways to write the key that are searched for as they stand: name, text, and how much of the text makes a piece.
 * The key as numbers, one for each byte, is in byNumbers().
 */
function written(key) {
  const bytes = Buffer.from(key);
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
  const list = [
    ["as it is", key, PIECE],
    ["reversed", [...key].reverse().join(""), PIECE],
    ...["base64", "base64url"].flatMap((encoding) =>
      [0, 1, 2].map((before) => [`${encoding}, offset ${before}`, base64Inside(bytes, before, encoding), Math.floor((PIECE * 8) / 6)]),
    ),
    ["hex", hex.join(""), bytes.length * 2], // its pieces: byNumbers()
    ["hex, capitals", hex.join("").toUpperCase(), bytes.length * 2],
    ["percent-encoded", encodeURIComponent(key), PIECE],
    ["JSON-escaped", JSON.stringify(key).slice(1, -1), PIECE],
    ["UTF-16", [...key].join("\0"), PIECE * 2 - 1],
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

/**
 * The key byte by byte, as numbers or as hex, whatever way a program puts between them: "90, 107", "90,\n  107",
 * {"0":90,"1":107}, "5a 6b", "5a:6b", "0x5a, 0x6b", "\\x5a\\x6b", "\\u005a\\u006b", "%5A%6B".
 */
function byNumbers(key) {
  const anyPiece = (numbers, between) =>
    Array.from({ length: numbers.length - PIECE + 1 }, (_, from) => numbers.slice(from, from + PIECE).join(between)).join("|");
  const bytes = [...Buffer.from(key)];
  const hex = bytes.map((byte) => byte.toString(16).padStart(2, "0"));
  const newLine = String.raw`\\+[nrt]`; // as it stands in JSON
  return [
    { name: "byte numbers", pattern: new RegExp(`(?<!\\d)(?:${anyPiece(bytes, `(?:\\s|,|${newLine})+(?:\\\\*"\\d+\\\\*":\\s*)?`)})(?!\\d)`, "g") },
    { name: "hex bytes", pattern: new RegExp(anyPiece(hex, `(?:[\\s,:%-]|0x|\\\\+(?:x|u00)|${newLine})*`), "gi") },
  ];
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

function numbers(data, patterns) {
  const text = data.toString("latin1"); // one character for each byte
  const hits = [];
  for (const { name, pattern } of patterns) {
    let end = -Infinity;
    for (const { 0: found, index } of text.matchAll(pattern)) {
      if (index - end > 40) hits.push({ form: `a piece of it (${name})`, at: index }); // else the next piece of the same place
      end = index + found.length;
    }
  }
  return hits;
}

/** Every place that has 16 or more characters in a row of one of these texts: the signatures of the relay's tickets, 64 in hex. */
export function searchSignatures(paths, signatures) {
  const all = signatures.map((text) => ({ name: "its signature", bytes: Buffer.from(text), piece: 16 }));
  return paths.flatMap((file) => pieces(readFileSync(file), all).map(({ form, at }) => ({ file, form, at })));
}

/** Every place where the key is. The pieces are looked for only in a file that does not have a whole form. */
export function search(paths, key) {
  const all = written(checked(key));
  const patterns = byNumbers(key);
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("nothing to search: the list of files is empty");
  return paths.flatMap((file) => {
    const data = readFileSync(file); // the whole file at once: nothing can hide between two blocks
    const whole = wholeForms(data, all);
    const hits = whole.length > 0 ? whole : [...pieces(data, all), ...numbers(data, patterns)];
    return hits.sort((a, b) => a.at - b.at).map(({ form, at }) => ({ file, form, at }));
  });
}
