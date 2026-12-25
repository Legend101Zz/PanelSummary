// node --test scripts/own-key-proof/scan.test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { inspect } from "node:util";

import { forms, search, searchSignatures } from "./scan.mjs";

const folder = mkdtempSync(path.join(tmpdir(), "own-key-scan-"));
after(() => rmSync(folder, { recursive: true }));

// Not a key of anybody. It holds characters that JSON, base64url and an address each write in their own way.
const KEY = 'Zk9+q/"T7w\\Rb2%Xc=4LmVe8-Hs_1GyNdJ5';
const SIZE = 5 * 1024 * 1024;
const BLOCKS = [64 * 1024, 1024 * 1024]; // the read blocks of Node's streams and of a larger reader

/** 5 MB of base64 text and raw bytes, the way logs, pictures and bodies look. */
const noise = () => Buffer.concat([Buffer.from(randomBytes(SIZE / 2).toString("base64")), randomBytes(SIZE)]).subarray(0, SIZE);
let files = 0;
function fileWith(...planted) {
  const data = noise();
  // Noise can be, by chance, the letter that comes before or after a planted piece in the key. The piece is then a longer one, and rightly found as that.
  for (const { text, at } of planted) {
    if (at > 0) data[at - 1] = 0;
    const end = at + Buffer.byteLength(text);
    if (end < data.length) data[end] = 0;
  }
  for (const { text, at } of planted) Buffer.from(text).copy(data, at);
  const file = path.join(folder, `file-${(files += 1)}`);
  writeFileSync(file, data);
  return file;
}
const utf8 = Buffer.from(KEY);
const inBase64 = (before, after = "~~~~") => Buffer.from(before + KEY + after).toString("base64");

// What a fault could write, made here without the code under test.
const WRITTEN = {
  "as it is": KEY,
  reversed: [...KEY].reverse().join(""),
  "base64, first offset": inBase64(""),
  "base64, second offset": inBase64("x"),
  "base64, third offset": inBase64("xy"),
  "base64, alone": utf8.toString("base64"),
  base64url: utf8.toString("base64url"),
  "base64url, second offset": Buffer.from(`x${KEY}yz`).toString("base64url"),
  hex: utf8.toString("hex"),
  "hex, capitals": utf8.toString("hex").toUpperCase(),
  "a printed Buffer": [...utf8].map((b) => b.toString(16).padStart(2, "0")).join(" "),
  "hex with colons": [...utf8].map((b) => b.toString(16).padStart(2, "0")).join(":"),
  "bytes in C": [...utf8].map((b) => `0x${b.toString(16).padStart(2, "0")}`).join(", "),
  "bytes in Python": [...utf8].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join(""),
  "characters of JSON": [...utf8].map((b) => `\\u${b.toString(16).padStart(4, "0")}`).join(""),
  "a Buffer in JSON": JSON.stringify(utf8),
  "a list of numbers": JSON.stringify([...utf8]).replaceAll(",", ", "),
  "a list of numbers in lines": JSON.stringify([...utf8], null, 2),
  "a printed Uint8Array": inspect(new Uint8Array(utf8)),
  "a printed Uint8Array in JSON": JSON.stringify(inspect(new Uint8Array(utf8))),
  "a Uint8Array in JSON": JSON.stringify(new Uint8Array(utf8)),
  "UTF-16, little end first": Buffer.from(KEY, "utf16le"),
  "UTF-16, big end first": Buffer.from(KEY, "utf16le").swap16(),
  "percent-encoded": encodeURIComponent(KEY),
  "percent-encoded, every character": [...utf8].map((b) => `%${b.toString(16).toUpperCase()}`).join(""),
  "JSON-escaped": JSON.stringify({ key: KEY }),
  "JSON in JSON": JSON.stringify(JSON.stringify({ key: KEY })),
  "a mask that shows the last 8": `****${KEY.slice(-8)}`,
  "a mask that shows the first 8": `${KEY.slice(0, 8)}****`,
};

for (const [name, text] of Object.entries(WRITTEN)) {
  test(`found in 5 MB: ${name}`, () => {
    for (const block of BLOCKS) {
      // Well inside a block, and at every kind of cut: one byte before the edge, in the middle, one byte after.
      for (const at of [block + 5000, block - 1, block - Math.floor(text.length / 2), block - text.length + 1]) {
        const file = fileWith({ text, at });
        const hits = search([file], KEY);
        assert.ok(hits.length > 0, `not found at ${at}`);
        assert.ok(hits.every((hit) => hit.file === file && typeof hit.form === "string"));
        assert.ok(hits.some((hit) => hit.at >= at && hit.at < at + text.length), `found, but not at ${at}: ${JSON.stringify(hits)}`);
      }
    }
  });
}

test("a file without the key has no hit, and the hit names the file that has it", () => {
  const clean = [fileWith(), fileWith()];
  assert.deepEqual(search(clean, KEY), []);
  const dirty = fileWith({ text: KEY, at: 777 });
  assert.deepEqual(search([clean[0], dirty, clean[1]], KEY), [{ file: dirty, form: "as it is", at: 777 }]);
});

test("the key at the very start and the very end of a file", () => {
  const file = path.join(folder, "edges");
  writeFileSync(file, KEY + "x".repeat(100) + KEY);
  assert.deepEqual(search([file], KEY).map((hit) => hit.at), [0, KEY.length + 100]);
});

