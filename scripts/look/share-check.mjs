// Opens the pages that people share (/m/{book}, /m/{book}/{page}, /s/{link}) of a PRODUCTION build and checks what a chat app, a stranger and a server's log get
// to see of them. It starts the web server itself and stands in for the API (with the real page art of backend/samples), so it needs no database, no seed
// and no model.
//
// So it does NOT test who may read what. The stand-in has a rule of its own (`answer`, below), and with the real gate wide open all of this would pass. It tests
// what the screens and the web server make of the API's answers. The gate itself is tested in backend/tests/test_links.py and test_access_matrix.py.
//
//   cd frontend && NEXT_PUBLIC_API_URL=http://localhost:8150 npx next build
//   node scripts/look/share-check.mjs [--only tags,alike,pages,lost,headers,who,secret,off,still,address,menu,shots]
//
// Env: LOOK_URL (default http://localhost:3150: where the web server is started), LOOK_API (default http://localhost:8150: exactly the NEXT_PUBLIC_API_URL of the
// build, where this script answers), LOOK_OUT (pictures; default the temp dir). Both ports must be free.
//
//   tags      the title, the picture and the rest stand whole in the head of the page, for each robot of the chats, for one that nobody knows, for one that says
//             nothing and for a browser; also when the title is a stranger's trick
//   alike     a private, a hidden, an undrawn and an unknown manga get the same answer to the byte (the id and the nonce taken out), also with the maker's
//             own session, and also when the address names a part (?part=) of the private one; and so do a link that was turned off and one that never was. A part that
//             does not count (another manga's, unknown, malformed, twice, empty, very long, odd encodings) gives what there is without one
//   pages     /99, /0, /abc, /-1, /1e3, /007 are page 1, also of the part that the address names; what can be no link and no book is not here, and the API is
//             not asked about it
//   lost      an API that is down, says 503 or never answers: plain tags within 2 seconds, never an error page, and /m/ is not closed to search robots for it
//   headers   what goes with /s/, also when it is not here, with HEAD and with a slash at the end
//   who       in Chrome: a guest, a member and the maker, each with the three kinds of link and with the normal link of a private manga: what each of them sees,
//             who is told who shared it, and who has a Share button
//   secret    in Chrome, as a guest, a member and the maker: a manga is read with a secret link, reported and left by every way out, also those of the crash page and of
//             the page that is not here. The link stands in no address and no header but the API's own, in no storage, no console line and no referrer
//   off       in Chrome: the link is turned off while it is read; the next page and the one before are not here. A page is drawn at once, however late the answer
//             about the link is, and also when it is lost. When a page itself is lost, the reload that is asked for opens it; when all is lost there is a button for it
//   still     in Chrome: nothing moves when it is decided who is looking, for a guest, a member and the maker, wide and phone, also when the book answers late
//   address   in Chrome: the address follows the page in the same entry of the history, and keeps the part that it names; Back and a reload open that page of it
//   menu      in Chrome: the share menu, when the build has FEATURES.share on (else that there is no Share button anywhere). Who has the button; that the menu is
//             loaded when somebody goes for it, and asks nobody but the site; that every address in it names the part on the screen, or the one in the feed
//             while that has no first page; the picture that is slow, or does not come; copying, also when the browser refuses; the line beside Keep private
//             while nobody knows whether there is a link; a secret link that is made and turned off, with answers that are lost or refused and a session that
//             has ended; a manga that becomes private or public, and a link that ends, while it is open; keys, wheel and finger over it; every size, also low
//             windows, a title of 300 letters and doubled text; and that nothing moves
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
import { hasSeenIntro, launchChrome, sharingIsOn } from "./kit.mjs";

const PARTS = ["tags", "alike", "pages", "lost", "headers", "who", "secret", "off", "still", "address", "menu", "shots"];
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
/** The private manga whose secret link the maker makes and turns off in the part `menu`. */
const OWN = id(10);
const MAKER = "ps_session=the-makers-session";
const MEMBER = "ps_session=a-members-session";

const TITLE = "Four Tales";
const books = {
  [PUBLIC]: { title: TITLE, visibility: "public" },
  [PRIVATE]: { title: "A private manga", visibility: "private" },
  [HIDDEN]: { title: "A hidden manga", visibility: "private", hidden: true },
  [UNDRAWN]: { title: "A manga with no page", visibility: "public", undrawn: true },
  [REDRAWN]: { title: "A manga that is drawn anew", visibility: "public" },
  // its PDF names no title: its maker reads the name of the file, and everybody else that it has none
  [OWN]: { title: "one's own papers final", forOthers: "Untitled book", visibility: "private" },
  ...Object.fromEntries(TITLED.map((b) => [b.id, { title: b.title, visibility: "public" }])),
};
let linkIsOn = true;
/** Milliseconds that the book's own answer to a browser takes, or what it waits for. */
let bookTakes = 0;
/** The book's own answer to a browser is a 503. */
let bookFails = false;
/** So many questions of a browser about the link get a 503, and so long the others take. */
let linkFails = 0;
let linkTakes = 0;
/** This page is a 503 to a browser, and "all": everything is. */
let lost = null;
/** This page breaks the reader. */
let badPage = 0;
/** The link of OWN, when it is on, and how many there were. */
let made = null;
let madeCount = 0;
/** What becomes of a press that makes or ends it: "done", "lost" (done, but the answer never comes), "refused" (503), "public" or "removed" (in another tab). */
let press = "done";
/** Milliseconds that such a press takes, that Keep private takes, and that the shelf's list takes. */
let takes = { link: 150, visibility: 0, list: 0 };
/** The maker's session has ended. */
let signedOut = false;
/** The preview pictures: milliseconds until they are drawn, and the answer. */
let cards = { takes: 0, status: 200 };
/** Every request that arrived here. */
let heard = [];

const editionOf = (book) => `${"e".repeat(12)}${book.slice(12)}`;
/** A newer edition, of which page 2 is drawn and page 1 is not: the feed and the pictures still have the one before. */
const NEWER = `${"f".repeat(12)}${REDRAWN.slice(12)}`;
/** Another part of a manga that has one, older than the one in the feed: the first four pages, all drawn. */
const PARTED = [PUBLIC, PRIVATE, OWN];
const partOf = (book) => `${"d".repeat(12)}${book.slice(12)}`;
const PART_PAGES = 4;
const pages = sample.pages.map(({ page_number, section_id, status, attempts, beat, error }) => ({ page_number, section_id, status: page_number === 5 ? "failed" : status, attempts, beat, error }));
const editionView = (book) => ({
  ...Object.fromEntries(["status", "page_total", "pages_accepted", "pages_failed", "coverage", "totals", "created_at", "finished_at", "timings"].map((k) => [k, sample.edition[k]])),
  id: editionOf(book), book_id: book, job_id: null, error: null, policy: {}, provider_stop: null, scope: null, active_seconds: 300, draw_estimate_usd: null, own_draw_estimate_usd: null,
});

