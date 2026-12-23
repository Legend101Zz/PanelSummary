import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
import type { MeState } from "@/lib/me";
import { bookView, makeView, shelfView } from "./views";

const user = (role: "owner" | "member"): MeUser => ({
  id: "u1",
  name: "Sample Reader",
  handle: "sample",
  email: "reader@example.test",
  role,
  default_visibility: "private",
  welcomed: true,
  handle_can_change_on: null,
});
const me = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });

const GUEST = me({});
const GUEST_OPEN = me({ signup: "open", making: "open" });
const MEMBER = me({ user: user("member") });
const OWNER = me({ user: user("owner"), canMake: true });

describe("shelfView", () => {
  it("is loading until the server has said who this is, and when it did not answer", () => {
    expect(shelfView(me({ status: "loading" }))).toBe("loading");
    expect(shelfView(me({ status: "offline" }))).toBe("loading");
    expect(shelfView(me({ status: "offline", user: user("owner"), canMake: true }))).toBe("loading");
  });
  it("is the maker's for the person who can make", () => {
    expect(shelfView(OWNER)).toBe("maker");
  });
  it("is the stand of public manga for a guest", () => {
    expect(shelfView(GUEST)).toBe("guest");
    expect(shelfView(GUEST_OPEN)).toBe("guest");
  });
  it("is a member's own shelf, with or without books of their own: what they saved stands on it", () => {
    expect(shelfView(MEMBER)).toBe("member");
  });
});

describe("makeView", () => {
  it("is loading until the server has said who this is, and when it did not answer", () => {
    expect(makeView(me({ status: "loading" }))).toBe("loading");
    expect(makeView(me({ status: "offline", signup: "open" }))).toBe("loading");
  });
  it("is the maker's for the person who can make", () => {
    expect(makeView(OWNER)).toBe("maker");
  });
  it("asks a guest to sign in only where anyone may sign in and anyone may make", () => {
    expect(makeView(GUEST_OPEN)).toBe("sign-in");
    expect(makeView(me({ signup: "open", making: "owner" }))).toBe("soon");
    expect(makeView(me({ signup: "owner", making: "open" }))).toBe("soon");
    expect(makeView(GUEST)).toBe("soon");
  });
  it("says making opens soon to a member, in either sign-up mode", () => {
    expect(makeView(MEMBER)).toBe("soon");
    expect(makeView(me({ user: user("member"), signup: "open" }))).toBe("soon");
  });
});

describe("bookView", () => {
  const access = (can_make: boolean, can_edit: boolean) => ({ can_make, can_edit });
  it("is the maker's when the person may make on it", () => {
    expect(bookView(access(true, true))).toBe("maker");
  });
  it("is a reader's page plus Keep private for an owner who may edit but not make", () => {
    expect(bookView(access(false, true))).toBe("owner-no-make");
  });
  it("is a reader's page for everyone else", () => {
    expect(bookView(access(false, false))).toBe("visitor");
  });
});
