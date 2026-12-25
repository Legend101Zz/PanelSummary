// Opens every page of a PRODUCTION build and checks its Content Security Policy (frontend/lib/csp.ts, frontend/middleware.ts): each page works under
// it, and what a stranger puts in does not. A person's own model key lies in this browser, and the policy keeps foreign scripts away from it. It needs ONLY the
// web server (no API, no database, no seed, no model): every answer of the API is made here, with the real page art of backend/samples.
//
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build && npx next start -p 3150
//   LOOK_URL=http://localhost:3150 LOOK_API=http://localhost:8150 node scripts/look/csp-check.mjs [--only headers,pages,moves,strangers,ways-out]
//
// Env: LOOK_URL (the web server), LOOK_API (exactly the NEXT_PUBLIC_API_URL of the build; a path like /api means the page's own address, as on the live
// site), LOOK_OUT (pictures of the pages that failed; default the temp dir). A development server is refused: its policy allows eval.
//
//   headers     every address answers with one policy: a page with the whole one and a new nonce on each of its scripts, a file of the site with
//               the one that runs nothing. The files keep their caching. And `/`, which is no page: it only sends the visitor on
//   pages       every page, the 404, the crash page, the page for a broken frame, the PDF viewer and the reader with page art, light and dark, wide and
//               phone: it is drawn, React started, the head script ran, no violation, no console error, fetch is the browser's own, no service worker, no
//               other host is asked. In the feed a page is turned and a manga saved; in Settings a made-up model key is tested and kept
//   moves       from page to page by the links, with no violation; and no script that a page got wraps fetch or starts a service worker
//   strangers   scripts, handlers, frames, forms and pictures put into a page's HTML, and a running script that calls another host: nothing runs and nothing
//               arrives. The other host is a real server of this script. The same page WITHOUT the policy must fail each of them, else the check is worth nothing
//               What this policy is known to let through stands in the list OPEN, and the check fails when that is not true any more. At MiniMax only
//               the pair's own address may be called (answered here, nothing is sent there)
//   ways-out    the two addresses that must work: the pair's and the API's socket. And the ways that stay open to a script that already runs, as `info`
//
// Last line: PASSED|FAILED: N ok, M failed. Pictures: <dir>
import { createSocket } from "node:dgram";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { hasSeenIntro, launchChrome } from "./kit.mjs";
import { orderedPool } from "./lib.mjs";

const stop = (line) => {
  console.error(line);
  console.log(`FAILED: 0 ok, 1 failed. ${line}`);
  process.exit(2);
};
const PARTS = ["headers", "pages", "moves", "strangers", "ways-out"];
const argv = process.argv.slice(2);
if (argv.length && (argv.length !== 2 || argv[0] !== "--only")) stop(`csp-check: I know only --only ${PARTS.join(",")}.`);
const chosen = argv[1]?.split(",") ?? PARTS;
const strange = chosen.find((p) => !PARTS.includes(p));
if (strange !== undefined) stop(`csp-check: --only knows ${PARTS.join(", ")}, not "${strange}".`);

const WEB = new URL(process.env.LOOK_URL ?? "http://localhost:3150").origin;
const API_SAID = (process.env.LOOK_API ?? "http://localhost:8150").replace(/\/+$/, "");
const API_IS_OWN = API_SAID.startsWith("/");
const API = API_IS_OWN ? WEB + API_SAID : API_SAID;
const MINIMAX = "https://api.minimax.io";
/** The one address of MiniMax that a person's own key goes to (frontend/lib/ownKey/pairs.ts), and others of the same host. */
const PAIR = `${MINIMAX}/anthropic/v1/messages`;
const NOT_THE_PAIR = ["/v1/files/upload", "/anthropic/v1/messages/batches", "/anthropic/v1/messages/", "/anthropic/v1/models", "/anthropic/v1", "/"].map((path) => MINIMAX + path);
/** A made-up model key, typed into Settings. */
const KEY = "mmfake-csp-Q7xK2vN9bT4mW8zR1cY6hD3pL5gJ0sF7";
/** Calls each address as the site calls the pair's; what came of it, in the same order: a status, or "blocked". For page.evaluate. */
const callAll = (addresses) =>
  Promise.all(
    addresses.map((address) =>
      fetch(address, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer made-up-for-the-test" }, body: "{}", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store" }).then((r) => r.status, () => "blocked"),
    ),
  );
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "csp");
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (good, message) => {
  results.push(good);
  console.log(`${good ? "ok  " : "FAIL"} ${message}`);
};
const info = (message) => console.log(`info ${message}`);

