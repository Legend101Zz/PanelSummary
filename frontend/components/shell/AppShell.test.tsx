import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";

const path = vi.hoisted(() => ({ current: "/shelf" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

import { AppShell } from "./AppShell";

const render = (p: string | null = "/shelf", features: Features = FEATURES, me?: MeState) => {
  path.current = p;
  const shell = createElement(AppShell, { features, children: createElement("main", { id: "main" }, "Body") });
  return renderToStaticMarkup(me ? createElement(MeContext.Provider, { value: me }, shell) : shell);
};
const USER = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" as const, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null };
/** Who is asking: the site owner (can make), a signed-in member, a guest, and the moments we do not know. */
const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const OWNER = ME({ user: { ...USER, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" }, canMake: true });
const MEMBER = ME({ user: USER });
const GUEST = ME({});
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

describe("the tab bar's columns come from the grid, not from a count", () => {
  it("sets no --tabs variable, whoever is asking", () => {
    for (const me of [undefined, GUEST, MEMBER, OWNER, ME({ status: "loading" }), ME({ status: "offline" })]) expect(render("/shelf", FEATURES, me)).not.toContain("--tabs");
  });
  it("the owner has the Make link and no empty slot; loading has the slot and no link", () => {
    const owner = render("/shelf", FEATURES, OWNER);
    expect(owner).toContain('href="/upload"');
    expect(owner).not.toContain('data-slot="make"');
    const loading = render("/shelf", FEATURES, ME({ status: "loading" }));
    expect(loading).toContain('data-slot="make"');
    expect(loading).not.toContain('href="/upload"');
  });
  it("while we ask who this is, the rail foot holds a room with nothing in it; it is gone once the answer is in", () => {
    for (const status of ["loading", "offline"] as const) expect(render("/shelf", FEATURES, ME({ status }))).toContain('data-reserve="foot"');
    for (const me of [GUEST, MEMBER, OWNER]) expect(render("/shelf", FEATURES, me)).not.toContain('data-reserve="foot"');
    expect(render("/shelf", { ...FEATURES, accounts: false }, ME({ status: "loading" }))).not.toContain('data-reserve="foot"');
  });
});

describe("AppShell", () => {
  it("has one rail landmark (Main) and one tab bar landmark (Tabs)", () => {
    const out = render();
    expect(count(out, /<nav [^>]*aria-label="Main"/g)).toBe(1);
    expect(count(out, /<nav [^>]*aria-label="Tabs"/g)).toBe(1);
  });

  it("links Make your own manga to /upload, in the rail and on the tab bar, for the person who can make", () => {
    const out = render("/shelf", FEATURES, OWNER);
    expect(out).toMatch(/<a [^>]*href="\/upload"[^>]*>(?:(?!<\/a>).)*Make your own manga<\/span><\/a>/);
    expect(out).toMatch(/<a [^>]*aria-label="Make your own manga"[^>]*href="\/upload"|<a [^>]*href="\/upload"[^>]*aria-label="Make your own manga"/);
  });

  it("shows no Make button in the rail and no Make circle on the tab bar to a guest or a member", () => {
    for (const me of [GUEST, MEMBER]) {
      const out = render("/shelf", FEATURES, me);
      expect(out).not.toContain('href="/upload"');
      expect(out).not.toContain("Make your own manga");
    }
    expect(count(render("/shelf", FEATURES, MEMBER), /data-slot="make"/g)).toBe(0); // Feed, My shelf and You: no empty column
  });

  it("a guest has it when anyone may sign in and making is open: in the rail and on the tab bar, to /upload (which asks to sign in)", () => {
    const out = render("/shelf", FEATURES, ME({ signup: "open", making: "open" }));
    expect(out).toMatch(/<a [^>]*href="\/upload"[^>]*>(?:(?!<\/a>).)*Make your own manga<\/span><\/a>/);
    expect(out).toMatch(/<a [^>]*aria-label="Make your own manga"[^>]*href="\/upload"|<a [^>]*href="\/upload"[^>]*aria-label="Make your own manga"/);
    expect(count(out, /href="\/upload"/g)).toBe(2);
    expect(out).not.toContain("My shelf"); // still a guest: the words of the shelf stay
    // one main action in the rail at most: Sign in is it, Make is the plain key
    expect(out).not.toMatch(/data-main-action[^>]*href="\/upload"/);
  });

  it("a guest who would not get it keeps its column on the tab bar, empty: the answer of the server moves no tab", () => {
    for (const me of [GUEST, ME({ signup: "open" }), ME({ signup: "open", making: "open", google: false })]) {
      const out = render("/shelf", FEATURES, me);
      expect(out).not.toContain('href="/upload"');
      const bar = /<nav [^>]*aria-label="Tabs"[\s\S]*?<\/nav>/.exec(out)![0];
      expect(count(bar, /data-slot="make"/g)).toBe(1);
      expect(bar).not.toContain("Make");
    }
    const css = readFileSync(new URL("./shell.module.css", import.meta.url), "utf8");
    expect(css).toMatch(/:global\(html\[data-view="guest"\]\) \.makeSlot[^{]*\{ display: block; min-height: 72px; \}/);
  });

  it("keeps the place of Make empty while we do not know who this is (loading, or the server did not answer): nothing to press, nothing jumps", () => {
    for (const status of ["loading", "offline"] as const) {
      const out = render("/shelf", FEATURES, ME({ status }));
      expect(out).not.toContain('href="/upload"');
      expect(out).not.toContain("Make your own manga");
      expect(out).toContain('data-slot="make"'); // the rail's place and the tab bar's column
      expect(count(out, /data-slot="make"/g)).toBe(2);
      // one in the tab bar, aria-hidden, holding no control
      const bar = /<nav [^>]*aria-label="Tabs"[\s\S]*?<\/nav>/.exec(out)![0];
      expect(count(bar, /data-slot="make"/g)).toBe(1);
      expect(bar).toMatch(/<span[^>]*aria-hidden="true"[^>]*data-slot="make"[^>]*><\/span>|<span[^>]*data-slot="make"[^>]*aria-hidden="true"[^>]*><\/span>/);
    }
    expect(count(render("/shelf", FEATURES, OWNER), /data-slot="make"/g)).toBe(0);
  });

  it("says My shelf in the rail and on the tab bar to a signed-in person, also one who can't make manga, and only Shelf to everyone else", () => {
    for (const me of [OWNER, MEMBER]) expect(count(render("/shelf", FEATURES, me), /My shelf/g)).toBe(2);
    for (const me of [GUEST, ME({ status: "loading" }), ME({ status: "offline" })]) {
      const out = render("/shelf", FEATURES, me);
      expect(out).not.toContain("My shelf");
      expect(count(out, /Shelf<\/(?:span|a)>/g)).toBe(2);
    }
    // the provider's default is "loading": nobody has a shelf of their own before the server has answered
    expect(render()).not.toContain("My shelf");
  });

  it("shows no Feed while the feed flag is off", () => {
    const out = render("/shelf", { ...FEATURES, feed: false }, OWNER);
    expect(out).not.toContain("Feed");
    expect(out).not.toContain('href="/feed"');
  });

  it("shows no sign-in and no account foot before the server has answered", () => {
    expect(render()).not.toMatch(/@sample|Sign in/);
  });

  it("shows Feed in both bars, first", () => {
    const out = render("/feed", FEATURES, OWNER);
    for (const bar of ["Main", "Tabs"]) {
      const nav = new RegExp(`<nav [^>]*aria-label="${bar}"[\\s\\S]*?</nav>`).exec(out)![0];
      expect(/<a [^>]*href="([^"]*)"/.exec(nav)![1], bar).toBe("/feed");
      expect(nav, bar).toMatch(/<a [^>]*aria-current="page"[^>]*>(?:(?!<\/a>).)*Feed/);
    }
  });

  it("the name of the site leads to the shelf of a signed-in person, and to the feed for everybody else", () => {
    const home = (me?: MeState) => /<a [^>]*aria-label="PanelSummary, home"[^>]*>/.exec(render("/settings", FEATURES, me))![0];
    for (const me of [OWNER, MEMBER]) expect(home(me)).toContain('href="/shelf"');
    for (const me of [GUEST, ME({ status: "loading" }), undefined]) expect(home(me)).toContain('href="/feed"');
  });

  it("marks the current page with aria-current in both bars", () => {
    const out = render("/books/abc", FEATURES, OWNER);
    expect(count(out, /aria-current="page"/g)).toBe(2);
    expect(out).toMatch(/aria-current="page"[^>]*>(?:(?!<\/a>).)*My shelf/);
    expect(render("/upload", FEATURES, OWNER)).toMatch(/aria-current="page"[^>]*href="\/upload"|href="\/upload"[^>]*aria-current="page"/);
    expect(count(render("/nope"), /aria-current="page"/g)).toBe(0);
  });

  it("keeps the skip link first, wraps the page in #app-content and has no theme button", () => {
    const out = render();
    expect(out.indexOf("Skip to content")).toBeLessThan(out.indexOf("<nav"));
    expect(out).toContain('id="app-content"');
    expect(out).toContain('id="main"');
    expect(out).not.toContain("Dark theme");
  });

  it("shows the account foot only when accounts are on (they are on in FEATURES from step 2)", () => {
    const me: MeState = {
      status: "ready",
      user: { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null },
      signup: "owner",
      google: true,
      canMake: false,
      making: "owner",
      canDelete: false,
      refresh: async () => {},
    };
    expect(FEATURES.accounts).toBe(true);
    expect(render("/shelf", { ...FEATURES, accounts: false }, me)).not.toContain("@sample");
    expect(render("/shelf", FEATURES, me)).toContain("@sample");
  });

  it("keeps the version line in the rail foot", () => {
    expect(render()).toContain("PanelSummary v0.4");
  });
});

describe("the Privacy link in the rail foot", () => {
  const rail = (html: string) => /<aside[\s\S]*?<\/aside>/.exec(html)![0];
  /** Every link to /privacy in the markup, with its accessible name (its text; none of them has an aria-label). */
  const privacyLinks = (html: string) =>
    [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => /\bhref="\/privacy"/.test(m[1])).map((m) => ({ attrs: m[1], name: m[2].replace(/<[^>]+>/g, "").trim() }));

  it("is there for a guest, a member and the site owner, named Privacy, after the version line", () => {
    for (const me of [GUEST, MEMBER, OWNER]) {
      const r = rail(render("/shelf", FEATURES, me));
      const links = privacyLinks(r);
      expect(links, me.user?.handle ?? "guest").toHaveLength(1);
      expect(links[0].name).toBe("Privacy");
      expect(links[0].attrs).not.toContain("aria-label");
      expect(r.indexOf('href="/privacy"')).toBeGreaterThan(r.indexOf("PanelSummary v0.4"));
    }
  });

  it("does not wait for the answer to who this is, and stays with accounts off", () => {
    for (const me of [ME({ status: "loading" }), ME({ status: "offline" }), undefined]) expect(privacyLinks(rail(render("/shelf", FEATURES, me)))).toHaveLength(1);
    expect(privacyLinks(rail(render("/shelf", { ...FEATURES, accounts: false })))).toHaveLength(1);
  });

  it("is marked as the current page on /privacy only, and the rail's own links are not", () => {
    const on = render("/privacy", FEATURES, GUEST);
    expect(privacyLinks(rail(on))[0].attrs).toContain('aria-current="page"');
    expect(count(on, /aria-current="page"/g)).toBe(1);
    expect(privacyLinks(rail(render("/settings", FEATURES, GUEST)))[0].attrs).not.toContain("aria-current");
  });

  it("is only in the rail: the phone's way to it is Settings, About", () => {
    const bar = /<nav [^>]*aria-label="Tabs"[\s\S]*?<\/nav>/.exec(render("/shelf", FEATURES, GUEST))![0];
    expect(bar).not.toContain('href="/privacy"');
  });
});