function answer(path, { cookie = "", "x-share-link": link }, query = "") {
  const mine = cookie.includes(MAKER) && !signedOut;
  if (path === "/feed") return { items: [PUBLIC, TITLED[5].id, REDRAWN].map((b) => ({ book_id: b, edition_id: editionOf(b), title: books[b].title, author: sample.book.author, owner_handle: "writer", pages: [1, 2, 3, 4], drawing: false, mine, saved: false })), next_cursor: null, has_newer: false };
  if (path === "/books") return mine && !query ? [answer(`/books/${OWN}`, { cookie }), answer(`/books/${PUBLIC}`, { cookie })].map(({ link: _link, ...book }) => book) : [];
  if (path === "/auth/me") return { user: cookie.includes("ps_session") && !signedOut ? { id: "u", name: "Sample", handle: mine ? "writer" : "sample", email: "x@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null } : null, signup: "open", google: true, can_make: false, making: "owner", own_key: false, can_delete: false };
  if (path === "/links/me") return link === LINK && linkIsOn ? { book_id: PRIVATE, card: CARD } : made && link === made ? { book_id: OWN, card: cardOf(made) } : null;
  const byLink = link === LINK && linkIsOn ? PRIVATE : null;
  /** Who has only the link is told less, in the same shape (`_NOT_BY_LINK` in backend/app/api). */
  const only = (view, less) => (byLink && !mine ? { ...view, ...less } : view);
  const ofEdition = { coverage: {}, scope: null, created_at: "", finished_at: null, active_seconds: null };
  const readable = (book) => books[book] && ((books[book].visibility === "public" && !books[book].undrawn) || (mine && !books[book].hidden) || byLink === book);
  const [, kind, name, more, n] = path.split("/");
  const parted = PARTED.find((b) => partOf(b) === name);
  const book = kind === "books" ? name : name === NEWER ? REDRAWN : (parted ?? Object.keys(books).find((b) => editionOf(b) === name));
  if (!readable(book)) return null;
  if (kind === "books" && more === "report") return { ok: true };
  if (kind === "books" && !more) {
    return only({
      id: book, title: mine ? books[book].title : (books[book].forOthers ?? books[book].title), author: sample.book.author, status: "parsed", error: null, page_count: 22, word_count: 4775, section_count: 4, parser: "x", parse_job_id: null, created_at: sample.book.created_at,
      owner_handle: "writer", visibility: books[book].visibility, mine, can_edit: mine, can_make: mine, can_see_source: mine, sections: [], page_words: [], latest_edition: editionView(book), saved: false, feed_edition_id: books[book].undrawn ? null : editionOf(book),
      undrawn: !!books[book].undrawn, ...(mine ? { link: book === OWN ? made : null, title_for_others: books[book].forOthers ?? books[book].title } : {}),
    }, { page_count: 0, word_count: 0, section_count: 0, parser: "", created_at: "" });
  }
  const newer = { ...editionView(book), id: NEWER, status: "drawing", pages_accepted: 1, finished_at: null };
  const older = only({ ...editionView(book), id: partOf(book), page_total: PART_PAGES, pages_accepted: PART_PAGES }, ofEdition);
  if (kind === "books" && more === "editions") return [...(book === REDRAWN ? [newer] : []), only(editionView(book), ofEdition), ...(PARTED.includes(book) ? [older] : [])];
  if (name === NEWER) return more ? null : { ...newer, job: null, has_plan: true, plan_omitted: null, book: null, pages: pages.map((p) => ({ ...p, status: p.page_number === 2 ? "accepted" : "pending" })) };
  if (kind === "editions" && !more) return { ...(parted ? older : only(editionView(book), ofEdition)), job: null, has_plan: true, plan_omitted: null, book: only({ title: books[book].title, author: sample.book.author, sections: [], cast: [], claims: [] }, { title: null, author: null, claims: undefined }), pages: books[book].undrawn ? pages.map((p) => ({ ...p, status: p.page_number === 1 ? "failed" : p.status })) : parted ? pages.slice(0, PART_PAGES) : pages };
  if (kind === "editions" && more === "pages") {
    const found = sample.pages.find((p) => p.page_number === Number(n));
    if (!found || (parted && found.page_number > PART_PAGES)) return null;
    const { spec: _spec, receipts: _receipts, warnings: _warnings, _id, edition_id: _edition, units: _units, ...page } = found;
    return { ...page, ...(found.page_number === 5 ? { status: "failed", svg: null } : {}), ...(found.page_number === badPage ? { panels: null } : {}), claim_details: [{ id: "c1", text: "A claim", source: [{ unit: "s1u1", page: 2 }] }], speakers: {}, sources: [] };
  }
  return null;
}

/** The address of the picture that goes with a link of OWN. */
const cardOf = (link) => link.replace("mAde", "card");
/** A press on "Make a secret link" (`on`) or "Turn off this link", as the server takes it. */
function linkPressed(on, { cookie = "" }) {
  if (signedOut || !cookie.includes(MAKER)) return [404, { detail: "Nothing is here." }]; // a private manga is not there for a stranger
  if (press === "refused") return [503, { detail: "PanelSummary is busy. Try again." }];
  if (press === "removed") return delete books[OWN], [404, { detail: "Nothing is here." }];
  if (press === "public") return (books[OWN].visibility = "public"), [409, { detail: "This manga is public. Share its normal link." }];
  if (on) made ??= `mAde_${++madeCount}`.padEnd(43, "x");
  else made = null;
  return [press === "lost" ? 0 : 200, { link: made, card: made && cardOf(made) }];
}
/** A preview picture, with what it is of in words. */
const picture = (path) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><path fill="#F4EFE3" d="M0 0h1200v630H0z"/><path fill="#4DB37E" d="M0 0h40v630H0z"/><text x="90" y="330" font-family="sans-serif" font-size="56">${path.replace("/cards/", "").slice(0, 34)}</text></svg>`;

/** Runs it after so many milliseconds, or when the check lets it go. */
const after = (when, run) => void (typeof when === "number" ? setTimeout(run, when) : when.then(run));
const api = createServer((req, res) => {
  const cors = { "access-control-allow-origin": WEB.origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, x-share-link", "cache-control": "no-store" };
  if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
  const path = req.url.split("?")[0];
  const fromBrowser = !!req.headers.origin;
  heard.push({ url: req.url, headers: req.headers, method: req.method, fromBrowser });
  if (path.includes(DOWN.drops)) return req.socket.destroy();
  if (path.includes(DOWN.hangs) || req.headers["x-share-link"] === HANGS_LINK) return;
  if (path.includes(DOWN[503])) return res.writeHead(503, cors).end();
  if (fromBrowser && (lost === "all" || (lost && path.endsWith(`/pages/${lost}`)))) return res.writeHead(503, cors).end();
  if (fromBrowser && path === "/links/me" && linkFails) return linkFails--, res.writeHead(503, cors).end();
  if (path.startsWith("/cards/")) return void setTimeout(() => res.writeHead(cards.status, { ...cors, "content-type": "image/svg+xml" }).end(cards.status === 200 ? picture(req.url) : ""), cards.takes);
  if (req.method === "POST" && path === `/books/${OWN}/link`) {
    let sent = "";
    req.on("data", (d) => (sent += d));
    // done when it is answered: a look from before finds the link as it was
    return req.on("end", () => setTimeout(() => {
      const [status, said] = linkPressed(JSON.parse(sent).on, req.headers);
      if (!status) return req.socket.destroy();
      res.writeHead(status, { ...cors, "content-type": "application/json" }).end(JSON.stringify(said));
    }, takes.link));
  }
  if (req.method === "POST" && path === `/books/${OWN}/visibility`) {
    let sent = "";
    req.on("data", (d) => (sent += d));
    // the change is made when it is answered: a look from before finds the manga as it was
    return req.on("end", () => after(takes.visibility, () => {
      if (press !== "refused") books[OWN].visibility = JSON.parse(sent).visibility;
      if (press !== "refused" && books[OWN].visibility === "private") made = null;
      const { link: _link, ...book } = answer(`/books/${OWN}`, req.headers);
      res.writeHead(press === "refused" ? 503 : 200, { ...cors, "content-type": "application/json" }).end(JSON.stringify(press === "refused" ? { detail: "PanelSummary is busy. Try again." } : book));
    }));
  }
  const body = answer(path, req.headers, req.url.split("?")[1]);
  const say = () => res.writeHead(body === null ? 404 : 200, { ...cors, "content-type": "application/json" }).end(JSON.stringify(body ?? { detail: "Nothing is here." }));
  const theBook = fromBrowser && /^\/books\/\w+$/.test(path);
  if (theBook && bookFails) res.writeHead(503, cors).end();
  else if (theBook && bookTakes) after(bookTakes, say);
  else if (fromBrowser && path === "/links/me" && linkTakes) setTimeout(say, linkTakes);
  else if (fromBrowser && path === "/books" && takes.list) after(takes.list, say);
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
async function open({ width = 1440, height = width < 700 ? 844 : 900, theme = "light", cookie = "", motion = "reduce" } = {}) {
  browser ??= await launchChrome();
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: motion, hasTouch: width < 700 || height < 480, isMobile: width < 700 || height < 480, permissions: ["clipboard-read", "clipboard-write"] });
  if (cookie) await ctx.addCookies([{ name: "ps_session", value: cookie.split("=")[1], domain: WEB.hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await hasSeenIntro(ctx);
  await ctx.addInitScript(() => {
    window.__moved = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__moved.push({ by: e.value, word: e.sources.length > 0 && e.sources.every((s) => s.node?.parentElement?.closest("button, [class*=KeepPrivate_line]")), what: e.sources.map((s) => { const el = s.node?.nodeType === 1 ? s.node : s.node?.parentElement; return `${s.node?.nodeName ?? "?"} of ${el?.closest("[class]:not(svg)")?.className ?? "?"} "${el?.closest("p, h1, h2, div")?.textContent.slice(0, 30) ?? ""}" from ${Math.round(s.previousRect.x)},${Math.round(s.previousRect.y)} to ${Math.round(s.currentRect.x)},${Math.round(s.currentRect.y)}`; }).join(", ") });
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
/** The Share button that can be pressed, and the menu. */
const shareButton = (tab) => tab.locator('button[aria-label="Share"]:visible:not([inert] *)');
const menu = (tab) => tab.locator("[data-account-modal]");
const inMenu = (tab, what) => menu(tab).locator(`${what}:visible`);
/** What has moved since the last time this was asked. The words in a button that was pressed ("Turning it off") are not a move, nor is the padlock of the line beside
 * Keep private, which goes with its words. */
const moved = (tab) => tab.evaluate(() => window.__moved.splice(0).filter((m) => !m.word).map((m) => `${m.by.toFixed(4)} ${m.what}`));
/** Opens the menu; `at` is what stands in it when it has asked what it needs. */
async function openMenu(tab, at = "[data-share=copy]") {
  await shareButton(tab).click();
  await inMenu(tab, at).waitFor();
  await tab.waitForTimeout(250); // it has come in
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
      [`/m/${PUBLIC}?part=${partOf(PUBLIC)}`]: { title: `${TITLE} | PanelSummary`, "og:title": TITLE, "og:url": `${WEB.origin}/m/${PUBLIC}?part=${partOf(PUBLIC)}`, "og:image": `${API.origin}/cards/m/${PUBLIC}.png?part=${partOf(PUBLIC)}`, "twitter:image": `${API.origin}/cards/m/${PUBLIC}.png?part=${partOf(PUBLIC)}`, robots: undefined },
      [`/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`]: { title: `${TITLE}, page 3 | PanelSummary`, "og:title": `${TITLE}, page 3`, "og:url": `${WEB.origin}/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`, "og:image": `${API.origin}/cards/m/${PUBLIC}/3.png?part=${partOf(PUBLIC)}`, robots: undefined },
      [`/s/${LINK}?part=${partOf(PRIVATE)}`]: { title: "A private manga | PanelSummary", "og:title": "A private manga", "og:url": undefined, "og:image": `${API.origin}/cards/s/${CARD}.png?part=${partOf(PRIVATE)}`, robots: "noindex" },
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
      for (const page of ["", "/3", `?part=${partOf(PRIVATE)}`, `/3?part=${editionOf(PRIVATE)}`]) {
        const seen = [];
        for (const book of [NONE, PRIVATE, HIDDEN, UNDRAWN]) seen.push(bare(await ask(`/m/${book}${page}`, cookie ? { Cookie: cookie } : {}), book));
        const differs = seen.findIndex((s) => s !== seen[0]);
        const at = differs < 0 ? 0 : [...seen[0]].findIndex((c, i) => c !== seen[differs][i]);
        check(differs < 0 && seen[0].length > 5000 && /^"200/.test(seen[0]), `/m/{book}${page.replace(partOf(PRIVATE), "<a part of the private one>").replace(editionOf(PRIVATE), "<its part in the feed>")} with ${cookie || "no session"}: unknown, private, hidden and undrawn are alike to the byte (${seen[0].length})${differs < 0 ? "" : ` (${["", "private", "hidden", "undrawn"][differs]}: ...${seen[0].slice(at - 60, at + 60)}... and ...${seen[differs].slice(at - 60, at + 60)}...)`}`);
      }
    }
    // A part that does not count is as a word that means nothing. Next writes the address that was asked for into its page, so that is taken out of both.
    const wrongFor = (own, P = partOf(own)) => ({ "a part of a private manga": `part=${partOf(own === PRIVATE ? OWN : PRIVATE)}`, "a part of another public one": `part=${editionOf(TITLED[0].id)}`, "an unknown one": `part=${NONE}`, "the manga's own id": `part=${own}`, "in capitals": `part=${P.toUpperCase()}`, "one letter short": `part=${P.slice(1)}`, "one letter more": `part=${P}0`, "with a line break": `part=${P}%0A`, "with a blank": `part=%20${P}`, "with a zero byte": `part=${P}%00`, "that is no text": "part=%FF%FE", "a way out of its place": "part=..%2F..%2Fauth%2Fme", "two of them": `part=${P}&part=${P}`, "one and an empty one": `part=${P}&part=`, "in brackets": `part[]=${P}`, empty: "part=", "no value": "part", "of 6000 letters": `part=${P.repeat(250)}` });
    for (const [path, name, own] of [[`/m/${PUBLIC}`, "/m/{book}", PUBLIC], [`/m/${PUBLIC}/3`, "/m/{book}/3", PUBLIC], [`/s/${LINK}`, "/s/<link>", PRIVATE], [`/m/${PRIVATE}/3`, "/m/{a private one}/3", PRIVATE]]) {
      const wrong = wrongFor(own);
      const plain = async (query) => {
        const got = await ask(`${path}?${query}`);
        const text = bare(got, "<nothing>");
        // the address stands in the page as Next's own path of it, and as the query in words
        return [tagsOf(got.body), got.status, text.replaceAll("\\\\u0026", "&").replace(/\?[^"\\]*(?=\\+"\])/g, "?").replace(/__PAGE__\?\{.*?\}/g, "__PAGE__").replace(/\\*"searchParams\\*":\{.*?\}/g, "")];
      };
      const other = [];
      let none;
      for (const [what, query] of Object.entries(wrong)) {
        none = await plain(query.replaceAll("part", "word")); // as long: in a long page Next names its files in another order
        const got = await plain(query);
        const at = got[2] === none[2] ? -1 : [...none[2]].findIndex((c, i) => c !== got[2][i]);
        if (JSON.stringify(got.slice(0, 2)) !== JSON.stringify(none.slice(0, 2)) || at >= 0) other.push(`${what}: ${got[1]} ...${none[2].slice(at - 60, at + 60)}... and ...${got[2].slice(at - 60, at + 60)}...`);
      }
      check(!other.length && none[1] === (path.includes(PRIVATE) ? (await ask(`/m/${NONE}`)).status : 200), `${name} with a part that does not count (${Object.keys(wrong).length} kinds): the same status, tags and page as with none${other.length ? `, but not ${other.slice(0, 2).join(" | ")}` : ""}`);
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
    for (const [path, wants, what] of [
      [`/m/${PUBLIC}/6?part=${partOf(PUBLIC)}`, `/m/${PUBLIC}?part=${partOf(PUBLIC)}`, "a page that the part does not have is its page 1"],
      [`/m/${PUBLIC}/abc?part=${partOf(PUBLIC)}`, `/m/${PUBLIC}?part=${partOf(PUBLIC)}`, "what is no page number is page 1 of the part"],
      [`/m/${REDRAWN}/3?part=${NEWER}`, `/m/${REDRAWN}/3`, "a part whose first page is not drawn is as none"],
      [`/m/${REDRAWN}/3?part=${editionOf(REDRAWN)}`, `/m/${REDRAWN}/3?part=${editionOf(REDRAWN)}`, "the part in the feed can be named too, also while a newer one is being drawn"],
    ]) {
      const got = tagsOf((await ask(path)).body)["og:url"];
      check(got === WEB.origin + wants, `${what} (${got?.replace(WEB.origin, "")})`);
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
    for (const [path, method, status] of [[`/s/${LINK}`, "GET", 200], [`/s/${LINK}`, "HEAD", 200], [`/s/${LINK}/`, "GET", 200], [`/s/${LINK}?part=${partOf(PRIVATE)}`, "GET", 200], [`/s/${LINK}/?part=${partOf(PRIVATE)}`, "GET", 200], [`/s/${OFF_LINK}/?part=${partOf(PRIVATE)}`, "GET", 404], [`/s/${OFF_LINK}`, "GET", 404], [`/s/${OFF_LINK}/`, "GET", 404], ["/s/short", "GET", 404], ["/s", "GET", 404], ["/s/", "GET", 404], [`/%73/${LINK}`, "GET", 404], [`/%73/${LINK}/`, "GET", 404], [`/s/${LINK}`, "POST", 0]]) {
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
    for (const [host, path, to] of [[WEB.host, "/feed/", "/feed"], ["site.example.test", "/feed/", "/feed"], ["site.example.test", `/m/${PUBLIC}/3/?a=%2F&b=1`, `/m/${PUBLIC}/3?a=%2F&b=1`], ["site.example.test", `/m/${PUBLIC}/3/?part=${partOf(PUBLIC)}`, `/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`], ["site.example.test", "/nope/a%2Fb/", "/nope/a%2Fb"]]) {
      const got = await ask(path, { Host: host, "X-Forwarded-Proto": "https", "X-Forwarded-Host": host });
      check(got.status === 308 && got.headers.includes(`location: ${to.toLowerCase()}`), `${path} at ${host} goes to ${to} (${got.status}, ${got.headers.find((h) => h.startsWith("location:"))})`);
    }
    const open = await ask(`/m/${PUBLIC}`);
    check(!open.headers.some((h) => /^(referrer-policy|x-robots-tag):/.test(h)), "a public manga has none of these");
  },

  async who() {
    const shares = sharingIsOn();
    const people = [["a guest", ""], ["a member", MEMBER], ["the maker", MAKER]];
    for (const [who, cookie] of people) {
      const maker = cookie === MAKER;
      // [what it is, the address, its page, its title, whether this person may read it, whether they can share it from here]
      for (const [what, path, page, title, reads, has] of [
        ["a public manga", `/m/${PUBLIC}`, 1, TITLE, true, true],
        ["page 3 of a public manga", `/m/${PUBLIC}/3`, 3, TITLE, true, true],
        ["a secret link", `/s/${LINK}`, 1, books[PRIVATE].title, true, false],
        ["a private manga by its normal link", `/m/${PRIVATE}`, 1, books[PRIVATE].title, maker, true],
        ["page 3 of a private manga by its normal link", `/m/${PRIVATE}/3`, 3, books[PRIVATE].title, maker, true],
        ["page 3 of a part of a public manga", `/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`, 3, TITLE, true, true],
        ["a secret link to a part", `/s/${LINK}?part=${partOf(PRIVATE)}`, 1, books[PRIVATE].title, true, false],
        ["page 3 of a part of a private manga by its normal link", `/m/${PRIVATE}/3?part=${partOf(PRIVATE)}`, 3, books[PRIVATE].title, maker, true],
      ]) {
        const { ctx, tab, seen } = await open({ cookie });
        heard = [];
        await tab.goto(WEB.origin + path);
        const shows = await Promise.any([drawn(tab, page).then(() => "the manga"), tab.getByText("This manga is not here.").first().waitFor().then(() => "that it is not here")]).catch(() => "neither the manga nor that it is not here");
        if (shows !== (reads ? "the manga" : "that it is not here")) {
          check(false, `${who} opens ${what}: the page shows ${shows}`);
          await ctx.close();
          continue;
        }
        await quiet(tab);
        const strip = await tab.locator("[role=note]").allInnerTexts();
        const share = await shareButton(tab).count();
        if (reads) {
          const told = strip.join(" ").replace(/\s+/g, " ");
          const right = maker ? !strip.length : told.includes(`@writer shared ${title} with you`);
          const count = await tab.evaluate(() => /Page \d+ of (\d+)/.exec(document.querySelector("header").textContent)[1]);
          check(right && Number(count) === (path.includes("?part=") ? PART_PAGES : pages.length) && share === (shares && has ? 1 : 0), `${who} opens ${what}: page ${page} of ${count}, ${told ? `"${told}"` : "no strip"}, ${share ? "a" : "no"} Share button`);
        } else {
          const all = `${await tab.content()} ${await tab.title()} ${seen.console.join(" ")}`;
          check(!all.includes(title) && !strip.length && !share && !heard.some((q) => q.url.includes(editionOf(PRIVATE))), `${who} opens ${what}: "This manga is not here.", and nothing of it is told`);
        }
        await ctx.close();
      }
    }
  },

  async secret() {
    const leaks = [];
    const requests = [];
    for (const [who, cookie] of [["a guest", ""], ["a member", MEMBER], ["the maker", MAKER]]) {
      const { ctx, tab, seen } = await open({ cookie });
      const look = async (where) => {
        await quiet(tab);
        const kept = await tab.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.referrer, document.cookie]));
        if (kept.includes(LINK)) leaks.push(`${where}: kept ${kept}`);
      };
      const query = cookie ? `?part=${partOf(PRIVATE)}` : ""; // a guest reads the manga, the two others a part of it
      const last = cookie ? PART_PAGES : pages.length;
      const start = async () => {
        await tab.goto(`${WEB.origin}/s/${LINK}${query}`);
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
      check(tab.url() === `${WEB.origin}/s/${LINK}${query}` && (await tab.evaluate(() => history.length)) === 2, `${who}: the address stays while pages turn, and makes no entry of the history`);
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
        await tab.waitForFunction((n) => document.querySelector("header")?.textContent.includes(`Page ${n} of`), last);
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
      await tab.goto(`${WEB.origin}/s/${LINK}/${query}`);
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
    linkTakes = 3000;
    const from = Date.now();
    await next(tab);
    await drawn(tab, 2);
    const waited = Date.now() - from;
    check(waited < 1500, `the answer whether the link is on takes 3 s: the next page is there after ${waited} ms`);
    linkTakes = 0;
    linkFails = 2;
    await next(tab);
    await drawn(tab, 3);
    await tab.waitForTimeout(1500);
    check(linkFails === 0 && (await tab.getByText(/try again/i).count()) === 0 && (await tab.evaluate(() => /Page 3 of/.test(document.querySelector("header").textContent))), "that answer is lost twice: the page is there all the same, and stays");
    lost = 6;
    for (let n = 4; n <= 6; n++) await next(tab);
    const says = tab.getByText(/503|try again/i).first();
    await says.waitFor();
    const text = (await says.textContent()).trim();
    lost = null;
    await tab.reload();
    await drawn(tab, 6);
    check(true, `a page that is lost: "${text}", and the reload opens the page that was wanted`);
    for (const [path, name] of [[`/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`, "a public manga"], [`/s/${LINK}?part=${partOf(PRIVATE)}`, "a secret link"]]) {
      const { ctx, tab } = await open({ width: 390 });
      lost = "all";
      await tab.goto(WEB.origin + path);
      await tab.getByText(/try again in a minute/i).waitFor();
      const ways = await tab.evaluate(() => [...document.querySelectorAll("a, button")].filter((x) => x.getClientRects().length && /Reload|Go to the feed/.test(x.textContent)).map((x) => [x.textContent.trim(), Math.round(x.getBoundingClientRect().height)]));
      lost = null;
      const reload = tab.getByRole("button", { name: "Reload" });
      if (await reload.count()) await reload.click();
      const opened = await drawn(tab, path.startsWith("/m") ? 3 : 1).then(() => true, () => false);
      check(ways.map(([w]) => w).join() === "Reload,Go to the feed" && ways.every(([, high]) => high >= 44) && opened && tab.url() === WEB.origin + path, `nothing answers, ${name}: ${ways.map(([w, high]) => `${w} (${high} px)`).join(" and ")}${opened ? ", and Reload opens it when it is there again" : ""}`);
      await ctx.close();
    }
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
          return { moved: window.__moved, strip: note?.innerText.replace(/\s+/g, " ") ?? null, height: Math.round(note?.getBoundingClientRect().height ?? 0), feed: Math.round(note?.querySelector("a").getBoundingClientRect().height ?? 44), top: Math.round(document.querySelector("header").getBoundingClientRect().top), wide: document.documentElement.scrollWidth };
        });
        const maker = cookie === MAKER;
        const guest = !cookie;
        const sum = after.moved.reduce((n, m) => n + m.by, 0);
        check(sum < 0.001 && early.strip === guest && early.seen === guest && (after.strip === null) === maker && after.top === after.height && after.feed >= 44 && after.wide <= width, `${who} at ${width}: moved ${sum.toFixed(4)}; ${guest ? "told at once" : "nothing shown before it is known"}; ${after.strip ? `"${after.strip.slice(0, 60)}" (${after.height} px), its link ${after.feed} px high` : "no strip"}${sum ? ` (${after.moved.map((m) => m.what).join(" | ")})` : ""}`);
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
    // the same with a part, which has fewer pages than the manga in the feed
    const Q = `?part=${partOf(PUBLIC)}`;
    const count = () => tab.evaluate(() => /Page \d+ of \d+/.exec(document.querySelector("header").textContent)?.[0]);
    heard = [];
    await tab.goto(`${WEB.origin}/m/${PUBLIC}${Q}`);
    await drawn(tab, 1);
    await next(tab);
    await drawn(tab, 2);
    const read = [at(), await count()];
    const ofTheOther = () => heard.filter((r) => r.fromBrowser && r.url.startsWith(`/editions/${editionOf(PUBLIC)}`)).length;
    let others = ofTheOther();
    back = await toFeedAndBack(); // the feed shows that one
    heard = [];
    await tab.reload();
    await drawn(tab, 2);
    others += ofTheOther();
    check(read.join() === `/m/${PUBLIC}/2${Q},Page 2 of ${PART_PAGES}` && back === read.join(", ") && [at(), await count()].join() === read.join() && !others, `the address keeps the part while the pages turn, on Back and on a reload (${read.join(", ").replace(partOf(PUBLIC), "{part}")}), and no page of another part was asked for`);
    await tab.goto(`${WEB.origin}/m/${PUBLIC}?part=${partOf(PRIVATE)}`);
    await drawn(tab, 1);
    check((await count()) === `Page 1 of ${pages.length}`, `a part of another manga is as none: ${await count()}`);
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

  async menu() {
    const on = sharingIsOn();
    for (const [who, cookie, path, has] of [
      ["a guest reads a public manga", "", `/m/${PUBLIC}`, true],
      ["a guest reads with a secret link", "", `/s/${LINK}`, false],
      ["the maker opens their secret link", MAKER, `/s/${LINK}`, false],
      ["the maker reads a private manga", MAKER, `/m/${OWN}`, true],
      ["a guest in the feed", "", "/feed", true],
      ["a guest on a book page", "", `/books/${PUBLIC}`, true],
      ["the maker on the page of a private manga", MAKER, `/books/${OWN}`, true],
      ["the maker on the page of a manga with no first page", MAKER, `/books/${UNDRAWN}`, false],
    ]) {
      const { ctx, tab } = await open({ cookie });
      await tab.goto(WEB.origin + path);
      await tab.waitForFunction(() => [...document.querySelectorAll("div")].some((d) => d.shadowRoot?.querySelector("svg")) || /pages/i.test(document.querySelector("main")?.textContent ?? ""));
      await quiet(tab);
      const count = await shareButton(tab).count();
      check(count === (on && has ? 1 : 0), `${who}: ${count ? "a" : "no"} Share button`);
      await ctx.close();
    }
    if (!on) return info("this build has FEATURES.share off: there is no menu to look at");

    // ---- how it is loaded
    for (const [path, width] of [["/feed", 1440], [`/m/${PUBLIC}/3`, 390], [`/books/${PUBLIC}`, 1440]]) {
      for (const sign of ["hover", "focus", "press"]) {
        if (width < 700 && sign === "hover") continue;
        const { ctx, tab, seen } = await open({ width });
        await tab.goto(WEB.origin + path);
        await shareButton(tab).waitFor();
        await quiet(tab);
        const files = () => new Set(seen.requests.filter((q) => !q.wire && q.about.type === "Script").map((q) => q.about.url)).size;
        const before = files();
        heard = [];
        if (sign === "press") await shareButton(tab).click();
        else await shareButton(tab)[sign]();
        await tab.waitForTimeout(500);
        const after = files();
        if (sign !== "press") await shareButton(tab).click();
        await menu(tab).waitFor();
        await quiet(tab);
        const asked = heard.filter((q) => !q.url.startsWith("/cards/")).map((q) => q.url);
        check(after > before && files() === after && !asked.length, `${path.replace(PUBLIC, "{book}")}: the menu (${after - before} file) comes with the ${sign}, not before, and opening it asks the API for the picture alone${asked.length ? `, but also ${asked[0]}` : ""}`);
        await ctx.close();
      }
    }
    {
      const { ctx, tab } = await open();
      await tab.goto(`${WEB.origin}/feed`);
      await shareButton(tab).waitFor();
      await quiet(tab);
      await ctx.setOffline(true);
      await moved(tab);
      await shareButton(tab).click();
      const says = tab.getByRole("alert").filter({ hasText: "could not be loaded" });
      await says.waitFor();
      const [box, stays] = [await says.boundingBox(), await moved(tab)];
      await ctx.setOffline(false);
      await shareButton(tab).click();
      await menu(tab).waitFor();
      check(box.x >= 0 && box.x + box.width <= 1440 && box.y >= 0 && !stays.length, "the menu that does not come: words by the button, nothing moves, and the next press opens it");
      await ctx.close();
    }

    // ---- what it shares
    const { ctx, tab, seen } = await open({ motion: "no-preference" });
    await tab.goto(`${WEB.origin}/m/${PUBLIC}/3`);
    await drawn(tab, 3);
    await quiet(tab);
    cards = { takes: 1200, status: 200 };
    await openMenu(tab);
    const face = () =>
      tab.evaluate(() => {
        const box = document.querySelector("[data-account-modal]");
        const img = box.querySelector("img");
        return { link: box.querySelector("input[readonly]")?.value, picture: img && new URL(img.src).pathname + new URL(img.src).search, here: !!img?.naturalWidth && getComputedStyle(img).opacity === "1", height: Math.round(box.getBoundingClientRect().height), places: [...box.querySelectorAll("a")].map((a) => [a.textContent, a.href, a.target, a.rel]) };
      });
    const early = await face();
    await moved(tab);
    await tab.waitForTimeout(1700);
    const late = await face();
    check(!early.here && late.here && early.height === late.height && !(await moved(tab)).length && late.picture === `/cards/m/${PUBLIC}/3.png?part=${editionOf(PUBLIC)}`, `a picture that takes a while: its place is held (${early.height} and ${late.height} px), and it is the one of the page on the screen`);
    const [url, title] = [`${WEB.origin}/m/${PUBLIC}/3?part=${editionOf(PUBLIC)}`, `${TITLE}, page 3`].map(encodeURIComponent);
    const wanted = [["WhatsApp", `https://wa.me/?text=${title}%0A${url}`], ["X", `https://x.com/intent/post?text=${title}&url=${url}`], ["Telegram", `https://t.me/share/url?url=${url}&text=${title}`], ["Email", `mailto:?subject=${title}&body=${url}`]];
    const wrong = wanted.filter(([name, href], i) => JSON.stringify(late.places[i]) !== JSON.stringify([name, href, name === "Email" ? "" : "_blank", "noopener noreferrer"]));
    check(late.link === decodeURIComponent(url) && late.places.length === 4 && !wrong.length, `the link is ${late.link.replace(PUBLIC, "{book}").replace(editionOf(PUBLIC), "{part}")}, and the four places have it whole: three in a window of their own that is not told where from, and Email in none, for a mail program leaves that one empty${wrong.length ? ` (not ${JSON.stringify(late.places)})` : ""}`);
    cards = { takes: 0, status: 200 };
    await tab.getByRole("radio", { name: "Whole manga" }).check();
    await tab.waitForTimeout(400);
    const whole = await face();
    check(whole.link === `${WEB.origin}/m/${PUBLIC}?part=${editionOf(PUBLIC)}` && whole.picture === `/cards/m/${PUBLIC}.png?part=${editionOf(PUBLIC)}` && whole.height === late.height && !(await moved(tab)).length, `Whole manga: ${whole.link.replace(PUBLIC, "{book}").replace(editionOf(PUBLIC), "{part}")} and its picture, and nothing moves`);
    await tab.getByRole("radio", { name: "This page (page 3)" }).check();
    await inMenu(tab, "[data-share=copy]").click();
    await tab.getByText("SNAP!").waitFor();
    const copied = await tab.evaluate(async () => [await navigator.clipboard.readText(), [...document.querySelectorAll("[data-account-modal] [role=status]")].map((e) => e.textContent).join(""), [...document.querySelectorAll("[data-account-modal] span")].filter((e) => !e.childElementCount && e.textContent === "SNAP!").every((e) => e.closest("[aria-hidden=true]"))]);
    const still = await moved(tab);
    check(copied[0] === decodeURIComponent(url) && copied[1] === "Link copied." && copied[2] && !still.length, `copied: the clipboard has ${copied[0].replace(PUBLIC, "{book}").replace(editionOf(PUBLIC), "{part}")}, a screen reader hears "${copied[1]}" and not SNAP!, and nothing moves${still.length ? `, but ${still[0]}` : ""}`);
    const heardAgain = await tab.evaluate(async () => {
      const said = [];
      const region = [...document.querySelectorAll("[data-account-modal] [role=status]")].find((e) => e.textContent === "Link copied.");
      new MutationObserver(() => region.textContent && said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
      for (let i = 0; i < 2; i++) {
        document.querySelector("[data-account-modal] [data-share=copy]").click();
        await new Promise((r) => setTimeout(r, 300));
      }
      return said;
    });
    check(heardAgain.length === 2 && !(await moved(tab)).length, `copied twice more while it still says so: a screen reader hears it ${heardAgain.length} times more`);
    await tab.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("no"))));
    await tab.waitForTimeout(2600);
    await inMenu(tab, "[data-share=copy]").click();
    await inMenu(tab, "[role=alert]").waitFor();
    const marked = await tab.evaluate(() => { const f = document.activeElement; return f.value?.slice(f.selectionStart, f.selectionEnd); });
    check(marked === decodeURIComponent(url) && !(await moved(tab)).length, `the browser refuses to copy: "${await inMenu(tab, "[role=alert]").textContent()}", the whole link is marked, and nothing moves`);
    for (const status of [404, 422, 503]) {
      cards = { takes: 0, status };
      await tab.reload(); // or the browser shows the picture that it has
      await drawn(tab, 3);
      await quiet(tab);
      await moved(tab);
      await openMenu(tab);
      await tab.waitForTimeout(400);
      const place = await tab.evaluate(() => {
        const figure = document.querySelector("[data-account-modal] figure");
        return { broken: figure.querySelectorAll("img").length, says: figure.querySelector("div p")?.textContent, page: [...figure.querySelectorAll("div")].some((d) => d.shadowRoot?.querySelector("svg")), height: Math.round(figure.getBoundingClientRect().height), link: !!document.querySelector("[data-account-modal] input[readonly]").value };
      });
      const shifts = await moved(tab);
      await tab.screenshot({ path: join(OUT, `no-picture-${status}.png`) });
      check(!place.broken && !place.page && place.says === "The chat may show no picture now." && place.link && !shifts.length, `the picture answers ${status}: "${place.says ?? "nothing"}" in its place, ${place.page ? "a page" : "no page"} that the chat would not show, and the link is there${place.broken || shifts.length ? ` (${place.broken} broken, ${shifts})` : ""}`);
    }
    cards = { takes: 0, status: 200 };
    const others = seen.requests.filter((q) => !q.wire && /^https?:/.test(q.about.url) && ![WEB.origin, API.origin].includes(new URL(q.about.url).origin));
    check(!others.length, `nobody but the site was asked for anything${others.length ? `, but ${others[0].about.url}` : ""}`);
    await ctx.close();

    // ---- the part that is on the screen
    for (const [name, path, wants] of [
      ["the reader, another part than the one in the feed", `/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`, `/m/${PUBLIC}/3?part=${partOf(PUBLIC)}`],
      ["the reader, a part that does not count", `/m/${PUBLIC}/3?part=${partOf(PRIVATE)}`, `/m/${PUBLIC}/3?part=${editionOf(PUBLIC)}`],
      ["the reader at its old address", `/books/${PUBLIC}/read?edition=${partOf(PUBLIC)}&page=2`, `/m/${PUBLIC}/2?part=${partOf(PUBLIC)}`],
      ["the reader, a newer part that has no first page yet", `/books/${REDRAWN}/read?edition=${NEWER}`, `/m/${REDRAWN}?part=${editionOf(REDRAWN)}`],
      ["the feed", `/feed?book=${PUBLIC}`, `/m/${PUBLIC}?part=${editionOf(PUBLIC)}`],
      ["the book page", `/books/${PUBLIC}`, `/m/${PUBLIC}?part=${editionOf(PUBLIC)}`],
    ]) {
      const { ctx, tab } = await open();
      await tab.goto(WEB.origin + path);
      await shareButton(tab).waitFor();
      await quiet(tab);
      await openMenu(tab);
      await tab.waitForTimeout(400);
      const got = await tab.evaluate(() => {
        const box = document.querySelector("[data-account-modal]");
        const img = box.querySelector("img");
        return { link: box.querySelector("input[readonly]").value.replace(location.origin, ""), picture: img && img.src, places: [...box.querySelectorAll("a[href]")].map((a) => decodeURIComponent(a.href)) };
      });
      // what a chat makes of the link: the picture that its page names
      const tags = tagsOf((await ask(got.link)).body);
      check(got.link === wants && got.places.length === 4 && got.places.every((to) => to.includes(WEB.origin + wants)) && got.picture === tags["og:image"] && tags["og:url"] === WEB.origin + wants, `${name}: the link and the four places name the part (${got.link.replace(/[0-9a-f]{24}/, "{book}").replace(partOf(PUBLIC), "{the other part}").replace(NEWER, "{the newer part}").replace(/[0-9a-f]{24}/, "{the part in the feed}")}), and the picture in the menu is the one that a chat gets`);
      await ctx.close();
    }

    // ---- a menu over the feed: keys, wheel and finger are the menu's
    for (const width of [1440, 390]) {
      const { ctx, tab } = await open({ width });
      await tab.goto(`${WEB.origin}/feed?book=${PUBLIC}&page=2`);
      await shareButton(tab).waitFor();
      await quiet(tab);
      const at = () => tab.evaluate(() => [location.search, document.querySelector("article:not([inert]) [role=group]")?.getAttribute("aria-label"), Math.round(document.querySelector("[data-slot]").parentElement.scrollTop), document.querySelector("[data-account-modal] input[readonly]")?.value].join(" "));
      await openMenu(tab);
      const from = await at();
      for (const focus of ["dialog", "[data-share=copy]"]) {
        await (focus === "dialog" ? menu(tab) : inMenu(tab, focus)).focus();
        for (const key of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "PageDown", "PageUp", "End", "Home"]) await tab.keyboard.press(key);
      }
      for (const [x, y] of [[width / 2, 20], [width / 2, 500]]) {
        if (width > 700) {
          await tab.mouse.move(x, y);
          for (const [dx, dy] of [[0, 600], [0, -300], [400, 0]]) await tab.mouse.wheel(dx, dy);
        } else {
          const cdp = await ctx.newCDPSession(tab);
          for (const [dx, dy] of [[0, -300], [-160, 0]]) {
            await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y + 320 > 844 ? y + 300 : y + 320 }] });
            for (let k = 1; k <= 6; k++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * k) / 6, y: (y + 320 > 844 ? y + 300 : y + 320) + (dy * k) / 6 }] });
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          }
        }
      }
      await tab.waitForTimeout(700);
      const to = await at();
      check(from === to, `the feed at ${width}: no key, ${width > 700 ? "wheel" : "finger"} on the menu or beside it turns the page or the manga under it${from === to ? "" : ` (${from}, then ${to})`}`);
      const order = [];
      await menu(tab).focus();
      for (let i = 0; i < 14; i++) {
        await tab.keyboard.press("Tab");
        order.push(await tab.evaluate(() => { const a = document.activeElement; return a.closest("[data-account-modal]") ? a.getAttribute("aria-label") || a.textContent || a.name : "OUTSIDE"; }));
      }
      check(!order.includes("OUTSIDE") && order.indexOf(order[0], 1) > 5, `Tab goes round in the menu: ${order.slice(0, order.indexOf(order[0], 1)).join(", ")}`);
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      const back = await tab.evaluate(() => document.activeElement.getAttribute("aria-label"));
      await tab.keyboard.press("ArrowRight");
      await tab.waitForTimeout(500);
      check(back === "Share" && /Page 3 of/.test(await at()), `Escape closes it, the focus is on ${back} again, and the keys are the feed's again`);
      await ctx.close();
    }

    // ---- over a volume of the shelf
    {
      const { ctx, tab } = await open({ cookie: MAKER });
      await tab.goto(`${WEB.origin}/shelf`);
      await tab.locator(`[data-stop="${OWN}"]`).click();
      await tab.locator("[data-actions]").waitFor();
      await tab.waitForTimeout(700);
      await openMenu(tab, "[data-share=make]");
      await tab.keyboard.press("Shift+Tab");
      const inside = await tab.evaluate(() => !!document.activeElement.closest("[data-account-modal]"));
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      const there = [await tab.locator("[data-actions]").count(), await tab.evaluate(() => document.activeElement.getAttribute("aria-label"))];
      await tab.keyboard.press("Escape");
      await tab.locator("[data-actions]").waitFor({ state: "detached" });
      check(inside && there[0] === 1 && there[1] === "Share", "over a volume of the shelf: Tab stays in the menu, Escape closes the menu and leaves the volume out, and the next one puts it back");
      await ctx.close();
    }

    // ---- the secret link
    const leaks = [];
    for (const width of [1440, 390]) {
      const { ctx, tab, seen } = await open({ width, cookie: MAKER });
      const kept = async (where) => {
        const now = await tab.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href, document.cookie]));
        if (/mAde_/.test(now)) leaks.push(`${where}: ${now}`);
      };
      const asked = () => heard.filter((q) => q.method === "POST").length;
      const link = () => tab.evaluate(() => document.querySelector("[data-account-modal] input[readonly]:not([inert] *)")?.value ?? null);
      made = null;
      await tab.goto(`${WEB.origin}/books/${OWN}`);
      await shareButton(tab).waitFor();
      await quiet(tab);
      heard = [];
      await moved(tab);
      await openMenu(tab, "[data-share=make]");
      const none = [asked(), await link(), (await moved(tab)).length];
      const words = (await menu(tab).innerText()).replace(/\s+/g, " ");
      check(words.includes("Only you, the site owner and people with this link can read it.") && words.includes("There is no link yet, so only you and the site owner can open it."), "it says who can read it, with the site owner, with a link and without one");
      check(none.join() === "0,,0" && (await inMenu(tab, "[type=radio]").count()) === 0, `at ${width}, a private manga: opening the menu makes no link, and there is no "This page"`);
      await inMenu(tab, "[data-share=make]").dblclick();
      await inMenu(tab, "[data-share=copy]").waitFor();
      const first = await link();
      const focus = () => tab.evaluate(() => document.activeElement.getAttribute("data-share"));
      check(asked() === 1 && first === `${WEB.origin}/s/${made}?part=${editionOf(OWN)}` && (await focus()) === "copy" && !(await moved(tab)).length, "a press makes one, a second press in the same moment none; the focus is on Copy link, and nothing moves");
      await kept("made");
      const out = await tab.evaluate(() => { const box = document.querySelector("[data-account-modal]"); return { preview: box.querySelector("figcaption").innerText.split("\n")[0], places: [...box.querySelectorAll("a[href]")].filter((a) => !a.closest("[inert]")).map((a) => a.href), all: decodeURIComponent(box.innerHTML) }; });
      const titles = out.places.map((to) => { const q = new URL(to).searchParams; return q.get("subject") ?? q.get("text").split("\n")[0]; });
      check(out.preview === "Untitled book" && titles.length === 4 && titles.every((t) => t === "Untitled book") && !/papers final/.test(out.all), `its PDF names no title: the preview and the ${titles.length} places say "${out.preview}", as others read it, and not the name of the file`);
      await inMenu(tab, "[data-share=off]").click();
      const question = await tab.evaluate(() => { const words = [...document.querySelectorAll("[data-account-modal] p")].find((p) => /^Turning it off breaks/.test(p.textContent) && !p.closest("[inert]")); const r = words.getBoundingClientRect(); return r.bottom <= innerHeight && r.top > 0; });
      check(question && asked() === 1 && (await focus()) === "keep" && !(await moved(tab)).length, "Turn off this link asks first, with what it breaks in view, and the focus is on the harmless answer");
      await inMenu(tab, "[data-share=yes]").click();
      await inMenu(tab, "[data-share=make]").waitFor();
      const off = [asked(), made, await link(), await focus(), (await moved(tab)).join()];
      check(off.join("|") === "2|||make|", `it is off: no link is shown any more, the focus is on Make, and nothing moves${off.join("|") === "2|||make|" ? "" : ` (${off.join(" | ")})`}`);
      // answers that do not come, or say no
      press = "lost";
      await inMenu(tab, "[data-share=make]").click();
      await inMenu(tab, "[data-share=copy]").waitFor().catch(async (e) => {
        info(`the menu says: ${(await menu(tab).innerText()).replace(/\s+/g, " ")}; asked ${heard.map((q) => `${q.method} ${q.url}`).join(", ")}`);
        throw e;
      });
      const second = await link();
      check(second === `${WEB.origin}/s/${made}?part=${editionOf(OWN)}` && second !== first, "the answer to Make is lost: the menu asks what is true, and shows the link that is on");
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      const beside = await tab.getByText("people with the link can read it").filter({ visible: true }).first().textContent();
      check(/^Private, only you/.test(beside), `beside Keep private: "${beside}"`);
      await openMenu(tab);
      press = "refused";
      await inMenu(tab, "[data-share=off]").click();
      await inMenu(tab, "[data-share=yes]").click();
      await inMenu(tab, "[role=alert]").waitFor();
      const [stands, jumped] = [await link(), await moved(tab)];
      check(stands === second && !jumped.length, `Turn off is refused: "${await inMenu(tab, "[role=alert]").textContent()}", and the link is there as before${stands === second ? "" : ` (it is ${stands})`}${jumped.length ? ` (moved: ${jumped.join()})` : ""}`);
      press = "lost";
      await inMenu(tab, "[data-share=off]").click();
      await inMenu(tab, "[data-share=yes]").click();
      await inMenu(tab, "[data-share=make]").waitFor();
      check(made === null && (await link()) === null, "the answer to Turn off is lost: the link that is dead is not shown");
      press = "public";
      await inMenu(tab, "[data-share=make]").click();
      await tab.getByText("Public: it also shows in the feed.").waitFor();
      check((await link()) === `${WEB.origin}/m/${OWN}?part=${editionOf(OWN)}`, "it was made public in another tab: its normal link");
      await tab.keyboard.press("Escape");
      books[OWN].visibility = "private";
      await tab.reload();
      await openMenu(tab, "[data-share=make]");
      press = "done";
      signedOut = true;
      await inMenu(tab, "[data-share=make]").click();
      await inMenu(tab, "[role=alert]").waitFor();
      check((await link()) === null, `the session has ended: "${await inMenu(tab, "[role=alert]").textContent()}"`);
      signedOut = false;
      await tab.reload();
      await openMenu(tab, "[data-share=make]");
      press = "removed";
      const was = books[OWN];
      await inMenu(tab, "[data-share=make]").click();
      await inMenu(tab, "[role=alert]").waitFor();
      check((await link()) === null, `it was removed in another tab: "${await inMenu(tab, "[role=alert]").textContent()}"`);
      books[OWN] = was;
      press = "done";
      await kept("at the end");
      for (const q of seen.requests) {
        if (/mAde_/.test(q.about.url)) leaks.push(`the address ${q.about.url}`);
        for (const [name, value] of Object.entries(q.headers)) if (/mAde_/.test(value) && !(name.toLowerCase() === "x-share-link" && q.about.url.startsWith(API.origin))) leaks.push(`${name} of ${q.about.url}`);
      }
      for (const line of seen.console) if (/mAde_/.test(line)) leaks.push(`the console: ${line}`);
      await ctx.close();
    }
    check(!leaks.length && !/mAde_/.test(webSaid), `the link is in no address, header (but the API's own), storage, history or console line${leaks.length ? `: ${leaks.slice(0, 3).join(" | ")}` : ""}`);

    // ---- the manga or its link changes while the menu is open
    const PUBLIC_WORDS = "it also shows in the feed";
    /** What the menu offers now. */
    const offers = async (tab) => {
      const [words, link] = await tab.evaluate(() => { const box = document.querySelector("[data-account-modal]"); return [box?.innerText.replace(/\s+/g, " ") ?? "", box?.querySelector("input[readonly]:not([inert] *)")?.value ?? ""]; });
      return [words.includes(PUBLIC_WORDS) && "Public", link.replace(WEB.origin, "").replace(`?part=${editionOf(OWN)}`, "?part").replace(OWN, "{book}").replace(/mAde_\w+/, "{link}"), /Make a secret link/.test(words) && "Make"].filter(Boolean).join(" ") || "nothing";
    };
    const theSwitch = (tab) => tab.locator("[data-keep-private] input:visible");
    /** The page of the manga, or its volume on the shelf. */
    const openAt = async (where, visibility) => {
      books[OWN].visibility = visibility;
      const { ctx, tab } = await open({ cookie: MAKER });
      await tab.goto(`${WEB.origin}/${where === "shelf" ? "shelf" : `books/${OWN}`}`);
      if (where === "shelf") {
        await tab.locator(`[data-stop="${OWN}"]`).click();
        await tab.locator("[data-actions]").waitFor();
        await tab.waitForTimeout(700);
      }
      await shareButton(tab).waitFor();
      await quiet(tab);
      return { ctx, tab };
    };
    press = "done";
    // ---- beside Keep private, while nobody knows whether a link is on
    for (const [how, width] of [["late", 1440], ["late", 390], ["never", 1440], ["never", 390]]) {
      made = "mAde_9".padEnd(43, "x");
      books[OWN].visibility = "private";
      let come;
      bookTakes = how === "late" ? new Promise((done) => (come = done)) : 0;
      bookFails = how === "never";
      const { ctx, tab } = await open({ width, cookie: MAKER });
      await tab.goto(`${WEB.origin}/shelf`);
      await tab.locator(`[data-stop="${OWN}"]`).click();
      await tab.locator("[data-actions]").waitFor();
      await tab.waitForTimeout(700);
      const line = async () => (await tab.locator("[data-keep-private] [class*=KeepPrivate_line]:visible").first().textContent()).trim();
      const early = await line();
      await moved(tab);
      come?.();
      await tab.waitForTimeout(500);
      const late = await line();
      const jumps = await moved(tab);
      check(early === "Private. It does not show in the feed." && late === (how === "late" ? "Private, only you, the site owner and people with the link can read it" : early) && !jumps.length, `a volume of the shelf at ${width}, with a link that is on, and the answer comes ${how}: "${early}"${late === early ? ", and it stays so" : `, then "${late}"`}${jumps.length ? `, but it moves: ${jumps[0]}` : ""}`);
      bookTakes = 0;
      bookFails = false;
      await ctx.close();
    }
    made = null;
    for (const [where, from, to, slow, ends, wants] of [
      ["book page", "public", "private", ["visibility"], "done", ["nothing", "Make"]],
      ["shelf", "public", "private", ["visibility", "list"], "done", ["nothing", "Make"]],
      ["shelf", "public", "private", ["list"], "done", ["Make", "Make"]],
      ["book page", "public", "private", ["visibility"], "refused", ["nothing", "Public /m/{book}?part"]],
      ["book page", "private", "public", ["visibility"], "done", ["nothing", "Public /m/{book}?part"]],
    ]) {
      const { ctx, tab } = await openAt(where, from);
      let letGo;
      const held = new Promise((done) => (letGo = done));
      takes = { link: 150, visibility: 0, list: 0, ...Object.fromEntries(slow.map((what) => [what, held])) };
      press = ends;
      await moved(tab);
      await theSwitch(tab).click({ force: true });
      await tab.waitForTimeout(400);
      await shareButton(tab).click();
      await menu(tab).waitFor();
      await tab.waitForTimeout(500);
      const early = await offers(tab);
      letGo();
      await tab.waitForTimeout(1500);
      const late = await offers(tab);
      check(early === wants[0] && late === wants[1], `${where}, Keep private from ${from} to ${to}${ends === "done" ? "" : `, ${ends}`}: Share pressed before the answer (${slow.join(", ")}) offers ${early}, and after it ${late}`);
      takes = { link: 150, visibility: 0, list: 0 };
      press = "done";
      await ctx.close();
    }
    {
      made = "mAde_1".padEnd(43, "x");
      const { ctx, tab } = await openAt("book page", "private");
      await openMenu(tab);
      takes = { ...takes, link: 1500 };
      press = "refused";
      await inMenu(tab, "[data-share=off]").click();
      await inMenu(tab, "[data-share=yes]").click();
      await tab.keyboard.press("Escape");
      await tab.mouse.click(5, 450); // beside it
      await menu(tab).getByRole("button", { name: "Close" }).click({ force: true });
      await tab.waitForTimeout(500);
      const stays = [await menu(tab).count(), await inMenu(tab, "[data-share=yes]").textContent()];
      await inMenu(tab, "[role=alert]").waitFor();
      const says = await inMenu(tab, "[role=alert]").textContent();
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      check(stays.join() === "1,Turning it off" && says === "The link is still on. Try again.", `while the link is being turned off Escape, Close and a press beside the menu do nothing ("${stays[1]}"); it is refused: "${says}", and then Escape closes it`);
      takes = { ...takes, link: 150 };
      press = "done";

      // the server takes 13 seconds: nobody is kept in the menu for so long
      await openMenu(tab);
      takes = { ...takes, link: 13_000 };
      await moved(tab); // the page behind may still have been coming in
      await inMenu(tab, "[data-share=off]").click();
      await inMenu(tab, "[data-share=yes]").click();
      const pressed = Date.now();
      await tab.waitForTimeout(8000);
      await tab.keyboard.press("Escape");
      const held = await menu(tab).count();
      await inMenu(tab, "[role=alert]").waitFor();
      const waited = Date.now() - pressed;
      const unsure = [await inMenu(tab, "[role=alert]").textContent(), await tab.evaluate(() => document.activeElement.getAttribute("data-share")), (await moved(tab)).join()];
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      await openMenu(tab, "[role=alert]"); // the link is on still, and is being turned off
      const again = [await offers(tab), await inMenu(tab, "[role=alert]").textContent()];
      await inMenu(tab, "[data-share=make]").waitFor();
      check(held === 1 && waited > 9000 && waited < 11_500 && unsure.join("|") === "We can't tell yet if the link is off.|again|", `Turn off is not answered: after ${(waited / 1000).toFixed(1)} s the menu says "${unsure[0]}", the focus is on ${unsure[1]}, nothing moves${unsure[2] && ` (${unsure[2]})`}, and it can be closed`);
      check(!again[0].startsWith("/s/") && again[1] === unsure[0] && (await offers(tab)) === "Make", `opened again meanwhile it offers ${again[0]} ("${again[1]}"), and when the answer is there ${await offers(tab)}`);
      takes = { ...takes, link: 150 };
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      made = "mAde_2".padEnd(43, "x");

      // turned off in another window
      await openMenu(tab);
      const before = await offers(tab);
      made = null;
      heard = [];
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await inMenu(tab, "[data-share=make]").waitFor();
      const [after, focus] = [await offers(tab), await tab.evaluate(() => document.activeElement.getAttribute("data-share") ?? document.activeElement.getAttribute("role"))];
      check(before === "/s/{link}?part" && after === "Make" && ["make", "dialog"].includes(focus), `the link is turned off in another window; back in this one the menu offers ${after}, and the focus is on ${focus}`);
      await ctx.close();
    }
    for (const [where, path] of [["the book page", `/books/${OWN}`], ["the reader", `/m/${OWN}`], ["a volume of the shelf", "/shelf"]]) {
      made = null;
      const { ctx, tab } = where === "a volume of the shelf" ? await openAt("shelf", "private") : await open({ cookie: MAKER });
      if (path !== "/shelf") await tab.goto(WEB.origin + path);
      await openMenu(tab, "[data-share=make]");
      signedOut = true;
      await inMenu(tab, "[data-share=make]").click();
      await inMenu(tab, "[role=alert]").waitFor();
      await tab.keyboard.press("Escape");
      await menu(tab).waitFor({ state: "detached" });
      await quiet(tab);
      await tab.waitForTimeout(600);
      const has = await tab.evaluate(() => { const a = document.activeElement; return { on: a.nodeName, words: (a.getAttribute("aria-label") ?? a.innerText).replace(/\s+/g, " ").slice(0, 60) }; });
      check(has.on !== "BODY", `${where}: not signed in any more, and the menu is closed: the focus is on ${has.on} "${has.words}"`);
      signedOut = false;
      await ctx.close();
    }

    {
      const { ctx, tab } = await open({ cookie: MAKER });
      await tab.goto(`${WEB.origin}/feed`);
      await openMenu(tab);
      const places = (await inMenu(tab, "a[href]").evaluateAll((all) => all.map((a) => decodeURIComponent(a.href)))).map((to) => to.replace(`?part=${editionOf(PUBLIC)}`, "?part").replace(PUBLIC, "{book}").replace(WEB.origin, ""));
      const says = await tab.locator("[data-account-modal] figcaption").innerText();
      check(places.join(" ") === "https://wa.me/?text=/m/{book}?part https://x.com/intent/post?url=/m/{book}?part https://t.me/share/url?url=/m/{book}?part mailto:?body=/m/{book}?part" && !says.includes(TITLE), "one's own card in the feed, and the server does not say which title others read: the link alone goes out, and the preview has no title");
      await ctx.close();
    }

    // ---- the browser refuses to copy, on low screens
    for (const [width, height, doubled] of [[360, 640, true], [390, 844, true], [320, 480], [844, 390]]) {
      const { ctx, tab } = await open({ width, height });
      await tab.goto(`${WEB.origin}/m/${PUBLIC}/3`);
      await shareButton(tab).waitFor();
      await quiet(tab);
      if (doubled) await tab.addStyleTag({ content: "html{-webkit-text-size-adjust:200%;text-size-adjust:200%}" });
      if (doubled) await tab.waitForTimeout(400);
      await openMenu(tab);
      await tab.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("no"))));
      await inMenu(tab, "[data-share=copy]").click();
      await inMenu(tab, "[role=alert]").waitFor();
      await tab.waitForTimeout(150);
      const cut = await tab.evaluate(() => {
        const box = document.querySelector("[data-account-modal] [role=alert]").getBoundingClientRect();
        const room = document.querySelector("[data-account-modal] [role=alert]").closest("[class*=ShareMenu_body]").getBoundingClientRect();
        const field = document.querySelector("[data-account-modal] input[readonly]").getBoundingClientRect();
        return { above: Math.round(room.top - box.top), below: Math.round(box.bottom - Math.min(room.bottom, innerHeight)), field: Math.round(field.bottom - Math.min(room.bottom, innerHeight)), high: Math.round(box.height) };
      });
      await tab.screenshot({ path: join(OUT, `refused-${width}x${height}${doubled ? "-doubled" : ""}.png`) });
      check(cut.above <= 0 && cut.below <= 0, `the browser refuses to copy at ${width}x${height}${doubled ? ", doubled text" : ""}: its words (${cut.high} px) are whole${cut.above > 0 ? `, but ${cut.above} px are behind the head` : ""}${cut.below > 0 ? `, but ${cut.below} px are below the edge` : ""}${cut.field > 0 ? "; the link itself is further down" : ", and so is the link"}`);
      await ctx.close();
    }
    books[OWN].visibility = "private";

    // ---- every size: what can be pressed is whole, large enough and alone
    /** Brings each control of the menu into view: is it whole, 44 px, under nothing, and does the menu scroll sideways? */
    const reach = (tab) =>
      tab.evaluate(async () => {
        const box = document.querySelector("[data-account-modal]");
        const bad = [];
        for (const el of box.querySelectorAll("a[href], button, input[type=radio], input[readonly]")) {
          if (el.closest("[inert]")) continue;
          el.scrollIntoView({ block: "nearest" });
          await new Promise(requestAnimationFrame);
          const at = el.closest("label") ?? el;
          const r = at.getBoundingClientRect();
          const name = (el.getAttribute("aria-label") || el.textContent || el.closest("label")?.textContent || "").slice(0, 24);
          if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) bad.push(`${name} is cut off (${[r.left, r.top, r.right, r.bottom].map(Math.round)})`);
          if (Math.min(r.width, r.height) < 43.5) bad.push(`${name} is ${Math.round(r.width)}x${Math.round(r.height)}`);
          const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
          if (!at.contains(top) && !top?.closest("label")?.contains(el)) bad.push(`${name} is under ${top?.className || top?.nodeName}`);
          if (at.scrollWidth > at.clientWidth + 1 && !el.matches("input")) bad.push(`${name} does not fit in its button`);
        }
        const wide = [box, ...box.querySelectorAll("div")].filter((d) => !d.closest("[inert]") && d.getClientRects().length && d.scrollWidth > d.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(d).overflowX + getComputedStyle(d).overflowY));
        if (wide.length) bad.push("the menu scrolls sideways");
        const body = [...box.querySelectorAll("*")].filter((e) => !e.closest("[inert], [aria-hidden=true]") && e.getClientRects().length && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim().split(/\s+/).length > 4));
        for (const e of body) if (parseFloat(getComputedStyle(e).fontSize) < 14) bad.push(`"${e.textContent.slice(0, 20)}" is small`);
        return bad;
      });
    press = "done";
    for (const [width, height, doubled] of [[1440, 900], [1366, 650], [820, 1180], [720, 450], [390, 844], [390, 844, true], [360, 640], [360, 640, true], [320, 480], [844, 390], [844, 390, true], [667, 375]]) {
      const bad = [];
      for (const theme of doubled ? ["light"] : ["light", "dark"]) {
        for (const [name, cookie, path, link] of [["long", "", `/m/${TITLED[5].id}/3`, null], ["none", MAKER, `/books/${OWN}`, null], ["on", MAKER, `/books/${OWN}`, "mAde_0".padEnd(43, "x")]]) {
          made = link;
          const { ctx, tab } = await open({ width, height, theme, cookie });
          await tab.goto(WEB.origin + path);
          await shareButton(tab).waitFor();
          await quiet(tab);
          if (doubled) await tab.addStyleTag({ content: "html{-webkit-text-size-adjust:200%;text-size-adjust:200%}" });
          if (doubled) await tab.waitForTimeout(400); // the reader takes it in
          const opener = await shareButton(tab).boundingBox();
          if (!doubled && (Math.min(opener.width, opener.height) < 43.5 || opener.x < 0 || opener.x + opener.width > width)) bad.push(`${name}: the button is ${JSON.stringify(opener)}`);
          await moved(tab);
          await openMenu(tab, name === "none" ? "[data-share=make]" : "[data-share=copy]");
          await tab.waitForTimeout(150);
          await tab.screenshot({ path: join(OUT, `menu-${name}-${width}x${height}${doubled ? "-doubled" : ""}-${theme}.png`) });
          if (height < 480 && !doubled) {
            const { y, height: high } = await inMenu(tab, name === "none" ? "[data-share=make]" : "[data-share=copy]").boundingBox();
            if (y + high > height) bad.push(`${name}, ${theme}: the first button ends at ${Math.round(y + high)}, under the fold`);
          }
          bad.push(...(await reach(tab)).map((b) => `${name}, ${theme}: ${b}`), ...(await moved(tab)).map((m) => `${name}, ${theme}: moved ${m}`));
          await ctx.close();
        }
      }
      check(!bad.length, `${width}x${height}${doubled ? ", doubled text" : ""}: every control of the menu can be reached, is whole and at least 44 px${bad.length ? ` (${[...new Set(bad)].slice(0, 5).join("; ")})` : ""}`);
    }
    made = null;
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
