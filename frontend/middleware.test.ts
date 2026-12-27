import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL } from "@/lib/api";
import { hostsPolicy, policy } from "@/lib/csp";
import { config, middleware } from "./middleware";
import nextConfig from "./next.config";

const SITE = "https://site.example.test";
const ask = (path: string, headers: Record<string, string> = {}, method = "GET") => middleware(new NextRequest(SITE + path, { headers, method }));
const runsOn = (path: string) => matches({ config, nextConfig: {}, url: path });
const nonceOf = (text: string | null) => /'nonce-([^']+)'/.exec(text ?? "")?.[1] ?? "";
/** What the page is rendered with: Next hands the request's changed headers on in these. */
const passedOn = (r: Response, name: string) => (r.headers.get("x-middleware-override-headers")?.split(",").includes(name) ? r.headers.get(`x-middleware-request-${name}`) : null);

const PAGES = ["/", "/feed", "/books/x", "/books/x/read?page=2", "/books/x/source", "/settings", "/upload", "/privacy", "/welcome", "/nope", "/a/page/that/does/not/exist", "/fontsy", "/fonts", "/_next/nope", "/_next/data/x.json", "/favicon.ico/x", "/icon.svg/x", "/x/fonts/a.ttf", "/x/_next/static/a.js", "/dev", "/dev/components"];
const FILES = ["/_next/static/chunks/main-app-0a1b.js", "/_next/static/css/a.css", "/_next/static/nope", "/fonts/ComicNeue-Bold.ttf", "/fonts/ui/Anton-400-latin.woff2", "/fonts/nope", "/favicon.ico", "/icon.svg"];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the policy on every page", () => {
  it("covers every address but the site's own files", () => {
    for (const path of PAGES) expect(runsOn(path), path).toBe(true);
    for (const path of FILES) expect(runsOn(path), path).toBe(false);
  });

  it("covers a page that the browser or the router fetches ahead: it may be shown later as it is", () => {
    for (const headers of [{ purpose: "prefetch" }, { "sec-purpose": "prefetch" }, { "next-router-prefetch": "1" }, { rsc: "1" }] as Record<string, string>[]) {
      expect(matches({ config, nextConfig: {}, url: "/settings", headers }), JSON.stringify(headers)).toBe(true);
      expect(nonceOf(ask("/settings", headers).headers.get("content-security-policy"))).not.toBe("");
    }
  });

  it.each(["production", "development"])("puts the policy on the request, and on the answer with the one of the hosts beside it (%s)", (env) => {
    vi.stubEnv("NODE_ENV", env);
    for (const path of ["/", "/feed", "/books/x", "/nope"]) {
      const r = ask(path);
      const sent = r.headers.get("content-security-policy");
      const nonce = nonceOf(sent);
      const dev = env === "development";
      const csp = policy({ nonce, api: API_URL, dev });
      expect(sent, path).toBe(`${csp}, ${hostsPolicy({ api: API_URL, dev })}`);
      expect(r.headers.get("x-middleware-next")).toBe("1");
      expect(passedOn(r, "content-security-policy")).toBe(csp); // Next takes the nonce from it
      expect(passedOn(r, "x-nonce")).toBe(nonce);
    }
  });

  it("is there whatever the request asks: Next answers a POST with the page too", () => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const r = ask("/settings", {}, method);
      const nonce = nonceOf(r.headers.get("content-security-policy"));
      expect(nonce, method).not.toBe("");
      expect(passedOn(r, "x-nonce"), method).toBe(nonce);
      expect(nonceOf(passedOn(r, "content-security-policy")), method).toBe(nonce);
    }
  });

  it("has a new nonce of 16 random bytes for each request", () => {
    const seen = new Set(Array.from({ length: 200 }, () => nonceOf(ask("/").headers.get("content-security-policy"))));
    expect(seen.size).toBe(200);
    for (const nonce of seen) {
      expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/); // the only signs that Next takes a nonce from
      expect(atob(nonce)).toHaveLength(16);
    }
  });

  it("takes no nonce and no policy from the request, and keeps its other headers", () => {
    const mine = btoa("visitor's choice"); // 16 bytes: it looks like one of ours
    expect(mine).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    const r = ask("/", { "x-nonce": mine, "content-security-policy": `script-src 'nonce-${mine}'`, cookie: "a=b" });
    expect(r.headers.get("content-security-policy")).not.toContain(mine);
    expect(passedOn(r, "content-security-policy")).not.toContain(mine);
    expect(passedOn(r, "x-nonce")).not.toBe(mine);
    expect(passedOn(r, "cookie")).toBe("a=b");
  });
});