test("a key cut over two log lines or two stream frames is found, wherever it is cut", () => {
  const file = path.join(folder, "cut");
  for (let cut = 1; cut < KEY.length; cut += 1) {
    const [a, b] = [KEY.slice(0, cut), KEY.slice(cut)];
    writeFileSync(file, `2026-01-01 INFO got ${a}\n2026-01-01 INFO got ${b}\n`);
    assert.ok(search([file], KEY).length > 0, `two lines, cut at ${cut}`);
    writeFileSync(file, [a, b].map((part) => `data: ${JSON.stringify({ delta: { text: part } })}\n\n`).join(""));
    assert.ok(search([file], KEY).length > 0, `two frames, cut at ${cut}`);
    writeFileSync(file, [a, b].map((part) => Buffer.from(`log: ${part}`).toString("base64")).join("\n"));
    assert.ok(search([file], KEY).length > 0, `two lines in base64, cut at ${cut}`);
  }
});

test("each piece of 8 characters is found in each form, whatever is around it", () => {
  const file = path.join(folder, "mask");
  const pairs = (text, before, between = "") => [...Buffer.from(text)].map((b) => before + b.toString(16).padStart(2, "0")).join(between);
  const ways = {
    "as it is": (text) => text,
    reversed: (text) => [...text].reverse().join(""),
    base64: (text) => Buffer.from(text).toString("base64"),
    base64url: (text) => Buffer.from(text).toString("base64url"),
    hex: (text) => pairs(text, ""),
    "a printed Buffer": (text) => pairs(text, "", " "),
    "percent-encoded": (text) => pairs(text, "%"),
    "bytes in Python": (text) => pairs(text, "\\x"),
    "a printed Uint8Array": (text) => inspect(new Uint8Array(Buffer.from(text))),
    "a Uint8Array in JSON": (text) => JSON.stringify(new Uint8Array(Buffer.from(text))),
    "UTF-16": (text) => Buffer.from(text, "utf16le"),
  };
  const missed = [];
  for (const [name, way] of Object.entries(ways)) {
    for (let from = 0; from + 8 <= KEY.length; from += 1) {
      for (const mask of ["", "*", "**", "***"]) {
        writeFileSync(file, way(`${mask}${KEY.slice(from, from + 8)}****`));
        if (search([file], KEY).length === 0) missed.push(`${name}, from ${from} behind ${mask.length}`);
      }
    }
  }
  assert.deepEqual(missed, []);
});

test("numbers of a drawing are no key", () => {
  const file = path.join(folder, "drawing");
  const number = () => String(Math.floor(Math.random() * 256));
  writeFileSync(file, Array.from({ length: 700_000 }, () => number() + ["," , ", ", " ", "."][Math.floor(Math.random() * 4)]).join(""));
  assert.deepEqual(search([file], KEY), []);
});

test("pieces shorter than 8 characters are not found: the README says so", () => {
  const file = path.join(folder, "crumbs");
  writeFileSync(file, KEY.match(/.{1,7}/g).join("\n"));
  assert.deepEqual(search([file], KEY), []);
});

test("nothing to search is an error, not a pass", () => {
  assert.throws(() => search([], KEY), /empty/);
  assert.throws(() => search(undefined, KEY), /empty/);
  assert.throws(() => search([path.join(folder, "never-written")], KEY), /ENOENT/);
});

test("a key that is missing or short is an error, not a pass", () => {
  const file = fileWith();
  for (const key of [undefined, "", "short", 12345678901234567890]) assert.throws(() => search([file], key), /key/);
});

test("forms() gives each way of writing the key once", () => {
  const all = forms(KEY);
  assert.ok(all.every((form) => Buffer.isBuffer(form) && form.length >= 8));
  assert.equal(new Set(all.map((form) => form.toString("latin1"))).size, all.length);
  const has = (text) => all.some((form) => form.equals(Buffer.from(text)));
  for (const text of [KEY, WRITTEN.reversed, WRITTEN.hex, WRITTEN["percent-encoded"], JSON.stringify(KEY).slice(1, -1), KEY.slice(-8)]) assert.ok(has(text), text);
  for (const form of ["base64", "base64url"]) {
    for (const before of ["", "x", "xy"]) {
      const written = Buffer.from(before + KEY + "~").toString(form);
      assert.ok(all.some((bytes) => written.includes(bytes.toString("latin1"))), `${form} after ${before.length} bytes`);
    }
  }
});

test("the signature of a ticket is found, whole, cut in two or inside another text, and no other hex text is", () => {
  const ticket = randomBytes(32).toString("hex");
  const parts = [ticket.slice(0, 32), ticket.slice(32)];
  for (const text of [ticket, `relay-v1%7Cabc%7C${ticket}"`, ticket.slice(10, 26), `${parts[0]}\n${parts[1]}`]) {
    const file = fileWith({ text, at: 300_000 });
    const hits = searchSignatures([file], [randomBytes(32).toString("hex"), ticket]);
    assert.ok(hits.length >= 1 && hits[0].at >= 300_000 && hits[0].at < 300_020, text);
  }
  assert.deepEqual(searchSignatures([fileWith({ text: randomBytes(100_000).toString("hex"), at: 0 }), fileWith({ text: ticket.slice(0, 15), at: 9 })], [ticket]), []);
});
