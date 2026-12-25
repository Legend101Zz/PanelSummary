import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage } from "@/lib/testing/stage";
import { holdPresses } from "./holdPresses";

let heard: { type: string; run: (e: object) => void }[];
beforeEach(() => {
  vi.useFakeTimers();
  heard = [];
  vi.stubGlobal(
    "window",
    emptyPage({
      window: {
        addEventListener: (type: string, run: (e: object) => void, capture: boolean) => void (capture && heard.push({ type, run })),
        removeEventListener: (type: string, run: (e: object) => void) => void (heard = heard.filter((h) => h.type !== type || h.run !== run)),
      },
    }).window,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const PAGE = { name: "the page" } as unknown as Element;
/** What the page gets of an event: true when it comes through and does what the browser makes of it. */
function gets(type: string, over: object = {}): boolean {
  let [through, does] = [true, true];
  const e = { type, target: PAGE, detail: type === "pointerdown" ? 0 : 1, timeStamp: 1e12, preventDefault: () => void (does = false), stopImmediatePropagation: () => void (through = false), ...over };
  heard.filter((h) => h.type === type).forEach((h) => h.run(e));
  expect(through).toBe(does);
  return through;
}
const [down, up] = [() => void gets("pointerdown"), (over: object = {}) => [gets("mousedown", over), gets("click", over)]];
const tap = (over: object = {}) => (down(), up(over));
const [HELD, THROUGH] = [
  [false, false],
  [true, true],
];
const pass = (ms: number) => vi.advanceTimersByTime(ms);

describe("a press that was meant for what stood there before", () => {
  it("reaches nothing: neither the focus nor the click, in the first 400 ms after the screen has changed", () => {
    holdPresses().changed();
    pass(120);
    expect(tap()).toEqual(HELD);
    pass(401);
    expect(tap()).toEqual(THROUGH);
  });

  it("each one starts the 400 ms anew: whoever taps fast goes on tapping", () => {
    holdPresses().changed();
    for (let i = 0; i < 6; i++) {
      pass(300);
      expect(tap()).toEqual(HELD);
    }
    pass(401);
    expect(tap()).toEqual(THROUGH);
  });

  it("also when it began before the change, or in the 400 ms, and the finger leaves long after", () => {
    const paper = holdPresses();
    down();
    paper.changed();
    pass(3000);
    expect(up()).toEqual(HELD);
    holdPresses().changed();
    pass(100);
    down();
    pass(3000);
    expect(up()).toEqual(HELD);
  });

  it("not a key, nor a screen reader that presses: they know where they are", () => {
    holdPresses().changed();
    expect(gets("click", { detail: 0 })).toBe(true);
    // and one that sends no more than the click is judged by that
    expect(gets("click")).toBe(false);
    pass(401);
    expect(gets("click")).toBe(true);
  });

  it("goes by the clock of the page, not by the stamp on the event: some browsers have another one there", () => {
    for (const timeStamp of [0, -5e9, 1.7e12]) {
      holdPresses().changed();
      down();
      expect(up({ timeStamp }), String(timeStamp)).toEqual(HELD);
      pass(401);
      down();
      expect(up({ timeStamp }), String(timeStamp)).toEqual(THROUGH);
    }
  });

  it("`after`: how long the new thing takes none. 0 holds only what began before it", () => {
    const paper = holdPresses({ after: 0 });
    expect(tap()).toEqual(HELD); // as long as nothing has changed, all of them
    down();
    pass(5);
    paper.changed();
    expect(up()).toEqual(HELD);
    pass(1);
    expect(tap()).toEqual(THROUGH);
  });

  it("`on`: only on what is new", () => {
    const button = { name: "a button" } as unknown as Element;
    holdPresses({ on: (at) => at === button }).changed();
    expect(tap()).toEqual(THROUGH);
    expect(tap({ target: button })).toEqual(HELD);
  });

  it("leaves the page alone as soon as one counts, or when it is stopped", () => {
    holdPresses().changed();
    expect(heard).toHaveLength(3);
    pass(500);
    tap();
    expect(heard).toEqual([]);
    const other = holdPresses();
    other.stop();
    expect(heard).toEqual([]);
  });
});
