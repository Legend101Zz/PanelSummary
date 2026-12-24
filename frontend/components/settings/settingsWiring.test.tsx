import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { drawWith } from "@/lib/prefs";
import { Badge, ChoiceCard } from "@/components/ui";
import { ModelPanel, ModelPanelView } from "./ModelPanel";
import { OwnKeyForm } from "./OwnKeyForm";
import { ReportsPanel } from "./ReportsPanel";
import { SettingsScreen } from "./SettingsScreen";

// Settings on a stage: the chapter an address opens at, and the meter of the free pages.
const server = vi.hoisted(() => ({ me: async (): Promise<unknown> => ({}), asked: 0, reports: [] as unknown[], reportAsks: 0 }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getMe: () => ((server.asked += 1), server.me()),
  getStatus: async () => null,
  getReports: async () => (server.reportAsks++, server.reports),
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
  Object.assign(server, { me: async () => ({ free: FREE }), asked: 0, reports: [], reportAsks: 0 });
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

describe("Reports", () => {
  const report = (book_id: string, open: boolean) => ({ book_id, title: book_id, owner_handle: "writer", hidden: false, reasons: { other: 1 }, notes: [], first_at: "2026-12-20T10:00:00Z", last_at: "2026-12-20T10:00:00Z", open });
  const settings = async (person: MeState) => {
    const s = stage(SettingsScreen, {}, [[MeContext, person]]);
    await s.settle();
    return { ...s, inTheContents: () => elementsWith(s.tree(), "data-open-reports")[0]?.props["data-open-reports"], atTheName: () => s.all(Badge).map((b) => b.props.children) };
  };
  it("the site owner's chapter says how many are open, in the contents and at its name", async () => {
    server.reports = [report("a", true), report("b", true), report("c", false)];
    const s = await settings(me("owner"));
    expect(s.props(ReportsPanel)).toMatchObject({ reports: server.reports, handle: "sample" });
    expect([s.inTheContents(), s.atTheName()]).toEqual([2, ["2 open"]]);
  });
  it("says nothing when none is, but keeps the number's place in the contents", async () => {
    server.reports = [report("c", false)];
    const s = await settings(me("owner"));
    expect([s.inTheContents(), s.atTheName()]).toEqual([0, []]);
  });
  it("nobody else has the chapter, and nothing is asked", async () => {
    for (const person of [me("member"), me(null), me(null, { status: "offline" }), me(null, { status: "loading" })]) {
      const s = await settings(person);
      expect([s.props(ReportsPanel), s.inTheContents()]).toEqual([undefined, undefined]);
    }
    expect(server.reportAsks).toBe(0);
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
    for (const who of [me("owner"), me("owner", { ownKey: true }), me("member", { canMake: false }), me(null)]) {
      const s = stage(ModelPanel, {}, [[MeContext, who]]);
      await s.settle();
      expect(s.props(ModelPanelView)?.state ?? null).toBeNull();
    }
    expect(server.asked).toBe(0);
  });
});

describe("Model and key: whose key draws", () => {
  const saved = new Map<string, string>();
  beforeEach(() => {
    saved.clear();
    Object.assign(window, { localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) } });
  });
  const panel = (who: MeState) => {
    const outer = stage(ModelPanel, {}, [[MeContext, who]]);
    return stage(ModelPanelView, outer.props(ModelPanelView)!);
  };
  const cards = (s: ReturnType<typeof panel>) => s.all(ChoiceCard).map((c) => `${c.props.title}${c.props.checked ? "*" : ""}`);

  it("nothing about own keys while the server does not say that this person may use one", () => {
    saved.set("ps-draw-with", "own");
    for (const ownKey of [false, undefined]) {
      const s = panel(me("member", { ownKey }));
      expect(cards(s)).toEqual([]);
      expect(s.props(OwnKeyForm)).toBeUndefined();
    }
  });
  it("Free pages is chosen first; the own key's part is there when that card is chosen, for the account of this page, and the choice is kept", () => {
    const s = panel(me("member", { ownKey: true }));
    expect(cards(s)).toEqual(["Free pages*", "My own key"]);
    expect(s.props(OwnKeyForm)).toBeUndefined();
    (s.all(ChoiceCard)[1].props.onChange as () => void)();
    s.draw();
    expect(cards(s)).toEqual(["Free pages", "My own key*"]);
    expect(s.props(OwnKeyForm)).toEqual({ person: "u1" });
    expect(drawWith()).toBe("own");
    expect(cards(panel(me("member", { ownKey: true })))).toEqual(["Free pages", "My own key*"]);
    (s.all(ChoiceCard)[0].props.onChange as () => void)();
    s.draw();
    expect(s.props(OwnKeyForm)).toBeUndefined();
    expect(drawWith()).toBe("ours");
  });
  it("the site owner has the chapter when they may use a key of their own, and then only", () => {
    const has = (over: Partial<MeState>) => elementsWith(stage(SettingsScreen, {}, [[MeContext, me("owner", over)]]).tree(), "id").some((e) => e.type === "section" && e.props.id === "model");
    expect(has({ ownKey: true })).toBe(true);
    expect(has({ ownKey: false })).toBe(false);
    expect(cards(panel(me("owner", { ownKey: true })))).toEqual(["PanelSummary's key*", "My own key"]);
  });
});
