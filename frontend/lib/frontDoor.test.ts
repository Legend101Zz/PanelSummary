// The way in (next.config.ts): `/` is no page. It sends a visitor to the feed, and a browser with a session cookie to the shelf.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../next.config";

const ROOT = join(__dirname, "..");
type Cookies = Record<string, string>;
/** Where `/` leads with these cookies: the first rule that matches, as Next reads them. */
async function wayIn(cookies: Cookies) {
  for (const rule of await config.redirects!()) {
    const lacks = (rule.missing ?? []).every((one) => one.type === "cookie" && !(one.key in cookies));
    if (rule.source === "/" && !rule.has && lacks) return rule;
  }
  return null;
}

describe("the way in", () => {
  it("a visitor goes to the feed, a browser with a session cookie to the shelf, on https and on this machine", async () => {
    expect((await wayIn({}))?.destination).toBe("/feed");
    expect((await wayIn({ theme: "dark" }))?.destination).toBe("/feed");
    for (const name of ["__Host-ps_session", "ps_session"]) expect((await wayIn({ [name]: "x" }))?.destination, name).toBe("/shelf");
  });
  it("only for now (307), and nothing may keep the answer: the same address leads elsewhere after a sign-in", async () => {
    for (const cookies of [{}, { ps_session: "x" }] as Cookies[]) expect(await wayIn(cookies)).toMatchObject({ permanent: false });
    const kept = (await config.headers!()).filter((rule) => rule.source === "/").flatMap((rule) => rule.headers);
    expect(kept).toEqual([{ key: "Cache-Control", value: "no-store" }]);
  });
  it("no other address is moved", async () => {
    expect((await config.redirects!()).map((rule) => rule.source)).toEqual(["/", "/"]);
  });
  it("the cookie has the two names that the server writes", () => {
    const sessions = readFileSync(join(ROOT, "../backend/app/sessions.py"), "utf8");
    expect(sessions).toContain('_cookie_name("ps_session")');
    expect(sessions).toMatch(/return f"__Host-\{\w+\}" if /);
  });
  it("no link and no move in the app goes to `/`: one that is fetched ahead would keep the answer of before a sign-in", () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
      });
    const files = ["app", "components", "lib"].flatMap((dir) => sources(join(ROOT, dir)));
    expect(files.length).toBeGreaterThan(100);
    const toRoot = /href=(?:"\/"|\{[^}\n]*"\/"[^}\n]*\})|(?:push|replace|assign)\("\/"\)|replaceState\([^\n]*"\/"\)|href: "\/"/;
    expect(files.filter((path) => toRoot.test(readFileSync(path, "utf8"))).map((path) => relative(ROOT, path))).toEqual([]);
  });
});
