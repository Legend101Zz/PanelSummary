// Opens the pages that people share (/m/{book}, /m/{book}/{page}, /s/{link}) of a PRODUCTION build and checks what a chat app, a stranger and a server's log get
// to see of them. It starts the web server itself and stands in for the API (with the real page art of backend/samples), so it needs no database, no seed
// and no model.
//
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build
//   node scripts/look/share-check.mjs [--only tags,alike,pages,lost,headers,secret,off,still,address,shots]
//
// Env: LOOK_URL (default http://localhost:3150: where the web server is started), LOOK_API (default http://localhost:8150: exactly the NEXT_PUBLIC_API_URL of the
// build, where this script answers), LOOK_OUT (pictures; default the temp dir). Both ports must be free.
//
//   tags      the title, the picture and the rest stand whole in the head of the page, for each robot of the chats, for one that nobody knows, for one that says
//             nothing and for a browser; also when the title is a stranger's trick
//   alike     a private, a hidden, an undrawn and an unknown manga get the same answer to the byte (the id and the nonce taken out), also with the maker's
//             own session; and so do a link that was turned off and one that never was
//   pages     /99, /0, /abc, /-1, /1e3, /007 are page 1; what can be no link and no book is not here, and the API is not asked about it
//   lost      an API that is down, says 503 or never answers: plain tags within 2 seconds, never an error page, and /m/ is not closed to search robots for it
//   headers   what goes with /s/, also when it is not here, with HEAD and with a slash at the end
//   secret    in Chrome, as a guest and as the maker: a manga is read with a secret link, reported and left by every way out, also those of the crash page and of
//             the page that is not here. The link stands in no address and no header but the API's own, in no storage, no console line and no referrer
//   off       in Chrome: the link is turned off while it is read; the next page and the one before are not here. An answer about the link that is lost once
//             costs nothing, and lost twice, the reload that is asked for opens the page that was wanted
//   still     in Chrome: nothing moves when it is decided who is looking, for a guest, a member and the maker, wide and phone, also when the book answers late
//   address   in Chrome: the address follows the page in the same entry of the history; Back and a reload open that page
//   shots     pictures, light and dark, wide and phone
//
// Last line: PASSED|FAILED: N ok, M failed. Pictures: <dir>
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { launchChrome } from "./kit.mjs";

const PARTS = ["tags", "alike", "pages", "lost", "headers", "secret", "off", "still", "address", "shots"];
const argv = process.argv.slice(2);
const chosen = argv[0] === "--only" ? (argv[1]?.split(",") ?? []) : PARTS;
if ((argv.length && (argv.length !== 2 || argv[0] !== "--only")) || chosen.some((p) => !PARTS.includes(p))) {
  console.log(`FAILED: 0 ok, 1 failed. share-check: I know only --only ${PARTS.join(",")}.`);
  process.exit(2);
}
const WEB = new URL(process.env.LOOK_URL ?? "http://localhost:3150");
const API = new URL(process.env.LOOK_API ?? "http://localhost:8150");
const OUT = join(process.env.LOOK_OUT ?? join(tmpdir(), "panelsummary-look"), "share");
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (good, message) => {
  results.push(!!good);
  console.log(`${good ? "ok  " : "FAIL"} ${message}`);
};
const info = (message) => console.log(`info ${message}`);

// ---------------------------------------------------------------------------- the API
const sample = JSON.parse(gunzipSync(readFileSync(new URL("../../backend/samples/andersen/sample.json.gz", import.meta.url))));
const id = (n) => n.toString(16).padStart(24, "0");
const PUBLIC = id(1);
const PRIVATE = id(2);
const HIDDEN = id(3);
const UNDRAWN = id(4);
const NONE = id(5);
const REDRAWN = id(9);
const DOWN = { 503: id(6), hangs: id(7), drops: id(8) };
const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const OFF_LINK = LINK.replace("sEcret", "tUrned");
const HANGS_LINK = LINK.replace("sEcret", "hAngs_");
const CARD = "c4rd_of_the_link-0123456789abcdefghijklmnop";
/** A stranger's titles: none of them may end the tag it stands in, and each must arrive whole. */
const TITLES = [`</title><script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`, `Fish & Chips 'to go' &amp; $& %s`, "🦊 狐の話", "حكاية ‮طويلة", "Long ".repeat(60).trim(), "two\nlines"];
const TITLED = TITLES.map((title, i) => ({ id: id(0x100 + i), title }));
const MAKER = "ps_session=the-makers-session";
const MEMBER = "ps_session=a-members-session";

const TITLE = "Four Tales";
const books = {
  [PUBLIC]: { title: TITLE, visibility: "public" },
  [PRIVATE]: { title: "A private manga", visibility: "private" },
  [HIDDEN]: { title: "A hidden manga", visibility: "private", hidden: true },
  [UNDRAWN]: { title: "A manga with no page", visibility: "public", undrawn: true },
  [REDRAWN]: { title: "A manga that is drawn anew", visibility: "public" },
  ...Object.fromEntries(TITLED.map((b) => [b.id, { title: b.title, visibility: "public" }])),
};
let linkIsOn = true;
/** Milliseconds that the book's own answer to a browser takes. */
let bookTakes = 0;
/** So many questions of a browser about the link get a 503. */
let linkFails = 0;
/** This page breaks the reader. */
let badPage = 0;
/** Every request that arrived here. */
let heard = [];

