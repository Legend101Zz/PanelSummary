import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyPage, stage } from "@/lib/testing/stage";
import { useFilmClock } from "./useFilmClock";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

const DURATIONS = [3000, 4000, 6000, 4000];
/** Who listens for the tab to go away and to come back. */
const heard = new Set<() => void>();
const doc = { visibilityState: "visible" };

beforeEach(() => {
  vi.useFakeTimers();
  heard.clear();
  doc.visibilityState = "visible";
  vi.stubGlobal("window", emptyPage({ window: { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout } }).window);
  const listen = { addEventListener: (type: string, run: () => void) => void (type === "visibilitychange" && heard.add(run)), removeEventListener: (_: string, run: () => void) => void heard.delete(run) };
  vi.stubGlobal("document", Object.assign(doc, listen));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function clock(over: { moving?: boolean } = {}) {
  let now!: ReturnType<typeof useFilmClock>;
  const Clock = (o: { moving: boolean }) => ((now = useFilmClock({ durations: DURATIONS, ...o })), null);
  const s = stage(Clock, { moving: true, ...over });
  return {
    scene: () => now.scene,
    paused: () => now.paused,
    next() {
      now.next();
      s.draw();
    },
    /** Time goes by, and what it changes is drawn. */
    pass(ms: number) {
      for (let left = ms; left > 0; left -= 50) {
        vi.advanceTimersByTime(Math.min(50, left));
        s.draw();
      }
    },
    /** The browser freezes a page that is out of sight: what it tells the page counts, and nothing that is drawn later. */
    tab(visibilityState: "visible" | "hidden") {
      doc.visibilityState = visibilityState;
      [...heard].forEach((run) => run());
    },
    draw: s.draw,
    moving: (moving: boolean) => s.again({ moving }),
    leave: s.leave,
  };
}

describe("the film's clock", () => {
  it("goes on by itself after 3, 7, 13 and 17 seconds, and stays on the last scene", () => {
    const c = clock();
    const seen: [number, number][] = [];
    for (let ms = 0; ms < 60_000; ms += 50) {
      const before = c.scene();
      c.pass(50);
      if (c.scene() !== before) seen.push([ms + 50, c.scene()]);
    }
    expect(seen).toEqual([[3000, 1], [7000, 2], [13000, 3], [17000, 4]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count the time in the background: the scene goes on where it was", () => {
    const c = clock();
    c.pass(9000); // two seconds into the third scene, which has six
    expect([c.scene(), c.paused()]).toEqual([2, false]);
    c.tab("hidden");
    vi.advanceTimersByTime(60_000); // frozen: nothing is drawn while it is away
    c.tab("visible");
    c.draw();
    expect([c.scene(), c.paused()]).toEqual([2, false]);
    c.pass(3950);
    expect(c.scene()).toBe(2);
    c.pass(50);
    expect(c.scene()).toBe(3);
  });

  it("says that it stands while the tab is in the background, also when it was opened there", () => {
    const c = clock();
    c.tab("hidden");
    c.draw();
    expect(c.paused()).toBe(true);
    c.pass(60_000);
    expect(c.scene()).toBe(0);
    c.leave();
    const opened = clock();
    expect(opened.paused()).toBe(true);
    opened.pass(60_000);
    expect(opened.scene()).toBe(0);
    opened.tab("visible");
    opened.pass(3000);
    expect([opened.scene(), opened.paused()]).toEqual([1, false]);
  });

  it("a jump gives the next scene its whole time", () => {
    const c = clock();
    c.pass(12_000); // five seconds into the third scene
    c.next();
    expect(c.scene()).toBe(3);
    c.pass(3950);
    expect(c.scene()).toBe(3);
    c.pass(50);
    expect(c.scene()).toBe(4);
  });

  it("jumps from the last scene to nowhere", () => {
    const c = clock();
    for (let i = 0; i < 10; i++) c.next();
    expect(c.scene()).toBe(4);
    c.pass(60_000);
    expect(c.scene()).toBe(4);
  });

  it("never goes on by itself when nothing may move, and a press still does", () => {
    const c = clock({ moving: false });
    c.pass(60_000);
    expect(c.scene()).toBe(0);
    c.next();
    c.pass(60_000);
    expect(c.scene()).toBe(1);
    c.moving(true); // the person switched the setting back
    c.pass(4000);
    expect(c.scene()).toBe(2);
  });

  it("leaves no timer and no listener behind", () => {
    const c = clock();
    c.pass(1000);
    c.leave();
    expect([vi.getTimerCount(), heard.size]).toEqual([0, 0]);
  });
});
