import { createElement, type ComponentProps, type FunctionComponent, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURES } from "@/lib/features";
import { MeContext, type MeState } from "@/lib/me";

const links = vi.hoisted(() => [] as { href: string; prefetch: unknown }[]);
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/link", () => ({
  default: ({ href, prefetch, ...rest }: ComponentProps<"a"> & { href: string; prefetch?: unknown }) => {
    links.push({ href, prefetch });
    return createElement("a", { href, ...rest });
  },
}));

import { Button, TextLink } from "@/components/ui";
import { fetchAhead } from "@/lib/fetchAhead";
import nextConfig from "@/next.config";
import { AppShell } from "./AppShell";

const OWNER: MeState = {
  status: "ready", signup: "owner", google: true, canMake: true, making: "owner", canDelete: false, refresh: async () => {},
  user: { id: "u1", name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner", default_visibility: "private", welcomed: true, handle_can_change_on: null },
};

beforeEach(() => {
  links.length = 0;
});

// Every page is rendered per request (middleware.ts), and of such a page Next fetches only the frame ahead unless it is asked for all of it:
// without that, each move would wait for the server.
describe("the pages of the rail and the tab bar are fetched ahead whole", () => {
  it("every link of the frame", () => {
    renderToStaticMarkup(createElement(MeContext.Provider, { value: OWNER }, createElement(AppShell, { features: { ...FEATURES, feed: true }, children: null })));
    expect([...new Set(links.map((l) => l.href))].sort()).toEqual(["/feed", "/privacy", "/settings", "/shelf", "/upload"]);
    expect(links.filter((l) => l.prefetch !== true)).toEqual([]);
  });

  it("the same pages behind any other button or link, and not a book's", () => {
    for (const El of [Button, TextLink] as FunctionComponent<{ href: string; children: ReactNode }>[]) {
      links.length = 0;
      for (const href of ["/shelf", "/upload", "/settings#account", "/shelf?from=x", "/", "/books/b1", "/books/b1/read?page=2", "https://example.test/"]) renderToStaticMarkup(createElement(El, { href, children: "Go" }));
      expect(links.map((l) => [l.href, l.prefetch])).toEqual([
        ["/shelf", true], ["/upload", true], ["/settings#account", true], ["/shelf?from=x", true], ["/", undefined],
        ["/books/b1", undefined], ["/books/b1/read?page=2", undefined], ["https://example.test/", undefined],
      ]);
    }
  });

  it("knows each page that has no book in its address", () => {
    for (const href of ["/shelf", "/feed", "/settings", "/upload", "/privacy", "/welcome"]) expect(fetchAhead(href), href).toBe(true);
    // "/" is no page: it leads to one of these (app/route.ts)
    for (const href of ["", "/", "#main", "/books", "/settingsx", "//example.test/"]) expect(fetchAhead(href), href).toBeUndefined();
  });

  it("but nothing is fetched ahead from a page that a secret link opens: the router tells the server with each request where it comes from", () => {
    vi.stubGlobal("window", { location: { pathname: "/s/sEcret_link-0123456789abcdefghijklmnopqrstu" } });
    try {
      for (const href of ["/shelf", "/feed", "/books/b1", "/"]) expect(fetchAhead(href), href).toBe(false);
      renderToStaticMarkup(createElement(MeContext.Provider, { value: OWNER }, createElement(AppShell, { features: { ...FEATURES, feed: true }, children: null })));
      expect(links.length).toBeGreaterThan(4);
      expect(links.filter((l) => l.prefetch !== false)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the way back does not ask the server either: the router keeps a page it has shown for 5 minutes", () => {
    expect(nextConfig.experimental?.staleTimes).toEqual({ dynamic: 300 });
  });
});
