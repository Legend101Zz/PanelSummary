import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REST_MS, afterRest } from "./resting";

describe("afterRest: pictures are asked for once the page number rests", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const asker = () => {
    const asked: number[] = [];
    return { asked, pages: afterRest((n) => void asked.push(n)) };
  };

  it("a single press asks at once", () => {
    const { asked, pages } = asker();
    pages.change(2);
    expect(asked).toEqual([2]);
    vi.advanceTimersByTime(1000);
    expect(asked).toEqual([2]);
    pages.change(3); // the first change after a rest
    expect(asked).toEqual([2, 3]);
  });

  it("a held key, 20 changes in 600 ms, asks for two pages: the first and the one it stops on", () => {
    const { asked, pages } = asker();
    for (let n = 1; n <= 20; n++) {
      pages.change(n);
      vi.advanceTimersByTime(30);
    }
    expect(asked).toEqual([1]);
    vi.advanceTimersByTime(REST_MS);
    expect(asked).toEqual([1, 20]);
  });

  it("waits about 150 ms of rest, counted from the last change", () => {
    const { asked, pages } = asker();
    pages.change(1);
    vi.advanceTimersByTime(100);
    pages.change(2);
    vi.advanceTimersByTime(REST_MS - 1);
    expect(asked).toEqual([1]);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual([1, 2]);
    expect(REST_MS).toBe(150);
  });

  it("asks nothing after it is stopped, and starts rested again", () => {
    const { asked, pages } = asker();
    pages.change(1);
    pages.change(2);
    pages.stop();
    vi.advanceTimersByTime(1000);
    expect(asked).toEqual([1]);
    pages.change(3);
    expect(asked).toEqual([1, 3]);
  });
});
