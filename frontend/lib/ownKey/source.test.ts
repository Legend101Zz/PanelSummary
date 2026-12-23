import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const here = __dirname;
const frontend = resolve(here, "../..");
const read = (file: string) => readFileSync(file, "utf8");
const parts = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

/** Every source file of the site, without what is installed or built. */
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return ["node_modules", ".next"].includes(e.name) ? [] : files(join(dir, e.name));
    return /\.(tsx?|[cm]?jsx?|json|html)$/.test(e.name) ? [join(dir, e.name)] : [];
  });
}

describe("the source of the code that reads a person's key", () => {
  it("is these four files", () => {
    expect(parts.sort()).toEqual(["keyStore.ts", "pairs.ts", "relayTab.ts", "testKey.ts"]);
  });

  it.each(["console", "localStorage", "sessionStorage", "document", "location", "history", "sendBeacon", "XMLHttpRequest", "postMessage", "BroadcastChannel", "eval", "Function("])("has no %s", (word) => {
    for (const f of parts) expect(read(join(here, f)), f).not.toContain(word);
  });

  it.each(["globalThis", "window", "self", "navigator", "cookieStore", "Image", "Worker"])("has no word %s: no other way out, and no place where another script finds the key", (word) => {
    for (const f of parts) expect(read(join(here, f)), f).not.toMatch(new RegExp(`\\b${word}\\b`));
  });

  it("sends nothing from the key store or the list of pairs", () => {
    for (const f of ["keyStore.ts", "pairs.ts"]) for (const word of ["fetch", "WebSocket", "http:", "import("]) expect(read(join(here, f)), `${f}: ${word}`).not.toContain(word);
  });

  it("lets exactly these eight fields of a request through", () => {
    const list = /const FIELDS = new Set\((\[[^\]]*\])\)/.exec(read(join(here, "relayTab.ts")))![1];
    expect(JSON.parse(list).sort()).toEqual(["max_tokens", "messages", "model", "output_config", "stream", "system", "thinking", "tools"]);
  });

  it("imports from this folder only", () => {
    for (const f of parts) {
      const from = [...read(join(here, f)).matchAll(/\bfrom\s*["']([^"']+)["']|\bimport\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? m[2]);
      for (const name of from) expect(name, f).toMatch(/^\.\/(pairs|relayTab)(\.ts)?$/);
      if (f === "pairs.ts") expect(from).toEqual([]);
    }
  });

  it("puts the key into a request in one place only", () => {
    const uses = parts.flatMap((f) => [...read(join(here, f)).matchAll(/\bauth\(|[aA]uthorization/g)].map((m) => `${f}: ${m[0]}`));
    expect(uses.sort()).toEqual(["pairs.ts: auth(", "pairs.ts: authorization", "relayTab.ts: auth("]);
  });

  it("is the only code of the site that opens ps-own-key", () => {
    const others = files(frontend).filter((f) => !f.startsWith(here) && read(f).includes("ps-own-key"));
    expect(others.map((f) => relative(frontend, f))).toEqual([]);
    expect(parts.filter((f) => read(join(here, f)).includes("ps-own-key"))).toEqual(["keyStore.ts"]);
  });

  it("runs in Node as it is, for the proof: pairs.ts and relayTab.ts", () => {
    const url = (f: string) => JSON.stringify(pathToFileURL(join(here, f)).href);
    const script = `const [r, p] = await Promise.all([import(${url("relayTab.ts")}), import(${url("pairs.ts")})]); console.log(typeof r.connectRelay, Object.keys(p.PAIRS).join());`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    expect(out.trim()).toBe("function minimax-flash");
  });
});
