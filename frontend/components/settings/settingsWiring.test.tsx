import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { ModelPanel, ModelPanelView } from "./ModelPanel";
import { SettingsScreen } from "./SettingsScreen";

// Settings on a stage: the chapter an address opens at, and the meter of the free pages.
const server = vi.hoisted(() => ({ me: async (): Promise<unknown> => ({}), asked: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getMe: () => ((server.asked += 1), server.me()),
  getStatus: async () => null,
}));

const FREE = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" };
const me = (role: "owner" | "member" | null, over: Partial<MeState> = {}): MeState => ({
  status: "ready",
  user: role ? ({ id: "u1", role, handle: "sample", default_visibility: "public" } as MeUser) : null,
  signup: "open",
  google: true,
  canMake: true,
  making: "open",
  canDelete: false,
  refresh: async () => {},
  ...over,
});
const opened = vi.fn();
const put = (at: { hash?: string; scrollY?: number } = {}) => {
  const page = emptyPage({ document: { getElementById: (id: string) => ({ scrollIntoView: () => opened(id) }) } });
  vi.stubGlobal("window", { ...page.window, scrollY: at.scrollY ?? 0, location: { hostname: "site.test", hash: at.hash ?? "" } });
  vi.stubGlobal("document", page.document);
};

beforeEach(() => {
  Object.assign(server, { me: async () => ({ free: FREE }), asked: 0 });
  opened.mockClear();
  put();
  return () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
});

describe("/settings#model opens at its chapter", () => {
  it("once the chapters are drawn, and once", async () => {
    put({ hash: "#model" });
    const s = stage(SettingsScreen, {}, [[MeContext, me(null, { status: "loading" })]]);
    await s.settle();
    expect(opened).not.toHaveBeenCalled();
    s.again({}, [[MeContext, me("member")]]);
    await s.settle();
    s.draw();
    expect(opened.mock.calls).toEqual([["model"]]);
  });
  it("not for somebody who has scrolled, and not for an address with no chapter in it", () => {
    for (const at of [{ hash: "#model", scrollY: 300 }, { hash: "" }, { hash: "#sub-limits" }]) {
      put(at);
      stage(SettingsScreen, {}, [[MeContext, me("member")]]);
    }
    expect(opened).not.toHaveBeenCalled();
  });
});

describe("Model and key: the meter", () => {
  it("a member's: as the server counts them now", async () => {
    const s = stage(ModelPanel, {}, [[MeContext, me("member")]]);
    await s.settle();
    expect(s.props(ModelPanelView)!.state).toEqual(FREE);
  });
  it("the numbers did not come: they are asked for again until they do, and not after that", async () => {
    const due: (() => void)[] = [];
    window.setTimeout = ((run: () => void) => due.push(run)) as unknown as typeof window.setTimeout;
    server.me = async () => Promise.reject(new Error("offline"));
    const s = stage(ModelPanel, {}, [[MeContext, me("member")]]);
    await s.settle();
    expect(s.props(ModelPanelView)!.state).toBeNull();
    for (const answer of [async () => Promise.reject(new Error("offline")), async () => ({ free: FREE })]) {
      expect(due).toHaveLength(1);
      server.me = answer;
      due.shift()!();
      await s.settle();
    }
    expect(s.props(ModelPanelView)!.state).toEqual(FREE);
    expect(server.asked).toBe(3);
    due.splice(0).forEach((run) => run());
    await s.settle();
    expect(server.asked).toBe(3);
  });
  it("nobody else has free pages, and nothing is asked for them", async () => {
    for (const role of ["owner", null] as const) {
      const s = stage(ModelPanel, {}, [[MeContext, me(role)]]);
      await s.settle();
      expect(s.props(ModelPanelView)!.state).toBeNull();
    }
    expect(server.asked).toBe(0);
  });
});
