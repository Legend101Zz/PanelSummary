import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeUser, OwnKeyRun } from "@/lib/api";
import type { MeState } from "@/lib/me";
import type { RelayState } from "@/lib/ownKey/relayTab";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
const path = vi.hoisted(() => ({ now: "/shelf" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.now }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), getMe: vi.fn() }));
vi.mock("@/lib/ownKey/relayTab", () => ({ connectRelay: vi.fn() }));
vi.mock("@/lib/ownKey/keyStore", () => ({ keyState: vi.fn(), readKey: vi.fn(), removeKeys: vi.fn() }));

import { getMe } from "@/lib/api";
import { forgetKeys } from "@/lib/forgetKey";
import { MeContext } from "@/lib/me";
import { keyState, readKey, removeKeys } from "@/lib/ownKey/keyStore";
import { connectRelay } from "@/lib/ownKey/relayTab";
import { emptyPage, stage } from "@/lib/testing/stage";
import { RelayContext, type Relay } from "./relay";
import { RelayProvider, relayUrl } from "./RelayProvider";

const RUN: OwnKeyRun = { edition_id: "a".repeat(24), book_id: "b".repeat(24) };
const PERSON: MeUser = { id: "u1", name: "Sample Writer", handle: "writer", email: "writer@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null };
const refresh = vi.fn(async () => undefined);
const me = (over: Partial<MeState> = {}): MeState => ({ status: "ready", user: PERSON, signup: "open", google: true, canMake: true, making: "open", canDelete: true, ownKey: true, ownKeyRun: null, refresh, ...over });

type Made = { url: string; person: string; getKey(pair: string): Promise<string | null>; onState(s: RelayState): void; onRun(run: OwnKeyRun | null): void; onCall(n: { calls: number }): void; close: ReturnType<typeof vi.fn> };
let made: Made[];
const heard = new Map<string, ((e: unknown) => void)[]>();
const ring = (name: string, event: unknown = {}) => heard.get(name)?.forEach((hear) => hear(event));
let lock: { asked: number; released: number };

/** Who our server says is signed in now. Null: nobody. */
const signedIn = (id: string | null) => vi.mocked(getMe).mockImplementation(async () => ({ user: id && { ...PERSON, id } }) as never);

beforeEach(() => {
  vi.mocked(getMe).mockReset();
  signedIn("u1");
  made = [];
  heard.clear();
  path.now = "/shelf";
  refresh.mockClear();
  vi.mocked(connectRelay).mockReset().mockImplementation((given) => {
    const close = vi.fn();
    made.push({ ...(given as unknown as Made), close });
    given.onState("connecting");
    return { close };
  });
  vi.mocked(keyState).mockReset().mockResolvedValue({ saved: true, tested_at: "2026-12-23T10:00:00Z" });
  vi.mocked(readKey).mockReset().mockResolvedValue("a key");
  vi.mocked(removeKeys).mockReset().mockResolvedValue();
  const hears = {
    addEventListener: (name: string, hear: (e: unknown) => void) => void heard.set(name, [...(heard.get(name) ?? []), hear]),
    removeEventListener: (name: string, hear: (e: unknown) => void) => void heard.set(name, (heard.get(name) ?? []).filter((h) => h !== hear)),
  };
  const page = emptyPage({ window: { ...hears, setInterval: (run: () => void, ms: number) => setInterval(run, ms), clearInterval: (id: never) => clearInterval(id) }, document: hears });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("location", { href: "http://site.test/shelf" });
  lock = { asked: 0, released: 0 };
  vi.stubGlobal("navigator", { wakeLock: { request: async () => (lock.asked++, { release: async () => void lock.released++ }) } });
});
afterEach(() => void vi.unstubAllGlobals());

const on = (value: MeState) => stage(RelayProvider, { children: null }, [[MeContext, value]]);
type OnStage = ReturnType<typeof on>;
const relay = (s: OnStage) => (s.all(RelayContext.Provider)[0].props as { value: Relay }).value;
async function opened(value = me({ ownKeyRun: RUN })) {
  const s = on(value);
  await s.settle();
  made[0].onState("open");
  made[0].onRun(RUN);
  await s.settle();
  return s;
}

describe("when there is a socket", () => {
  it("none for a guest, for a person with no run on their own key, and without a key in this browser", async () => {
    for (const value of [me({ status: "loading", user: null, ownKeyRun: RUN }), me({ user: null, ownKey: false }), me()]) {
      const s = on(value);
      await s.settle();
      expect(relay(s).state).toBe("off");
    }
    vi.mocked(keyState).mockResolvedValue({ saved: false, tested_at: null });
    const s = on(me({ ownKeyRun: RUN }));
    await s.settle();
    expect(relay(s)).toMatchObject({ state: "off", key: { saved: false } });
    expect(connectRelay).not.toHaveBeenCalled();
  });

  it("one for a run at work, for the person that the page was loaded for, and with their key", async () => {
    const s = await opened();
    expect(made).toHaveLength(1);
    expect(made[0].person).toBe("u1");
    await made[0].getKey("minimax-flash");
    expect(readKey).toHaveBeenCalledWith("u1", "minimax-flash");
    vi.mocked(readKey).mockResolvedValue(null); // another tab took it out: a request reads it anew, also when this tab has not heard of it yet
    await expect(made[0].getKey("minimax-flash")).resolves.toBeNull();
    expect(relay(s)).toMatchObject({ state: "open", run: RUN, key: { saved: true } });
  });

  it("also while making is closed: the run at work goes on", async () => {
    await opened(me({ ownKeyRun: RUN, ownKey: false }));
    expect(made).toHaveLength(1);
  });

  it("the same one on the next screen", async () => {
    const s = await opened();
    path.now = "/book/x";
    s.draw();
    await s.settle();
    expect([made.length, made[0].close.mock.calls.length, relay(s).state]).toEqual([1, 0, "open"]);
  });

  it("one as soon as the key is there: it was added in Settings", async () => {
    vi.mocked(keyState).mockResolvedValue({ saved: false, tested_at: null });
    const s = on(me({ ownKeyRun: RUN }));
    await s.settle();
    vi.mocked(keyState).mockResolvedValue({ saved: true, tested_at: null });
    path.now = "/shelf/again";
    s.draw();
    await s.settle();
    expect(made).toHaveLength(1);
  });

  it("goes to our own address, as a socket", () => {
    expect(relayUrl("http://localhost:8000", "http://localhost:3000/shelf")).toBe("ws://localhost:8000/relay");
    expect(relayUrl("https://site.test/api", "https://site.test/shelf")).toBe("wss://site.test/api/relay");
    expect(relayUrl("/api", "https://site.test/shelf")).toBe("wss://site.test/api/relay");
  });
});

describe("what ends it", () => {
  it("the end of the run", async () => {
    const s = await opened();
    made[0].onRun(null);
    await s.settle();
    expect([made[0].close.mock.calls.length, relay(s).state, refresh.mock.calls.length]).toEqual([1, "off", 1]);
  });

  it("the key goes (sign-out, Remove key, another tab): before anything else happens, and it does not open again", async () => {
    const s = await opened();
    let closedFirst = false;
    vi.mocked(removeKeys).mockImplementation(async () => void (closedFirst = made[0].close.mock.calls.length === 1));
    await forgetKeys();
    expect(closedFirst).toBe(true);
    s.again({ children: null }, [[MeContext, me({ ownKeyRun: RUN })]]);
    await s.settle();
    expect([made.length, relay(s).state, relay(s).key.saved]).toEqual([1, "off", false]);
  });

  it("the key goes: it is known which manga stopped here, until a key is here again", async () => {
    const s = await opened();
    expect(relay(s).stoppedHere).toBeNull();
    await forgetKeys();
    await forgetKeys(); // another tab says it once more
    await s.settle();
    expect(relay(s).stoppedHere).toBe(RUN.edition_id);
    vi.mocked(keyState).mockResolvedValue({ saved: false, tested_at: null });
    path.now = "/settings";
    s.draw();
    await s.settle();
    expect(relay(s).stoppedHere).toBe(RUN.edition_id);
    vi.mocked(keyState).mockResolvedValue({ saved: true, tested_at: null });
    path.now = "/shelf/again";
    s.draw();
    await s.settle();
    expect(relay(s).stoppedHere).toBeNull();
  });

  it("the key goes while an older look into the key store is still out: what that look finds is not believed", async () => {
    let found!: (state: { saved: boolean; tested_at: string | null }) => void;
    vi.mocked(keyState).mockImplementation(() => new Promise((yes) => (found = yes)));
    const s = on(me({ ownKeyRun: RUN }));
    await s.settle();
    await forgetKeys();
    found({ saved: true, tested_at: "2026-12-23T10:00:00Z" });
    await s.settle();
    expect([made.length, relay(s).state, relay(s).key.saved]).toEqual([0, "off", false]);
  });

  it("another person, or nobody, is signed in now", async () => {
    for (const [user, says] of [[null, "gone"], [{ ...PERSON, id: "u2" }, "other"]] as const) {
      made = [];
      const s = await opened();
      s.again({ children: null }, [[MeContext, me({ user, ownKeyRun: user ? RUN : null })]]);
      await s.settle();
      expect([made.length, made[0].close.mock.calls.length, relay(s).state]).toEqual([1, 1, "off"]);
      await expect(relay(s).ready()).resolves.toBe(says);
      expect(made).toHaveLength(1);
    }
  });

  it("another person is signed in behind an open tab: every screen can say so, until the first one is back", async () => {
    const s = await opened();
    const now = async (over: Partial<MeState>) => {
      s.again({ children: null }, [[MeContext, me(over)]]);
      await s.settle();
      return relay(s).someoneElse;
    };
    const other = { user: { ...PERSON, id: "u2" } };
    expect(relay(s).someoneElse).toBe(false);
    expect(await now(other)).toBe(true);
    expect(await now({ status: "offline", user: null })).toBe(true); // no answer says nothing about who is here
    expect(await now({ ...other, ownKey: false })).toBe(false); // they have no own key to use: nothing on the page is held back from them
    expect(await now({ ...other, ownKey: false, ownKeyRun: RUN })).toBe(true);
    expect(await now({ user: null })).toBe(false);
    expect(await now({})).toBe(false);
    expect([made.length, relay(s).state]).toEqual([1, "off"]);
  });

  it.each([["own keys too", true], ["no own keys", false]])("the first one is back in another tab: this one asks when it is seen again, and knows their key again (the other has %s)", async (_, ownKey) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = await opened();
    const now = async (over: Partial<MeState>) => {
      s.again({ children: null }, [[MeContext, me(over)]]);
      await s.settle();
    };
    await now({ user: { ...PERSON, id: "u2" }, ownKey });
    vi.mocked(keyState).mockClear();
    try {
      path.now = "/settings"; // the other one goes to another screen, and comes back to the tab: neither looks into the key store
      s.draw();
      await s.settle();
      ring("focus");
      await s.settle();
      expect([refresh.mock.calls.length, vi.mocked(keyState).mock.calls.length, relay(s).key.saved]).toEqual([1, 0, null]);
      await now({ ownKeyRun: RUN });
      expect(relay(s)).toMatchObject({ someoneElse: false, key: { saved: true } });
      expect(vi.mocked(keyState).mock.calls.every(([id]) => id === "u1")).toBe(true);
      expect(made).toHaveLength(2); // and their run goes on here
      vi.setSystemTime(Date.now() + 60_000);
      vi.mocked(keyState).mockClear();
      ring("focus");
      await s.settle();
      expect([refresh.mock.calls.length, vi.mocked(keyState).mock.calls.length]).toEqual([1, 1]); // as before: a look, and no question
    } finally {
      vi.useRealTimers();
    }
  });

  it("not an answer that did not come", async () => {
    const s = await opened();
    s.again({ children: null }, [[MeContext, me({ status: "offline", user: null, ownKeyRun: undefined })]]);
    await s.settle();
    expect([made[0].close.mock.calls.length, relay(s).state]).toEqual([0, "open"]);
  });

  it("own keys were switched off: after some failed tries the page asks, and hears of no run", async () => {
    const s = await opened();
    for (let n = 0; n < 3; n++) made[0].onState("closed");
    expect(refresh).toHaveBeenCalledTimes(1);
    s.again({ children: null }, [[MeContext, me({ ownKey: false })]]);
    await s.settle();
    expect([made[0].close.mock.calls.length, relay(s).state]).toEqual([1, "off"]);
  });

  it("the page goes", async () => {
    const s = await opened();
    s.leave();
    expect(made[0].close).toHaveBeenCalledTimes(1);
  });
});

