import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { settingsChapters, shownChapters } from "./chapters";

/** Every switch off: what the app was before accounts. FEATURES itself has accounts on from step 2 (task 5). */
const OFF: Features = { ...FEATURES, accounts: false, feed: false, share: false };
const line = (list: { number: string; title: string }[]) => list.map((c) => `${c.number} ${c.title}`);

describe("settingsChapters", () => {
  it("lists four chapters while every feature is off", () => {
    expect(line(settingsChapters(OFF))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
  });

  it("gives each chapter the id its contents link points to", () => {
    expect(settingsChapters(OFF).map((c) => c.id)).toEqual(["reading", "look", "drawing", "about"]);
  });

  it("lists six chapters, in order and renumbered, when accounts are on (as FEATURES has them)", () => {
    expect(FEATURES.accounts).toBe(true);
    const six = settingsChapters(FEATURES);
    expect(line(six)).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About"]);
    expect(six.map((c) => c.id)).toEqual(["reading", "look", "privacy", "drawing", "account", "about"]);
  });

  it("does not change with the feed or share switches", () => {
    expect(line(settingsChapters({ ...OFF, feed: true, share: true }))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
  });
});

describe("shownChapters", () => {
  const BUILT = ["reading", "look", "drawing", "about"] as const;
  it("numbers what is drawn 01, 02, 03, 04 even when accounts add chapters that have no panel yet", () => {
    const shown = shownChapters({ ...FEATURES, accounts: true }, BUILT);
    expect(line(shown)).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
    expect(shown.map((c) => c.id)).toEqual(["reading", "look", "drawing", "about"]);
  });
  it("keeps every chapter once its panel is built", () => {
    expect(line(shownChapters({ ...FEATURES, accounts: true }, [...BUILT, "privacy", "account"]))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About"]);
  });
});
