import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import type { MeUser } from "@/lib/api";
import { settingsChapters, shownChapters, showsServerFacts } from "./chapters";

/** Every switch off: what the app was before accounts. FEATURES itself has accounts on from step 2 (task 5). */
const OFF: Features = { ...FEATURES, accounts: false, feed: false, share: false };
const line = (list: { number: string; title: string }[]) => list.map((c) => `${c.number} ${c.title}`);

const person: MeUser = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null };
const GUEST = { user: null };
const SIGNED_IN = { user: person };

describe("settingsChapters", () => {
  it("lists four chapters while every feature is off, signed in or not", () => {
    expect(line(settingsChapters(OFF, GUEST))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
    expect(line(settingsChapters(OFF, SIGNED_IN))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
  });

  it("gives each chapter the id its contents link points to", () => {
    expect(settingsChapters(OFF, GUEST).map((c) => c.id)).toEqual(["reading", "look", "drawing", "about"]);
  });

  it("lists Account but not Privacy for a guest when accounts are on", () => {
    expect(FEATURES.accounts).toBe(true);
    const five = settingsChapters(FEATURES, GUEST);
    expect(line(five)).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 Account", "05 About"]);
    expect(five.map((c) => c.id)).toEqual(["reading", "look", "drawing", "account", "about"]);
  });

  it("lists six chapters, in order and renumbered, for a signed-in person", () => {
    const six = settingsChapters(FEATURES, SIGNED_IN);
    expect(line(six)).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About"]);
    expect(six.map((c) => c.id)).toEqual(["reading", "look", "privacy", "drawing", "account", "about"]);
  });

  it("does not change with the feed or share switches", () => {
    expect(line(settingsChapters({ ...OFF, feed: true, share: true }, GUEST))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
  });
});

describe("shownChapters", () => {
  const BUILT = ["reading", "look", "drawing", "about"] as const;
  it("numbers what is drawn 01, 02, 03, 04 even when accounts add chapters that have no panel", () => {
    const shown = shownChapters({ ...FEATURES, accounts: true }, BUILT, SIGNED_IN);
    expect(line(shown)).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
    expect(shown.map((c) => c.id)).toEqual(["reading", "look", "drawing", "about"]);
  });
  it("keeps every chapter once its panel is built", () => {
    expect(line(shownChapters({ ...FEATURES, accounts: true }, [...BUILT, "privacy", "account"], SIGNED_IN))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About"]);
  });
  it("leaves Privacy out for a guest and numbers on without a gap", () => {
    expect(line(shownChapters(FEATURES, [...BUILT, "privacy", "account"], GUEST))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 Account", "05 About"]);
  });
});

describe("showsServerFacts: Server status and Models for each step", () => {
  it("belong to the owner role only", () => {
    expect(showsServerFacts({ user: { ...person, role: "owner" } })).toBe(true);
    expect(showsServerFacts(SIGNED_IN)).toBe(false);
    expect(showsServerFacts(GUEST)).toBe(false);
  });
});
