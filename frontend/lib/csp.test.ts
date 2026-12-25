import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hostsPolicy, policy } from "@/lib/csp";
import { PAIRS } from "@/lib/ownKey/pairs";

const N = "bm9uY2U=";
/** The directives of a policy, each with its sources. A directive that stands there twice fails: a browser reads only the first one. */
function read(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of text.split("; ")) {
    const [name, ...sources] = part.split(" ");
    expect(out, name).not.toHaveProperty(name);
    out[name] = sources;
  }
  return out;
}

describe("the policy in production", () => {
  it("is exactly this, with the API on an address of its own", () => {
    expect(policy({ nonce: N, api: "https://api.example.test/v1", dev: false })).toBe(
      "default-src 'none'; " +
        `script-src 'self' 'nonce-${N}' 'strict-dynamic'; ` +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' https://api.example.test blob: data:; " +
        "font-src 'self'; " +
        "connect-src 'self' https://api.example.test wss://api.example.test https://api.minimax.io/anthropic/v1/messages; " +
        "base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
    );
  });

  it("names no address of the API when the API is a path of the page's own: 'self' is that address, its socket too", () => {
    for (const api of ["/api", "/", ""]) {
      expect(policy({ nonce: N, api, dev: false })).toBe(
        "default-src 'none'; " +
          `script-src 'self' 'nonce-${N}' 'strict-dynamic'; ` +
          "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; " +
          "connect-src 'self' https://api.minimax.io/anthropic/v1/messages; " +
          "base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
      );
    }
  });

  it("allows the API's origin and never a path, a name or a password in its address", () => {
    const { "connect-src": connect, "img-src": img } = read(policy({ nonce: N, api: "https://name:word@site.example.test:8443/api?x=1#y", dev: false }));
    expect(connect).toEqual(["'self'", "https://site.example.test:8443", "wss://site.example.test:8443", "https://api.minimax.io/anthropic/v1/messages"]);
    expect(img).toEqual(["'self'", "https://site.example.test:8443", "blob:", "data:"]);
  });

  it("gives a plain http API a plain socket", () => {
    expect(read(policy({ nonce: N, api: "http://localhost:8000", dev: false }))["connect-src"]).toEqual(["'self'", "http://localhost:8000", "ws://localhost:8000", "https://api.minimax.io/anthropic/v1/messages"]);
  });

  it("refuses an address that is none, instead of a policy with a hole in it", () => {
    for (const api of ["https://a.example.test; script-src *", "https://*", "https://a.example.test *", "ftp://a.example.test", "a.example.test", "//a.example.test"]) {
      expect(() => policy({ nonce: N, api, dev: false }), api).toThrow();
    }
  });

  it("holds the exact address of every pair a person can draw with, and nothing else of its host", () => {
    const connect = read(policy({ nonce: N, api: "/api", dev: false }))["connect-src"];
    const addresses = Object.values(PAIRS).map((p) => p.url);
    expect(addresses.length).toBeGreaterThan(0);
    expect(connect).toEqual(["'self'", ...new Set(addresses)]);
    // Only such an address is one address: without a path it is the whole host, with a slash at its end all that lies under it, and a browser drops one with a "?".
    for (const address of addresses) expect(address).toMatch(/^https:\/\/[\w.-]+(?:\/[\w.-]+)+$/);
  });

  it("has no word that lets any script or any address in", () => {
    const text = policy({ nonce: N, api: "https://api.example.test", dev: false });
    expect(text).not.toMatch(/\*|'unsafe-eval'|'unsafe-hashes'|'wasm-unsafe-eval'|http:|ws:|https:(?!\/\/)|wss:(?!\/\/)/);
    expect(read(text)["script-src"]).not.toContain("'unsafe-inline'");
  });
});

describe("the second policy, of the hosts", () => {
  it("is the first one with other scripts, and no worker: nothing in it trusts what a script loads", () => {
    for (const api of ["/api", "https://api.example.test"]) {
      const { "script-src": scripts, "worker-src": workers, ...rest } = read(hostsPolicy({ api, dev: false }));
      const { "script-src": _nonce, ...first } = read(policy({ nonce: N, api, dev: false }));
      expect(scripts).toEqual(["'self'", "'unsafe-inline'"]);
      expect(workers).toEqual(["'none'"]);
      expect(rest).toEqual(first);
    }
    expect(read(hostsPolicy({ api: "/api", dev: true }))["script-src"]).toEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"]);
  });
});

describe("the policy in development", () => {
  it("adds eval and the dev server's socket, goes by our own address for scripts, and is the same in the rest", () => {
    const at = { nonce: N, api: "http://localhost:8000" };
    const { "script-src": scripts, "connect-src": connect, ...rest } = read(policy({ ...at, dev: true }));
    const { "script-src": _scripts, "connect-src": live, ...liveRest } = read(policy({ ...at, dev: false }));
    // Next's dev server puts no nonce on the script of a loading screen: with 'strict-dynamic' the browser would block it.
    expect(scripts).toEqual(["'self'", `'nonce-${N}'`, "'unsafe-eval'"]);
    expect(connect).toEqual([...live, "ws://localhost:*", "ws://127.0.0.1:*"]);
    expect(rest).toEqual(liveRest);
  });
});

// A script that wraps fetch, or a service worker, would see the request that carries a person's key. The policy cannot stop either one when it is
// our own code. scripts/look/csp-check.mjs asks the same of what a browser gets from a production build.
describe("nothing stands between the key and the provider", () => {
  const frontend = resolve(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return ["node_modules", ".next", "scripts", "testing"].includes(e.name) ? [] : files(path);
      return /\.([cm]?[jt]sx?|html)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
    });
  const WRAPS_FETCH = /\b(?:window|globalThis|self|global|top|parent)\s*(?:as\s+\w+\s*\)?\s*)?(?:\.\s*fetch|\[\s*["'`]fetch["'`]\s*\])\s*=(?!=)|(?<![\w.$])fetch\s*=(?![=>])|(?:defineProperty|defineProperties|assign|set)\(\s*(?:window|globalThis|self|global)\b[^)]*\bfetch\b|\b(?:Request|Headers|Response|XMLHttpRequest)\.prototype\b[^;\n]*=(?!=)/;
  const WORKER = /\bserviceWorker\b|\bimportScripts\b|\bnew\s+(?:Shared)?Worker\b|\bFetchEvent\b|workbox/;

  it("in the source of the site", () => {
    const all = files(frontend);
    expect(all.length).toBeGreaterThan(100);
    const hits = (re: RegExp) => all.filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => relative(frontend, f));
    expect(hits(WRAPS_FETCH)).toEqual([]);
    expect(hits(WORKER)).toEqual([]);
  });

  it("and the search knows the ways to do it", () => {
    for (const bad of ["window.fetch = mine", "globalThis.fetch=async()=>{}", 'window["fetch"] = f', "(window as any).fetch = f", "fetch = wrap(fetch)", 'Object.defineProperty(window, "fetch", {})', "Object.assign(globalThis, { fetch: f })", "XMLHttpRequest.prototype.send = f"]) expect(bad).toMatch(WRAPS_FETCH);
    for (const bad of ['navigator.serviceWorker.register("/sw.js")', "new Worker(url)", "new SharedWorker(url)", 'importScripts("a.js")']) expect(bad).toMatch(WORKER);
    for (const fine of ["const fetchImpl = fetch;", "fetchImpl = (...request) => fetch(...request)", "if (window.fetch === native)", "const response = await fetch(url)", "refetch = () => {}"]) expect(fine).not.toMatch(WRAPS_FETCH);
  });
});