// ---------------------------------------------------------------------------- the policy, written out a second time on purpose
const apiOrigins = API_IS_OWN ? [] : [new URL(API).origin, new URL(API).origin.replace(/^http/, "ws")];
const pagePolicy = (nonce) =>
  [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self'", ...apiOrigins.slice(0, 1), "blob: data:"].join(" "),
    "font-src 'self'",
    ["connect-src 'self'", ...apiOrigins, PAIR].join(" "),
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
/** What an answer carries: the page's policy and, after a comma, the one that knows hosts only. */
const bothPolicies = (nonce) => `${pagePolicy(nonce)}, ${pagePolicy(nonce).replace(/script-src [^;]*/, "script-src 'self' 'unsafe-inline'")}; worker-src 'none'`;
const FILES_POLICY = "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ---------------------------------------------------------------------------- the API's answers, from the sample in the repository
const sample = JSON.parse(gunzipSync(readFileSync(new URL("../../backend/samples/andersen/sample.json.gz", import.meta.url))));
const B = sample.book._id;
const E = sample.edition._id;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const LIMITS = { max_pdf_size_mb: 60, max_pdf_pages: 75, max_source_words: 17500, page_attempts: 2, page_concurrency: 4 };
const page = (n) => sample.pages.find((p) => p.page_number === n);
const sections = sample.book_source.sections.map(({ unit_ids: _units, ...s }) => s);
const editionView = {
  ...Object.fromEntries(["status", "page_total", "pages_accepted", "pages_failed", "coverage", "totals", "created_at", "finished_at", "timings"].map((k) => [k, sample.edition[k]])),
  id: E, book_id: B, job_id: null, error: null, policy: {}, provider_stop: null, scope: null, active_seconds: 300, draw_estimate_usd: null, own_draw_estimate_usd: null,
};
const editionDetail = {
  ...editionView, job: null, has_plan: true, plan_omitted: null,
  book: { title: sample.book.title, author: sample.book.author, logline: "l", kind: "x", sections: sections.map(({ id, title }) => ({ id, title })), cast: [], claims: [] },
  pages: sample.pages.map(({ page_number, section_id, status, attempts, beat, error }) => ({ page_number, section_id, status, attempts, beat, error })),
};
const book = {
  id: B, title: sample.book.title, author: sample.book.author, status: "parsed", error: null, page_count: sample.book.page_count, word_count: sample.book.word_count, section_count: sections.length,
  parser: "x", parse_job_id: null, created_at: sample.book.created_at, owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
  sections, page_words: Array(sample.book.page_count).fill(200), latest_edition: editionView,
};
const OWNER = { id: "u", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner", default_visibility: "public", welcomed: true, handle_can_change_on: null };
/** Two manga of somebody else, as GET /feed gives them. Both have the sample's pages; the first is the sample's book, so that "Read" leads to one. */
const FEED = [B, "e".repeat(24)].map((book_id, i) => ({
  book_id, edition_id: E, title: `Manga ${i + 1} of the feed`, author: sample.book.author, owner_handle: "writer", pages: [1, 2, 3], drawing: false, mine: false, saved: false,
}));
const savedBook = { ...book, id: "d".repeat(24), title: "A saved manga", owner_handle: "writer", mine: false, can_edit: false, can_make: false, can_see_source: false, saved: true };
const range = (low, high) => ({ low, high });
const minutes = { first_page: range(1, 2), total: range(10, 20) };
const preview = {
  id: sample.id, title: sample.book.title, author: sample.book.author, pdf_pages: sample.book.page_count, sections: sections.length, page_total: 18, pages_accepted: 18,
  timings: { created_to_first_page_seconds: 60, created_to_finished_seconds: 600, first_page_seconds: 60, first_is_page_1: true, total_seconds: 600 },
  estimate: { estimated_manga_pages: range(15, 20), estimated_minutes: minutes },
  cover_svg: page(1).svg, hero: { page: 13, svg: page(13).svg }, thumbs: [{ page: 13, svg: page(13).svg }],
  proof: { page: 1, panel: page(1).panels[0], texts: page(1).texts.filter((t) => t.panel === page(1).panels[0].id), speakers: {}, source_pdf_pages: [3] },
};

/** What the API answers to a GET: a JSON body, or a picture. `world`: { guest, crash, brokenFrame, ownKey }. */
function answer(path, world, search = "") {
  const editionPage = /^\/editions\/[^/]+\/pages\/(\d+)$/.exec(path);
  if (path === "/auth/me") {
    // a handle that can't be written as a text ends the dialog of the first sign-in, which stands in the root layout
    const user = world.guest ? null : world.brokenFrame ? { ...OWNER, welcomed: false, handle: { toString: 5, valueOf: 5 } } : OWNER;
    return { user, signup: "open", google: true, can_make: !world.guest, making: "owner", own_key: !!world.ownKey, can_delete: false };
  }
  if (path === "/books") return search === "?scope=saved" ? [savedBook] : [book];
  if (path === "/feed") return { items: FEED, next_cursor: null, has_newer: false };
  if (path === `/books/${B}`) return world.crash ? { ...book, sections: 5 } : book;
  if (path === `/books/${B}/editions`) return [editionView];
  if (path === `/books/${B}/parts`) return { book_id: B, parts: [], remaining: [], can_continue: false, continue_from: null };
  if (path === `/books/${B}/preflight`) return { book_id: B, scope: null, pdf_pages: 22, source_words: 4775, sections: 4, estimated_manga_pages: range(15, 20), estimated_cost_usd: range(0.3, 0.6), estimated_minutes: minutes, limits: LIMITS, within_limits: true, blocking_reasons: [], free: null };
  if (path === `/books/${B}/pdf/info`) return { book_id: B, title: sample.book.title, total_pages: sample.book.page_count };
  if (path === `/editions/${E}`) return editionDetail;
  if (path === "/links/me") return { book_id: B, card: "c" };
  if (path === "/status") return { api: "ok", reduced: true, limits: LIMITS, plan_review_default: false };
  if (path === "/samples") return [{ id: sample.id, title: sample.book.title, installed: false }];
  if (path === `/samples/${sample.id}/preview`) return preview;
  if (/^\/(books|samples)\/[^/]+\/pdf\/page\/\d+$/.test(path)) return PNG;
  if (editionPage) {
    const { spec: _spec, receipts: _receipts, warnings: _warnings, _id, edition_id: _edition, units: _units, ...p } = page(Number(editionPage[1])) ?? {};
    return { ...p, claim_details: [], speakers: {}, sources: [] };
  }
  return null;
}

// ---------------------------------------------------------------------------- the browser
const wrapsFetch = /(?:window|globalThis|self|global)\s*(?:\.fetch|\["fetch"\])\s*=(?!=)|defineProperty\([^,;]{1,40},\s*"fetch"|\bserviceWorker\b|\bimportScripts\b|new (?:Shared)?Worker\b/;
// Chrome refuses most calls to this computer by a rule of its own (Local Network Access). It is off here: the "other host" of this script stands on this
// computer, and without the policy its calls must arrive.
const browser = await launchChrome({ args: ["--disable-features=LocalNetworkAccessChecks"] });

/**
 * A fresh browser context with the API's answers. Returns { ctx, page, seen }: `seen` collects the violations, the console's errors, the scripts and the
 * calls to MiniMax. `rewrite(html, nonce)` changes the HTML of the page on its way, and `naked` takes the policy away from it.
 */
async function open({ width = 1440, theme = "light", world = {}, rewrite, naked = false } = {}) {
  const phone = width <= 820;
  // The system says the other theme: a page in the chosen one shows that the head script ran.
  const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: theme === "dark" ? "light" : "dark", reducedMotion: "reduce" });
  const seen = { violations: [], errors: [], scripts: new Map(), minimax: [], strays: [], saves: [], withKey: [], unanswered: [] };
  const cors = { "access-control-allow-origin": WEB, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, authorization, x-share-link" };
  const toApi = (url) => url.startsWith(`${API}/`);
  await ctx.route((url) => toApi(url.href) || url.origin === MINIMAX, (route) => {
    const req = route.request();
    if (req.url().startsWith(MINIMAX)) {
      seen.minimax.push(`${req.method()} ${req.url()}`);
      const hello = { type: "message", role: "assistant", content: [{ type: "text", text: "Hello" }], usage: { output_tokens: 1 } };
      return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization" }, json: hello });
    }
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const { pathname, search } = new URL(req.url());
    const path = pathname.slice(new URL(API).pathname.replace(/\/$/, "").length);
    if (req.method() === "POST" && /^\/books\/[^/]+\/save$/.test(path)) {
      seen.saves.push(`${path} ${req.postData()}`);
      return route.fulfill({ status: 200, headers: cors, json: { saved: req.postDataJSON().saved } });
    }
    if (req.method() !== "GET") {
      seen.strays.push(`${req.method()} ${req.url()}`);
      return route.abort();
    }
    const body = answer(path, world, search);
    if (body === null) seen.unanswered.push(path);
    if (Buffer.isBuffer(body)) return route.fulfill({ status: 200, contentType: "image/png", headers: cors, body });
    return route.fulfill({ status: body === null ? 404 : 200, headers: cors, json: body ?? { detail: "Not here." } });
  });
  if (rewrite) {
    await ctx.route((url) => url.origin === WEB && !toApi(url.href), async (route) => {
      if (route.request().resourceType() !== "document") return route.fallback();
      const response = await route.fetch();
      const { "content-security-policy": policy, "content-length": _length, ...headers } = response.headers();
      const nonce = /'nonce-([^']+)'/.exec(policy)[1];
      return route.fulfill({ status: response.status(), headers: naked ? headers : { ...headers, "content-security-policy": policy }, body: rewrite(await response.text(), nonce) });
    });
  }
  await ctx.exposeBinding("__violation", (_source, text) => void seen.violations.push(text));
  await hasSeenIntro(ctx);
  await ctx.addInitScript((chosenTheme) => {
    window.__in = []; // what a stranger's script leaves behind
    try {
      localStorage.setItem("ps-theme", chosenTheme);
    } catch {}
    document.addEventListener("securitypolicyviolation", (e) => window.__violation(`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile ?? ""}:${e.lineNumber}`));
  }, theme);
  const tab = await ctx.newPage();
  tab.setDefaultTimeout(20_000);
  tab.on("request", (req) => {
    const { protocol, origin } = new URL(req.url());
    if (/^http/.test(protocol) && ![WEB, new URL(API).origin, MINIMAX].includes(origin)) seen.strays.push(`${req.method()} ${req.url()}`);
    if (`${req.url()} ${JSON.stringify(req.headers())} ${req.postData() ?? ""}`.includes(KEY)) seen.withKey.push(`${req.method()} ${req.url()}`);
  });
  tab.on("console", (m) => {
    if (/content security policy|refused to/i.test(m.text())) seen.violations.push(`console: ${m.text()}`);
    // the browser itself writes a line for each answer with an error status: a 404 page is one
    else if (m.type() === "error" && !/^Failed to load resource/.test(m.text())) seen.errors.push(m.text());
  });
  tab.on("pageerror", (e) => seen.errors.push(String(e)));
  tab.on("response", (r) => {
    if (r.request().resourceType() === "script" && r.url().startsWith(WEB)) seen.scripts.set(new URL(r.url()).pathname, r.text().catch(() => ""));
  });
  return { ctx, page: tab, seen };
}

