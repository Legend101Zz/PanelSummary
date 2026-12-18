// One-off downloader, kept for the record. Run from frontend/: node scripts/fetch-fonts.mjs
// Fetches the latin and latin-ext woff2 files for Dela Gothic One 400, Anton 400 and
// Zen Kaku Gothic New 900 into public/fonts/ui/ and prints the unicode-range of each,
// so the @font-face blocks in app/tokens.css and app/globals.css can use them.
// Nothing here is read at runtime; the app serves the files itself (no font CDN).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CSS_URL =
  "https://fonts.googleapis.com/css2?family=Anton&family=Dela+Gothic+One&family=Zen+Kaku+Gothic+New:wght@900&display=swap";
// A current desktop Chrome User-Agent makes Google answer with woff2 files.
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const KEEP = new Set(["latin", "latin-ext"]);
const FILE_FAMILY = { "Dela Gothic One": "DelaGothicOne", Anton: "Anton", "Zen Kaku Gothic New": "ZenKakuGothicNew" };

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "fonts", "ui");
mkdirSync(outDir, { recursive: true });

const res = await fetch(CSS_URL, { headers: { "User-Agent": UA } });
if (!res.ok) throw new Error(`CSS request failed: ${res.status}`);
const css = await res.text();

for (const m of css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*{([^}]*)}/g)) {
  const subset = m[1];
  if (!KEEP.has(subset)) continue;
  const body = m[2];
  const family = /font-family:\s*'([^']+)'/.exec(body)?.[1];
  const weight = /font-weight:\s*(\d+)/.exec(body)?.[1];
  const url = /url\((https:[^)]+)\)/.exec(body)?.[1];
  const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1];
  if (!family || !weight || !url || !FILE_FAMILY[family]) throw new Error(`unexpected block: ${m[0]}`);
  const file = `${FILE_FAMILY[family]}-${weight}-${subset}.woff2`;
  const font = await fetch(url, { headers: { "User-Agent": UA } });
  if (!font.ok) throw new Error(`${file}: ${font.status}`);
  const buf = Buffer.from(await font.arrayBuffer());
  writeFileSync(join(outDir, file), buf);
  console.log(`${file}  ${buf.length} bytes\n  unicode-range: ${range}`);
}
