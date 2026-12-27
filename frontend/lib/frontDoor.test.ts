// The way in (app/route.ts): `/` is no page. It sends a visitor to the feed, and a browser with a session cookie to the shelf.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET } from "@/app/route";
import config from "../next.config";

const ROOT = join(__dirname, "..");
/** What the server answers at `/` to a browser with these cookies. */
const answer = (cookie = "", query = "") => GET(new NextRequest(`https://panels.example.test/${query}`, { headers: cookie ? { cookie } : {} }));
const leads = (cookie = "", query = "") => answer(cookie, query).headers.get("location");

describe("the way in", () => {
  it("a visitor goes to the feed, a browser with a session cookie to the shelf, on https and on this machine", () => {
    expect(leads()).toBe("/feed");
    expect(leads("theme=dark")).toBe("/feed");
    // a cookie that was emptied is no session
    expect(leads("__Host-ps_session=")).toBe("/feed");
    for (const name of ["__Host-ps_session", "ps_session"]) expect(leads(`theme=dark; ${name}=x`), name).toBe("/shelf");
  });
  it("the address is this site's own, whatever the host is behind a proxy, and what a sign-in had to say goes along", () => {
    expect(leads("", "?signin=failed")).toBe("/feed?signin=failed");
    expect(leads("ps_session=x", "?signin=closed")).toBe("/shelf?signin=closed");
  });
  it("only for now (307), and nothing may keep the answer: the same address leads elsewhere after a sign-in", async () => {
    for (const cookie of ["", "ps_session=x"]) {
      expect(answer(cookie).status).toBe(307);
      expect(answer(cookie).headers.get("cache-control")).toBe("no-store");
    }
    // Next answers a redirect of the config without the headers that the config gives the address: none may stand at this one
    const rules = (await config.redirects?.()) ?? [];
    for (const path of ["/", "/?signin=failed"]) expect(rules.filter((r) => matches({ config: { matcher: [r.source] }, nextConfig: {}, url: path })), path).toEqual([]);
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
