import { chromium } from "playwright-core";
import { apiFetcher, readSession, signContextIn } from "./session-file.mjs";
// Clicks "Retry failed pages" on the book page in Chrome and waits for the edition to finish.
// Usage: node scripts/acceptance/ui-retry.mjs BOOK_ID OUT_DIR --session-file FILE [--web http://localhost:3100] [--api http://localhost:8000]
// --session-file FILE (required): the owner's session, made by `python -m app.dev_session owner --out FILE` (see journey.mjs). The cookie
// goes into the browser context for the web host and onto the script's own API reads. Use localhost in both addresses, not 127.0.0.1.
const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
}
const WEB = opt("web", "http://localhost:3100").replace(/\/$/, "");
const API = opt("api", "http://localhost:8000").replace(/\/$/, "");
const SESSION_FILE = opt("session-file", "");
const [book, out] = argv.filter((a, i) => !a.startsWith("--") && !(i > 0 && ["--web", "--api", "--session-file"].includes(argv[i - 1])));
if (!book || !out || !SESSION_FILE) {
  console.error("usage: node scripts/acceptance/ui-retry.mjs BOOK_ID OUT_DIR --session-file FILE [--web URL] [--api URL]");
  process.exit(2);
}
const SESSION = readSession(SESSION_FILE);
const apiFetch = apiFetcher(SESSION, API, WEB);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await signContextIn(context, SESSION, WEB);
const page = await context.newPage();
await page.goto(`${WEB}/books/${book}`);
await page.waitForTimeout(2500);
await page.screenshot({ path: `${out}/06-book-before-retry.png`, fullPage: true });
const before = await (await apiFetch(`/books/${book}/editions`)).json();
const failed = (await (await apiFetch(`/editions/${before[0].id}`)).json()).pages
  .filter((p) => p.status === "failed")
  .map((p) => p.page_number);
console.log("failed pages before retry:", failed.join(", ") || "none");
const btn = page.getByRole("button", { name: /retry failed pages/i });
console.log("retry buttons:", await btn.count());
// a paid button takes a press only once it has been still for 400 ms (the press guard): wait for that
await page.locator('button[data-paid="ready"]', { hasText: /retry failed pages/i }).first().waitFor({ timeout: 60_000 });
await btn.first().click();
const t0 = Date.now();
for (;;) {
  const e = await (await apiFetch(`/books/${book}/editions`)).json();
  const ed = await (await apiFetch(`/editions/${e[0].id}`)).json();
  const retried = ed.pages.filter((p) => failed.includes(p.page_number)).map((p) => `${p.page_number}:${p.status}`);
  if (["complete", "completed_with_failures", "failed"].includes(ed.status) && Date.now() - t0 > 5000) {
    console.log("status", ed.status, "retried", retried.join(" "), "after", (Date.now() - t0) / 1000, "s", JSON.stringify(ed.totals));
    break;
  }
  await page.waitForTimeout(3000);
}
await page.reload();
await page.waitForTimeout(3000);
await page.screenshot({ path: `${out}/07-book-after-retry.png`, fullPage: true });
await browser.close();
