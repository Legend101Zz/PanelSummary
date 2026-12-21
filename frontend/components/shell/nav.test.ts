import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import { currentNav, makeSlot, railItems, tabItems } from "./nav";

const labels = (items: { label: string }[]) => items.map((i) => i.label);

describe("railItems", () => {
  it("is My shelf and Settings while the feed is off", () => {
    expect(labels(railItems(FEATURES, true))).toEqual(["My shelf", "Settings"]);
  });
  it("puts Feed first when the feed is on", () => {
    expect(labels(railItems({ ...FEATURES, feed: true }, true))).toEqual(["Feed", "My shelf", "Settings"]);
  });
  it("never lists Make: that is the separate rail button", () => {
    expect(railItems({ ...FEATURES, feed: true }, true).some((i) => i.id === "make")).toBe(false);
  });
});

describe("the shelf word is the maker's own only", () => {
  it("says Shelf in the rail and on the tab bar for everyone who cannot make manga", () => {
    expect(labels(railItems(FEATURES, false))).toEqual(["Shelf", "Settings"]);
    expect(labels(tabItems(FEATURES, "none", false))).toEqual(["Shelf", "You"]);
    expect(labels(tabItems(FEATURES, "empty", false))).toEqual(["Shelf", "Make", "You"]);
  });
  it("says My shelf for the maker in both", () => {
    expect(labels(railItems(FEATURES, true))[0]).toBe("My shelf");
    expect(labels(tabItems(FEATURES, "shown", true))[0]).toBe("My shelf");
  });
});

describe("tabItems", () => {
  it("is My shelf, Make, You while the feed is off, and You is Settings", () => {
    const tabs = tabItems(FEATURES, "shown", true);
    expect(labels(tabs)).toEqual(["My shelf", "Make", "You"]);
    expect(tabs.find((t) => t.label === "You")?.href).toBe("/settings");
    expect(tabs.find((t) => t.label === "Make")?.href).toBe("/upload");
  });
  it("puts Feed first when the feed is on", () => {
    expect(labels(tabItems({ ...FEATURES, feed: true }, "shown", true))).toEqual(["Feed", "My shelf", "Make", "You"]);
  });
});

describe("Make", () => {
  it("is shown for the person who can make, kept empty while we do not know who this is, and gone for everyone else", () => {
    expect(makeSlot({ status: "ready", canMake: true })).toBe("shown");
    expect(makeSlot({ status: "ready", canMake: false })).toBe("none");
    expect(makeSlot({ status: "loading", canMake: false })).toBe("empty");
    expect(makeSlot({ status: "offline", canMake: true })).toBe("empty");
  });
  it("the tab bar keeps its three columns while it waits, and has two without Make", () => {
    expect(labels(tabItems(FEATURES, "none", true))).toEqual(["My shelf", "You"]);
    const waiting = tabItems(FEATURES, "empty", true);
    expect(labels(waiting)).toEqual(["My shelf", "Make", "You"]);
    expect(waiting.find((t) => t.label === "Make")?.empty).toBe(true);
    expect(tabItems(FEATURES, "shown", true).some((t) => t.empty)).toBe(false);
  });
});

describe("currentNav", () => {
  it.each([
    ["/", "shelf"],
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
