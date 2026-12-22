import { describe, expect, it } from "vitest";
import {
  createPaidGate,
  createSampler,
  isHeldKey,
  layoutBox,
  linePlace,
  nextSettledAt,
  PAID_GUARD_MS,
  PAID_LINE_MS,
  PAID_MARK_MS,
  paidPress,
  translateOf,
  type Box,
  type Boxes,
  type GateHost,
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

  it("a refusal is remembered after its line has gone: the next bare click, even 20 s later, is taken on a settled button", () => {
    // refused at 10 000; the line shows 6 s and goes; the refusal stays (lineAt) until a press is taken
    expect(paidPress(10_000, 0, null, null)).toEqual({ accept: false, lineAt: 10_000 });
    expect(paidPress(30_000, 0, null, 10_000)).toEqual({ accept: true, lineAt: null });
  });

  it("a remembered refusal does not beat a move: moved at +19 800, a bare click at +20 000 is refused and is the refusal remembered now; +20 300 refused, +20 400 taken", () => {
    expect(paidPress(30_000, 29_800, null, 10_000)).toEqual({ accept: false, lineAt: 30_000 });
    expect(paidPress(30_300, 29_800, null, 30_000)).toEqual({ accept: false, lineAt: 30_000 });
    expect(paidPress(30_400, 29_800, null, 30_000)).toEqual({ accept: true, lineAt: null });
  });

  it("a press that begins 100 ms after a move is refused, however old the remembered refusal", () => {
    for (const lineAt of [10_000, 1, 29_000]) {
      expect(paidPress(30_150, 30_000, 30_100, lineAt)).toEqual({ accept: false, lineAt });
    }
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
            const fresh = start !== null && click - start <= PAID_MARK_MS ? start : null;
            const movedSince = fresh === null && lineAt !== null && settledAt !== null && settledAt > lineAt;
            if (!v.accept) {
              // a refusal keeps a line that shows, or shows one now; a bare click on a button that moved since the
              // remembered refusal is the refusal remembered now
              expect(v.lineAt, JSON.stringify({ settledAt, start, click, lineAt })).toBe(movedSince ? click : (lineAt ?? click));
              continue;
            }
            accepted++;
            expect(movedSince, JSON.stringify({ settledAt, start, click, lineAt })).toBe(false);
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

describe("paidPress, a remembered refusal and a BARE click: trusted again only if the button has not moved since", () => {
  it("refused at t0, the button moves at t1 > t0, a bare click at t1 + 1000 is refused and becomes the remembered refusal; the next bare click 450 ms later is taken", () => {
    const t0 = 10_000;
    const t1 = 12_000;
    const first = paidPress(t0, 0, null, null);
    expect(first).toEqual({ accept: false, lineAt: t0 });
    const after = paidPress(t1 + 1000, t1, null, first.lineAt);
    expect(after).toEqual({ accept: false, lineAt: t1 + 1000 });
    expect(paidPress(t1 + 1450, t1, null, after.lineAt)).toEqual({ accept: true, lineAt: null });
  });

  it("minutes after a refusal, with no move since: a bare click is still taken (nobody is refused for ever)", () => {
    expect(paidPress(10_000 + 5 * 60_000, 0, null, 10_000)).toEqual({ accept: true, lineAt: null });
    expect(paidPress(10_000 + 5 * 60_000, 9_999, null, 10_000)).toEqual({ accept: true, lineAt: null });
  });

  it("settled at the very time of the refusal is no move since it; one millisecond after it is", () => {
    expect(paidPress(5_400, 5_000, null, 5_000)).toEqual({ accept: true, lineAt: null });
    expect(paidPress(5_401, 5_001, null, 5_000)).toEqual({ accept: false, lineAt: 5_401 });
    expect(paidPress(5_801, 5_001, null, 5_401)).toEqual({ accept: true, lineAt: null });
  });

  it("moved since the refusal and still too soon after the move: refused, and the refusal is renewed too", () => {
    expect(paidPress(30_100, 30_000, null, 10_000)).toEqual({ accept: false, lineAt: 30_100 });
    expect(paidPress(30_500, 30_000, null, 30_100)).toEqual({ accept: true, lineAt: null });
  });

  it("the other refusals with a remembered refusal keep its time (too soon after it, or the button is not on the page)", () => {
    expect(paidPress(5_399, 1_000, null, 5_000)).toEqual({ accept: false, lineAt: 5_000 });
    expect(paidPress(9_000, null, null, 5_000)).toEqual({ accept: false, lineAt: 5_000 });
  });

  it("ARMED presses are unchanged: judged at their mark against the settled clock, a move since the refusal is no bar, and a refusal keeps its time", () => {
    // refused at 10 000, moved at 12 000; a real press that began at 13 000 (400 ms after the move and the refusal): taken
    expect(paidPress(13_100, 12_000, 13_000, 10_000)).toEqual({ accept: true, lineAt: null });
    // a real press that began 100 ms after the move: refused, and the remembered refusal keeps its time
    expect(paidPress(12_150, 12_000, 12_100, 10_000)).toEqual({ accept: false, lineAt: 10_000 });
  });

  const grid = [0, 1, 99, 100, 399, 400, 401, 1_000, 1_399, 1_400, 1_401, 5_000, 6_000, 6_400, 65_000];

  it("property: no bare click is ever taken when the button moved since the remembered refusal (settledAt > lineAt)", () => {
    let checked = 0;
    for (const lineAt of grid) {
      for (const settledAt of grid) {
        if (settledAt <= lineAt) continue;
        for (const click of [...grid, 70_000, 400_000]) {
          if (click < settledAt) continue;
          const v = paidPress(click, settledAt, null, lineAt);
          checked++;
          expect(v, JSON.stringify({ lineAt, settledAt, click })).toEqual({ accept: false, lineAt: click });
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("property: from any state, a still button takes a bare click within at most two bare clicks 400 ms or more apart", () => {
    let checked = 0;
    let onFirst = 0;
    for (const lineAt of [null, ...grid]) {
      for (const settledAt of grid) {
        for (const first of grid) {
          if (first < settledAt || (lineAt !== null && first < lineAt)) continue;
          for (const gap of [400, 401, 450, 1_000, 6_000, 120_000]) {
            const r1 = paidPress(first, settledAt, null, lineAt);
            checked++;
            if (r1.accept) {
              onFirst++;
              continue;
            }
            const r2 = paidPress(first + gap, settledAt, null, r1.lineAt);
            expect(r2.accept, JSON.stringify({ lineAt, settledAt, first, gap, r1 })).toBe(true);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2_000);
    expect(onFirst).toBeGreaterThan(0);
  });
});

describe("nextSettledAt: the button's clock (when it last appeared, moved or changed size)", () => {
  // A button's two boxes: in the viewport, and in the document (the viewport box plus the page's scroll).
  const at = (viewTop: number, scrollY: number, o: { left?: number; w?: number; h?: number } = {}): Boxes => {
    const x = o.left ?? 100;
    const w = o.w ?? 240;
    const h = o.h ?? 56;
    return { view: { x, y: viewTop, w, h }, doc: { x, y: viewTop + scrollY, w, h } };
  };

  it("the first boxes start the clock (the button appeared)", () => {
    const b = at(800, 0);
    expect(nextSettledAt(null, b, 1000)).toEqual({ at: 1000, view: b.view, doc: b.doc });
  });

  it("the same boxes keep the clock (the same object: nothing to tell the button), within half a pixel on every side", () => {
    const prev = nextSettledAt(null, at(800, 0), 1000)!;
    expect(nextSettledAt(prev, at(800, 0), 5000)).toBe(prev);
    const near: Boxes = { view: { x: 100.4, y: 799.6, w: 240.1, h: 55.9 }, doc: { x: 100.4, y: 799.6, w: 240.1, h: 55.9 } };
    expect(nextSettledAt(prev, near, 5000)).toBe(prev);
  });

  it("a scroll with a button in the page's flow: the viewport box moves, the document box does not: the clock is kept", () => {
    let s = nextSettledAt(null, at(800, 0), 1000)!;
    for (let y = 30; y <= 300; y += 30) s = nextSettledAt(s, at(800 - y, y), 1000 + y)!;
    expect(s.at).toBe(1000);
  });

  it("a scroll under a fixed button (the phone bar): the document box moves, the viewport box does not: the clock is kept", () => {
    let s = nextSettledAt(null, at(700, 0), 1000)!;
    for (let y = 30; y <= 900; y += 30) s = nextSettledAt(s, at(700, y), 1000 + y)!;
    expect(s.at).toBe(1000);
  });

  it("a sticky button that lets go mid-scroll: stuck (document box moves) then scrolling away (viewport box moves): the clock is kept", () => {
    // stuck at top 20 while the page scrolls from 0 to 400; at 400 its block ends and it scrolls away with the page
    let s = nextSettledAt(null, at(20, 0), 1000)!;
    for (let y = 40; y <= 400; y += 40) s = nextSettledAt(s, at(20, y), 1000 + y)!;
    for (let y = 440; y <= 800; y += 40) s = nextSettledAt(s, at(20 - (y - 400), y), 1000 + y)!;
    expect(s.at).toBe(1000);
  });

  it("the one frame that crosses the point where a sticky button lets go changes both boxes: a move (one restart)", () => {
    // 380 -> 420 in one frame: stuck until 400 (document +20), then away (viewport -20). From the boxes alone that is a
    // layout shift during a scroll, and the rule takes the safe side.
    const s = nextSettledAt(null, at(20, 380), 1000)!;
    expect(nextSettledAt(s, at(0, 420), 1100)!.at).toBe(1100);
  });

  it("a layout shift (both boxes move) restarts the clock", () => {
    const s = nextSettledAt(null, at(800, 0), 1000)!;
    expect(nextSettledAt(s, at(801, 0), 5000)!.at).toBe(5000);
    expect(nextSettledAt(s, at(800, 0, { left: 99 }), 5000)!.at).toBe(5000);
  });

  it("a size change restarts the clock, even under a scroll, even on a fixed button", () => {
    const s = nextSettledAt(null, at(800, 0), 1000)!;
    expect(nextSettledAt(s, at(800, 0, { w: 200 }), 5000)!.at).toBe(5000);
    expect(nextSettledAt(s, at(800, 0, { h: 60 }), 5000)!.at).toBe(5000);
    // fixed: the viewport box keeps its place, the page scrolled; the label grew by 30 px
    expect(nextSettledAt(s, at(800, 300, { w: 270 }), 5000)!.at).toBe(5000);
  });

  it("a layout shift in the same frame as a scroll (both boxes change) restarts the clock", () => {
    const s = nextSettledAt(null, at(800, 0), 1000)!;
    // the page scrolled by 300 and the button was pushed down 20 px on the page in the same frame
    expect(nextSettledAt(s, at(800 - 300 + 20, 300), 5000)!.at).toBe(5000);
  });

  it("small moves add up: 0.3 px a frame in both boxes is a move at the second frame", () => {
    let s = nextSettledAt(null, at(800, 0), 0)!;
    for (let i = 1; i <= 3; i++) s = nextSettledAt(s, at(800 + 0.3 * i, 0), i)!;
    // 0.3, 0.6 (> 0.5 from the kept boxes): restarted at 2; then 0.9 is 0.3 from the new ones
    expect(s.at).toBe(2);
  });

  it("small moves add up during a scroll too: a button in the flow that creeps 0.3 px a frame while the page scrolls", () => {
    let s = nextSettledAt(null, at(800, 0), 0)!;
    for (let i = 1; i <= 3; i++) s = nextSettledAt(s, at(800 - 10 * i + 0.3 * i, 10 * i), i)!;
    expect(s.at).toBe(2);
  });

  it("a phone's address bar going away while the page scrolls moves the fixed bar on the screen: a move (one restart)", () => {
    // the bar sits at the bottom of the screen: the screen grew by 56 px, so the bar is 56 px lower, and the page scrolled
    const s = nextSettledAt(null, at(700, 0), 1000)!;
    expect(nextSettledAt(s, at(756, 60), 1200)!.at).toBe(1200);
  });

  it("not on the page clears the clock", () => {
    expect(nextSettledAt(nextSettledAt(null, at(800, 0), 1000), null, 5000)).toBeNull();
    expect(nextSettledAt(null, null, 5000)).toBeNull();
  });

  it("back from a hidden tab: the sampler forgets the clock (prev null), so even the same boxes start it again", () => {
    const b = at(800, 0);
    expect(nextSettledAt(null, b, 9000)).toEqual({ at: 9000, view: b.view, doc: b.doc });
  });

  it("a Box is x, y, w, h", () => {
    const b: Box = { x: 1, y: 2, w: 3, h: 4 };
    expect(Object.keys(b)).toEqual(["x", "y", "w", "h"]);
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

describe("layoutBox: only what the kit's press makes is taken out of a button's box", () => {
  const rest = { left: 100, top: 200, width: 120, height: 48 };
  const at = (dx: number, dy: number) => ({ ...rest, left: rest.left + dx, top: rest.top + dy });
  it("a box offset by the full press (4, 4) gives the rest box", () => {
    expect(layoutBox(at(4, 4), "matrix(1, 0, 0, 1, 4, 4)")).toEqual(rest);
    expect(layoutBox(at(3, 3), "matrix(1, 0, 0, 1, 3, 3)")).toEqual(rest);
  });
  it("a box mid-ease (2, 2), going in or out, gives the rest box", () => {
    expect(layoutBox(at(2, 2), "matrix(1, 0, 0, 1, 2, 2)")).toEqual(rest);
    expect(layoutBox(at(0.31, 0.31), "matrix(1, 0, 0, 1, 0.31, 0.31)")).toEqual(rest);
  });
  it("a box moved 48 px with no transform is a move: it is not changed", () => {
    expect(layoutBox(at(0, 48), "none")).toEqual(at(0, 48));
  });
  it("the button's own slide is a move: translateY(40px), translateX(40px), a diagonal beyond the press", () => {
    expect(layoutBox(at(0, 40), "matrix(1, 0, 0, 1, 0, 40)")).toEqual(at(0, 40));
    expect(layoutBox(at(40, 0), "matrix(1, 0, 0, 1, 40, 0)")).toEqual(at(40, 0));
    expect(layoutBox(at(40, 40), "matrix(1, 0, 0, 1, 40, 40)")).toEqual(at(40, 40));
    expect(layoutBox(at(5, 5), "matrix(1, 0, 0, 1, 5, 5)")).toEqual(at(5, 5));
  });
  it("a slide up or to the left is a move (the press only goes down and right)", () => {
    expect(layoutBox(at(-4, -4), "matrix(1, 0, 0, 1, -4, -4)")).toEqual(at(-4, -4));
  });
  it("a scale or a turn is a move, as before", () => {
    expect(layoutBox(at(4, 4), "matrix(1.1, 0, 0, 1.1, 4, 4)")).toEqual(at(4, 4));
  });
});

/** A box the way the browser gives it: left, top, width and height are getters on the prototype, not own fields (DOMRect), so a spread of it copies nothing. */
class ProtoRect {
  constructor(private l: number, private t: number, private w: number, private h: number) {}
  get left() { return this.l; }
  get top() { return this.t; }
  get width() { return this.w; }
  get height() { return this.h; }
}
const protoAt = (dx: number, dy: number) => new ProtoRect(100 + dx, 200 + dy, 120, 48);

describe("layoutBox with a real DOMRect-shaped box (fields on the prototype): the size survives", () => {
  const box = (dx: number, dy: number) => ({ left: 100 + dx, top: 200 + dy, width: 120, height: 48 });
  it("with no transform", () => {
    expect(layoutBox(protoAt(0, 0), "none")).toEqual(box(0, 0));
  });
  it("with the full press, and mid-ease", () => {
    expect(layoutBox(protoAt(4, 4), "matrix(1, 0, 0, 1, 4, 4)")).toEqual(box(0, 0));
    expect(layoutBox(protoAt(2, 2), "matrix(1, 0, 0, 1, 2, 2)")).toEqual(box(0, 0));
  });
  it("with a move (its own slide, or a layout move)", () => {
    expect(layoutBox(protoAt(0, 40), "matrix(1, 0, 0, 1, 0, 40)")).toEqual(box(0, 40));
    expect(layoutBox(protoAt(0, 48), "none")).toEqual(box(0, 48));
  });
  it("the result is a plain box: its fields are its own, so a copy keeps them", () => {
    const out = layoutBox(protoAt(4, 4), "matrix(1, 0, 0, 1, 4, 4)");
    expect(Object.keys(out).sort()).toEqual(["height", "left", "top", "width"]);
  });
});

describe("the sampler with real-shaped boxes: a still paid button settles and stays settled", () => {
  it("a still button is told its clock once, then nothing, over 300 frames (the boxes come through layoutBox)", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const told: (number | null)[] = [];
    const w: Watched = {
      rect: () => {
        const { left, top, width, height } = layoutBox(protoAt(0, 0), "none");
        return { left, top, width, height };
      },
      settle: (at) => told.push(at),
    };
    s.watch(w);
    for (let i = 1; i <= 300; i++) f.tick(i * 16);
    expect(told).toEqual([0]);
  });
  it("the same through the full press at rest and mid-ease (the press is not a move)", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const told: (number | null)[] = [];
    let step = 0;
    const steps: Array<[number, string]> = [[0, "none"], [2, "matrix(1, 0, 0, 1, 2, 2)"], [4, "matrix(1, 0, 0, 1, 4, 4)"], [2, "matrix(1, 0, 0, 1, 2, 2)"], [0, "none"]];
    const w: Watched = {
      rect: () => {
        const [d, tf] = steps[Math.min(step, steps.length - 1)];
        const { left, top, width, height } = layoutBox(protoAt(d, d), tf);
        return { left, top, width, height };
      },
      settle: (at) => told.push(at),
    };
    s.watch(w);
    for (let i = 1; i <= 8; i++) { step = i; f.tick(i * 16); }
    expect(told).toEqual([0]);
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

  it("a fixed button (the phone bar) while the page scrolls under it: kept, and the button is told nothing", () => {
    const f = fakeHost();
    const s = createSampler(f.host);
    const b = fakeButton({ left: 16, top: 700, width: 358, height: 44 });
    s.watch(b.watched);
    for (let i = 1; i <= 20; i++) {
      f.scroll.y = 40 * i;
      f.tick(16 * i);
    }
    expect(b.told).toEqual([0]);
    expect(s.sample(b.watched, 400)).toBe(0);
    // then it moves on the screen (both boxes change): restarted
    b.rect = { left: 16, top: 650, width: 358, height: 44 };
    f.tick(500);
    expect(b.told).toEqual([0, 500]);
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

// ---- the gate: the button's line and its remembered refusal ------------------------------------------------------------

/** A stand-in for the button: a timer queue, the line it shows, and how often the line was said again. */
function fakeGate() {
  const timers = new Map<number, { at: number; run: () => void }>();
  let id = 1;
  // the tests press first at 1000: the clock starts there
  let t = 1000;
  const lines: boolean[] = [];
  let said = 0;
  const host: GateHost = {
    later: (run, ms) => {
      const k = id++;
      timers.set(k, { at: t + ms, run });
      return k;
    },
    clear: (k) => {
      timers.delete(k as number);
    },
    line: (shown) => lines.push(shown),
    sayAgain: () => {
      said++;
    },
  };
  return {
    host,
    lines,
    get said() {
      return said;
    },
    get timers() {
      return timers.size;
    },
    /** Move the clock to `to`, running every timer that is due on the way. */
    advance(to: number) {
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= to).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        t = due[1].at;
        timers.delete(due[0]);
        due[1].run();
      }
      t = to;
    },
  };
}

describe("createPaidGate: what the button does with a press, its line and its remembered refusal", () => {
  it("the line text clears after PAID_LINE_MS, while the next bare click is still taken (the refusal is remembered)", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    // settled at 0; a bare click at 1000: refused, the line shows
    expect(g.press(1000, 0, null)).toBe(false);
    expect(f.lines).toEqual([true]);
    expect(g.shown()).toBe(true);
    // 6 s later the line text is gone, the refusal is not
    f.advance(1000 + PAID_LINE_MS - 1);
    expect(g.shown()).toBe(true);
    f.advance(1000 + PAID_LINE_MS);
    expect(f.lines).toEqual([true, false]);
    expect(g.shown()).toBe(false);
    expect(g.refusedAt()).toBe(1000);
    // a screen reader's next bare click, 20 s later: taken, and the memory is used up
    f.advance(21_000);
    expect(g.press(21_000, 0, null)).toBe(true);
    expect(g.refusedAt()).toBeNull();
    expect(f.lines).toEqual([true, false]);
    // so the bare click after that is refused again, with the line
    expect(g.press(22_000, 0, null)).toBe(false);
    expect(f.lines).toEqual([true, false, true]);
  });

  it("a press refused while the line shows keeps the line and its 6 s (one timer)", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    expect(g.press(1000, 0, null)).toBe(false);
    f.advance(1200);
    expect(g.press(1200, 0, null)).toBe(false);
    expect(f.timers).toBe(1);
    expect(f.lines).toEqual([true]);
    f.advance(7000);
    expect(f.lines).toEqual([true, false]);
  });

  it("a bare click refused after the line went because the button moved: the line shows again for 6 s, and this refusal is the remembered one", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    expect(g.press(1000, 0, null)).toBe(false);
    f.advance(30_000);
    // moved at 29 800: a bare click at 30 000 is refused, the line comes back, the refusal is now 30 000
    expect(g.press(30_000, 29_800, null)).toBe(false);
    expect(f.lines).toEqual([true, false, true]);
    expect(g.refusedAt()).toBe(30_000);
    f.advance(30_300);
    expect(g.press(30_300, 29_800, null)).toBe(false);
    expect(f.timers).toBe(1);
    f.advance(30_400);
    expect(g.press(30_400, 29_800, null)).toBe(true);
    expect(f.lines).toEqual([true, false, true, false]);
    expect(g.refusedAt()).toBeNull();
  });

  it("a bare click refused because the button moved since, while the line still shows: the line's 6 s start again from it", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    // settled at 0; a bare click at 1000: refused, the line shows until 7000
    expect(g.press(1000, 0, null)).toBe(false);
    // the button moved at 6000; a bare click at 6900, the line still up: refused, and this refusal is the remembered one
    f.advance(6900);
    expect(g.press(6900, 6000, null)).toBe(false);
    expect(g.refusedAt()).toBe(6900);
    expect(f.timers).toBe(1);
    // the first refusal's 6 s are over at 7000: the line stays, it shows 6 s from the refusal at 6900
    f.advance(7000);
    expect(g.shown()).toBe(true);
    expect(f.lines).toEqual([true]);
    f.advance(6900 + PAID_LINE_MS - 1);
    expect(g.shown()).toBe(true);
    f.advance(12_900);
    expect(g.shown()).toBe(false);
    expect(f.lines).toEqual([true, false]);
    expect(f.timers).toBe(0);
    expect(g.refusedAt()).toBe(6900);
  });

  it("that refusal is said again to assistive technology; a refusal that keeps the time is not, and a line that comes back speaks by showing", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    // the first refusal: the line shows, and showing it is what speaks
    expect(g.press(1000, 0, null)).toBe(false);
    expect(f.lines).toEqual([true]);
    expect(f.said).toBe(0);
    // too soon after it: refused, the time is kept, nothing new to say
    f.advance(1200);
    expect(g.press(1200, 0, null)).toBe(false);
    expect(g.refusedAt()).toBe(1000);
    expect(f.said).toBe(0);
    // moved at 6000, a bare click at 6900 while the line shows: a new refusal, said again once (the line is not hidden and
    // shown again: it stays on screen)
    f.advance(6900);
    expect(g.press(6900, 6000, null)).toBe(false);
    expect(f.said).toBe(1);
    expect(f.lines).toEqual([true]);
    // the line goes at 12 900; moved at 29 800, a bare click at 30 000: the line comes back (that speaks), no "again"
    f.advance(30_000);
    expect(g.press(30_000, 29_800, null)).toBe(false);
    expect(f.lines).toEqual([true, false, true]);
    expect(f.said).toBe(1);
  });

  it("a press taken while the line shows clears the line at once and its timer", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    g.press(1000, 0, null);
    expect(g.press(1500, 0, 1450)).toBe(true);
    expect(f.lines).toEqual([true, false]);
    expect(f.timers).toBe(0);
  });

  it("the button is not on the page: the line goes, the refusal is remembered", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    g.press(1000, 0, null);
    g.away();
    expect(f.lines).toEqual([true, false]);
    expect(f.timers).toBe(0);
    expect(g.refusedAt()).toBe(1000);
    g.away();
    expect(f.lines).toEqual([true, false]);
  });

  it("unmounted: every timer goes and nothing more is shown or hidden", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    g.press(1000, 0, null);
    g.dispose();
    expect(f.timers).toBe(0);
    expect(g.refusedAt()).toBeNull();
    f.advance(60_000);
    expect(f.lines).toEqual([true]);
  });

  it("a press taken with no refusal before it shows nothing", () => {
    const f = fakeGate();
    const g = createPaidGate(f.host);
    expect(g.press(1000, 0, 990)).toBe(true);
    expect(f.lines).toEqual([]);
    expect(f.timers).toBe(0);
  });
});