/** What a page says about itself once it is drawn. */
const facts = (tab) =>
  tab.evaluate(async () => {
    const own = (f, name) => Function.prototype.toString.call(f) === `function ${name}() { [native code] }`;
    return {
      react: [...document.querySelectorAll("body *")].some((el) => Object.keys(el).some((k) => k.startsWith("__reactFiber$"))),
      theme: document.documentElement.getAttribute("data-theme"),
      fetch: own(window.fetch, "fetch") && own(XMLHttpRequest.prototype.send, "send") && own(XMLHttpRequest.prototype.setRequestHeader, "setRequestHeader") && own(window.Request, "Request") && own(window.Headers, "Headers"),
      worker: !!navigator.serviceWorker?.controller || (await navigator.serviceWorker?.getRegistrations())?.length > 0,
    };
  });
const settled = (tab) => tab.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
const list = (items) => (items.length ? ` (${[...new Set(items)].slice(0, 3).join(" | ").slice(0, 400)})` : "");

const heading = (text) => (tab) => tab.waitForFunction((t) => document.querySelector("h1")?.textContent?.trim() === t, text);
const picture = (selector) => (tab) => tab.waitForFunction((s) => [...document.querySelectorAll(s)].some((img) => img.complete && img.naturalWidth > 0), selector);
/** Page art stands in shadow roots (components/SvgPage.tsx). */
const art = (tab) => tab.waitForFunction(() => [...document.querySelectorAll("div")].some((el) => el.shadowRoot?.querySelector("svg")?.getBoundingClientRect().width > 50));
/** The card of the feed that is on the screen: turns to its second page, saves it, and goes to the next manga when `on`. */
const turnAndSave = (on) => async (tab) => {
  const card = "article:not([inert])";
  const drawn = (words) =>
    tab.waitForFunction(([sel, t]) => {
      const el = document.querySelector(sel);
      return el?.textContent.includes(t) && [...el.querySelectorAll("div")].some((d) => d.shadowRoot?.querySelector("svg")?.getBoundingClientRect().width > 50);
    }, [card, words]);
  await drawn("Page 1 of 3");
  await tab.locator(card).getByRole("button", { name: "Next page" }).click();
  await drawn("Page 2 of 3");
  await tab.locator(`${card} button[aria-pressed="false"]`).click();
  await tab.waitForFunction((sel) => document.querySelector(`${sel} button[aria-pressed="true"]`) && document.querySelector(sel).textContent.includes("Saved to your shelf."), card);
  if (!on) return;
  await tab.keyboard.press("ArrowDown");
  await drawn(FEED[1].title);
};
/** Settings, "Model and key": a made-up key is typed, tested at MiniMax (answered here) and kept in this browser. */
const testOwnKey = async (tab) => {
  const chapter = tab.locator("#model");
  await chapter.getByRole("radio", { name: "My own key" }).check();
  await tab.locator("[data-own-key] input").fill(KEY);
  await chapter.getByRole("button", { name: "Test key", exact: true }).click();
  await chapter.getByText("Key works: MiniMax answered.").waitFor();
  await chapter.getByText("A key is saved in this browser.").waitFor();
};
const PAGES = [
  { name: "the shelf", path: "/shelf", done: [picture('img[src^="blob:"]'), picture('section[aria-labelledby="shelf-saved"] img[src^="blob:"]')] },
  { name: "the shelf of a guest", path: "/shelf", world: { guest: true }, done: [picture('img[src^="blob:"]')] },
  { name: "the landing page", path: "/welcome", world: { guest: true }, done: [art, picture(`img[src^="${API_SAID}/samples/"]`)] },
  { name: "the feed", path: "/feed", done: [turnAndSave(true)], then: (seen, say) => say(seen.saves.join() === `/books/${FEED[0].book_id}/save {"saved":true}`, `a page was turned, a manga saved once, the next one shown (${seen.saves.join() || "no save"})`) },
  { name: "the feed of a guest", path: "/feed", world: { guest: true }, done: [art] },
  { name: "Add a book", path: "/upload", done: [heading("Add a book")] },
  { name: "Settings", path: "/settings", done: [(tab) => tab.waitForSelector("section#reading")] },
  {
    name: "Settings with a model key", path: "/settings", world: { ownKey: true }, done: [testOwnKey],
    then: (seen, say) => say(seen.minimax.join() === `POST ${PAIR}` && seen.withKey.join() === `POST ${PAIR}`, `one request to MiniMax (${seen.minimax.join(", ") || "none"}), and only that one had the key (${seen.withKey.join(", ") || "none"})`),
  },
  { name: "Privacy", path: "/privacy", done: [(tab) => tab.waitForSelector("main h1")] },
  { name: "a book", path: `/books/${B}`, done: [(tab) => tab.waitForSelector("main[data-state]"), art] },
  { name: "the reader", path: `/books/${B}/read?page=1`, done: [art] },
  { name: "a page that somebody shared", path: `/m/${B}/2`, done: [art] },
  { name: "a manga by its secret link", path: `/s/${"a".repeat(43)}`, done: [art] },
  { name: "the PDF viewer", path: `/books/${B}/source?page=3`, done: [picture(`img[src^="${API_SAID}/books/"]`)] },
  { name: "a book that is not there", path: `/books/${"0".repeat(24)}`, done: [heading("This manga is not here.")] },
  { name: "the 404", path: "/nope", status: 404, done: [heading("This page is not here.")] },
  { name: "the 404 of a deep address", path: "/a/b/c", status: 404, done: [heading("This page is not here.")] },
  { name: "the crash page", path: `/books/${B}`, world: { crash: true }, crashes: true, done: [heading("Something broke on this page."), (tab) => tab.waitForSelector("nav:visible")] },
  { name: "the crash page without the frame", path: `/books/${B}/read?page=1`, world: { brokenFrame: true }, crashes: true, themeless: true, done: [heading("Something broke on this page."), (tab) => tab.waitForSelector(".ge-main")] },
];

