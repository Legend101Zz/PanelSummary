import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RelayContext, type Relay } from "@/components/relay/RelayProvider";
import { AppShell } from "@/components/shell/AppShell";
import { Button } from "@/components/ui";
import ReaderLayout from "@/app/(reader)/layout";
import { stage } from "@/lib/testing/stage";
import { SomeoneElseNotice } from "./SomeoneElseNotice";

// Another person has signed in behind an open tab: it says so and offers to load the page again. It never does that by itself, for it can't know
// whether they are typing (a model key, a handle) or adding a PDF.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ usePathname: () => "/shelf", useRouter: () => ({}) }));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), preload: () => undefined }));
afterEach(() => void vi.unstubAllGlobals());

const relay = (someoneElse: boolean) => ({ state: "off", calls: 0, run: null, key: { saved: null, tested_at: null }, stoppedHere: null, someoneElse, ready: async () => "other", start: () => undefined }) as Relay;
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

describe("SomeoneElseNotice", () => {
  it("is there in the app and in the reader, and only then", () => {
    for (const screen of [createElement(AppShell, { children: null }), createElement(ReaderLayout, { children: null })]) {
      const html = (other: boolean) => text(renderToStaticMarkup(createElement(RelayContext.Provider, { value: relay(other) }, screen)));
      expect(html(true)).toContain("Someone else is signed in here now. Load this page again");
      expect(html(false)).not.toContain("Someone else");
    }
  });

  it("loads the page again when they press, and never by itself", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload }, addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout: () => 0, clearTimeout: () => undefined });
    vi.stubGlobal("document", { querySelector: () => null });
    for (const placement of ["content", "reader"] as const) {
      const s = stage(SomeoneElseNotice, { placement }, [[RelayContext, relay(true)]]);
      await s.settle();
      expect(reload).not.toHaveBeenCalled();
      (s.props(Button)!.onClick as () => void)();
      expect(reload).toHaveBeenCalledTimes(1);
      reload.mockClear();
    }
  });
});