const editionOf = (book) => `${"e".repeat(12)}${book.slice(12)}`;
/** A newer edition, of which page 2 is drawn and page 1 is not: the feed and the pictures still have the one before. */
const NEWER = `${"f".repeat(12)}${REDRAWN.slice(12)}`;
const pages = sample.pages.map(({ page_number, section_id, status, attempts, beat, error }) => ({ page_number, section_id, status: page_number === 5 ? "failed" : status, attempts, beat, error }));
const editionView = (book) => ({
  ...Object.fromEntries(["status", "page_total", "pages_accepted", "pages_failed", "coverage", "totals", "created_at", "finished_at", "timings"].map((k) => [k, sample.edition[k]])),
  id: editionOf(book), book_id: book, job_id: null, error: null, policy: {}, provider_stop: null, scope: null, active_seconds: 300, draw_estimate_usd: null, own_draw_estimate_usd: null,
});

function answer(path, { cookie = "", "x-share-link": link }) {
  const mine = cookie.includes(MAKER);
  if (path === "/auth/me") return { user: cookie.includes("ps_session") ? { id: "u", name: "Sample", handle: mine ? "writer" : "sample", email: "x@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null } : null, signup: "open", google: true, can_make: false, making: "owner", own_key: false, can_delete: false };
  if (path === "/links/me") return link === LINK && linkIsOn ? { book_id: PRIVATE, card: CARD } : null;
  const byLink = link === LINK && linkIsOn ? PRIVATE : null;
  const readable = (book) => books[book] && ((books[book].visibility === "public" && !books[book].undrawn) || (mine && !books[book].hidden) || byLink === book);
  const [, kind, name, more, n] = path.split("/");
  const book = kind === "books" ? name : name === NEWER ? REDRAWN : Object.keys(books).find((b) => editionOf(b) === name);
  if (!readable(book)) return null;
  if (kind === "books" && more === "report") return { ok: true };
  if (kind === "books" && !more) {
    return {
      id: book, title: books[book].title, author: sample.book.author, status: "parsed", error: null, page_count: 22, word_count: 4775, section_count: 4, parser: "x", parse_job_id: null, created_at: sample.book.created_at,
      owner_handle: "writer", visibility: books[book].visibility, mine, can_edit: mine, can_make: mine, can_see_source: mine, sections: [], page_words: [], latest_edition: editionView(book), saved: false, feed_edition_id: books[book].undrawn ? null : editionOf(book),
    };
  }
  const newer = { ...editionView(book), id: NEWER, status: "drawing", pages_accepted: 1, finished_at: null };
  if (kind === "books" && more === "editions") return [...(book === REDRAWN ? [newer] : []), editionView(book)];
  if (name === NEWER) return more ? null : { ...newer, job: null, has_plan: true, plan_omitted: null, book: null, pages: pages.map((p) => ({ ...p, status: p.page_number === 2 ? "accepted" : "pending" })) };
  if (kind === "editions" && !more) return { ...editionView(book), job: null, has_plan: true, plan_omitted: null, book: { title: books[book].title, author: sample.book.author, sections: [], cast: [], claims: [] }, pages };
  if (kind === "editions" && more === "pages") {
    const found = sample.pages.find((p) => p.page_number === Number(n));
    if (!found) return null;
    const { spec: _spec, receipts: _receipts, warnings: _warnings, _id, edition_id: _edition, units: _units, ...page } = found;
    return { ...page, ...(found.page_number === 5 ? { status: "failed", svg: null } : {}), ...(found.page_number === badPage ? { panels: null } : {}), claim_details: [{ id: "c1", text: "A claim", source: [{ unit: "s1u1", page: 2 }] }], speakers: {}, sources: [] };
  }
  return null;
}

const api = createServer((req, res) => {
  const cors = { "access-control-allow-origin": WEB.origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, x-share-link", "cache-control": "no-store" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  const path = req.url.split("?")[0];
  const fromBrowser = !!req.headers.origin;
  heard.push({ url: req.url, headers: req.headers, method: req.method, fromBrowser });
  if (path.includes(DOWN.drops)) return req.socket.destroy();
  if (path.includes(DOWN.hangs) || req.headers["x-share-link"] === HANGS_LINK) return;
  if (path.includes(DOWN[503])) return res.writeHead(503, cors).end();
  if (fromBrowser && path === "/links/me" && linkFails) return linkFails--, res.writeHead(503, cors).end();
  const body = answer(path, req.headers);
  const say = () => res.writeHead(body === null ? 404 : 200, { ...cors, "content-type": "application/json" }).end(JSON.stringify(body ?? { detail: "Nothing is here." }));
  if (fromBrowser && bookTakes && /^\/books\/\w+$/.test(path)) setTimeout(say, bookTakes);
  else say();
});
await new Promise((done, no) => api.once("error", no).listen(API.port, done));

// ---------------------------------------------------------------------------- the web server
const { API_INTERNAL_URL: _api, WEB_ORIGIN: _origin, ...env } = process.env;
const web = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", WEB.port], {
  cwd: fileURLToPath(new URL("../../frontend", import.meta.url)),
  env: { ...env, API_INTERNAL_URL: `http://localhost:${API.port}`, NEXT_TELEMETRY_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let webSaid = "";
for (const stream of [web.stdout, web.stderr]) stream.on("data", (text) => void (webSaid += text));
const end = (code) => {
  web.kill();
  process.exit(code);
};
process.on("SIGINT", () => end(130));
for (let i = 0; !/Ready in/.test(webSaid); i++) {
  if (i > 100 || web.exitCode !== null) {
    console.log(`FAILED: 0 ok, 1 failed. The web server did not start: ${webSaid.slice(-400)}`);
    end(2);
  }
  await new Promise((r) => setTimeout(r, 100));
}

/** One request, as it is on the wire: fetch would add headers of its own, a user agent above all. */
function ask(path, { Host: host = WEB.host, ...headers } = {}, method = "GET") {
  return new Promise((done, no) => {
    const from = performance.now();
    const socket = connect(WEB.port, "localhost");
    const pieces = [];
    let first = 0;
    socket.on("error", no);
    socket.on("data", (d) => (first ||= performance.now(), pieces.push(d)));
    socket.on("end", () => {
      const all = Buffer.concat(pieces).toString("utf8");
      const cut = all.indexOf("\r\n\r\n");
      const [line, ...rest] = all.slice(0, cut).split("\r\n");
      // the lengths between the pieces of a chunked answer are not part of the page
      let raw = Buffer.concat(pieces).subarray(Buffer.byteLength(all.slice(0, cut + 4)));
      if (/\r\ntransfer-encoding: chunked/i.test(all.slice(0, cut))) {
        const parts = [];
        for (let at = 0; ; ) {
          const eol = raw.indexOf("\r\n", at);
          const size = parseInt(raw.subarray(at, eol).toString(), 16);
          if (!size) break;
          parts.push(raw.subarray(eol + 2, eol + 2 + size));
          at = eol + 2 + size + 2;
        }
        raw = Buffer.concat(parts);
      }
      done({ status: Number(line.split(" ")[1]), headers: rest.map((h) => h.toLowerCase()), body: raw.toString("utf8"), ms: performance.now() - from });
    });
    socket.write(`${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
  });
}
const unescape = (text) => text.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, n) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'" })[n]);
const headOf = (body) => body.slice(0, body.indexOf("</head>"));
/** The tags in the head: { "og:title": ..., title, description, robots }. */
const tagsOf = (body) => {
  const head = headOf(body);
  const tags = Object.fromEntries([...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)"\/?>/g)].map(([, k, v]) => [k, unescape(v)]));
  return { ...tags, title: unescape(/<title>([^<]*)<\/title>/.exec(head)?.[1] ?? "") };
};
const PLAIN = { title: "PanelSummary", description: "Turn a book's PDF into a manga adaptation grounded in the book's own text.", robots: "noindex" };
/** `robots`: what is said to search robots, "" for nothing. */
const isPlain = (body, robots = "noindex") => {
  const tags = tagsOf(body);
  return Object.entries({ ...PLAIN, robots }).every(([k, v]) => (tags[k] ?? "") === v) && !Object.keys(tags).some((k) => /^(og|twitter):/.test(k));
};
const askedOfApi = async (work) => {
  heard = [];
  const it = await work();
  return [it, heard];
};

// ---------------------------------------------------------------------------- Chrome
let browser = null;
/** A tab that notes every request with its headers, every console line, and every movement of the page. */
async function open({ width = 1440, theme = "light", cookie = "" } = {}) {
  browser ??= await launchChrome();
  const ctx = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 900 }, colorScheme: theme, reducedMotion: "reduce", hasTouch: width < 700, isMobile: width < 700 });
  if (cookie) await ctx.addCookies([{ name: "ps_session", value: cookie.split("=")[1], domain: WEB.hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await ctx.addInitScript(() => {
    window.__moved = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__moved.push({ by: e.value, what: e.sources.map((s) => `${s.node?.nodeName ?? "?"}.${s.node?.className ?? ""}`).join(", ") });
    }).observe({ type: "layout-shift", buffered: true });
  });
  const tab = await ctx.newPage();
  tab.setDefaultTimeout(15_000);
  const seen = { requests: [], console: [] };
  // Each request as Chrome tells of it: once as the page wanted it and once as it went out, with what the browser adds (Referer, Cookie). A request that the
  // page gave up on the way out stands here too.
  const cdp = await ctx.newCDPSession(tab);
  await cdp.send("Network.enable");
  const about = new Map();
  cdp.on("Network.requestWillBeSent", ({ requestId, documentURL, request: { url, urlFragment = "", method, headers }, type }) => {
    about.set(requestId, { url: url + urlFragment, method, type, from: documentURL });
    seen.requests.push({ about: about.get(requestId), headers });
  });
  // Chrome may tell of this one first, so what the request is stands beside it only later
  cdp.on("Network.requestWillBeSentExtraInfo", ({ requestId, headers }) =>
    seen.requests.push({ get about() { return about.get(requestId) ?? { url: `${WEB.protocol}//${headers.Host}/?`, method: "?", type: "?", from: "" }; }, headers, wire: true }),
  );
  tab.on("console", (m) => seen.console.push(m.text()));
  tab.on("pageerror", (e) => seen.console.push(String(e)));
  return { ctx, tab, seen };
}
/** The page that is drawn now, by the counter in the bar and the art in its shadow root. */
const drawn = (tab, n) =>
  tab.waitForFunction((n) => [...document.querySelectorAll("header p")].some((p) => p.textContent.startsWith(`Page ${n} of`)) && [...document.querySelectorAll("[aria-roledescription='manga page'] div")].some((el) => el.shadowRoot?.querySelector("svg")?.getBoundingClientRect().width > 50), n);
const next = (tab) => tab.getByRole("button", { name: "Next page" }).click();
const quiet = (tab) => tab.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});

const parts = {
  async tags() {
    const agents = {
      WhatsApp: "WhatsApp/2.23.20.0 A",
      Telegram: "TelegramBot (like TwitterBot)",
      X: "Twitterbot/1.0",
      iMessage: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
      Slack: "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "a robot nobody knows": "SomeNewChat/0.1",
      "a browser": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "one that says nothing": null,
    };
    const line = `Read it as a manga. Book by ${sample.book.author} · made by @writer`;
    const want = {
      [`/m/${PUBLIC}`]: { title: `${TITLE} | PanelSummary`, description: line, "og:title": TITLE, "og:description": line, "og:url": `${WEB.origin}/m/${PUBLIC}`, "og:image": `${API.origin}/cards/m/${PUBLIC}.png`, "og:image:width": "1200", "og:image:height": "630", "og:site_name": "PanelSummary", "twitter:card": "summary_large_image", "twitter:image": `${API.origin}/cards/m/${PUBLIC}.png`, robots: undefined },
      [`/m/${PUBLIC}/3`]: { title: `${TITLE}, page 3 | PanelSummary`, "og:title": `${TITLE}, page 3`, "og:url": `${WEB.origin}/m/${PUBLIC}/3`, "og:image": `${API.origin}/cards/m/${PUBLIC}/3.png`, robots: undefined },
      [`/s/${LINK}`]: { title: "A private manga | PanelSummary", "og:title": "A private manga", "og:url": undefined, "og:image": `${API.origin}/cards/s/${CARD}.png`, robots: "noindex" },
    };
    for (const [path, tags] of Object.entries(want)) {
      for (const [name, agent] of Object.entries(agents)) {
        const { status, body } = await ask(path, agent === null ? {} : { "User-Agent": agent });
        const got = tagsOf(body);
        const wrong = Object.keys(tags).filter((k) => got[k] !== tags[k]);
        const at = Buffer.byteLength(body.slice(0, body.lastIndexOf("twitter:image", body.indexOf("</head>"))));
        check(status === 200 && !wrong.length && at < 10_000, `${path.replace(LINK, "<link>")} for ${name}: all tags in the head, the last ${at} bytes in${wrong.length ? ` (${wrong.map((k) => `${k}: ${got[k]}`).join("; ")})` : ""}`);
      }
    }
    for (const { id: book, title } of TITLED) {
      const { body } = await ask(`/m/${book}`);
      const got = tagsOf(body);
      // React writes a line break in an attribute as it is, and the browser keeps it
      const whole = [got.title === `${title} | PanelSummary`, got["og:title"] === title, got["twitter:title"] === title, got["og:image:alt"] === title];
      const code = /<script>alert|<img src=x/.test(body);
      check(whole.every(Boolean) && !code && (body.match(/<title>/g) ?? []).length === 1, `the title ${JSON.stringify(title.slice(0, 40))} (${title.length} letters) is whole and is no code${whole.every(Boolean) ? "" : ` (${JSON.stringify(got["og:title"])})`}`);
    }
    // the host of the request is a stranger's text too
    for (const [host, base] of [["site.example.test", "http://site.example.test"], ["evil.test/x\"><b>", null]]) {
      const { status, body } = await ask(`/m/${PUBLIC}`, { Host: host });
      check(base ? tagsOf(body)["og:url"] === `${base}/m/${PUBLIC}` : status === 400 || isPlain(body, ""), `the host ${host}: ${base ? "stands in the tags" : `no tags with it (${status})`}`);
    }
  },

  async alike() {
    const bare = ({ status, headers, body }, name) =>
      JSON.stringify([status, headers.filter((h) => !/^(date|etag|content-length):/.test(h)).sort().join("\n"), body].join("\n")).replace(/nonce-[\w+/]{22}==/g, "nonce-").replace(/nonce=\\"[\w+/]{22}==\\"/g, "nonce").replace(/\\+"nonce\\+":\\+"[^"]*"/g, "nonce").split(name).join("<id>");
    for (const cookie of ["", MAKER, MEMBER]) {
      for (const page of ["", "/3"]) {
        const seen = [];
        for (const book of [NONE, PRIVATE, HIDDEN, UNDRAWN]) seen.push(bare(await ask(`/m/${book}${page}`, cookie ? { Cookie: cookie } : {}), book));
        const differs = seen.findIndex((s) => s !== seen[0]);
        const at = differs < 0 ? 0 : [...seen[0]].findIndex((c, i) => c !== seen[differs][i]);
        check(differs < 0 && seen[0].length > 5000 && /^"200/.test(seen[0]), `/m/{book}${page} with ${cookie || "no session"}: unknown, private, hidden and undrawn are alike to the byte (${seen[0].length})${differs < 0 ? "" : ` (${["", "private", "hidden", "undrawn"][differs]}: ...${seen[0].slice(at - 60, at + 60)}... and ...${seen[differs].slice(at - 60, at + 60)}...)`}`);
      }
    }
    const { body } = await ask(`/m/${PRIVATE}`, { Cookie: MAKER });
    check(isPlain(body) && !/private manga|writer/i.test(body), "a private manga gives the plain tags to its own maker too, and its page names neither title nor maker");
    const [answers, asked] = await askedOfApi(async () => [bare(await ask(`/s/${OFF_LINK}`), OFF_LINK), bare(await ask(`/s/${OFF_LINK.replace("tUrned", "nEverr")}`), OFF_LINK.replace("tUrned", "nEverr"))]);
    check(answers[0] === answers[1] && /^"404/.test(answers[0]), "a link that was turned off and one that never was are alike to the byte, and are a real 404");
    check(asked.every((r) => !r.headers.cookie && !r.url.includes(OFF_LINK)), "the API was asked with the link in the header only");
    const [, all] = await askedOfApi(() => ask(`/m/${PUBLIC}/3`, { Cookie: MAKER, "User-Agent": "The-Visitor/1.0", Authorization: "Bearer x", "X-Forwarded-For": "192.0.2.7", Referer: "https://chat.example.test/x", "Accept-Language": "gu" }));
    const passed = JSON.stringify(all.map((r) => r.headers));
    check(all.length === 3 && !/makers-session|Visitor|Bearer|192\.0\.2\.7|chat\.example|"gu"/.test(passed), `nothing of the visitor goes on to the API (${all.length} questions, each with ${Object.keys(all[0]?.headers ?? {}).join(", ")})`);
  },

  async pages() {
    for (const page of ["99", "0", "abc", "-1", "1e3", "007", "5", "1", "%20", "3%0A"]) {
      const { status, body } = await ask(`/m/${PUBLIC}/${page}`);
      check(status === 200 && tagsOf(body)["og:url"] === `${WEB.origin}/m/${PUBLIC}`, `/m/{book}/${page} is page 1 (${status}, ${tagsOf(body)["og:url"]})`);
    }
    const anew = tagsOf((await ask(`/m/${REDRAWN}/3`)).body)["og:image"];
    check(anew === `${API.origin}/cards/m/${REDRAWN}/3.png`, `page 3 of the edition in the feed is there while a newer one is being drawn, which has none (${anew})`);
    for (const path of ["/s/short", `/s/${LINK}.`, `/s/${LINK}a`, `/s/${LINK.slice(1)}`, `/s/..%2Flinks%2Fme`, `/s/%00`, "/s", `/s/${LINK}/2`, "/m", "/m/abc", `/m/${PUBLIC.toUpperCase().replace("1", "A")}`, "/m/..%2Fauth%2Fme", `/m/${PUBLIC}/3/x`]) {
      const [{ status, body }, asked] = await askedOfApi(() => ask(path));
      check(asked.length === 0 && status === 404 && tagsOf(body).robots === "noindex", `${path.replace(LINK, "<link>")}: a real 404, and nobody was asked (${status}, ${asked.length})`);
    }
  },

  async lost() {
    for (const [how, book] of Object.entries(DOWN)) {
      for (const page of ["", "/3"]) {
        const { status, body, ms } = await ask(`/m/${book}${page}`);
        check(status === 200 && isPlain(body, "") && ms < 2500, `the API ${how === "503" ? "says 503" : how}: /m/{book}${page} is there with plain tags after ${Math.round(ms)} ms, and open to search robots`);
      }
    }
    const { status, body, ms } = await ask(`/s/${HANGS_LINK}`);
    check(status === 200 && isPlain(body) && ms < 2500, `the API hangs: /s/{link} is there with plain tags after ${Math.round(ms)} ms (${status})`);
  },

  async headers() {
    const secret = ["referrer-policy: no-referrer", "x-robots-tag: noindex"];
    const three = (got) => {
      const cache = got.headers.filter((h) => h.startsWith("cache-control:"));
      return secret.every((h) => got.headers.filter((x) => x === h).length === 1) && cache.length === 1 && cache[0].includes("no-store");
    };
    const said = (got) => got.headers.filter((h) => /^(referrer|x-robots|cache-control)/.test(h)).join("; ") || "none of the three";
    for (const [path, method, status] of [[`/s/${LINK}`, "GET", 200], [`/s/${LINK}`, "HEAD", 200], [`/s/${LINK}/`, "GET", 200], [`/s/${OFF_LINK}`, "GET", 404], [`/s/${OFF_LINK}/`, "GET", 404], ["/s/short", "GET", 404], ["/s", "GET", 404], ["/s/", "GET", 404], [`/%73/${LINK}`, "GET", 404], [`/%73/${LINK}/`, "GET", 404], [`/s/${LINK}`, "POST", 0]]) {
      const got = await ask(path, {}, method);
      const elsewhere = got.headers.filter((h) => /^(location|refresh|link):/.test(h) && h.includes(LINK.toLowerCase()));
      check(three(got) && !elsewhere.length && (!status || got.status === status), `${method} ${path.replace(LINK, "<link>").replace(OFF_LINK, "<an ended link>")}: ${got.status}, ${said(got)}${elsewhere.length ? ", and it names the link" : ""}`);
    }
    // Next joins doubled slashes before any code of ours runs
    for (const path of [`//s/${LINK}`, `/s//${LINK}`]) {
      const got = await ask(path);
      info(`GET ${path.replace(LINK, "<link>")}: ${got.status}, ${said(got)}; it tells whoever sent it the address to go to`);
    }
    // as on the live server, which listens on 127.0.0.1 behind an https proxy
    for (const [host, path, to] of [[WEB.host, "/feed/", "/feed"], ["site.example.test", "/feed/", "/feed"], ["site.example.test", `/m/${PUBLIC}/3/?a=%2F&b=1`, `/m/${PUBLIC}/3?a=%2F&b=1`], ["site.example.test", "/nope/a%2Fb/", "/nope/a%2Fb"]]) {
      const got = await ask(path, { Host: host, "X-Forwarded-Proto": "https", "X-Forwarded-Host": host });
      check(got.status === 308 && got.headers.includes(`location: ${to.toLowerCase()}`), `${path} at ${host} goes to ${to} (${got.status}, ${got.headers.find((h) => h.startsWith("location:"))})`);
    }
    const open = await ask(`/m/${PUBLIC}`);
    check(!open.headers.some((h) => /^(referrer-policy|x-robots-tag):/.test(h)), "a public manga has none of these");
  },

  async secret() {
    const leaks = [];
    const requests = [];
    for (const [who, cookie] of [["a guest", ""], ["the maker", MAKER]]) {
      const { ctx, tab, seen } = await open({ cookie });
      const look = async (where) => {
        await quiet(tab);
        const kept = await tab.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.referrer, document.cookie]));
        if (kept.includes(LINK)) leaks.push(`${where}: kept ${kept}`);
      };
      const start = async () => {
        await tab.goto(`${WEB.origin}/s/${LINK}`);
        await drawn(tab, 1);
      };
      const ways = () => tab.locator('a[href^="/"]:visible');
      /** Leaves the page that `arrive` opens by each link on it, one after the other, with the mouse over all of them first: that is when the router would fetch. */
      const leaveByEach = async (where, arrive) => {
        const went = [];
        for (let i = 0, count = 1; i < count; i++) {
          await arrive();
          count = await ways().count();
          if (!i) for (const a of await ways().all()) await a.hover({ timeout: 1000 }).catch(() => {});
          const to = await ways().nth(i).getAttribute("href");
          await ways().nth(i).click();
          await tab.waitForURL((url) => !url.pathname.startsWith("/s/"));
          went.push(to.replaceAll(PRIVATE, "{book}"));
          await look(`${who}, from ${where} to ${to}`);
          if ((await tab.evaluate(() => document.referrer)) !== "") leaks.push(`${who}: ${to} is told where the reader comes from`);
        }
        check(went.length > 0, `${who} leaves ${where} by ${went.join(", ")}`);
      };
      await start();
      for (let n = 2; n <= 4; n++) {
        await next(tab);
        await drawn(tab, n);
      }
      await look("reading");
      check(new URL(tab.url()).pathname === `/s/${LINK}` && (await tab.evaluate(() => history.length)) === 2, `${who}: the address stays while pages turn, and makes no entry of the history`);
      if (!cookie) {
        await tab.getByRole("button", { name: "More about this manga" }).click();
        await tab.getByRole("menuitem").click();
        await tab.getByRole("radio").first().check();
        await tab.getByRole("dialog").locator("button[type=submit]").click();
        await tab.getByRole("dialog").getByText(/reported|thank/i).first().waitFor();
        check(heard.some((r) => r.method === "POST" && r.url === `/books/${PRIVATE}/report` && r.headers["x-share-link"] === LINK), "the report takes the link along");
      }
      await leaveByEach("the reader, with its sources open", async () => {
        await start();
        await tab.getByRole("button", { name: "Sources", exact: true }).click();
        await tab.locator("#source-drawer").getByText("A claim").waitFor();
      });
      await leaveByEach("the end", async () => {
        await start();
        await tab.keyboard.press("End");
        await tab.waitForFunction((n) => document.querySelector("header")?.textContent.includes(`Page ${n} of`), pages.length);
        await next(tab);
        await tab.getByText("FIN", { exact: true }).first().waitFor();
      });
      // the frame of the site is around these pages, with all its links
      const inFrame = who === "a guest" ? leaveByEach : async (where, arrive) => (await arrive(), await ways().filter({ hasText: "Shelf" }).first().click(), await tab.waitForURL(`${WEB.origin}/shelf`), await look(where));
      await inFrame("the crash page", async () => {
        badPage = 0;
        await start();
        badPage = 4; // not fetched ahead yet
        await next(tab);
        await drawn(tab, 2);
        await next(tab);
        await drawn(tab, 3);
        await next(tab);
        await tab.getByText("Something broke on this page.").waitFor();
      });
      badPage = 0;
      for (const [name, path] of [["the 404 page", `/s/${LINK}.`], ["the 404 page of a longer address", `/s/${LINK}/x`]]) {
        await inFrame(name, async () => {
          await tab.goto(WEB.origin + path);
          await tab.getByText("This page is not here.").waitFor();
        });
      }
      await tab.goto(`${WEB.origin}/s/${LINK}/`);
      await drawn(tab, 1);
      await next(tab);
      await drawn(tab, 2);
      await tab.goto(`${WEB.origin}/feed`);
      await tab.goBack();
      await drawn(tab, 2);
      check(true, `${who}: a slash at the end of the address opens the manga too, and Back opens the page that was read`);
      requests.push(...seen.requests.map(({ about, ...r }) => ({ ...about, ...r })));
      for (const line of seen.console) if (line.includes(LINK)) leaks.push(`the console: ${line}`);
      await ctx.close();
    }
    const toSelf = (r) => r.type === "Document" && r.url.startsWith(`${WEB.origin}/s/${LINK}`);
    for (const r of requests) {
      if (r.url.includes(LINK) && !toSelf(r)) leaks.push(`the address ${r.url}`);
      for (const [name, value] of Object.entries(r.headers)) if (String(value).includes(LINK) && !(name.toLowerCase() === "x-share-link" && r.url.startsWith(API.origin)) && !(name === ":path" && toSelf(r))) leaks.push(`${name} of ${r.method} ${r.url}`);
    }
    const has = (r, name) => Object.keys(r.headers).some((h) => h.toLowerCase() === name);
    const wire = requests.filter((r) => r.wire);
    info(`${wire.length} requests on the wire, ${wire.filter((r) => has(r, "rsc")).length} of the router, ${wire.filter((r) => has(r, "x-share-link")).length} with the link in the API's header`);
    check(!leaks.length && wire.length > 100, `the link is in no other address, header, storage, console line or referrer${leaks.length ? `: ${[...new Set(leaks)].slice(0, 6).join(" | ")}` : ""}`);
    check(!webSaid.includes(LINK), "nor in what the web server prints");
    const reads = wire.filter((r) => r.method === "GET" && r.from.startsWith(`${WEB.origin}/s/`) && /^\/(books|editions|links)\//.test(r.url.slice(API.origin.length)));
    const without = reads.filter((r) => !has(r, "x-share-link"));
    check(reads.length > 100 && !without.length, `every read of the manga on such a page has the link in the header (${reads.length})${without.length ? `, but not ${without[0].url}` : ""}`);
  },

  async off() {
    for (const turn of ["Next page", "Previous page"]) {
      linkIsOn = true;
      const { ctx, tab } = await open();
      await tab.goto(`${WEB.origin}/s/${LINK}`);
      await drawn(tab, 1);
      await next(tab);
      await drawn(tab, 2);
      await quiet(tab); // the pages around it are here by now
      linkIsOn = false;
      await tab.getByRole("button", { name: turn }).click();
      await tab.getByText("This manga is not here.").waitFor();
      const left = await tab.evaluate(() => ({ text: document.body.innerText, art: [...document.querySelectorAll("div")].filter((d) => d.shadowRoot?.querySelector("svg")).length, focus: document.activeElement?.textContent }));
      check(left.art === 0 && !/try again/i.test(left.text) && left.focus === "This manga is not here.", `${turn} after the link was turned off: "${left.text.replace(/\s+/g, " ").trim()}"`);
      await tab.reload();
      await tab.getByText("This page is not here.").waitFor();
      check(true, "and a reload finds nothing");
      await ctx.close();
      linkIsOn = true;
    }
    const { ctx, tab } = await open();
    await tab.goto(`${WEB.origin}/s/${LINK}`);
    await drawn(tab, 1);
    await quiet(tab);
    linkFails = 1;
    await next(tab);
    await drawn(tab, 2);
    check(linkFails === 0, "one lost answer about the link: the page is shown all the same");
    linkFails = 2;
    await next(tab);
    const says = tab.getByText(/503|try again/i).first();
    await says.waitFor();
    const text = (await says.textContent()).trim();
    await tab.reload();
    await drawn(tab, 3);
    check(linkFails === 0, `two lost answers: "${text}", and the reload opens the page that was wanted`);
    await tab.goto("about:blank");
    await tab.goto(`${WEB.origin}/s/${LINK}`);
    await drawn(tab, 1);
    check(true, "the link opened anew starts at page 1");
    await ctx.close();
  },

  async still() {
    bookTakes = 700; // long enough to see what stands there before
    for (const width of [1440, 390]) {
      for (const [who, cookie, path] of [["a guest", "", `/m/${PUBLIC}`], ["a member", MEMBER, `/m/${PUBLIC}/3`], ["the maker", MAKER, `/m/${PUBLIC}`], ["the maker of a private one", MAKER, `/m/${PRIVATE}`], ["a guest with a link", "", `/s/${LINK}`], ["the maker with a link", MAKER, `/s/${LINK}`], ["a guest, a title of 300 letters", "", `/m/${TITLED[5].id}`]]) {
        const { ctx, tab } = await open({ width, cookie });
        await tab.goto(WEB.origin + path, { waitUntil: "commit" });
        await tab.waitForFunction(() => document.querySelector("header"));
        const early = await tab.evaluate(() => ({ strip: !!document.querySelector("[role=note]"), seen: getComputedStyle(document.querySelector("header")).visibility === "visible" }));
        await drawn(tab, path.endsWith("/3") ? 3 : 1);
        await quiet(tab);
        const after = await tab.evaluate(() => {
          const note = document.querySelector("[role=note]");
          return { moved: window.__moved, strip: note?.innerText.replace(/\s+/g, " ") ?? null, height: Math.round(note?.getBoundingClientRect().height ?? 0), top: Math.round(document.querySelector("header").getBoundingClientRect().top), wide: document.documentElement.scrollWidth };
        });
        const maker = cookie === MAKER;
        const guest = !cookie;
        const sum = after.moved.reduce((n, m) => n + m.by, 0);
        check(sum < 0.001 && early.strip === guest && early.seen === guest && (after.strip === null) === maker && after.top === after.height && after.wide <= width, `${who} at ${width}: moved ${sum.toFixed(4)}; ${guest ? "told at once" : "nothing shown before it is known"}; ${after.strip ? `"${after.strip.slice(0, 60)}" (${after.height} px)` : "no strip"}${sum ? ` (${after.moved.map((m) => m.what).join(" | ")})` : ""}`);
        await ctx.close();
      }
    }
    bookTakes = 4000; // longer than the reader waits for it
    for (const width of [1440, 390]) {
      for (const [who, cookie, path, strips] of [["a member", MEMBER, `/m/${PUBLIC}`, 1], ["a member with a link", MEMBER, `/s/${LINK}`, 1], ["the maker of a private one", MAKER, `/m/${PRIVATE}`, 0]]) {
        const { ctx, tab } = await open({ width, cookie });
        const from = Date.now();
        await tab.goto(WEB.origin + path, { waitUntil: "commit" });
        await tab.waitForFunction(() => document.querySelector("header") && getComputedStyle(document.querySelector("header")).visibility === "visible");
        const empty = Date.now() - from;
        await drawn(tab, 1);
        const shown = Date.now() - from;
        await tab.waitForTimeout(4500 - shown);
        await quiet(tab);
        const count = () => tab.locator("[role=note]").count();
        const before = await count();
        const moved = await tab.evaluate(() => window.__moved);
        await tab.keyboard.press("End"); // the phone goes on by panels
        await drawn(tab, pages.length);
        const after = await count();
        const sum = moved.reduce((n, m) => n + m.by, 0);
        check(empty < 2500 && shown < 3500 && !before && after === strips && sum < 0.0001, `the book answers after 4 s, ${who} at ${width}: the empty screen ends after ${empty} ms, page 1 is there after ${shown} ms, moved ${sum.toFixed(4)}${sum ? ` (${moved.map((m) => `${m.by.toFixed(4)} ${m.what}`).join(" | ")})` : ""}; ${after ? "the strip comes with the next page" : "no strip"}`);
        await ctx.close();
      }
    }
    bookTakes = 0;
  },

  async address() {
    const { ctx, tab } = await open();
    const at = () => new URL(tab.url()).pathname + new URL(tab.url()).search;
    await tab.goto(`${WEB.origin}/m/${PUBLIC}?debug=1`);
    await drawn(tab, 1);
    const entries = await tab.evaluate(() => history.length);
    check(at() === `/m/${PUBLIC}?debug=1`, "page 1 is the manga itself");
    await next(tab);
    await drawn(tab, 2);
    await next(tab);
    await drawn(tab, 3);
    check(at() === `/m/${PUBLIC}/3?debug=1` && (await tab.evaluate(() => history.length)) === entries && (await tab.title()) === `${TITLE}, page 3 | PanelSummary`, `the address and the title follow the page, in the same entry (${at()})`);
    const toFeedAndBack = async () => {
      await tab.getByRole("link", { name: "Read the feed" }).click();
      await tab.waitForURL(`${WEB.origin}/feed`);
      await quiet(tab);
      await tab.goBack();
      await tab.waitForFunction(() => /Page \d+ of/.test(document.querySelector("header")?.textContent ?? ""));
      await quiet(tab);
      return `${at()}, ${await tab.evaluate(() => /Page \d+ of \d+/.exec(document.querySelector("header").textContent)?.[0])}`;
    };
    let back = await toFeedAndBack();
    check(back === `/m/${PUBLIC}/3?debug=1, Page 3 of ${pages.length}`, `opened at page 1 and read to page 3, Back from the feed opens page 3 (${back})`);
    await tab.reload();
    await drawn(tab, 3);
    check(at() === `/m/${PUBLIC}/3?debug=1`, "a reload opens that page too");
    await next(tab);
    await drawn(tab, 4);
    back = await toFeedAndBack();
    check(back === `/m/${PUBLIC}/4?debug=1, Page 4 of ${pages.length}`, `opened at page 3 and read to page 4, Back opens page 4 (${back})`);
    heard = [];
    await tab.goto(`${WEB.origin}/m/${REDRAWN}/3`);
    await quiet(tab);
    const third = await drawn(tab, 3).then(() => true, () => false);
    const opened = [...new Set(heard.filter((r) => r.fromBrowser && r.method === "GET").map((r) => /^\/editions\/(\w+)/.exec(r.url)?.[1]).filter(Boolean))];
    check(third && opened.join() === editionOf(REDRAWN) && at() === `/m/${REDRAWN}/3`, `while a newer edition is being drawn, the reader opens the one in the feed, as the picture (${opened.map((e) => (e === NEWER ? "the newer" : "the one in the feed"))}, ${at()})`);
    for (const page of ["99", "007", "5", "abc"]) {
      await tab.goto(`${WEB.origin}/m/${PUBLIC}/${page}`);
      await drawn(tab, 1);
      check(at() === `/m/${PUBLIC}`, `/${page} is page 1 (${at()})`);
    }
    await tab.goto(`${WEB.origin}/m/abc`);
    await tab.getByText("This page is not here.").waitFor();
    check((await tab.locator("a[href='#main']").count()) === 1, "what can be no manga shows the 404 page of the site");
    await tab.goto(`${WEB.origin}/m/${NONE}`);
    await tab.getByText("This manga is not here.").waitFor();
    check(/The link may be old/.test(await tab.evaluate(() => document.body.innerText)), "a manga that is not there says so");
    await ctx.close();
    const own = await open({ cookie: MAKER });
    await own.tab.goto(`${WEB.origin}/m/${PRIVATE}/99`);
    await drawn(own.tab, 1);
    check(new URL(own.tab.url()).pathname === `/m/${PRIVATE}` && (await own.tab.locator("[role=note]").count()) === 0, "the maker reads their private manga there: a page that is not in it is page 1, and nobody shared it");
    await own.ctx.close();
  },

  async shots() {
    for (const width of [1440, 390]) {
      for (const theme of ["light", "dark"]) {
        const { ctx, tab } = await open({ width, theme });
        const shot = (name) => tab.screenshot({ path: join(OUT, `${name}-${width}-${theme}.png`) });
        await tab.goto(`${WEB.origin}/m/${PUBLIC}/3`);
        await drawn(tab, 3);
        await quiet(tab);
        await shot("page-3");
        await tab.goto(`${WEB.origin}/m/${TITLED[5].id}`);
        await drawn(tab, 1);
        await quiet(tab);
        await shot("long-title");
        await tab.goto(`${WEB.origin}/m/${NONE}`);
        await tab.getByText("This manga is not here.").waitFor();
        await shot("not-here");
        await ctx.close();
      }
    }
    info(`pictures in ${OUT}`);
  },
};

let broke = null;
try {
  for (const part of chosen) {
    info(`-- ${part}`);
    await parts[part]();
  }
} catch (error) {
  broke = error;
  check(false, `it broke: ${String(error).split("\n")[0]}`);
  console.error(error);
}
await browser?.close();
api.closeAllConnections();
api.close();
const failed = results.filter((r) => !r).length;
console.log(`${failed ? "FAILED" : "PASSED"}: ${results.length - failed} ok, ${failed} failed. Pictures: ${OUT}`);
end(failed ? 1 : 0);
