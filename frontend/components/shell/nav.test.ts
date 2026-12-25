import type { MeUser } from "@/lib/api";
import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import { currentNav, homeHref, makeHref, makeSlot, railItems, tabItems } from "./nav";

const OFF = { ...FEATURES, feed: false };
const labels = (items: { label: string }[]) => items.map((i) => i.label);

describe("railItems", () => {
  it("is My shelf and Settings while the feed is off", () => {
    expect(labels(railItems(OFF, true))).toEqual(["My shelf", "Settings"]);
  });
  it("puts Feed first: it is on", () => {
    expect(FEATURES.feed).toBe(true);
    expect(railItems(FEATURES, true).map((i) => [i.label, i.href])).toEqual([["Feed", "/feed"], ["My shelf", "/shelf"], ["Settings", "/settings"]]);
  });
  it("never lists Make: that is the separate rail button", () => {
    expect(railItems(FEATURES, true).some((i) => i.id === "make")).toBe(false);
  });
});

describe("the shelf word", () => {
  it("says Shelf in the rail and on the tab bar to a guest, and while we do not know who this is", () => {
    expect(labels(railItems(FEATURES, false))).toEqual(["Feed", "Shelf", "Settings"]);
    expect(labels(tabItems(FEATURES, "shown", false))).toEqual(["Feed", "Shelf", "Make", "You"]);
    expect(labels(tabItems(FEATURES, "empty", false))).toEqual(["Feed", "Shelf", "Make", "You"]);
  });
  it("says My shelf to every signed-in person in both: what they save stands on it, also when they can't make manga", () => {
    expect(labels(railItems(FEATURES, true))).toEqual(["Feed", "My shelf", "Settings"]);
    expect(labels(tabItems(FEATURES, "shown", true))).toEqual(["Feed", "My shelf", "Make", "You"]);
    expect(labels(tabItems(FEATURES, "none", true))).toEqual(["Feed", "My shelf", "You"]);
  });
});

describe("the name of the site, at the top", () => {
  it("leads where the front door does: a signed-in person to their shelf, everybody else to the feed", () => {
    const user = { id: "u1" } as unknown as MeUser;
    expect(homeHref({ status: "ready", user })).toBe("/shelf");
    for (const me of [{ status: "ready", user: null }, { status: "loading", user: null }, { status: "offline", user }] as const) expect(homeHref(me), me.status).toBe("/feed");
  });
});

describe("tabItems", () => {
  it("is My shelf, Make, You while the feed is off, and You is Settings", () => {
    const tabs = tabItems(OFF, "shown", true);
    expect(labels(tabs)).toEqual(["My shelf", "Make", "You"]);
    expect(tabs.find((t) => t.label === "My shelf")?.href).toBe("/shelf");
    expect(tabs.find((t) => t.label === "You")?.href).toBe("/settings");
    expect(tabs.find((t) => t.label === "Make")?.href).toBe("/upload");
  });
  it("puts Feed first when the feed is on", () => {
    expect(tabItems(FEATURES, "shown", true).map((t) => [t.label, t.href])).toEqual([["Feed", "/feed"], ["My shelf", "/shelf"], ["Make", "/upload"], ["You", "/settings"]]);
  });
});

describe("Make", () => {
  it("is shown for the person who can make, kept empty while we do not know who this is, and gone for a member who cannot", () => {
    const user = { id: "u1" } as unknown as MeUser;
    const me = { status: "ready" as const, canMake: true, user, signup: "open" as const, google: true, making: "open" as const };
    expect(makeSlot(me)).toBe("shown");
    expect(makeSlot({ ...me, canMake: false })).toBe("none");
    expect(makeSlot({ ...me, status: "loading", canMake: false })).toBe("empty");
    expect(makeSlot({ ...me, status: "offline" })).toBe("empty");
  });
  it("has an address for whom it is shown, and none for anybody else", () => {
    const guest = { status: "ready" as const, canMake: false, user: null, signup: "open" as const, google: true, making: "open" as const };
    expect(makeHref(guest)).toBe("/upload");
    expect(makeHref({ ...guest, making: "owner" })).toBeNull();
    expect(makeHref({ ...guest, status: "loading" })).toBeNull();
    expect(makeHref({ ...guest, user: { id: "u1" } as unknown as MeUser })).toBeNull();
  });
  it("a guest has it too where anyone may sign in and making is open: it opens /upload, which asks to sign in", () => {
    const guest = { status: "ready" as const, canMake: false, user: null, signup: "open" as const, google: true, making: "open" as const };
    expect(makeSlot(guest)).toBe("shown");
    expect(tabItems(FEATURES, makeSlot(guest), false).find((t) => t.id === "make")?.href).toBe("/upload");
  });
  it("a guest who could not make anything after signing in is not offered it; the place on the tab bar stays, so nothing jumps when the answer comes", () => {
    const guest = { status: "ready" as const, canMake: false, user: null, signup: "open" as const, google: true, making: "open" as const };
    for (const over of [{ making: "owner" as const }, { signup: "owner" as const }, { google: false }]) expect(makeSlot({ ...guest, ...over })).toBe("empty");
    expect(makeSlot({ ...guest, status: "loading" })).toBe("empty");
  });
  it("the tab bar keeps its four columns while it waits, and has three without Make", () => {
    expect(labels(tabItems(FEATURES, "none", true))).toEqual(["Feed", "My shelf", "You"]);
    const waiting = tabItems(FEATURES, "empty", true);
    expect(labels(waiting)).toEqual(["Feed", "My shelf", "Make", "You"]);
    expect(waiting.find((t) => t.label === "Make")?.empty).toBe(true);
    expect(tabItems(FEATURES, "shown", true).some((t) => t.empty)).toBe(false);
  });
});

describe("currentNav", () => {
  it.each([
    ["/shelf", "shelf"],
    ["/", null],
    ["/books/abc", "shelf"],
    ["/books/abc/read", "shelf"],
    ["/upload", "make"],
    ["/settings", "settings"],
    ["/feed", "feed"],
    ["/nope", null],
    [null, null],
  ] as const)("%s is %s", (path, id) => {
    expect(currentNav(path)).toBe(id);
  });
});
