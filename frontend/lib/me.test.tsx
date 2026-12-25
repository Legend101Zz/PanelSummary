import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, MeUser } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), getMe: vi.fn() }));

import { getMe } from "@/lib/api";
import { MeProvider, isSiteOwner, loadMe, loadsOnMount, mayUseOwnKey, meLoader, reportMe, startOnce, stillHere, useMe, whoIsHere, type MeData, type MeState } from "@/lib/me";

const getMeMock = vi.mocked(getMe);

const owner: MeUser = {
  id: "u1",
  name: "Sample Owner",
  handle: "sample_owner",
  email: "owner@example.test",
  role: "owner",
  default_visibility: "public",
  welcomed: true,
  handle_can_change_on: null,
};
const ownerAnswer: Me = { user: owner, signup: "open", google: true, can_make: true, can_delete: false };
const guestAnswer: Me = { user: null, signup: "owner", google: false, can_make: false, can_delete: false };

// braces: a hook that returns a function is taken as its clean-up and would call the mock
beforeEach(() => {
  getMeMock.mockReset();
});

describe("whoIsHere", () => {
  it("the same person, another one, nobody, or no answer", async () => {
    getMeMock.mockResolvedValueOnce(ownerAnswer).mockResolvedValueOnce(ownerAnswer).mockResolvedValueOnce(guestAnswer).mockRejectedValueOnce(new Error("no answer"));
    expect([await whoIsHere("u1"), await whoIsHere("u2"), await whoIsHere("u1"), await whoIsHere("u1")]).toEqual(["same", "other", "nobody", "unknown"]);
  });
});

describe("stillHere", () => {
  it("asks the server each time: the same account, another one, nobody, or no answer", async () => {
    getMeMock.mockResolvedValueOnce(ownerAnswer).mockResolvedValueOnce(ownerAnswer).mockResolvedValueOnce(guestAnswer).mockRejectedValueOnce(new Error("no answer"));
    expect([await stillHere("u1"), await stillHere("u2"), await stillHere("u1"), await stillHere("u1")]).toEqual(["yes", "no", "no", "unknown"]);
    expect(getMeMock.mock.calls).toEqual([[], [], [], []]);
  });
});

describe("loadMe", () => {
  it("carries can_delete: a member may delete the account, the owner account may not, an older server says nothing", async () => {
    getMeMock.mockResolvedValueOnce({ ...ownerAnswer, user: { ...owner, role: "member" }, can_make: false, can_delete: true });
    expect((await loadMe()).canDelete).toBe(true);
    getMeMock.mockResolvedValueOnce(ownerAnswer);
    expect((await loadMe()).canDelete).toBe(false);
    getMeMock.mockResolvedValueOnce({ ...guestAnswer, can_delete: undefined } as unknown as Me);
    expect((await loadMe()).canDelete).toBe(false);
  });

  it("a guest answer is ready, with no user", async () => {
    getMeMock.mockResolvedValue(guestAnswer);
    expect(await loadMe()).toEqual({ status: "ready", user: null, signup: "owner", google: false, canMake: false, making: "owner", canDelete: false });
  });

  it("an owner answer is ready, with the user and canMake true", async () => {
    getMeMock.mockResolvedValue(ownerAnswer);
    expect(await loadMe()).toEqual({ status: "ready", user: owner, signup: "open", google: true, canMake: true, making: "owner", canDelete: false });
  });

  it("a rejected load is offline, with no user, and says nothing it did not learn", async () => {
    getMeMock.mockRejectedValue(new Error("down"));
    expect(await loadMe()).toEqual({ status: "offline", user: null, signup: "owner", google: false, canMake: false, making: "owner", canDelete: false });
  });
});

describe("own_key: whether this person may draw with a key of their own, as the server says", () => {
  it("only a ready answer that says yes counts: not a no, not an older server, not no answer", async () => {
    for (const [own_key, may] of [[true, true], [false, false], [undefined, false]] as const) {
      getMeMock.mockResolvedValueOnce({ ...ownerAnswer, own_key });
      expect(mayUseOwnKey(await loadMe())).toBe(may);
    }
    getMeMock.mockRejectedValueOnce(new Error("down"));
    expect(mayUseOwnKey(await loadMe())).toBe(false);
    expect(mayUseOwnKey({ status: "loading", ownKey: true })).toBe(false);
  });
});

describe("own_key_run: their run on a key of their own", () => {
  it("is carried, also while no new one may start", async () => {
    const run = { edition_id: "a".repeat(24), book_id: "b".repeat(24) };
    getMeMock.mockResolvedValueOnce({ ...ownerAnswer, own_key: false, own_key_run: run });
    expect((await loadMe()).ownKeyRun).toEqual(run);
  });
});

describe("making: who may make manga on this site, as the server says", () => {
  it('is "owner" while the server does not say', async () => {
    getMeMock.mockResolvedValueOnce(ownerAnswer);
    expect((await loadMe()).making).toBe("owner");
  });

  it('carries "open" and "owner" as they come', async () => {
    for (const making of ["open", "owner"] as const) {
      getMeMock.mockResolvedValueOnce({ ...guestAnswer, making });
      expect((await loadMe()).making).toBe(making);
    }
  });

  it('is "owner" before anything has answered', () => {
    const Probe = () => createElement("p", null, useMe().making);
    expect(renderToStaticMarkup(createElement(Probe))).toBe("<p>owner</p>");
  });
});

