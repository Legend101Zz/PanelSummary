// Compares two folders of PNGs with the same file names, pixel by pixel, and prints the number of differing pixels per pair.
//   node scripts/look/compare-shots.mjs <folderBefore> <folderAfter> [--diff <folder>] [--allow <name-part>[,<name-part>...]]
// A pixel differs when any of its four channels differs at all (no tolerance). Images are decoded by Chrome (playwright-core,
// already a dev dependency) and compared through a canvas, so no image library is needed. A missing file or a size change counts
// as a difference. Exit code 1 when anything differs, 0 when every pair is identical. --diff writes a red-on-grey PNG per pair
// that differs. --allow: a pair whose file name contains one of the parts may differ in its pixels or its size (it is printed
// with "allowed" and does not count); any other difference exits 1. A file that is in only one folder is always a failure.
import { createRequire } from "node:module";
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require("playwright-core");

const args = process.argv.slice(2);
const diffAt = args.indexOf("--diff");
const diffDir = diffAt >= 0 ? resolve(args[diffAt + 1]) : null;
const allowAt = args.indexOf("--allow");
const allowed = allowAt >= 0 ? (args[allowAt + 1] ?? "").split(",").filter(Boolean) : [];
if (allowAt >= 0 && (!args[allowAt + 1] || args[allowAt + 1].startsWith("--") || !allowed.length)) {
  console.error("--allow needs one or more name parts, separated by commas");
  process.exit(2);
}
const dirs = args.filter((a, i) => !a.startsWith("--") && (diffAt < 0 || i !== diffAt + 1) && (allowAt < 0 || i !== allowAt + 1)).map((d) => resolve(d));
if (dirs.length !== 2) {
  console.error("usage: compare-shots.mjs <folderBefore> <folderAfter> [--diff <folder>] [--allow <name-part>[,<name-part>...]]");
  process.exit(2);
}
const [A, B] = dirs;
const list = (d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".png")) : []);
const names = [...new Set([...list(A), ...list(B)])].sort();
if (!names.length) {
  console.error("no PNG files found in either folder");
  process.exit(2);
}
if (diffDir) mkdirSync(diffDir, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
await page.setContent("<!doctype html><title>compare</title>");

/** Decode both PNGs in the page and count the pixels that differ in any channel. */
const compare = (a64, b64, wantDiff) =>
  page.evaluate(
    async ([a, b, want]) => {
      const load = (s) =>
        new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = () => rej(new Error("decode failed"));
          img.src = "data:image/png;base64," + s;
        });
      const pix = (img) => {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const x = c.getContext("2d", { willReadFrequently: true });
        x.drawImage(img, 0, 0);
        return x.getImageData(0, 0, c.width, c.height);
      };
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      if (ia.naturalWidth !== ib.naturalWidth || ia.naturalHeight !== ib.naturalHeight) {
        return { sizeA: [ia.naturalWidth, ia.naturalHeight], sizeB: [ib.naturalWidth, ib.naturalHeight], diff: -1 };
      }
      const pa = pix(ia);
      const pb = pix(ib);
      let diff = 0;
      const out = want ? new ImageData(pa.width, pa.height) : null;
      for (let i = 0; i < pa.data.length; i += 4) {
        const d = pa.data[i] !== pb.data[i] || pa.data[i + 1] !== pb.data[i + 1] || pa.data[i + 2] !== pb.data[i + 2] || pa.data[i + 3] !== pb.data[i + 3];
        if (d) diff++;
        if (out) {
          const g = 200;
          out.data[i] = d ? 255 : g;
          out.data[i + 1] = d ? 0 : g;
          out.data[i + 2] = d ? 0 : g;
          out.data[i + 3] = 255;
        }
      }
      let png = null;
      if (out) {
        const c = document.createElement("canvas");
        c.width = pa.width;
        c.height = pa.height;
        c.getContext("2d").putImageData(out, 0, 0);
        png = c.toDataURL("image/png").split(",")[1];
      }
      return { sizeA: [pa.width, pa.height], diff, png };
    },
    [a64, b64, wantDiff],
  );

let differing = 0;
let allowedDiffs = 0;
const rows = [];
const isAllowed = (n) => allowed.some((part) => n.includes(part));
/** A pair differs: it counts, unless its name is on the allowed list (then it is printed as allowed). */
const differs = (n, text, mayBeAllowed = true) => {
  if (mayBeAllowed && isAllowed(n)) {
    allowedDiffs++;
    return `${text} (allowed)`;
  }
  differing++;
  return text;
};
for (const n of names) {
  const pa = join(A, n);
  const pb = join(B, n);
  if (!existsSync(pa) || !existsSync(pb)) {
    // a file on one side only is always a failure, whatever --allow says (a screen that vanished or appeared is not "may differ")
    rows.push([n, differs(n, existsSync(pa) ? "only in " + A.split("/").pop() : "only in " + B.split("/").pop(), false)]);
    continue;
  }
  const r = await compare(readFileSync(pa).toString("base64"), readFileSync(pb).toString("base64"), !!diffDir);
  if (r.diff < 0) {
    rows.push([n, differs(n, `size changed ${r.sizeA.join("x")} -> ${r.sizeB.join("x")}`)]);
  } else if (r.diff > 0) {
    rows.push([n, differs(n, String(r.diff))]);
    if (diffDir && r.png) writeFileSync(join(diffDir, n), Buffer.from(r.png, "base64"));
  } else {
    rows.push([n, "0"]);
  }
}
await browser.close();
const w = Math.max(...rows.map((r) => r[0].length));
for (const [n, v] of rows) console.log(n.padEnd(w) + "  " + v);
console.log(`\n${names.length} pairs compared, ${differing + allowedDiffs} differ${allowed.length ? ` (${allowedDiffs} allowed, ${differing} not)` : ""}`);
process.exit(differing ? 1 : 0);