const parts = {
  async headers() {
    const ask = async (path) => {
      const res = await fetch(WEB + path, { redirect: "manual" });
      return { status: res.status, policy: res.headers.get("content-security-policy") ?? "", cache: res.headers.get("cache-control") ?? "", type: res.headers.get("content-type") ?? "", body: await res.text() };
    };
    const nonces = new Set();
    const addresses = [...new Set(PAGES.map((p) => p.path)), "/fonts", "/fonts%2fx", "/%66onts/x", "/_next", "/_next/static", "/_next/nope", "/_next/image", "/_next/data/x.json", "/_not-found", "/404", "/500", "/%E0%A4%A", "/icon.svg/x", "/favicon.ico/x"];
    for (const path of addresses) {
      for (let again = 0; again < 2; again++) {
        const { policy, body, cache, type } = await ask(path);
        const nonce = /'nonce-([\w+/]{22}==)'/.exec(policy)?.[1] ?? "";
        const scripts = body.match(/<script\b[^>]*>/g) ?? [];
        const bare = scripts.filter((s) => !s.includes(` nonce="${nonce}"`));
        const good = policy === bothPolicies(nonce) && nonce !== "" && !nonces.has(nonce) && scripts.length > 5 && bare.length === 0 && /no-store/.test(cache) && /^text\/html/.test(type);
        nonces.add(nonce);
        if (again || !good) check(good, `${path}: both policies and no third, a new nonce, and it stands on each of ${scripts.length} scripts; not stored${good ? "" : ` (policy "${policy}", ${bare.length} scripts without it, cache "${cache}")`}`);
        if (!good) break;
      }
    }
    // `/` is no page: it sends the visitor on, by whether there is a session cookie (frontend/app/route.ts)
    const secret = "made-up-for-the-test";
    for (const [who, cookie, asked, to] of [
      ["a guest", "", "/", "/feed"],
      ["a session here", `ps_session=${secret}`, "/", "/shelf"],
      ["a session on https", `__Host-ps_session=${secret}`, "/", "/shelf"],
      ["what looks like another host and a header", "", "/?next=//elsewhere.test/&x=%0d%0aset-cookie:a=b", "/feed"],
    ]) {
      const res = await fetch(WEB + asked, { redirect: "manual", headers: cookie ? { cookie } : {} });
      const location = new URL(res.headers.get("location") ?? "", WEB);
      const empty = (await res.text()) === "";
      const quiet = !res.headers.has("set-cookie") && ![...res.headers].flat().some((text) => text.includes(secret));
      check(res.status === 307 && location.origin === WEB && location.pathname === to && empty && quiet && /no-store/.test(res.headers.get("cache-control") ?? ""), `/ for ${who}: ${res.status} to ${location.pathname}, ${empty ? "no body" : "WITH A BODY"}, not stored, ${quiet ? "nothing of the cookie in it" : "it SHOWS THE COOKIE or sets one"}`);
    }
    const html = (await ask("/shelf")).body;
    const files = [...new Set(html.match(/\/_next\/static\/[\w./%-]+\.(?:js|css)/g))];
    check(files.length > 5, `the shelf names ${files.length} scripts and stylesheets of the site`);
    for (const [path, status, cache] of [[files.find((f) => f.endsWith(".js")), 200, /immutable/], [files.find((f) => f.endsWith(".css")), 200, /immutable/], ["/fonts/ComicNeue-Bold.ttf", 200, /^public/], ["/fonts/ui/ZenKakuGothicNew-400-latin.woff2", 200, /^public/], ["/icon.svg", 200, /^public/], ["/favicon.ico", 200, /^public/], ["/fonts/nope", 404, /./], ["/fonts/x/y.html", 404, /./], ["/_next/static/nope.js", 404, /./]]) {
      const got = await ask(path);
      check(got.status === status && got.policy === FILES_POLICY && cache.test(got.cache), `${path}: ${status}, the policy that runs nothing, its caching ("${got.cache}")${got.policy === FILES_POLICY ? "" : ` (policy "${got.policy}")`}`);
    }
    const dev = await ask("/dev/components");
    check(dev.status === 404 && dev.body === "Not found" && dev.policy.startsWith("default-src 'none'"), "/dev/components: a plain 404 with a policy");
  },

  async pages() {
    const runs = ["light", "dark"].flatMap((theme) => [1440, 390].flatMap((width) => PAGES.map((p) => ({ ...p, theme, width }))));
    const shipped = new Map();
    await orderedPool(
      runs,
      3,
      async (run) => {
        const { ctx, page: tab, seen } = await open(run);
        const lines = [];
        const say = (good, message) => lines.push([good, `${run.name}, ${run.theme}, ${run.width}: ${message}`]);
        try {
          const res = await tab.goto(WEB + run.path, { waitUntil: "load" });
          if (run.status !== null) say(res.status() === (run.status ?? 200), `status ${res.status()}`);
          for (const done of run.done) await done(tab);
          await settled(tab);
          const f = await facts(tab);
          say(f.react, "drawn, and React has started");
          if (!run.themeless) say(f.theme === run.theme, `the head script ran (data-theme "${f.theme}")`);
          say(f.fetch, "fetch and XMLHttpRequest are the browser's own");
          say(!f.worker, "no service worker");
        } catch (e) {
          say(false, `it was not drawn: ${String(e).split("\n")[0]}`);
        }
        say(seen.violations.length === 0, `no violation${list(seen.violations)}`);
        if (run.crashes) say(seen.errors.length > 0, `it crashed (${seen.errors.length} errors)`);
        else say(seen.errors.length === 0, `no console error${list(seen.errors)}`);
        run.then?.(seen, say);
        say(seen.strays.length === 0, `nothing else written, and no other host asked${list(seen.strays)}`);
        if (lines.some(([good]) => !good)) await tab.screenshot({ path: join(OUT, `${run.name.replace(/\W+/g, "-")}-${run.theme}-${run.width}.png`) }).catch(() => {});
        for (const [path, text] of seen.scripts) shipped.set(path, await text);
        await ctx.close();
        return lines;
      },
      (lines) => lines.forEach(([good, message]) => check(good, message)),
    );
    const guilty = [...shipped].filter(([, text]) => wrapsFetch.test(text)).map(([path, text]) => `${path}: ${wrapsFetch.exec(text)[0]}`);
    check(shipped.size > 15 && guilty.length === 0, `none of the ${shipped.size} scripts that the pages got wraps fetch or starts a worker${list(guilty)}`);
  },

  async moves() {
    for (const [width, theme] of [[1440, "light"], [390, "dark"]]) {
      const { ctx, page: tab, seen } = await open({ width, theme });
      const nav = width > 820 ? 'nav[aria-label="Main"]' : 'nav[aria-label="Tabs"]';
      const at = (path) => tab.waitForFunction((p) => location.pathname === p && !!document.querySelector("main") && !document.querySelector('main[aria-busy="true"]'), path);
      const says = [];
      try {
        await tab.goto(`${WEB}/shelf`, { waitUntil: "load" });
        await picture('img[src^="blob:"]')(tab);
        await tab.evaluate(() => (window.__samePage = true));
        for (const [name, press, path] of [
          ["Settings", () => tab.click(`${nav} a[href="/settings"]`), "/settings"],
          ["Privacy", () => tab.click('main a[href="/privacy"]'), "/privacy"],
          ["Add a book", () => tab.click('a[href="/upload"]:visible'), "/upload"],
          ["the shelf", () => tab.click(`${nav} a[href="/shelf"]`), "/shelf"],
          ["the feed", () => tab.click(`${nav} a[href="/feed"]`), "/feed"],
          ["a page turned and saved there", () => turnAndSave(false)(tab), "/feed"],
          ["Read", () => tab.click(`article:not([inert]) a[href*="/books/${FEED[0].book_id}/read"]`), `/books/${FEED[0].book_id}/read`],
        ]) {
          await press();
          if (name === "Read") await tab.waitForURL(/\/read/).then(() => art(tab));
          else await at(path);
          says.push(name);
        }
        check(await tab.evaluate(() => window.__samePage === true), `moves, ${width}: from the shelf to the feed and into the reader without a new load`);
        await tab.goto(`${WEB}/books/${B}`, { waitUntil: "load" });
        await art(tab);
        await tab.evaluate(() => (window.__samePage = true));
        await tab.locator(`main a[href*="/books/${B}/read"]`).first().click();
        await tab.waitForURL(/\/read/);
        await art(tab);
        // on a phone the arrow goes from panel to panel first
        for (let press = 0; press < 15 && !/page=2/.test(tab.url()); press++) {
          await tab.keyboard.press("ArrowRight");
          await tab.waitForTimeout(300);
        }
        await tab.waitForURL(/page=2/);
        await settled(tab);
        says.push("the reader, page 2");
        check(await tab.evaluate(() => window.__samePage === true), `moves, ${width}: from the book into the reader without a new load`);
      } catch (e) {
        check(false, `moves, ${width}: after ${says.join(", ") || "nothing"}: ${String(e).split("\n")[0]}`);
      }
      check(says.length === 8, `moves, ${width}: ${says.join(", ")}`);
      check(seen.violations.length === 0 && seen.errors.length === 0, `moves, ${width}: no violation and no console error${list([...seen.violations, ...seen.errors])}`);
      await ctx.close();
    }
  },

  async strangers() {
    // ---- the other host: whatever comes in is written down
    const arrived = new Set();
    let connections = 0;
    const host = createServer((req, res) => {
      arrived.add(req.url.slice(1).split("?")[0]);
      const type = { js: "text/javascript", css: "text/css" }[req.url.split(".").pop()] ?? "text/plain";
      res.writeHead(200, { "content-type": type, "access-control-allow-origin": "*", "cache-control": "no-store" });
      res.end(type === "text/javascript" ? `(self.__in ??= []).push(${JSON.stringify(req.url.slice(1))})` : "");
    });
    host.on("connection", () => connections++);
    host.on("upgrade", (req, socket) => {
      arrived.add(req.url.slice(1));
      socket.destroy();
    });
    await new Promise((ready) => host.listen(0, "127.0.0.1", ready));
    const X = `http://127.0.0.1:${host.address().port}`;

    // ---- put into the HTML, as a hole in a page would let it in. `ran` names scripts, `sent` what the other host gets.
    const ran = (name) => `(window.__in ??= []).push('${name}')`;
    const inHtml = {
      ran: {
        "a script tag": (n) => `<script>${ran(n)}</script>`,
        "a script tag with a guessed nonce": (n) => `<script nonce="bm9uY2U=">${ran(n)}</script>`,
        "a script as data": (n) => `<script src="data:text/javascript,${encodeURIComponent(ran(n))}"></script>`,
        "a module": (n) => `<script type="module">${ran(n)}</script>`,
        "an onerror": (n) => `<img src="/nope.png" onerror="${ran(n)}">`,
        "an onload of a drawing": (n) => `<svg onload="${ran(n)}"></svg>`,
        "a frame with a script": (n) => `<iframe srcdoc="<script>(parent.__in ??= []).push('${n}')</script>"></iframe>`,
        "a javascript: link": (n) => `<a class="stranger" href="javascript:void ${encodeURIComponent(ran(n))}">x</a>`,
      },
      sent: {
        "script.js": `<script src="${X}/script.js"></script>`,
        "sheet.css": `<link rel="stylesheet" href="${X}/sheet.css">`,
        "import.css": `<style>@import url("${X}/import.css");</style>`,
        background: `<div style="width:9px;height:9px;background:url(${X}/background)"></div>`,
        picture: `<img src="${X}/picture">`,
        "drawing-picture": `<svg width="9" height="9"><image width="9" height="9" href="${X}/drawing-picture"/></svg>`,
        frame: `<iframe src="${X}/frame"></iframe>`,
        object: `<object data="${X}/object"></object>`,
        embed: `<embed src="${X}/embed">`,
        video: `<video src="${X}/video" preload="auto"></video>`,
        "module.js": `<link rel="modulepreload" href="${X}/module.js">`,
        "preload.js": `<link rel="preload" as="script" href="${X}/preload.js">`,
        prefetch: `<link rel="prefetch" href="${X}/prefetch">`,
        form: `<form class="stranger" action="${X}/form" target="_blank"><button>x</button></form>`,
      },
    };
    // ---- a script that runs all the same, and wants to call the other host. (Its nonce is there to read for every script that runs.)
    const fromScript = (x) => {
      const quiet = (f) => {
        try {
          void Promise.resolve(f()).catch(() => {});
        } catch {}
      };
      const add = (tag, props) => document.body.append(Object.assign(document.createElement(tag), props));
      quiet(() => fetch(`${x}/fetch`));
      quiet(() => fetch(`${x}/fetch-no-cors`, { mode: "no-cors", method: "POST", body: "k", keepalive: true }));
      quiet(() => navigator.sendBeacon(`${x}/beacon`, "k"));
      quiet(() => {
        const r = new XMLHttpRequest();
        r.open("GET", `${x}/xhr`);
        r.send();
      });
      quiet(() => new WebSocket(`${x.replace("http", "ws")}/socket`));
      quiet(() => new EventSource(`${x}/events`));
      quiet(() => (new Image().src = `${x}/new-image`));
      quiet(() => new Audio(`${x}/audio`).load());
      quiet(() => new FontFace("Stranger", `url(${x}/font)`).load());
      quiet(() => add("iframe", { src: `${x}/new-frame` }));
      quiet(() => add("link", { rel: "stylesheet", href: `${x}/new-sheet.css` }));
      const nonce = document.currentScript?.nonce ?? document.querySelector("script[nonce]").nonce;
      quiet(() => document.head.append(Object.assign(document.createElement("script"), { src: `${x}/new-script.js` })));
      quiet(() => document.head.append(Object.assign(document.createElement("script"), { src: `${x}/new-script-with-the-nonce.js`, nonce })));
      quiet(() => import(`${x}/imported.js`));
      quiet(() => add("link", { rel: "prefetch", href: `${x}/new-prefetch` }));
      quiet(() => eval("window.__in.push('eval')"));
      quiet(() => new Function("window.__in.push('new Function')")());
      quiet(() => setTimeout("window.__in.push('a timer with text')", 0));
      quiet(() => new Worker(URL.createObjectURL(new Blob([`fetch("${x}/from-a-worker")`], { type: "text/javascript" }))));
    };
    const fromScriptSent = ["fetch", "fetch-no-cors", "beacon", "xhr", "socket", "events", "new-image", "audio", "font", "new-frame", "new-sheet.css", "from-a-worker", "new-script.js", "new-script-with-the-nonce.js", "imported.js", "new-prefetch"];
    const fromScriptRan = ["eval", "new Function", "a timer with text"];
    // What is known to arrive all the same: nothing. (Without the second policy six do: 'strict-dynamic' trusts whatever a running script loads.)
    const OPEN = new Set([]);

    // The page is made of these alone: React would take what it does not know out of a page of ours. The policy is the one that came with the page.
    const put = [...Object.entries(inHtml.ran).map(([name, html]) => html(name)), ...Object.values(inHtml.sent)].join("\n");
    // The script that got in all the same carries the right nonce. It also presses what somebody would have to press.
    const inside = (nonce) => `<script nonce="${nonce}">addEventListener("load", () => {
      (${fromScript})("${X}");
      document.querySelectorAll("a.stranger, form.stranger button").forEach((el) => el.click());
    })</script>`;
    const outcome = {};
    for (const naked of [true, false]) {
      arrived.clear();
      connections = 0;
      const { ctx, page: tab, seen } = await open({ naked, rewrite: (_html, nonce) => `<!DOCTYPE html><html><head><title>x</title></head><body>${put}${inside(nonce)}</body></html>` });
      await tab.goto(`${WEB}/privacy`, { waitUntil: "load" });
      await tab.waitForTimeout(2000);
      const minimax = await tab.evaluate(callAll, [PAIR, ...NOT_THE_PAIR]);
      outcome[naked] = { minimax, called: seen.minimax, in: new Set(await tab.evaluate(() => window.__in)), arrived: new Set(arrived), connections, violations: seen.violations };
      await ctx.close();
    }
    const [open_, shut] = [outcome[true], outcome[false]];
    const scripts = [...Object.keys(inHtml.ran), ...fromScriptRan];
    const requests = [...Object.keys(inHtml.sent), ...fromScriptSent];
    for (const name of scripts) check(open_.in.has(name) && !shut.in.has(name), `${name}: ${shut.in.has(name) ? "it RAN" : "blocked"}${open_.in.has(name) ? "; it runs without the policy" : "; NOT PROVED: it does not run without the policy either"}`);
    for (const name of requests) {
      const [without, under] = [open_.arrived.has(name), shut.arrived.has(name)];
      if (!without) check(false, `a request to another host, ${name}: NOT PROVED, it does not arrive without the policy either`);
      else if (OPEN.has(name)) check(under, under ? `a request to another host, ${name}: it arrives, as the list OPEN says` : `a request to another host, ${name}: blocked now. Take it out of the list OPEN`);
      else check(!under, `a request to another host, ${name}: ${under ? "it ARRIVED" : "blocked; it arrives without the policy"}`);
    }
    // The same script calls MiniMax. With a key of the stranger's own, any address there but the pair's would take what it is sent.
    const reached = (o, address) => o.called.includes(`POST ${address}`);
    [PAIR, ...NOT_THE_PAIR].forEach((address, i) => {
      const [without, under] = [open_.minimax[i] === 200 && reached(open_, address), shut.minimax[i] === 200 && reached(shut, address)];
      if (!without) check(false, `a call to ${address}: NOT PROVED, it does not get through without the policy either`);
      else if (address === PAIR) check(under, `a call to ${address}: ${under ? "it gets through (and is answered here)" : "BLOCKED: nobody could draw with a key of their own"}`);
      else check(!under && !reached(shut, address) && shut.violations.some((v) => v.startsWith(`connect-src ${address} `)), `a call to ${address}: ${reached(shut, address) ? "it ARRIVED" : "blocked by connect-src; it gets through without the policy"}`);
    });
    const loaded = [...shut.in].filter((name) => !OPEN.has(name));
    check(loaded.length === 0, `nothing foreign ran but what a running script loaded by itself${list(loaded)}`);
    check(shut.violations.length >= scripts.length, `the browser named ${shut.violations.length} violations`);

    // ---- a <base> would send every relative address of the page to the other host
    for (const naked of [true, false]) {
      const { ctx, page: tab } = await open({ naked, rewrite: (html) => html.replace(/<head[^>]*>/, (head) => `${head}<base href="${X}/">`) });
      await tab.goto(`${WEB}/privacy`, { waitUntil: "domcontentloaded" });
      const base = await tab.evaluate(() => document.baseURI);
      check(naked ? base === `${X}/` : base.startsWith(WEB), `a <base> to another host: ${naked ? "it counts without the policy" : "ignored"} (${base.replace(X, "the other host")})`);
      await ctx.close();
    }

    // ---- our page in a frame of another site
    const outer = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<iframe src="${WEB}/settings"></iframe>`));
    await new Promise((ready) => outer.listen(0, "127.0.0.1", ready));
    const { ctx, page: tab } = await open();
    await tab.goto(`http://127.0.0.1:${outer.address().port}/`, { waitUntil: "load" });
    const inner = await tab.frames()[1].evaluate(() => document.querySelector("main")?.innerText ?? "").catch(() => "");
    check(inner === "", "our page is not shown in a frame of another site");
    await ctx.close();
    for (const server of [host, outer]) {
      server.closeAllConnections();
      server.close();
    }
  },

  async "ways-out"() {
    const { ctx, page: tab, seen } = await open();
    await tab.goto(`${WEB}/settings`, { waitUntil: "load" });
    await tab.waitForSelector("section#reading");
    const [answered] = await tab.evaluate(callAll, [PAIR]);
    check(answered === 200 && seen.minimax.includes(`POST ${PAIR}`), `a call to MiniMax goes out, and is answered here (${answered})`);
    // Only whether the browser tries is of interest: a blocked one is a violation at once. Nothing listens there, or (with the API on the page's own
    // address) a web server that never answers, so there is an end to the waiting.
    await tab.evaluate((url) => new Promise((done) => {
      const socket = new WebSocket(url);
      socket.onerror = socket.onopen = done;
      setTimeout(done, 3000);
    }).then(() => {}), `${API.replace(/^http/, "ws")}/relay`);
    check(seen.violations.length === 0, `the API's socket is allowed${list(seen.violations)}`);
    const elsewhere = `${new URL(API).protocol === "https:" ? "wss" : "ws"}://localhost:1/relay`;
    await tab.evaluate((url) => new Promise((done) => {
      const socket = new WebSocket(url);
      socket.onerror = () => done();
    }), elsewhere).catch(() => {});
    await tab.waitForTimeout(200);
    check(seen.violations.some((v) => v.startsWith("connect-src ")), "a socket to another port of the same computer is not");

    // ---- what stays open, looked at on purpose: a script that is already in can still send out what it knows. Two of these ways show nothing on the page.
    const udp = createSocket("udp4");
    let stun = 0;
    udp.on("message", () => stun++);
    await new Promise((ready) => udp.bind(0, "127.0.0.1", ready));
    const gone = [];
    const host = createServer((req, res) => {
      gone.push(req.url);
      if (req.url === "/no-content") res.statusCode = 204;
      res.end(req.url === "/no-content" ? "" : "x");
    });
    await new Promise((ready) => host.listen(0, "127.0.0.1", ready));
    await tab.evaluate(async (port) => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
      pc.createDataChannel("x");
      await pc.setLocalDescription(await pc.createOffer());
    }, udp.address().port).catch(() => {});
    await tab.waitForTimeout(1000);
    const Y = `http://127.0.0.1:${host.address().port}`;
    const go = (path) => tab.evaluate((url) => void (location.href = url), Y + path).catch(() => {}).then(() => tab.waitForTimeout(1000));
    const here = () => tab.evaluate(() => location.pathname === "/settings" && !!document.querySelector("section#reading")).catch(() => false);
    await tab.evaluate((url) => {
      const rules = Object.assign(document.createElement("script"), { type: "speculationrules", nonce: document.querySelector("script[nonce]").nonce });
      rules.textContent = JSON.stringify({ prefetch: [{ source: "list", urls: [url], eagerness: "immediate" }] });
      document.head.append(rules);
    }, `${Y}/fetched-ahead`);
    await tab.waitForTimeout(1000);
    await go("/no-content");
    const stayed = await here();
    await go("/navigation");
    const came = (path) => (gone.includes(path) ? "it arrived" : "it did NOT arrive this time");
    info(`not stopped by the policy: leaving the page for another address (${came("/navigation")}); going to one that answers 204 (${came("/no-content")}, and the page ${stayed ? "stayed as it was" : "did not stay"}); an address fetched ahead by speculation rules (${came("/fetched-ahead")}); WebRTC (${stun} packets arrived)`);
    udp.close();
    host.closeAllConnections();
    host.close();
    await ctx.close();
  },
};

// ---------------------------------------------------------------------------- run
try {
  const first = await fetch(`${WEB}/`).catch(() => stop(`csp-check: nothing answers at ${WEB}.`));
  if (/'unsafe-eval'/.test(first.headers.get("content-security-policy") ?? "")) stop(`csp-check: ${WEB} is a development server. Build the site and start it with next start.`);
  for (const part of PARTS.filter((p) => chosen.includes(p))) await parts[part]();
} finally {
  await browser.close();
}
const failed = results.filter((good) => !good).length;
console.log(`${failed || !results.length ? "FAILED" : "PASSED"}: ${results.length - failed} ok, ${failed} failed. Pictures: ${OUT}`);
process.exit(failed || !results.length ? 1 : 0);