// /fonts/ has no page, but Next answers a name that is not there with the 404 page, scripts and all, and the middleware does not see that address.
describe("the policy on what the middleware leaves out", async () => {
  const rules = await nextConfig.headers!();
  const rulesFor = (path: string) => rules.filter((r) => matches({ config: { matcher: [r.source] }, nextConfig: {}, url: path }));

  it("is there exactly where the middleware is not: two policies on one page would block it", () => {
    for (const path of PAGES) expect(rulesFor(path), path).toEqual([]);
    for (const path of FILES) expect(rulesFor(path), path).toHaveLength(1);
  });

  it("lets no script run and no request out", () => {
    for (const path of FILES) {
      expect(rulesFor(path)[0].headers, path).toEqual([
        { key: "Content-Security-Policy", value: "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
      ]);
    }
  });
});

// Behind the proxy, a rewrite on a production server was proxied to "another server", and /dev/components answered 500
// where it must answer 404. So the answer is made here, with no rewrite.
describe("middleware on /dev", () => {
  it("answers a plain 404 itself on a production build", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const path of ["/dev", "/dev/components"]) {
      const response = ask(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBeNull();
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(nonceOf(response.headers.get("content-security-policy"))).not.toBe("");
      expect(await response.text()).toBe("Not found");
    }
    expect(ask("/devices").headers.get("x-middleware-next")).toBe("1");
  });

  it("lets the request go on outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(ask("/dev/components").headers.get("x-middleware-next")).toBe("1");
  });
});

describe("a page that a secret link opens", () => {
  const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
  const SECRET = { "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "cache-control": "no-store" };
  it("tells no other page where the reader comes from, and is kept by nobody, whatever is written after /s", () => {
    for (const path of [`/s/${LINK}`, "/s/short", "/s", `/s/${LINK}/x`, `/%73/${LINK}`, `/s/${LINK}/`, "/s/"]) {
      const { headers } = ask(path);
      for (const [name, value] of Object.entries(SECRET)) expect(headers.get(name), `${path} ${name}`).toBe(value);
      expect(headers.get("content-security-policy"), path).toContain("default-src 'none'");
    }
  });
  it("no other page has these", () => {
    for (const path of ["/", "/feed", "/m/0123456789abcdef01234567", "/settings"]) for (const name of Object.keys(SECRET)) expect(ask(path).headers.get(name), `${path} ${name}`).toBeNull();
  });
});

// Next would answer an address with a slash at its end by itself, before the middleware: with the secret link in a header and in the body, and without the headers above.
describe("a slash at the end of an address", () => {
  it("goes away, as with Next's own rule, but not from a secret address: that page is answered as it is asked for", async () => {
    expect(nextConfig.skipTrailingSlashRedirect).toBe(true);
    const [rule, ...others] = await nextConfig.redirects!();
    expect([rule.destination, "permanent" in rule && rule.permanent, others]).toEqual(["/:path", true, []]);
    const goes = (path: string) => matches({ config: { matcher: [rule.source] }, nextConfig: {}, url: path });
    for (const path of ["/feed/", "/m/0123456789abcdef01234567/3/", "/sx/", "/x/s/", "/fonts/x/"]) expect(goes(path), path).toBe(true);
    for (const path of ["/s/sEcret_link-0123456789abcdefghijklmnopqrstu/", "/s/", "/s/x/y/", "/%73/x/", "/", "/feed", "/s/x"]) expect(goes(path), path).toBe(false);
  });
});

describe("the preview tags stand in the first bytes of the page", () => {
  it("for every reader and every robot, not only for those that Next knows", () => {
    for (const agent of ["WhatsApp/2.23.20.0", "TelegramBot (like TwitterBot)", "Twitterbot/1.0", "facebookexternalhit/1.1 Facebot Twitterbot/1.0", "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "SomeNewRobot/1.0", "Mozilla/5.0 (iPhone)"]) {
      expect(nextConfig.htmlLimitedBots?.test(agent), agent).toBe(true);
    }
  });
  it("also for one that does not say who it is, for whom Next asks no setting", () => {
    expect(passedOn(ask("/m/x"), "user-agent")).toBe("unknown");
    expect(passedOn(ask("/m/x", { "user-agent": "" }), "user-agent")).toBe("unknown");
    expect(passedOn(ask("/m/x", { "user-agent": "Some/1.0" }), "user-agent")).toBe("Some/1.0");
  });
});

describe("Next's own service for pictures", () => {
  it("is closed: nothing of ours uses it, and it writes the address of a picture that it can't read into the log, the secret one of a preview too", () => {
    expect(nextConfig.images).toEqual({ unoptimized: true });
    expect(runsOn("/_next/image?url=%2Fx.png&w=640&q=75")).toBe(true); // the answer is the page for "not found", with the policy of a page
  });
});