describe("isSiteOwner: the owner role, whoever may make", () => {
  it("is true for the owner role only", () => {
    expect(isSiteOwner({ user: owner })).toBe(true);
    expect(isSiteOwner({ user: { ...owner, role: "member" } })).toBe(false);
    expect(isSiteOwner({ user: null })).toBe(false);
  });
});

describe("the loader behind the provider", () => {
  it("starts loading and loads once on start, again on refresh", async () => {
    getMeMock.mockResolvedValue(guestAnswer);
    const seen: MeData[] = [];
    const loader = meLoader((state) => seen.push(state));
    expect(getMeMock).not.toHaveBeenCalled();
    await loader.refresh();
    expect(getMeMock).toHaveBeenCalledTimes(1);
    getMeMock.mockResolvedValue(ownerAnswer);
    await loader.refresh();
    expect(getMeMock).toHaveBeenCalledTimes(2);
    expect(seen.map((s) => s.user?.handle ?? null)).toEqual([null, "sample_owner"]);
    expect(seen[1].canMake).toBe(true);
  });

  it("after the load of a person fails, the person is gone (offline, user null)", async () => {
    getMeMock.mockResolvedValueOnce(ownerAnswer).mockRejectedValueOnce(new Error("down"));
    const seen: MeData[] = [];
    const loader = meLoader((state) => seen.push(state));
    await loader.refresh();
    await loader.refresh();
    expect(seen[1]).toMatchObject({ status: "offline", user: null });
  });

  it("the latest refresh wins when two overlap", async () => {
    let first: (m: Me) => void = () => {};
    getMeMock.mockImplementationOnce(() => new Promise<Me>((resolve) => (first = resolve)));
    getMeMock.mockResolvedValueOnce(ownerAnswer);
    const seen: MeData[] = [];
    const loader = meLoader((state) => seen.push(state));
    const slow = loader.refresh();
    await loader.refresh();
    first(guestAnswer);
    await slow;
    expect(seen).toHaveLength(1);
    expect(seen[0].user?.handle).toBe("sample_owner");
  });
});

describe("reportMe", () => {
  afterEach(() => vi.unstubAllGlobals());

  const memory = () => {
    const data: Record<string, string> = {};
    return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
  };
  const state = (over: Partial<MeData>): MeData => ({ status: "ready", user: null, signup: "owner", google: false, canMake: false, making: "owner", canDelete: false, ...over });

  it("a ready member answer is remembered as member, then handed on", () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    const set = vi.fn();
    const answer = state({ user: { ...owner, role: "member" }, canDelete: true });
    reportMe(set)(answer);
    expect(store.data["ps-view"]).toBe("member");
    expect(set).toHaveBeenCalledWith(answer);
  });

  it("an offline answer is handed on and does not touch the remembered view", () => {
    const store = memory();
    store.data["ps-view"] = "maker";
    vi.stubGlobal("localStorage", store);
    const set = vi.fn();
    reportMe(set)(state({ status: "offline" }));
    expect(store.data["ps-view"]).toBe("maker");
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("a signed-in person's browser gets the note of the first-visit film, so that signing out does not start it. A guest's does not", () => {
    const store = memory();
    vi.stubGlobal("window", { localStorage: store });
    for (const answer of [state({}), state({ status: "offline" })]) {
      reportMe(vi.fn())(answer);
      expect(store.data["ps-intro"]).toBeUndefined();
    }
    reportMe(vi.fn())(state({ user: { ...owner, role: "member" } }));
    expect(store.data["ps-intro"]).toBe("seen");
  });

  it("storage that throws does not stop the answer reaching the page", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const set = vi.fn();
    expect(() => reportMe(set)(state({ user: owner, canMake: true }))).not.toThrow();
    expect(set).toHaveBeenCalledTimes(1);
  });
});

describe("startOnce", () => {
  it("runs the first time and never again for the same flag (a StrictMode remount keeps the flag)", () => {
    const flag = { current: false };
    const run = vi.fn();
    startOnce(flag, run);
    startOnce(flag, run);
    startOnce(flag, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(flag.current).toBe(true);
  });

  it("another flag (another provider) runs again", () => {
    const run = vi.fn();
    startOnce({ current: false }, run);
    startOnce({ current: false }, run);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("MeProvider and useMe", () => {
  const Probe = () => {
    const me = useMe();
    return createElement("p", null, `${me.status}|${me.user?.handle ?? "nobody"}|${me.signup}|${me.google}|${me.canMake}`);
  };

  it("shows loading with safe defaults before the first answer", () => {
    const html = renderToStaticMarkup(createElement(MeProvider, null, createElement(Probe)));
    expect(html).toContain("loading|nobody|owner|false|false");
  });

  it("a value prop is shown as it is", () => {
    const value: MeState = { status: "ready", user: owner, signup: "open", google: true, canMake: true, making: "owner", canDelete: false, refresh: async () => {} };
    const html = renderToStaticMarkup(createElement(MeProvider, { value }, createElement(Probe)));
    expect(html).toContain("ready|sample_owner|open|true|true");
  });

  // renderToStaticMarkup runs no effects, so "does not load" is tested on the function the mount effect asks.
  it("loads when the page opens, and not when a value was handed in", () => {
    const value: MeState = { status: "ready", user: owner, signup: "open", google: true, canMake: true, making: "owner", canDelete: false, refresh: async () => {} };
    expect(loadsOnMount(undefined)).toBe(true);
    expect(loadsOnMount(value)).toBe(false);
  });

  it("outside a provider, useMe answers as a loading guest", () => {
    expect(renderToStaticMarkup(createElement(Probe))).toContain("loading|nobody|owner|false|false");
  });
});
