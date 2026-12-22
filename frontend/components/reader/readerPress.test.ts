import { describe, expect, it } from "vitest";
import { PAID_GUARD_MS, PAID_LINE_MS } from "@/components/ui/paidGuard";
import { createReaderPress } from "./readerPress";

/** A reader paid button's guard with a fake timer and the line it shows. */
function setup() {
  const timers: Array<{ at: number; run: () => void; id: number }> = [];
  let now = 0;
  let id = 0;
  const seen = { line: false, said: 0 };
  const press = createReaderPress({
    later: (run, ms) => {
      timers.push({ at: now + ms, run, id: ++id });
      return id;
    },
    clear: (x) => void timers.splice(0, timers.length, ...timers.filter((t) => t.id !== x)),
    line: (shown) => void (seen.line = shown),
    sayAgain: () => void seen.said++,
  });
  const advance = (to: number) => {
    now = to;
    for (const t of [...timers].sort((a, b) => a.at - b.at)) {
      if (t.at > to) continue;
      timers.splice(timers.indexOf(t), 1);
      t.run();
    }
  };
  /** A real press: it begins on the button (pointerdown or a fresh Enter) and its click follows at once. */
  const tap = (at: number, settledAt: number | null) => {
    advance(at);
    press.mark(at);
    return press.click(at, settledAt);
  };
  return { press, seen, advance, tap };
}

describe("the reader's Retry failed pages and Resume drawing: the book page's 400 ms guard", () => {
  it("a press within 400 ms of the button appearing (the PageState after a page turn) is refused: nothing is sent and the line shows", () => {
    const t = setup();
    const appeared = 1000;
    expect(t.tap(appeared + 120, appeared)).toBe(false);
    expect(t.seen.line).toBe(true);
    expect(t.tap(appeared + PAID_GUARD_MS - 1, appeared)).toBe(false);
  });

  it("the next press, 400 ms after the refusal on a button that stays still, is taken, and the line goes", () => {
    const t = setup();
    const appeared = 1000;
    expect(t.tap(appeared + 100, appeared)).toBe(false);
    expect(t.tap(appeared + 100 + PAID_GUARD_MS, appeared)).toBe(true);
    expect(t.seen.line).toBe(false);
  });

  it("a press on a button that has been there 400 ms is taken at once, with no line", () => {
    const t = setup();
    expect(t.tap(1000 + PAID_GUARD_MS, 1000)).toBe(true);
    expect(t.seen.line).toBe(false);
  });

  it("the line goes 6 s after the refusal; the refusal is remembered, so the next press is taken", () => {
    const t = setup();
    expect(t.tap(1100, 1000)).toBe(false);
    t.advance(1100 + PAID_LINE_MS);
    expect(t.seen.line).toBe(false);
    expect(t.tap(9000, 1000)).toBe(true);
  });

  it("the button moved (the clock started again) since: a press within 400 ms of the move is refused", () => {
    const t = setup();
    expect(t.tap(5000, 4800)).toBe(false);
  });

  it("a click with no press that began on the button (a bare click) is refused once; the next, 400 ms later on a still button, is taken", () => {
    const t = setup();
    t.advance(5000);
    expect(t.press.click(5000, 1000)).toBe(false);
    expect(t.press.click(5000 + PAID_GUARD_MS, 1000)).toBe(true);
  });

  it("a press that was cancelled (a scroll took the pointer) is a bare click", () => {
    const t = setup();
    t.advance(5000);
    t.press.mark(5000);
    t.press.unmark();
    expect(t.press.click(5000, 1000)).toBe(false);
  });

  it("one click uses the press that began it: a second click with no new press is a bare click", () => {
    const t = setup();
    expect(t.tap(5000, 1000)).toBe(true);
    expect(t.press.click(5001, 1000)).toBe(false);
  });

  it("not on the page: the line goes; after dispose nothing is taken", () => {
    const t = setup();
    expect(t.tap(1100, 1000)).toBe(false);
    t.press.away();
    expect(t.seen.line).toBe(false);
    t.press.dispose();
    expect(t.tap(9000, 1000)).toBe(false);
  });
});