describe("a paid press", () => {
  it("waits for the socket, and is told when there is no key", async () => {
    const s = on(me());
    await s.settle();
    const waits = relay(s).ready();
    await s.settle();
    expect(made).toHaveLength(1);
    made[0].onState("open");
    await expect(waits).resolves.toBe("open");
    vi.mocked(keyState).mockResolvedValue({ saved: false, tested_at: null });
    await expect(relay(s).ready()).resolves.toBe("no-key");
    vi.mocked(keyState).mockRejectedValue(new Error("no store"));
    await expect(relay(s).ready()).resolves.toBe("no-key");
  });
});

describe("who is signed in now, asked before the key can be used", () => {
  it("a run at work: the socket opens only after our server has said that it is still this person", async () => {
    let say!: (me: never) => void;
    vi.mocked(getMe).mockImplementation(() => new Promise((answer) => (say = answer)));
    const s = on(me({ ownKeyRun: RUN }));
    await s.settle();
    expect([made.length, relay(s).state]).toEqual([0, "connecting"]);
    say({ user: PERSON } as never);
    await s.settle();
    expect(made).toHaveLength(1);
  });

  it("somebody else, or nobody: no socket, and the page asks who it is", async () => {
    for (const id of ["u2", null]) {
      refresh.mockClear();
      signedIn(id);
      const s = on(me({ ownKeyRun: RUN }));
      await s.settle();
      expect([made.length, relay(s).state, refresh.mock.calls.length]).toEqual([0, "off", 1]);
    }
  });

  it("no answer: the socket of a run at work opens all the same, for it says whose it is, and our server refuses another", async () => {
    vi.mocked(getMe).mockRejectedValue(new Error("offline"));
    const s = on(me({ ownKeyRun: RUN }));
    await s.settle();
    expect([made.length, made[0].person]).toEqual([1, "u1"]);
  });

  it("also after a sleep: somebody else can have signed in meanwhile", async () => {
    const s = await opened();
    signedIn("u2");
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
    ring("resume");
    await s.settle();
    vi.useRealTimers();
    expect([made.length, made[0].close.mock.calls.length, relay(s).state]).toEqual([1, 1, "off"]);
  });

  it("nothing opens when the key goes, or the page, while the question is out", async () => {
    for (const goes of [() => forgetKeys(), (s: OnStage) => s.leave()]) {
      let say!: (me: never) => void;
      vi.mocked(getMe).mockImplementation(() => new Promise((answer) => (say = answer)));
      const s = on(me({ ownKeyRun: RUN }));
      await s.settle();
      await goes(s);
      say({ user: PERSON } as never);
      await s.settle();
      expect(made).toHaveLength(0);
    }
  });

  it("a press asks each time, also over an open socket, and goes nowhere without a yes", async () => {
    const s = await opened();
    vi.mocked(getMe).mockRejectedValueOnce(new Error("offline"));
    await expect(relay(s).ready()).resolves.toBe("no-answer");
    expect([relay(s).state, refresh.mock.calls.length]).toEqual(["open", 0]);
    signedIn("u2");
    await expect(relay(s).ready()).resolves.toBe("other");
    expect([made.length, made[0].close.mock.calls.length, refresh.mock.calls.length]).toEqual([1, 1, 1]);
    signedIn(null);
    await expect(relay(s).ready()).resolves.toBe("gone");
  });

  it("a second look into the key store, while the one of a press is out, does not make that press say that there is no key", async () => {
    const s = on(me());
    await s.settle();
    const found: ((state: { saved: boolean; tested_at: string | null }) => void)[] = [];
    vi.mocked(keyState).mockImplementation(() => new Promise((yes) => void found.push(yes)));
    const waits = relay(s).ready();
    await s.settle();
    path.now = "/shelf/again"; // the person goes to another screen
    s.draw();
    await s.settle();
    expect(found).toHaveLength(2);
    found[0]({ saved: true, tested_at: null });
    await s.settle();
    found[1]({ saved: true, tested_at: null });
    await s.settle();
    made[0]?.onState("open");
    await expect(waits).resolves.toBe("open");
  });

  it("a press while the key goes: there is none", async () => {
    const s = on(me());
    await s.settle();
    let found!: (state: { saved: boolean; tested_at: string | null }) => void;
    vi.mocked(keyState).mockImplementation(() => new Promise((yes) => (found = yes)));
    const waits = relay(s).ready();
    await s.settle();
    await forgetKeys();
    found({ saved: true, tested_at: null });
    await expect(waits).resolves.toBe("no-key");
    expect(made).toHaveLength(0);
  });

  it("a press asks once, not again for the socket that it opens", async () => {
    const s = on(me());
    await s.settle();
    const waits = relay(s).ready();
    await s.settle();
    made[0].onState("open");
    await expect(waits).resolves.toBe("open");
    expect(getMe).toHaveBeenCalledTimes(1);
  });
});

