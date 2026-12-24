// Makes the four pictures of the first-visit film (frontend/components/intro/art/) from finished pages of the fixture book, The Happy Prince.
// The film is on the screen for seconds, on a first visit: the pictures are small files, not the drawings themselves (200 to 350 kB each).
//
//   node scripts/intro/make-art.mjs 1=<page 1>.svg 3=<page 3>.svg 4=<page 4>.svg 5=<page 5>.svg [--out <folder>]
//
// The SVG of a page is `svg` in the answer of GET /editions/<id>/pages/<n>, on a stack with the fixture book (frontend/scripts/seed-fixture.ts).
// Name one page or more: only those are made. Each is drawn in Chrome, because its lettering is a font inside the SVG, at twice the width at which the
// film shows it on a phone (film.module.css). It is ink, paper and a few greys, so it is kept without loss, in as few colours as nobody can tell apart.
// Needs `pnpm install` here (playwright-core) and `npm install` in frontend (sharp, which comes with Next).
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "../look/kit.mjs";

/** Page number -> width in px: twice 312, the page that the pen draws, and twice 242, the pages that turn. */
const WIDTHS = { 1: 624, 3: 484, 4: 484, 5: 484 };
/** All the pictures of the film together, in bytes. */
const LIMIT = 130_000;
/** How close the colours stay to the drawing, 0 to 100. */
const COLOURS = 70;

const args = process.argv.slice(2);
const at = args.indexOf("--out");
const out = at < 0 ? fileURLToPath(new URL("../../frontend/components/intro/art", import.meta.url)) : args.splice(at, 2)[1];
const pages = args.map((arg) => arg.match(/^(\d+)=(.+\.svg)$/)?.slice(1));
if (!out || pages.length === 0 || pages.some((page) => !page || !WIDTHS[page[0]])) {
  console.error(`usage: node scripts/intro/make-art.mjs <n>=<page>.svg ... [--out <folder>], with n one of ${Object.keys(WIDTHS).join(", ")}`);
  process.exit(2);
}

const sharp = createRequire(new URL("../../frontend/package.json", import.meta.url))("sharp");
mkdirSync(out, { recursive: true });
const browser = await launchChrome();
try {
  for (const [n, file] of pages) {
    const [width, height] = [WIDTHS[n], WIDTHS[n] * 1.5];
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(`<style>body { margin: 0 } svg { display: block; width: ${width}px; height: ${height}px }</style>${readFileSync(file, "utf8")}`);
    // the fonts begin to load when the page is laid out
    await page.evaluate(() => (document.body.offsetWidth, document.fonts.ready));
    const drawn = await page.screenshot();
    await page.close();
    const few = await sharp(drawn).png({ palette: true, quality: COLOURS, dither: 0, effort: 10 }).toBuffer();
    writeFileSync(join(out, `page-${n}.webp`), await sharp(few).webp({ lossless: true, effort: 6 }).toBuffer());
  }
} finally {
  await browser.close();
}

let all = 0;
for (const name of readdirSync(out).filter((f) => f.endsWith(".webp")).sort()) {
  const { size } = statSync(join(out, name));
  all += size;
  console.log(`${name}  ${(size / 1000).toFixed(1)} kB`);
}
console.log(`together  ${(all / 1000).toFixed(1)} kB of at most ${LIMIT / 1000} kB`);
if (all > LIMIT) process.exit(1);
