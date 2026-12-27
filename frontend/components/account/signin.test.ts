import { describe, expect, it } from "vitest";
import { MAX_NEXT_LENGTH, currentNext, dialogClosesOnPath, nextForSignIn, noticeAfterMove, signinResult, withoutSigninParam } from "./signin";

describe("dialogClosesOnPath (the sign-in dialog belongs to the path it was opened on)", () => {
  it("does not close a dialog that was opened on this very path (a page that opens it on mount, also after a client move)", () => {
    expect(dialogClosesOnPath("/upload", "/upload")).toBe(false);
    expect(dialogClosesOnPath("/books/b", "/books/b")).toBe(false);
  });
  it("closes a dialog that was opened on another path (Back, Forward, a link)", () => {
    expect(dialogClosesOnPath("/", "/settings")).toBe(true);
    expect(dialogClosesOnPath("/books/a", "/books/b")).toBe(true);
    expect(dialogClosesOnPath("/books/a", null)).toBe(true);
  });
  it("has nothing to close when no dialog is open", () => {
    expect(dialogClosesOnPath(null, "/")).toBe(false);
    expect(dialogClosesOnPath(null, null)).toBe(false);
  });
});

describe("currentNext", () => {
  it("drops the signin piece and keeps the rest", () => {
    expect(currentNext("/books/a", "?signin=failed&x=1")).toBe("/books/a?x=1");
    expect(currentNext("/books/a", "?x=1&signin=closed")).toBe("/books/a?x=1");
  });
  it("has no ? when nothing remains", () => {
    expect(currentNext("/books/a", "?signin=failed")).toBe("/books/a");
    expect(currentNext("/", "")).toBe("/");
    expect(currentNext("/", "?")).toBe("/");
  });
  it("reads a percent-encoded or plus-spelled name the way URLSearchParams does", () => {
    expect(currentNext("/p", "?%73ignin=failed&x=1")).toBe("/p?x=1");
    expect(currentNext("/p", "?x=1&%53IGNIN=failed")).toBe("/p?x=1&%53IGNIN=failed");
  });
  it("keeps look-alike names", () => {
    expect(currentNext("/p", "?xsignin=1")).toBe("/p?xsignin=1");
    expect(currentNext("/p", "?x=signin=1")).toBe("/p?x=signin=1");
    expect(currentNext("/p", "?signin2=1&asignin")).toBe("/p?signin2=1&asignin");
    expect(currentNext("/p", "?sign+in=1")).toBe("/p?sign+in=1");
  });
  it("keeps every other piece exactly as written, empty values included", () => {
    expect(currentNext("/books/a/read", "?edition=&page=3")).toBe("/books/a/read?edition=&page=3");
    expect(currentNext("/p", "?a=%20b&c=d+e&f=%E2%9C%93")).toBe("/p?a=%20b&c=d+e&f=%E2%9C%93");
  });
  it("keeps a piece that does not decode, and still strips a real signin", () => {
    expect(currentNext("/p", "?bad=%E0%A4%A&signin=failed")).toBe("/p?bad=%E0%A4%A");
    expect(currentNext("/p", "?%E0%A4%A=1")).toBe("/p?%E0%A4%A=1");
  });
  it("strips every signin piece, not only the first", () => {
    expect(currentNext("/p", "?signin=failed&x=1&signin=closed&%73ignin")).toBe("/p?x=1");
  });
  it("leaves out empty pieces", () => {
    expect(currentNext("/p", "?signin=failed&&x=1&")).toBe("/p?x=1");
  });
  it("works without the leading ?", () => {
    expect(currentNext("/p", "x=1&signin=failed")).toBe("/p?x=1");
  });
});

describe("signinResult", () => {
  it("reads closed and failed", () => {
    expect(signinResult("?signin=closed")).toBe("closed");
    expect(signinResult("?x=1&signin=failed")).toBe("failed");
  });
  it("is null for anything else", () => {
    expect(signinResult("")).toBeNull();
    expect(signinResult("?")).toBeNull();
    expect(signinResult("?signin=ok")).toBeNull();
    expect(signinResult("?signin=")).toBeNull();
    expect(signinResult("?signin")).toBeNull();
    expect(signinResult("?signin=Failed")).toBeNull();
    expect(signinResult("?xsignin=failed")).toBeNull();
    expect(signinResult("?x=signin=failed")).toBeNull();
  });
  it("takes the last signin value", () => {
    expect(signinResult("?signin=closed&signin=failed")).toBe("failed");
    expect(signinResult("?signin=failed&signin=nope")).toBeNull();
  });
  it("decodes the name and the value", () => {
    expect(signinResult("?%73ignin=%66ailed")).toBe("failed");
    expect(signinResult("?signin=clo%73ed")).toBe("closed");
  });
  it("does not throw on a piece that does not decode", () => {
    expect(signinResult("?bad=%E0%A4%A&signin=closed")).toBe("closed");
    expect(signinResult("?signin=%E0%A4%A")).toBeNull();
  });
});

