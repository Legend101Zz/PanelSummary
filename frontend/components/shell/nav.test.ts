import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import { currentNav, railItems, tabItems } from "./nav";

const labels = (items: { label: string }[]) => items.map((i) => i.label);

describe("railItems", () => {
  it("is My shelf and Settings while the feed is off", () => {
    expect(labels(railItems(FEATURES))).toEqual(["My shelf", "Settings"]);
  });
  it("puts Feed first when the feed is on", () => {
    expect(labels(railItems({ ...FEATURES, feed: true }))).toEqual(["Feed", "My shelf", "Settings"]);
  });
  it("never lists Make: that is the separate rail button", () => {
    expect(railItems({ ...FEATURES, feed: true }).some((i) => i.id === "make")).toBe(false);
  });
});

describe("tabItems", () => {
  it("is My shelf, Make, You while the feed is off, and You is Settings", () => {
    const tabs = tabItems(FEATURES);
    expect(labels(tabs)).toEqual(["My shelf", "Make", "You"]);
    expect(tabs.find((t) => t.label === "You")?.href).toBe("/settings");
    expect(tabs.find((t) => t.label === "Make")?.href).toBe("/upload");
  });
  it("puts Feed first when the feed is on", () => {
    expect(labels(tabItems({ ...FEATURES, feed: true }))).toEqual(["Feed", "My shelf", "Make", "You"]);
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
