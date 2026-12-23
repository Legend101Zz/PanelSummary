import { describe, expect, it } from "vitest";
import type { LibraryBook, MeUser } from "@/lib/api";
import type { MeState } from "@/lib/me";
import { bookView, makeView, publicStand, shelfView } from "./views";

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
const book = { id: "b1" } as LibraryBook;

describe("shelfView", () => {
  it("is loading until the server has said who this is, and when it did not answer", () => {
    expect(shelfView(me({ status: "loading" }), [])).toBe("loading");
    expect(shelfView(me({ status: "offline" }), [book])).toBe("loading");
    expect(shelfView(me({ status: "offline", user: user("owner"), canMake: true }), [book])).toBe("loading");
  });
  it("is the maker's for the person who can make, with or without books", () => {
    expect(shelfView(OWNER, [])).toBe("maker");
    expect(shelfView(OWNER, [book])).toBe("maker");
  });
  it("is the stand of public manga for a guest, whatever books were loaded", () => {
    expect(shelfView(GUEST, [])).toBe("guest");
    expect(shelfView(GUEST_OPEN, [book])).toBe("guest");
  });
  it("is empty for a member with no books, and the member's own shelf with some", () => {
    expect(shelfView(MEMBER, [])).toBe("member-empty");
    expect(shelfView(MEMBER, [book])).toBe("member");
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

describe("publicStand: what the stand of public manga shows", () => {
  const A = [{ id: "a" }];
  const failed = { message: "It did not load.", offline: false };
  const offline = { message: "It did not load.", offline: true };

  it("a guest shows their own list, a member with no books shows the public list", () => {
    expect(publicStand("guest", A, null, null, null).list).toBe(A);
    expect(publicStand("member-empty", [], A, null, null).list).toBe(A);
  });
  it("is loading while the list is not there and nothing failed", () => {
    expect(publicStand("guest", null, null, null, null)).toEqual({ list: null, error: null, loading: true });
    expect(publicStand("member-empty", [], null, null, null)).toEqual({ list: null, error: null, loading: true });
  });
  it("a public list that failed is an error and no list: never an empty stand that says No manga to read yet", () => {
    const state = publicStand("member-empty", [], null, null, offline);
    expect(state).toEqual({ list: null, error: offline, loading: false });
    expect(publicStand("member-empty", [], null, null, failed).list).toBeNull();
  });
  it("a good public list wins over an old failure of it", () => {
    expect(publicStand("member-empty", [], A, null, null).error).toBeNull();
  });
  it("the failure of the person's own list still shows on the stand, and a guest never uses the public error", () => {
    expect(publicStand("member-empty", [], A, failed, null).error).toBe(failed);
    expect(publicStand("guest", null, null, failed, offline).error).toBe(failed);
  });
});
