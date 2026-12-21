// Runs the fixture seed as the look scripts do (kit.mjs `seedFixture`: 90 s limit, one more try, a plain reason when it fails), for the
// scripts that wait for it in one place. From the repo root:
//   node scripts/look/seed-run.mjs --state done [--with-visitor-books] [...]
// SEED_BOOKS_DIR (and SEED_MONGODB_URL for the second stack) are read from the environment. Exit 0, or 1 with one line.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedFixture } from "./kit.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
try {
  await seedFixture(ROOT, process.argv.slice(2));
} catch (e) {
  console.error(e.message ?? String(e));
  process.exit(1);
}
