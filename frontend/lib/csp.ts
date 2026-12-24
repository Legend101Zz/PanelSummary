import { PAIRS } from "@/lib/ownKey/pairs";

/**
 * The Content Security Policy of every page (middleware.ts sends it). A person's own model key lies in this browser: this policy keeps every foreign
 * script out, so that none is there to read it. It is no wall around a script that runs already: that one can load a script from any host ('strict-dynamic'
 * trusts it) and take along what it knows; hostsPolicy() closes that way. Others stay open, and what it knows can go out on each: it can leave the page for
 * another address (one that answers 204 leaves the page as it is, and nobody sees a thing), have an address fetched ahead by speculation rules (no sign
 * either), or use WebRTC. scripts/look/csp-check.mjs shows what is blocked and what is not.
 *
 * - `script-src`: only a script that carries this request's nonce runs, and what it loads itself. (A browser that knows 'strict-dynamic' ignores
 *   'self'; an old one goes by 'self' and the nonce.)
 * - `connect-src`: our own address, the API with its socket, and the exact address of each of PAIRS, so that a new pair can't be forgotten here. Not the
 *   pair's host: with a model key of their own, a stranger could have a person's key sent to another address there, an upload for example.
 * - `img-src`: pages of a PDF come from the API, the band on a spine is a blob: picture.
 *
 * `api` is API_URL (lib/api.ts): in development another origin than the page's, on the live site the page's own, written in full or as a path.
 * Then 'self' says it all: for a page on https it also means the socket (wss) on the same host.
 */
export function policy({ nonce, api, dev }: { nonce: string; api: string; dev: boolean }): string {
  const origins = apiOrigins(api);
  const pairs = new Set(Object.values(PAIRS).map((pair) => pair.url));
  // next dev builds its modules with eval, puts no nonce on the script of a loading screen (so 'self' must count there, and it does only without
  // 'strict-dynamic'), and tells the page of a change over a socket.
  const loaded = dev ? "'unsafe-eval'" : "'strict-dynamic'";
  const devSocket = dev ? ["ws://localhost:*", "ws://127.0.0.1:*"] : [];
  return [
    ["default-src", "'none'"],
    ["script-src", "'self'", `'nonce-${nonce}'`, loaded],
    ["style-src", "'self'", "'unsafe-inline'"],
    ["img-src", "'self'", ...origins.slice(0, 1), "blob:", "data:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'", ...origins, ...pairs, ...devSocket],
    ["base-uri", "'none'"],
    ["object-src", "'none'"],
    ["frame-ancestors", "'none'"],
    ["form-action", "'self'"],
  ]
    .map((directive) => directive.join(" "))
    .join("; ");
}

/**
 * A second policy, sent beside the first. A browser that gets two obeys both, so a script must have the nonce, or be loaded by one that has it, AND come
 * from our own address. The first alone can't say that: 'strict-dynamic' and the nonce, which every running script can read, let any host in. This one
 * knows hosts only. ('unsafe-inline' opens nothing here: the first policy still wants the nonce.) It also forbids every worker: we have none.
 */
export function hostsPolicy(from: { api: string; dev: boolean }): string {
  const scripts = ["script-src", "'self'", "'unsafe-inline'", ...(from.dev ? ["'unsafe-eval'"] : [])].join(" ");
  return `${policy({ ...from, nonce: "" }).replace(/script-src [^;]*/, scripts)}; worker-src 'none'`;
}

/** The API's origin and that of its socket; nothing when the API is a path of the page's own address. */
function apiOrigins(api: string): string[] {
  if (api === "" || /^\/(?!\/)/.test(api)) return [];
  const { protocol, host } = new URL(api);
  // "https://*" is a valid address for URL, and would let every host in.
  if (!/^https?:$/.test(protocol) || !/^[\w.-]+(:\d+)?$/.test(host)) throw new Error("NEXT_PUBLIC_API_URL must be a full http(s) address, or a path that begins with one slash.");
  return [`${protocol}//${host}`, `${protocol === "https:" ? "wss" : "ws"}://${host}`];
}
