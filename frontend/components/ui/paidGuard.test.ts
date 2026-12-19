import { describe, expect, it } from "vitest";
import {
  createSampler,
  isHeldKey,
  linePlace,
  nextSettledAt,
  PAID_GUARD_MS,
  PAID_LINE_MS,
  PAID_MARK_MS,
  paidPress,
  translateOf,
  type Box,
  type SamplerHost,
  type Watched,
} from "./paidGuard";

describe("the guard's numbers", () => {
  it("400 ms settled, a press mark counts for 1 s, the line stays 6 s", () => {
    expect(PAID_GUARD_MS).toBe(400);
    expect(PAID_MARK_MS).toBe(1000);
    expect(PAID_LINE_MS).toBe(6000);
  });
});

describe("paidPress: a press is taken only when it began on the button, 400 ms after the button settled", () => {
  it("settled at 1000: a press that began at 1399 (click 1450) is refused, the line at 1450; one that began at 1400 (click 1420) is taken", () => {
    expect(paidPress(1450, 1000, 1399, null)).toEqual({ accept: false, lineAt: 1450 });
    expect(paidPress(1420, 1000, 1400, null)).toEqual({ accept: true, lineAt: null });
  });

  it("a button that never settled (not on the page) refuses every press", () => {
    expect(paidPress(9000, null, 8000, null)).toEqual({ accept: false, lineAt: 9000 });
    expect(paidPress(9000, null, null, null)).toEqual({ accept: false, lineAt: 9000 });
    expect(paidPress(9000, null, 8500, 5000)).toEqual({ accept: false, lineAt: 5000 });
  });

  it("a bare click (no press began on the button) is refused once, then taken 400 ms after the line", () => {
    expect(paidPress(5000, 1000, null, null)).toEqual({ accept: false, lineAt: 5000 });
    expect(paidPress(5399, 1000, null, 5000)).toEqual({ accept: false, lineAt: 5000 });
    expect(paidPress(5400, 1000, null, 5000)).toEqual({ accept: true, lineAt: null });
  });

  it("with the line showing, a press is judged by when it BEGAN, not by its click", () => {
    expect(paidPress(5450, 1000, 5300, 5000)).toEqual({ accept: false, lineAt: 5000 });
    expect(paidPress(5450, 1000, 5400, 5000)).toEqual({ accept: true, lineAt: null });
  });

  it("the line shows, then the button moves (settled again at 5200): a press must also wait 400 ms after the move", () => {
    expect(paidPress(5460, 5200, 5450, 5000)).toEqual({ accept: false, lineAt: 5000 });
    expect(paidPress(5610, 5200, 5600, 5000)).toEqual({ accept: true, lineAt: null });
  });

  it("a press mark older than 1000 ms counts as no start: a bare click", () => {
    // a fresh mark 1000 ms old still counts
    expect(paidPress(3000, 1000, 2000, null)).toEqual({ accept: true, lineAt: null });
    // 1001 ms old: a bare click, refused with the line
    expect(paidPress(3001, 1000, 2000, null)).toEqual({ accept: false, lineAt: 3001 });
    // with the line: judged by the click time, as a bare click
    expect(paidPress(6001, 1000, 5000, 5800)).toEqual({ accept: false, lineAt: 5800 });
    expect(paidPress(6201, 1000, 5000, 5800)).toEqual({ accept: true, lineAt: null });
  });

  it("a double tap across the window: both taps refused; the third, later, is taken", () => {
    const first = paidPress(1395, 1000, 1390, null);
    expect(first).toEqual({ accept: false, lineAt: 1395 });
    const second = paidPress(1505, 1000, 1500, first.lineAt);
    expect(second).toEqual({ accept: false, lineAt: 1395 });
    expect(paidPress(1805, 1000, 1800, second.lineAt)).toEqual({ accept: true, lineAt: null });
  });

  it("a press that began before the button appeared or moved is refused (it was aimed at what was there)", () => {
    expect(paidPress(5050, 5000, 4990, null)).toEqual({ accept: false, lineAt: 5050 });
    expect(paidPress(5050, 5000, 4000, null)).toEqual({ accept: false, lineAt: 5050 });
  });

  it("never takes a press that began (or, bare, was clicked) less than 400 ms after the button settled: every time on a grid", () => {
    const grid = [0, 1, 50, 99, 100, 101, 250, 399, 400, 401, 450, 599, 600, 800, 999, 1000, 1001, 1200, 1500, 2000, 3000, 6500];
    let accepted = 0;
    let checked = 0;
    for (const settledAt of [null, 0, 100, 400, 1000]) {
      for (const start of [null, ...grid]) {
        for (const click of grid) {
          if (start !== null && start > click) continue; // a press begins before its click
          for (const lineAt of [null, ...grid]) {
            if (lineAt !== null && lineAt > click) continue; // the line appeared before this click
            const v = paidPress(click, settledAt, start, lineAt);
            checked++;
            if (!v.accept) {
              // a refusal keeps a line that shows, or shows one now
              expect(v.lineAt).toBe(lineAt ?? click);
              continue;
            }
            accepted++;
            const fresh = start !== null && click - start <= PAID_MARK_MS ? start : null;
            const at = fresh ?? click;
            expect(settledAt, JSON.stringify({ settledAt, start, click, lineAt })).not.toBeNull();
            expect(at - (settledAt as number), JSON.stringify({ settledAt, start, click, lineAt })).toBeGreaterThanOrEqual(PAID_GUARD_MS);
            // with no line, only a press that began on the button is taken; with the line, only 400 ms after it
            if (lineAt === null) expect(fresh, JSON.stringify({ settledAt, start, click })).not.toBeNull();
            else expect(at - lineAt).toBeGreaterThanOrEqual(PAID_GUARD_MS);
            expect(v.lineAt).toBeNull();
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(20_000);
    expect(accepted).toBeGreaterThan(0);
  });
});

describe("nextSettledAt: the button's clock (when it last appeared, moved or changed size, in document coordinates)", () => {
  const box: Box = { x: 100, y: 800, w: 240, h: 56 };

  it("the first box starts the clock", () => {
    expect(nextSettledAt(null, box, 1000)).toEqual({ at: 1000, box });
  });

  it("the same box keeps the clock (the same object: nothing to tell the button)", () => {
    const prev = { at: 1000, box };
    expect(nextSettledAt(prev, { ...box }, 5000)).toBe(prev);
    // within half a pixel on every side is the same box
    expect(nextSettledAt(prev, { x: 100.4, y: 799.6, w: 240.1, h: 55.9 }, 5000)).toBe(prev);
  });

  it("a 1 px move restarts it", () => {
    const prev = { at: 1000, box };
    expect(nextSettledAt(prev, { ...box, y: 801 }, 5000)).toEqual({ at: 5000, box: { ...box, y: 801 } });
    expect(nextSettledAt(prev, { ...box, x: 99 }, 5000)).toEqual({ at: 5000, box: { ...box, x: 99 } });
  });

  it("a size change restarts it (a label that makes the button wider)", () => {
    const prev = { at: 1000, box };
    expect(nextSettledAt(prev, { ...box, w: 200 }, 5000)).toEqual({ at: 5000, box: { ...box, w: 200 } });
    expect(nextSettledAt(prev, { ...box, h: 60 }, 5000)).toEqual({ at: 5000, box: { ...box, h: 60 } });
  });

  it("drift is measured from the box the clock started with, so many small moves add up to a move", () => {
    let s = nextSettledAt(null, box, 0)!;
    for (let i = 1; i <= 3; i++) s = nextSettledAt(s, { ...box, y: box.y + 0.3 * i }, i)!;
    // 0.3, 0.6 (> 0.5 from the start): restarted at 2; then 0.9 is 0.3 from the new start
    expect(s.at).toBe(2);
  });

  it("scrolling the page is not a move: the viewport box changes, the document box does not", () => {
    const prev = { at: 1000, box };
    const viewport = { top: 800 - 0, left: 100 };
    const scrolled = { top: viewport.top - 300, left: viewport.left }; // the page scrolled by 300 px
    const doc = (top: number, left: number, scrollY: number): Box => ({ x: left, y: top + scrollY, w: 240, h: 56 });
    expect(nextSettledAt(prev, doc(viewport.top, viewport.left, 0), 2000)).toBe(prev);
    expect(nextSettledAt(prev, doc(scrolled.top, scrolled.left, 300), 2000)).toBe(prev);
  });

  it("not on the page clears the clock", () => {
    expect(nextSettledAt({ at: 1000, box }, null, 5000)).toBeNull();
    expect(nextSettledAt(null, null, 5000)).toBeNull();
  });

  it("back from a hidden tab: the sampler forgets the clock (prev null), so even the same box starts it again", () => {
    // a hidden tab's layout may have changed while no frame ran: every clock restarts when the tab is visible again
    expect(nextSettledAt(null, box, 9000)).toEqual({ at: 9000, box });
  });
});

describe("isHeldKey: a held Enter or Space repeats; the repeats never press", () => {
  it("is a repeated Enter or Space", () => {
    expect(isHeldKey({ key: "Enter", repeat: true })).toBe(true);
    expect(isHeldKey({ key: " ", repeat: true })).toBe(true);
  });
  it("a fresh Enter or Space, or another key, is not", () => {
    expect(isHeldKey({ key: "Enter", repeat: false })).toBe(false);
    expect(isHeldKey({ key: " ", repeat: false })).toBe(false);
    expect(isHeldKey({ key: "Tab", repeat: true })).toBe(false);
    expect(isHeldKey({ key: "a", repeat: true })).toBe(false);
  });
});

describe("translateOf: the pressed look moves a button by its shadow (a CSS translate); that is the press, not a move", () => {
  it("reads a pure translation", () => {
    expect(translateOf("matrix(1, 0, 0, 1, 4, 4)")).toEqual({ x: 4, y: 4 });
    expect(translateOf("matrix(1, 0, 0, 1, 3, 3)")).toEqual({ x: 3, y: 3 });
  });
  it("no transform, or one that is not a pure translation, gives nothing back (a scale counts as a move)", () => {
    expect(translateOf("none")).toEqual({ x: 0, y: 0 });
    expect(translateOf("")).toEqual({ x: 0, y: 0 });
    expect(translateOf("matrix(1.1, 0, 0, 1.1, 4, 4)")).toEqual({ x: 0, y: 0 });
    expect(translateOf("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 4, 0, 1)")).toEqual({ x: 0, y: 0 });
  });
});

describe("linePlace: where the line goes when it shows under the button", () => {
  it("in a row of buttons: after the whole row (no button beside it moves)", () => {
    expect(linePlace("flex", "row")).toBe("end");
    expect(linePlace("inline-flex", "row")).toBe("end");
    expect(linePlace("flex", "row-reverse")).toBe("end");
  });
  it("in a column or a block: directly under the button", () => {
    expect(linePlace("flex", "column")).toBe("under");
    expect(linePlace("block", "row")).toBe("under");
    expect(linePlace("grid", "row")).toBe("under");
  });
});

// ---- the one shared sampler ----------------------------------------------------------------------------------------

/** A browser stand-in: a clock, a frame queue, the tab's visibility and the page's scroll. */
function fakeHost() {
  let t = 0;
  let nextId = 1;
  const frames = new Map<number, () => void>();
  let shown = true;
  const scroll = { x: 0, y: 0 };
  const listeners = new Set<() => void>();
  const host: SamplerHost = {
    now: () => t,
    frame: (run) => {
      const id = nextId++;
      frames.set(id, run);
      return id;
    },
    cancel: (id) => {
      frames.delete(id);
    },
    visible: () => shown,
    scroll: () => ({ ...scroll }),
    onVisibility: (run) => {
      listeners.add(run);
      return () => listeners.delete(run);
    },
  };
  return {
    host,
    scroll,
    set time(v: number) {
      t = v;
    },
    get pending() {
      return frames.size;
    },
    get listening() {
      return listeners.size;
    },
    /** Run the frames that are queued now (each may queue the next). */
    tick(at: number) {
      t = at;
      const now = [...frames.values()];
      frames.clear();
      for (const run of now) run();
    },
    setVisible(v: boolean) {
      shown = v;
      for (const l of [...listeners]) l();
    },
  };
}

/** A button the fake page holds: its viewport box (null: not on the page) and every clock the sampler told it. */
function fakeButton(rect: { left: number; top: number; width: number; height: number } | null) {
  const told: (number | null)[] = [];
  const b = {
    rect,
    told,
    watched: { rect: () => b.rect, settle: (at: number | null) => told.push(at) } as Watched,
  };
  return b;
}

describe("createSampler: one loop for every paid button on the page", () => {
  it("measures a button as soon as it is watched (the clock starts when it appears, not at the next frame) and runs a frame loop", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    f.time = 100;
    const b = fakeButton({ left: 10, top: 20, width: 200, height: 48 });
    s.watch(b.watched);
    expect(b.told).toEqual([100]);
    expect(s.running()).toBe(true);
    expect(f.pending).toBe(1);
  });

  it("tells a button nothing while its box stays put, frame after frame (no re-render on a frame)", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const b = fakeButton({ left: 10, top: 20, width: 200, height: 48 });
    s.watch(b.watched);
    for (let i = 1; i <= 300; i++) f.tick(i * 16);
    expect(b.told).toEqual([0]);
    expect(f.pending).toBe(1);
  });

  it("a move restarts the clock at that frame; scrolling the page does not", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const b = fakeButton({ left: 10, top: 500, width: 200, height: 48 });
    s.watch(b.watched);
    // the page scrolls by 300: the viewport box moves up by 300, the document box stays
    f.scroll.y = 300;
    b.rect = { left: 10, top: 200, width: 200, height: 48 };
    f.tick(16);
    expect(b.told).toEqual([0]);
    // a real move: 30 px down on the page
    b.rect = { left: 10, top: 230, width: 200, height: 48 };
    f.tick(32);
    expect(b.told).toEqual([0, 32]);
  });

  it("a button that leaves the page is told null; when it comes back its clock starts again", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const b = fakeButton({ left: 10, top: 20, width: 200, height: 48 });
    s.watch(b.watched);
    b.rect = null;
    f.tick(16);
    b.rect = { left: 10, top: 20, width: 200, height: 48 };
    f.tick(32);
    expect(b.told).toEqual([0, null, 32]);
  });

  it("sample(): a press measures its button at once, so a move since the last frame counts from the press", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const b = fakeButton({ left: 10, top: 20, width: 200, height: 48 });
    s.watch(b.watched);
    f.tick(16);
    expect(s.sample(b.watched, 600)).toBe(0);
    // it moved after the last frame; the press comes before the next frame
    b.rect = { left: 10, top: 60, width: 200, height: 48 };
    expect(s.sample(b.watched, 610)).toBe(610);
    expect(b.told).toEqual([0, 610]);
    // a button the sampler does not watch has no clock
    expect(s.sample(fakeButton(null).watched, 700)).toBeNull();
  });

  it("stops when no paid button is mounted (no frame, no visibility listener) and starts again with the next one", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const a = fakeButton({ left: 0, top: 0, width: 10, height: 10 });
    const b = fakeButton({ left: 0, top: 50, width: 10, height: 10 });
    const unA = s.watch(a.watched);
    const unB = s.watch(b.watched);
    expect(f.pending).toBe(1);
    expect(f.listening).toBe(1);
    unA();
    expect(s.running()).toBe(true);
    unB();
    expect(s.running()).toBe(false);
    expect(f.pending).toBe(0);
    expect(f.listening).toBe(0);
    s.watch(a.watched);
    expect(s.running()).toBe(true);
    expect(f.listening).toBe(1);
  });

  it("stops while the tab is hidden; back on view, every clock restarts (the layout may have changed while it was hidden)", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const a = fakeButton({ left: 0, top: 0, width: 10, height: 10 });
    const b = fakeButton({ left: 0, top: 50, width: 10, height: 10 });
    s.watch(a.watched);
    s.watch(b.watched);
    f.tick(16);
    f.setVisible(false);
    expect(s.running()).toBe(false);
    expect(f.pending).toBe(0);
    f.tick(5000); // nothing queued: nothing measured
    f.time = 9000;
    f.setVisible(true);
    // the same boxes, but every clock starts again now
    expect(a.told).toEqual([0, 9000]);
    expect(b.told).toEqual([0, 9000]);
    expect(s.running()).toBe(true);
  });

  it("a frame that finds the tab hidden measures nothing and queues no next frame", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const a = fakeButton({ left: 0, top: 0, width: 10, height: 10 });
    s.watch(a.watched);
    // hidden with no event yet (the frame comes first)
    (f.host as { visible: () => boolean }).visible = () => false;
    a.rect = { left: 0, top: 99, width: 10, height: 10 };
    f.tick(16);
    expect(a.told).toEqual([0]);
    expect(f.pending).toBe(0);
  });

  it("keeps the cost of the last frame and the most expensive one (performance.now() around the loop)", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    s.watch(fakeButton({ left: 0, top: 0, width: 10, height: 10 }).watched);
    f.tick(16);
    const c = s.cost();
    expect(c.frames).toBe(1);
    expect(c.buttons).toBe(1);
    expect(c.lastMs).toBeGreaterThanOrEqual(0);
    expect(c.maxMs).toBeGreaterThanOrEqual(c.lastMs);
    expect(c.totalMs).toBeGreaterThanOrEqual(c.maxMs);
  });
});
