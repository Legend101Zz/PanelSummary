import { beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_SAVE_KEY, PENDING_SAVE_MS, dropSave, leaveSave, leftSave, takeSave } from "./pendingSave";

const NOW = 1_800_000_000_000;
let data: Record<string, string>;
beforeEach(() => {
  data = {};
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
