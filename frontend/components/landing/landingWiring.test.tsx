import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FreeState, MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import type { UploadFlow } from "@/components/shelf/useUploadFlow";
import { MakeArea } from "./LandingScreen";

// The place of the drop zone on /welcome, once the server has said how many free pages are left.
const server = vi.hoisted(() => ({ free: null as unknown }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), getMe: async () => ({ free: server.free }) }));

const flow = { phase: { kind: "idle" }, start: async () => undefined, cancel: () => undefined, reset: () => undefined, again: () => undefined, busy: false } as UploadFlow;
const free = (left: number): FreeState => ({ limit: 10, used: 10 - left, left, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" });
const zone = async (role: "owner" | "member", left: number) => {
  server.free = free(left);
  const me: MeState = { status: "ready", user: { id: "u1", role } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} };
  const s = stage(MakeArea, { flow }, [[MeContext, me]]);
  await s.settle();
  return renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, s.tree())).replace(/&#x27;/g, "'");
};

describe("/welcome with no free page left", () => {
  beforeEach(() => {
    const page = emptyPage();
    vi.stubGlobal("window", page.window);
    vi.stubGlobal("document", page.document);
    return () => vi.unstubAllGlobals();
  });
  const OUT = "You used your 10 free pages, so a new book can't be drawn.";

  it("the zone says so in place of the promise to draw what is dropped, and a book can still be added", async () => {
    const html = await zone("member", 0);
    expect(html).toContain(OUT);
    expect(html).not.toMatch(/Drop a PDF here|Add a PDF|>or</);
    expect(html).toContain("From your files. You can also drop one here.");
    expect(html.indexOf(OUT)).toBeLessThan(html.indexOf("Choose a PDF"));
    expect(html.match(/type="file"/g)).toHaveLength(1);
  });
  it("with a page left, and for the site owner, it is the drop zone as it was", async () => {
    for (const html of [await zone("member", 1), await zone("owner", 0)]) {
      expect(html).toContain("Drop a PDF here");
      expect(html).not.toContain("free page");
    }
  });
});
