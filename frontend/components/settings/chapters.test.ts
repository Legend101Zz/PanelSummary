import { describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import type { MeUser } from "@/lib/api";
import { settingsChapters, shownChapters, showsServerFacts, type ChaptersFor } from "./chapters";

/** Every switch off: what the app was before accounts. FEATURES itself has accounts on from step 2 (task 5). */
const OFF: Features = { ...FEATURES, accounts: false, feed: false, share: false };
const line = (list: { number: string; title: string }[]) => list.map((c) => `${c.number} ${c.title}`);

const person: MeUser = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null };
// these two stand for a person who can make manga (the Drawing chapter is listed); the cases that cannot are in "the Drawing chapter belongs to ..." below
const GUEST = { user: null, canMake: true };
const SIGNED_IN = { user: person, canMake: true };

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

  it("lists seven chapters, in order and renumbered, for a member who can make: Model and key comes after Drawing", () => {
    const seven = settingsChapters(FEATURES, SIGNED_IN);
    expect(line(seven)).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Model and key", "06 Account", "07 About"]);
    expect(seven.map((c) => c.id)).toEqual(["reading", "look", "privacy", "drawing", "model", "account", "about"]);
  });

  it("does not change with the feed or share switches", () => {
    expect(line(settingsChapters({ ...OFF, feed: true, share: true }, GUEST))).toEqual(["01 Reading", "02 Look", "03 Drawing", "04 About"]);
  });
});

describe("the Drawing chapter belongs to the person who can make manga", () => {
  const GUEST_NO = { user: null, canMake: false };
  const MEMBER_NO = { user: person, canMake: false };
  const OWNER_YES = { user: { ...person, role: "owner" as const }, canMake: true };
  const ids = (me: ChaptersFor) => settingsChapters(FEATURES, me).map((c) => c.id);

  it("a guest and a member are not given it", () => {
    expect(ids(GUEST_NO)).not.toContain("drawing");
    expect(ids(MEMBER_NO)).not.toContain("drawing");
    expect(line(settingsChapters(FEATURES, GUEST_NO))).toEqual(["01 Reading", "02 Look", "03 Account", "04 About"]);
    expect(line(settingsChapters(FEATURES, MEMBER_NO))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Account", "05 About"]);
  });

  it("the owner is, in its place after Privacy", () => {
    expect(line(settingsChapters(FEATURES, OWNER_YES))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Account", "06 About", "07 Reports"]);
  });

  it("Reports is the site owner's alone, and the last one: its list comes later than the page, and moves nothing", () => {
    expect(ids(OWNER_YES).at(-1)).toBe("reports");
    for (const me of [GUEST_NO, MEMBER_NO, GUEST, SIGNED_IN]) expect(ids(me)).not.toContain("reports");
    expect(settingsChapters(OFF, OWNER_YES).map((c) => c.id)).not.toContain("reports");
  });

  it("Model and key is a member's who can make: not a guest's, not a member's while making is closed, and not the site owner's (they have no free pages)", () => {
    for (const me of [GUEST_NO, MEMBER_NO, OWNER_YES]) expect(ids(me)).not.toContain("model");
    expect(ids({ user: person, canMake: true })).toContain("model");
  });

  it("Model and key is also the site owner's once they may use a key of their own: that is where it is added", () => {
    expect(line(settingsChapters(FEATURES, { ...OWNER_YES, ownKey: true }))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Drawing", "05 Model and key", "06 Account", "07 About", "08 Reports"]);
    for (const me of [GUEST_NO, MEMBER_NO]) expect(ids({ ...me, ownKey: false })).not.toContain("model");
  });

  it("Model and key is there for whoever still has a key in this browser: it must be possible to remove it. Not while accounts are off", () => {
    for (const me of [MEMBER_NO, OWNER_YES]) expect(ids({ ...me, keyLeft: true })).toContain("model");
    expect(ids({ ...GUEST_NO, keyLeft: true })).not.toContain("model");
    expect(settingsChapters(OFF, { ...MEMBER_NO, keyLeft: true }).map((c) => c.id)).not.toContain("model");
  });

  it("Model and key stays for whoever is here when it held a key of the person before: it says why that key is gone", () => {
    for (const me of [GUEST_NO, MEMBER_NO, OWNER_YES]) expect(ids({ ...me, keyLetGo: true })).toContain("model");
    expect(settingsChapters(OFF, { ...GUEST_NO, keyLetGo: true }).map((c) => c.id)).not.toContain("model");
  });

  it("is also dropped from what the screen draws, with no gap in the numbers", () => {
    const BUILT = ["reading", "look", "drawing", "privacy", "account", "about"] as const;
    expect(line(shownChapters(FEATURES, BUILT, MEMBER_NO))).toEqual(["01 Reading", "02 Look", "03 Privacy", "04 Account", "05 About"]);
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

describe("a member who may make (making is open to everyone)", () => {
  const MEMBER_MAKES = { user: person, canMake: true };
  it("has the Drawing chapter and none of the server's facts", () => {
    expect(settingsChapters(FEATURES, MEMBER_MAKES).map((c) => c.id)).toContain("drawing");
    expect(showsServerFacts(MEMBER_MAKES)).toBe(false);
  });
});