describe("withoutSigninParam", () => {
  it("works on a path and query", () => {
    expect(withoutSigninParam("/books/a?signin=failed&x=1")).toBe("/books/a?x=1");
    expect(withoutSigninParam("/books/a?signin=closed")).toBe("/books/a");
    expect(withoutSigninParam("/books/a")).toBe("/books/a");
    expect(withoutSigninParam("/")).toBe("/");
    expect(withoutSigninParam("/?")).toBe("/");
  });
  it("works on a full URL and keeps the fragment", () => {
    expect(withoutSigninParam("http://localhost:3100/a?signin=failed&x=1#top")).toBe("http://localhost:3100/a?x=1#top");
    expect(withoutSigninParam("http://localhost:3100/a?signin=failed#top")).toBe("http://localhost:3100/a#top");
    expect(withoutSigninParam("/a#frag?signin=1")).toBe("/a#frag?signin=1");
  });
  it("strips every decoded signin piece and keeps the rest byte for byte", () => {
    expect(withoutSigninParam("/r?edition=&signin=failed&page=3&%73ignin=closed")).toBe("/r?edition=&page=3");
    expect(withoutSigninParam("/r?edition=&page=3")).toBe("/r?edition=&page=3");
    expect(withoutSigninParam("/r?xsignin=1&x=signin=1")).toBe("/r?xsignin=1&x=signin=1");
  });
});

describe("noticeAfterMove (the notice is said once)", () => {
  const shown = { result: "closed" as const, at: "/" };
  it("keeps the notice while the person stays on the page it was shown on", () => {
    expect(noticeAfterMove(shown, "/")).toBe(shown);
  });
  it("drops it as soon as the path differs, so coming back does not show it again", () => {
    expect(noticeAfterMove(shown, "/books/a")).toBeNull();
    // the same call a second time, now on the old path, finds nothing: the state was cleared by the first
    let state: typeof shown | null = shown;
    for (const path of ["/books/a", "/"]) state = noticeAfterMove(state, path);
    expect(state).toBeNull();
  });
  it("has nothing to drop when nothing is shown", () => {
    expect(noticeAfterMove(null, "/x")).toBeNull();
  });
  it("compares the path only, a null path (no router yet) counts as a path of its own", () => {
    expect(noticeAfterMove({ result: "failed", at: null }, null)).toEqual({ result: "failed", at: null });
    expect(noticeAfterMove({ result: "failed", at: null }, "/")).toBeNull();
  });
});

describe("nextForSignIn (the server takes a next of at most 512 characters)", () => {
  it("is the current page when it is short enough", () => {
    expect(nextForSignIn("/books/a", "?x=1&signin=failed")).toBe("/books/a?x=1");
    const exactly = "/p?q=" + "a".repeat(MAX_NEXT_LENGTH - "/p?q=".length);
    expect(exactly.length).toBe(MAX_NEXT_LENGTH);
    expect(nextForSignIn("/p", "?q=" + "a".repeat(MAX_NEXT_LENGTH - "/p?q=".length))).toBe(exactly);
  });
  it("falls back to the path alone when the page with its query is longer", () => {
    expect(nextForSignIn("/books/a", "?q=" + "a".repeat(600))).toBe("/books/a");
    expect(nextForSignIn("/p", "?q=" + "a".repeat(MAX_NEXT_LENGTH - "/p?q=".length + 1))).toBe("/p");
  });
  it("falls back to / when even the path is too long", () => {
    expect(nextForSignIn("/" + "a".repeat(600), "")).toBe("/");
  });
  it("never names a secret link, which would stand in the logs on the way: it is the feed then", () => {
    for (const path of ["/s/sEcret_link-0123456789abcdefghijklmnopqrstu", "/s/x/", "/%73/x", "/s"]) expect(nextForSignIn(path, "?debug=1"), path).toBe("/feed");
    expect(nextForSignIn("/m/b1/3", "")).toBe("/m/b1/3");
    expect(nextForSignIn("/m/b1/3", "?part=e1")).toBe("/m/b1/3?part=e1");
    expect(nextForSignIn("/s/x", "?part=e1")).toBe("/feed");
  });
});
