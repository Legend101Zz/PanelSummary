import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { KeyLeft } from "./KeyLeft";
import { LetGoNotice, ModelPanel, ModelPanelView } from "./ModelPanel";
import { OwnKeyForm } from "./OwnKeyForm";
import { LetGo, RemoveKey } from "./RemoveKey";
import { SettingsScreen } from "./SettingsScreen";

// Own keys are switched off, or making is closed, and this person still has a key in this browser: Settings offers to remove it.
const PAIR = "minimax-flash";
const store = vi.hoisted(() => ({ saved: new Set<string>(), usable: true, removable: true, here: "u1" as string | null | undefined, refreshed: 0, letGo: [] as boolean[] }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
/** Everybody who listens for a key that goes, so that a test can play the message of another tab. */
const going = vi.hoisted(() => ({ stops: new Set<() => void>() }));
vi.mock("@/lib/forgetKey", async (original) => ({
  ...(await original<typeof import("@/lib/forgetKey")>()),
  onKeyGoing: (stop: () => void) => (going.stops.add(stop), () => void going.stops.delete(stop)),
}));
vi.mock("@/lib/ownKey/keyStore", () => ({
  keyState: async (user: string, pair: string) => {
    if (!store.usable) throw new Error("This browser can't keep a key.");
    return { saved: store.saved.has(`${user} ${pair}`), tested_at: null };
  },
  removeKeys: async () => {
    if (!store.removable) throw new Error("This browser can't keep a key.");
    store.saved.clear();
  },
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getMe: async () => {
    if (store.here === undefined) throw new Error("no answer");
    return { user: store.here && { id: store.here } };
  },
  getStatus: async () => null,
}));

const me = (role: "owner" | "member" | null, over: Partial<MeState> = {}): MeState => ({
  status: "ready",
  user: role ? ({ id: "u1", role, handle: "sample", default_visibility: "public" } as MeUser) : null,
  signup: "open", google: true, canMake: true, making: "open", canDelete: false, ownKey: false,
  refresh: async () => void store.refreshed++,
  ...over,
});
const chapter = async (who: MeState) => {
  const s = stage(SettingsScreen, {}, [[MeContext, who]]);
  await s.settle();
  const has = elementsWith(s.tree(), "id").some((e) => e.type === "section" && e.props.id === "model");
  return { ...s, has, panel: s.props(ModelPanel) };
};
const words = (el: unknown): string => {
  if (typeof el === "string") return el;
  if (Array.isArray(el)) return el.map(words).join("");
  return (el as ReactElement<{ children?: unknown }> | null)?.props ? words((el as ReactElement<{ children?: unknown }>).props.children) : "";
};

beforeEach(() => {
  Object.assign(store, { saved: new Set([`u1 ${PAIR}`]), usable: true, removable: true, here: "u1", refreshed: 0, letGo: [] });
  going.stops.clear();
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

describe("the chapter is there while a key is", () => {
  it.each<[string, MeState]>([
    ["a member, own keys switched off", me("member")],
    ["a member, making is closed", me("member", { canMake: false, making: "owner" })],
    ["the site owner", me("owner")],
  ])("%s", async (_, who) => {
    const s = await chapter(who);
    expect(s.has).toBe(true);
    const panel = stage(ModelPanel, s.panel!, [[MeContext, who]]);
    expect(panel.props(KeyLeft)).toEqual({ person: "u1", pair: PAIR });
    expect(panel.props(OwnKeyForm)).toBeUndefined();
    // the free pages are spoken of only to a member who can make manga
    expect(!!panel.props(ModelPanelView)).toBe(who.user!.role === "member" && who.canMake);
  });
  it("no key of this person, or a browser that does not say: the chapters are as they were", async () => {
    store.saved = new Set([`u2 ${PAIR}`]);
    expect((await chapter(me("owner"))).has).toBe(false);
    expect((await chapter(me("member", { canMake: false }))).has).toBe(false);
    store.saved.add(`u1 ${PAIR}`);
    store.usable = false;
    expect((await chapter(me("owner"))).has).toBe(false);
    store.usable = true;
    expect((await chapter(me(null))).has).toBe(false);
  });
  it("where own keys are allowed the key's own part has the button, and this one is not there", async () => {
    const who = me("member", { ownKey: true });
    const s = await chapter(who);
    expect(stage(ModelPanel, s.panel!, [[MeContext, who]]).props(KeyLeft)).toBeUndefined();
  });
  it("somebody else signs in on this page: the key of the person before is not spoken of", async () => {
    const s = await chapter(me("owner"));
    s.again({}, [[MeContext, me("owner", { user: { id: "u2", role: "owner", handle: "other", default_visibility: "public" } as MeUser })]]);
    await s.settle();
    expect(elementsWith(s.tree(), "id").some((e) => e.type === "section" && e.props.id === "model")).toBe(false);
  });
});

describe("removing it", () => {
  const open = () => stage(KeyLeft, { person: "u1", pair: PAIR }, [[MeContext, me("member")], [LetGo, (typed: boolean) => void store.letGo.push(typed)]]);
  const press = async (s: ReturnType<typeof open>) => {
    (s.props(RemoveKey)!.onRemove as () => void)();
    await s.settle();
  };
  const SAYS = "You can't use your own key right now. Your key is still in this browser.";

  it("one sentence and the button; then it is gone, and the sentence with it", async () => {
    const s = open();
    expect(words(s.tree())).toBe(SAYS);
    expect(s.props(RemoveKey)).toMatchObject({ provider: "MiniMax", offer: true, removal: null });
    await press(s);
    expect(store.saved.size).toBe(0);
    expect(words(s.tree())).toBe("");
    expect(s.props(RemoveKey)).toMatchObject({ offer: false, removal: "gone" });
  });
  it("it does not go: that is said, and the button stays", async () => {
    store.removable = false;
    const s = open();
    await press(s);
    expect(words(s.tree())).toBe(SAYS);
    expect(s.props(RemoveKey)).toMatchObject({ offer: true, removal: "failed" });
  });
  it("another tab removes it: a moment later the page says that it is gone. When that removal failed, all stays", async () => {
    const waits: (() => void)[] = [];
    Object.assign(window, { setTimeout: (run: () => void) => waits.push(run) });
    const s = open();
    await s.settle();
    const another = async () => {
      for (const stop of going.stops) stop();
      waits.splice(0).forEach((run) => run());
      await s.settle();
    };
    await another();
    expect(words(s.tree())).toBe(SAYS);
    expect(s.props(RemoveKey)).toMatchObject({ offer: true, removal: null });
    store.usable = false; // the browser does not say: nothing new is known
    await another();
    expect(s.props(RemoveKey)).toMatchObject({ offer: true, removal: null });
    store.usable = true;
    store.saved.clear();
    await another();
    expect(words(s.tree())).toBe("");
    expect(s.props(RemoveKey)).toMatchObject({ offer: false, removal: "gone" });
    s.leave();
    expect(going.stops.size).toBe(0);
  });
  it("somebody else is signed in by now: the page asks who is here", async () => {
    store.here = "u2";
    await press(open());
    expect(store.saved.size).toBe(0);
    expect(store.refreshed).toBe(1);
    expect(store.letGo).toEqual([false]);
  });
});

describe("another account is here, or none, while the panel held a key of the person before", () => {
  const WHY = "You are no longer signed in to the account this page was opened with";
  const other = { id: "u2", role: "member", handle: "other", default_visibility: "public" } as MeUser;
  it.each<[string, MeState]>([
    ["nobody", me(null, { canMake: false })],
    ["another member", me("member", { user: other, ownKey: true })],
    ["the site owner, who may not use a key here", me("owner", { user: { ...other, role: "owner" } })],
  ])("%s: the chapter is there and says why, once, until the page is left", async (_, now) => {
    store.saved.clear();
    const s = await chapter(me("member", { ownKey: true }));
    expect(s.panel).toEqual({ keyLeft: null, letGo: null });
    const says = (typed: boolean) => {
      (elementsWith(s.tree(), "value").find((e) => (e.type as unknown) === LetGo.Provider)!.props.value as (typed: boolean) => void)(typed);
      s.again({}, [[MeContext, now]]);
      expect(elementsWith(s.tree(), "id").some((e) => e.type === "section" && e.props.id === "model")).toBe(true);
      const panel = stage(ModelPanel, s.props(ModelPanel)!, [[MeContext, now]]);
      return words(stage(LetGoNotice, panel.props(LetGoNotice)!).tree());
    };
    expect(says(true)).toBe(`${WHY}, so the key you typed was cleared and not saved.`);
    expect(says(false)).toBe(`${WHY}.`);
  });
});
