import { beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_SAVE_KEY, PENDING_SAVE_MS, backToSave, dropSave, keepMark, leaveSave, leftSave, takeSave, withoutMark } from "./pendingSave";
import { addressed } from "./testing/stage";

const NOW = 1_800_000_000_000;
let data: Record<string, string>;
let page: ReturnType<typeof addressed>;
/** The person is at this address. */
const at = (address: string) => vi.stubGlobal("window", (page = addressed(address)));
beforeEach(() => {
  data = {};
  at("/feed?book=b1&page=3&back=save");
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] });
  return () => vi.unstubAllGlobals();
});

describe("the save that waits for a sign-in", () => {
  it("is given once and only once", () => {
    leaveSave("b1", NOW);
    expect(takeSave(NOW + 5_000)).toBe("b1");
    expect(takeSave(NOW + 5_000)).toBeNull();
    expect(data).toEqual({});
  });

  it("can be looked at without being taken", () => {
    leaveSave("b1", NOW);
    expect(leftSave(NOW)).toBe("b1");
    expect(leftSave(NOW)).toBe("b1");
    expect(takeSave(NOW)).toBe("b1");
    expect(leftSave(NOW)).toBeNull();
  });

  it("is over after ten minutes, and is gone then too", () => {
    leaveSave("b1", NOW);
    expect(takeSave(NOW + PENDING_SAVE_MS)).toBe("b1");
    leaveSave("b1", NOW);
    expect(leftSave(NOW + PENDING_SAVE_MS + 1)).toBeNull();
    expect(takeSave(NOW + PENDING_SAVE_MS + 1)).toBeNull();
    expect(data).toEqual({});
  });

  it("does not count from a time that is still to come (the clock was set back)", () => {
    leaveSave("b1", NOW);
    expect(takeSave(NOW - 1)).toBeNull();
  });

  it("is only the last one", () => {
    leaveSave("b1", NOW);
    leaveSave("b2", NOW);
    expect(takeSave(NOW)).toBe("b2");
    expect(takeSave(NOW)).toBeNull();
  });

  it("is dropped", () => {
    leaveSave("b1", NOW);
    dropSave();
    expect(takeSave(NOW)).toBeNull();
    expect(data).toEqual({});
  });

  it.each(["", "b1", "null", "[]", "{}", '{"book":"b1"}', '{"at":1800000000000}', '{"book":7,"at":1800000000000}', '{"book":"","at":1800000000000}', '{"book":"b1","at":"1800000000000"}', '{"book":"b1","at":18'])("damaged text (%s) is nothing, and goes", (text) => {
    data[PENDING_SAVE_KEY] = text;
    expect(takeSave(NOW)).toBeNull();
    expect(data).toEqual({});
  });

  it("is nothing where the browser keeps nothing, and never throws", () => {
    vi.stubGlobal("sessionStorage", undefined);
    expect(() => leaveSave("b1", NOW)).not.toThrow();
    expect(takeSave(NOW)).toBeNull();
    const no = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("sessionStorage", { getItem: no, setItem: no, removeItem: no });
    expect(() => leaveSave("b1", NOW)).not.toThrow();
    expect(takeSave(NOW)).toBeNull();
    expect(() => dropSave()).not.toThrow();
  });
});

describe("the mark in the address of the return", () => {
  it.each([
    ["/feed?book=b1&page=3", "/feed?book=b1&page=3&back=save"],
    ["/feed", "/feed?back=save"],
    ["/feed?book=b1&back=save", "/feed?book=b1&back=save"],
  ])("%s is asked for as %s", (from, to) => expect(backToSave(from)).toBe(to));

  it.each([
    ["?book=b1&page=3&back=save", "?book=b1&page=3"],
    ["?back=save&book=b1", "?book=b1"],
    ["/feed?back=save", "/feed"],
    ["?back=save", ""],
    ["", ""],
    ["?q=a%20b+c&&x&back=save", "?q=a%20b+c&&x"],
    ["?back=saved&feedback=save&back=", "?back=saved&feedback=save&back="],
  ])("%s without it is %s, and nothing else changes", (from, to) => expect(withoutMark(from)).toBe(to));

  it.each(["/feed", "/feed?book=b1&page=3", "/books/b1/read?page=8", "/feed?back=saved", "/feed?feedback=save", "/feed#back=save"])("nothing that waits counts at %s: this is not its return", (address) => {
    at(address);
    leaveSave("b1", NOW);
    expect(leftSave(NOW)).toBeNull();
    expect(takeSave(NOW)).toBeNull();
    expect(data).toEqual({});
  });

  it("stays while the save waits, and goes with it: used, dropped, or too old", () => {
    for (const [end, late] of [[() => takeSave(NOW), 0], [dropSave, 0], [() => takeSave(NOW + PENDING_SAVE_MS + 1), 1]] as const) {
      at("/feed?book=b1&page=3&back=save#top");
      leaveSave("b1", NOW);
      expect(leftSave(NOW)).toBe("b1");
      page.later();
      expect(page.location.search, String(late)).toBe("?book=b1&page=3&back=save");
      end();
      // not at once: Next has to be there first (SignInNotice says why)
      expect(page.location.search).toBe("?book=b1&page=3&back=save");
      page.later();
      expect(page.location.href).toBe("http://site.test/feed?book=b1&page=3#top");
    }
  });

  it("typed by hand it does nothing, and goes", () => {
    expect(takeSave(NOW)).toBeNull();
    page.later();
    expect(page.location.search).toBe("?book=b1&page=3");
  });

  it("is taken from the address as it is by then: the person can be on another page", () => {
    dropSave();
    page.go("/books/b1");
    page.later();
    expect(page.location.href).toBe("http://site.test/books/b1");
  });

  it("goes along when the page changes its own address, as long as it is there", () => {
    expect(keepMark("/feed?book=b2&page=1")).toBe("/feed?book=b2&page=1&back=save");
    at("/feed?book=b1");
    expect(keepMark("/feed?book=b2&page=1")).toBe("/feed?book=b2&page=1");
  });
});
