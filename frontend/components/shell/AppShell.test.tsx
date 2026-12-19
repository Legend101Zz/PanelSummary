import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";

const path = vi.hoisted(() => ({ current: "/" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

import { AppShell } from "./AppShell";

const render = (p: string | null = "/", features: Features = FEATURES, me?: MeState) => {
  path.current = p;
  const shell = createElement(AppShell, { features, children: createElement("main", { id: "main" }, "Body") });
  return renderToStaticMarkup(me ? createElement(MeContext.Provider, { value: me }, shell) : shell);
};
const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;

describe("AppShell", () => {
  it("has one rail landmark (Main) and one tab bar landmark (Tabs)", () => {
    const out = render();
    expect(count(out, /<nav [^>]*aria-label="Main"/g)).toBe(1);
    expect(count(out, /<nav [^>]*aria-label="Tabs"/g)).toBe(1);
  });

  it("links Make your own manga to /upload, in the rail and on the tab bar", () => {
    const out = render();
    expect(out).toMatch(/<a [^>]*href="\/upload"[^>]*>(?:(?!<\/a>).)*Make your own manga<\/span><\/a>/);
    expect(out).toMatch(/<a [^>]*aria-label="Make your own manga"[^>]*href="\/upload"|<a [^>]*href="\/upload"[^>]*aria-label="Make your own manga"/);
  });

  it("shows no Feed while the feed flag is off, and no sign-in or account foot", () => {
    const out = render();
    expect(out).not.toContain("Feed");
    expect(out).not.toContain('href="/feed"');
    expect(out).not.toContain("@sample");
  });

  it("shows Feed in both bars when the flag is on, and the tab grid counts the tabs", () => {
    const out = render("/", { ...FEATURES, feed: true });
    expect(count(out, /href="\/feed"/g)).toBe(2);
    expect(out).toContain("--tabs:4");
    expect(render()).toContain("--tabs:3");
  });

  it("marks the current page with aria-current in both bars", () => {
    const out = render("/books/abc");
    expect(count(out, /aria-current="page"/g)).toBe(2);
    expect(out).toMatch(/aria-current="page"[^>]*>(?:(?!<\/a>).)*My shelf/);
    expect(render("/upload")).toMatch(/aria-current="page"[^>]*href="\/upload"|href="\/upload"[^>]*aria-current="page"/);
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
      refresh: async () => {},
    };
    expect(FEATURES.accounts).toBe(true);
    expect(render("/", { ...FEATURES, accounts: false }, me)).not.toContain("@sample");
    expect(render("/", FEATURES, me)).toContain("@sample");
  });

  it("keeps the version line in the rail foot", () => {
    expect(render()).toContain("PanelSummary v0.4");
  });
});