describe("while it draws", () => {
  it("keeps the screen on, and asks again when the tab is shown again", async () => {
    const s = await opened();
    expect(lock).toEqual({ asked: 1, released: 0 });
    ring("visibilitychange");
    await s.settle();
    expect(lock.asked).toBe(2);
    made[0].onRun(null);
    await s.settle();
    expect(lock.released).toBeGreaterThan(0);
  });

  it("a browser without that, or one that refuses, draws all the same", async () => {
    vi.stubGlobal("navigator", {});
    expect(relay(await opened()).state).toBe("open");
    made = [];
    vi.stubGlobal("navigator", { wakeLock: { request: async () => Promise.reject(new Error("battery")) } });
    expect(relay(await opened()).state).toBe("open");
  });

  it("closing the tab asks first, and only then", async () => {
    const asks = () => {
      const event = { preventDefault: vi.fn(), returnValue: undefined as unknown };
      ring("beforeunload", event);
      return event.preventDefault.mock.calls.length === 1;
    };
    const idle = on(me());
    await idle.settle();
    expect(asks()).toBe(false);
    const s = await opened();
    expect(asks()).toBe(true);
    void forgetKeys(); // signing out leaves the page at once
    expect(asks()).toBe(false);
    await s.settle();
  });

  it("a press on a mail address is no leaving: that one question is not asked, and each real one is", async () => {
    let now = 5_000;
    vi.stubGlobal("performance", { now: () => now });
    const asks = () => {
      const event = { preventDefault: vi.fn(), returnValue: undefined as unknown };
      ring("beforeunload", event);
      return event.preventDefault.mock.calls.length === 1;
    };
    const press = (protocol: string | null) => ring("click", { target: { closest: () => protocol && { protocol } } });
    await opened();
    press("mailto:");
    expect(asks()).toBe(false);
    expect(asks()).toBe(true); // the page is really left after it
    press("mailto:");
    now += 1_500; // this browser did not take it for leaving
    expect(asks()).toBe(true);
    press("mailto:");
    press(null);
    expect(asks()).toBe(true);
    press("https:");
    expect(asks()).toBe(true);
  });

  it("makes a new connection when the computer wakes up", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const s = await opened();
      vi.advanceTimersByTime(60_000);
      expect(made).toHaveLength(1);
      vi.setSystemTime(Date.now() + 10 * 60_000);
      vi.advanceTimersByTime(60_000);
      await s.settle();
      expect([made.length, made[0].close.mock.calls.length]).toEqual([2, 1]);
      ring("resume");
      await s.settle();
      expect(made).toHaveLength(3);
      s.leave();
    } finally {
      vi.useRealTimers();
    }
  });
});
