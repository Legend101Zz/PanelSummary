import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import type { FilmProps } from "./Film";
import { WatchIntro } from "./WatchIntro";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
const Film = (_: FilmProps) => null;
const file = vi.hoisted(() => ({ asked: 0, lost: false }));
vi.mock("./introFile", () => ({
  loadIntro: async () => {
    file.asked++;
    if (file.lost) throw new Error("no line");
    return { Film, example: Promise.resolve("/books/s1/read") };
  },
}));

const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "open", canDelete: false, refresh: async () => {} };
const MEMBER = { ...GUEST, user: { id: "u1", role: "member" } } as unknown as MeState;
let kept: Map<string, string>;
let another: object | null;

beforeEach(() => {
  Object.assign(file, { asked: 0, lost: false });
  kept = new Map();
  another = null;
  vi.stubGlobal("window", emptyPage({ window: { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } } }).window);
  vi.stubGlobal("document", emptyPage({ document: { querySelector: () => another } }).document);
});
afterEach(() => vi.unstubAllGlobals());

function settings(me: MeState = GUEST) {
  const s = stage(WatchIntro, {}, [[MeContext, me]]);
  const opener = { isConnected: true, closest: () => null };
  return {
    ...s,
    opener,
    button: () => s.props(Button)!,
    offered: () => s.all(Button).length > 0,
    press: () => {
      (s.props(Button)!.onClick as (e: unknown) => void)({ currentTarget: opener });
      s.draw();
    },
    film: () => (s.all(Film)[0] as unknown as ReactElement<FilmProps> | undefined)?.props,
    says: () => elementsWith(s.tree(), "role").filter((e) => e.props.role === "alert").map((e) => e.props.children).join(""),
  };
}

describe("Watch the intro, in Settings", () => {
  it("loads nothing by being there, plays the film on a press, and gives the focus back to the button", async () => {
    const s = settings();
    await s.settle();
    expect([s.button().children, file.asked, s.film()]).toEqual(["Watch the intro", 0, undefined]);
    s.press();
    expect(s.button().loading).toBe(true);
    await s.settle();
    expect(s.button().loading).toBe(false);
    expect(s.film()).toMatchObject({ returnFocusTo: s.opener, add: "/upload", example: "/books/s1/read" });
    s.film()!.onClose();
    s.draw();
    expect(s.film()).toBeUndefined();
    s.press();
    await s.settle();
    expect(s.film()).toBeTruthy();
  });

  it("who has seen it here does not get it over the feed afterwards", async () => {
    const s = settings();
    s.press();
    await s.settle();
    expect([...kept]).toEqual([["ps-intro", "seen"]]);
  });

  it("a load that fails is said under the button, and the next press takes the words away and tries again", async () => {
    file.lost = true;
    const s = settings();
    expect(s.says()).toBe("");
    s.press();
    await s.settle();
    expect([s.says(), s.film(), kept.size]).toEqual(["The intro could not be loaded. Try again.", undefined, 0]);
    file.lost = false;
    s.press();
    expect(s.says()).toBe("");
    await s.settle();
    expect(s.film()).toBeTruthy();
  });

  it("is offered to whoever can make a manga here, or could after signing in, and to nobody else: the film ends with that", async () => {
    const [closed, asking] = [{ ...GUEST, making: "owner" } as MeState, { ...GUEST, status: "loading", making: "owner" } as MeState];
    expect([GUEST, { ...closed, canMake: true, user: MEMBER.user }].map((me) => settings(me as MeState).offered())).toEqual([true, true]);
    expect([closed, { ...GUEST, signup: "owner" }, MEMBER, asking, { ...asking, status: "offline" }].map((me) => settings(me as MeState).offered())).toEqual([false, false, false, false, false]);
    // a film that plays is not taken away when the server is asked again and does not answer
    const s = settings();
    s.press();
    await s.settle();
    s.again({}, [[MeContext, { ...asking, status: "offline" }]]);
    expect(s.film()).toMatchObject({ add: "/upload" });
  });

  it("goes on when somebody signs in meanwhile, and does not open over another dialog", async () => {
    const s = settings();
    s.press();
    await s.settle();
    s.again({}, [[MeContext, MEMBER]]);
    expect(s.film()).toBeTruthy();
    const late = settings();
    late.press();
    another = {};
    await late.settle();
    expect(late.film()).toBeUndefined();
    expect(late.button().loading).toBe(false);
  });
});
