import { describe, expect, it } from "vitest";
import { CHIP_BTN_W, SEG_GAP, SEG_MIN, columns, groupPages, moveIndex, pageLabel, stripFits, ticksAreButtons, wrapIndex } from "./picker";
import { MAX_FIT_MULTIPLE, READ_SCALE, fitScale, maxZoom, overflows, PAGE, restScale, scrollStep, zoomCam } from "./camera";

describe("pageLabel", () => {
  it("names each state", () => {
    expect(pageLabel(12, "accepted")).toBe("Page 12");
    expect(pageLabel(13, "failed")).toBe("Page 13, could not be drawn");
    expect(pageLabel(14, "pending")).toBe("Page 14, not drawn yet");
  });
});

describe("groupPages", () => {
  const pages = [1, 2, 3, 4, 5].map((n) => ({ page_number: n, section_id: n <= 2 ? "a" : "b", status: n === 4 ? "failed" : "accepted" }));
  it("groups by section with titles", () => {
    const g = groupPages(pages, 5, [{ id: "a", title: "One" }, { id: "b", title: "Two" }]);
    expect(g.map((x) => [x.title, x.from, x.to])).toEqual([["One", 1, 2], ["Two", 3, 5]]);
    expect(g[1].pages[1]).toEqual({ n: 4, status: "failed" });
  });
  it("gives one untitled group without section names", () => {
    const g = groupPages(pages, 5, []);
    expect(g).toHaveLength(1);
    expect(g[0].title).toBeNull();
    expect(g[0].pages.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
  });
  it("counts unlisted pages as pending", () => {
    const g = groupPages([], 3, []);
    expect(g[0].pages.every((p) => p.status === "pending")).toBe(true);
    expect(g[0].pages).toHaveLength(3);
  });
});

describe("grid", () => {
  it("fits 44 px cells", () => {
    expect(columns(44)).toBe(1);
    expect(columns(350)).toBe(7);
    expect(columns(10)).toBe(1);
  });
  it("moves and clamps", () => {
    expect(moveIndex(0, "ArrowLeft", 6, 60)).toBe(0);
    expect(moveIndex(10, "ArrowDown", 6, 60)).toBe(16);
    expect(moveIndex(58, "ArrowDown", 6, 60)).toBe(59);
    expect(moveIndex(5, "ArrowUp", 6, 60)).toBe(0);
    expect(moveIndex(5, "End", 6, 60)).toBe(59);
    expect(moveIndex(5, "a", 6, 60)).toBeNull();
  });
  it("ticks are buttons only at 44 px each", () => {
    expect(ticksAreButtons(700, 12)).toBe(true);
    expect(ticksAreButtons(294, 10)).toBe(false);
    expect(ticksAreButtons(1200, 60)).toBe(false);
  });
});

describe("stripFits", () => {
  it("the numbers are the ones in reader.module.css (.seg min-width 2px, .strip gap 3px)", () => {
    expect(SEG_MIN).toBe(2);
    expect(SEG_GAP).toBe(3);
  });
  it("the chip takes 152 px: a tablet middle of 402 px holds 22 pages beside the chip and the picker, not 24", () => {
    expect(CHIP_BTN_W).toBe(152);
    expect(stripFits(402 - 140 - CHIP_BTN_W, 22)).toBe(true);
    expect(stripFits(402 - 140 - CHIP_BTN_W, 24)).toBe(false);
  });
  it("fits a short manga and not a long one in a phone-sized box", () => {
    expect(stripFits(180, 8)).toBe(true);
    expect(stripFits(180, 60)).toBe(false);
  });
  it("needs 5 px a page, less 3: the boundary", () => {
    // 36 pages need 5 * 36 - 3 = 177 px
    expect(stripFits(177, 36)).toBe(true);
    expect(stripFits(176.9, 36)).toBe(false);
    expect(stripFits(178, 36)).toBe(true);
    expect(stripFits(180, 37)).toBe(false);
    expect(stripFits(182, 37)).toBe(true);
    expect(stripFits(2, 1)).toBe(true);
    expect(stripFits(1.9, 1)).toBe(false);
  });
  it("shows 140 pages in a desktop-sized box", () => {
    expect(stripFits(1440 - 140 - 140, 140)).toBe(true);
    expect(stripFits(696, 140)).toBe(false);
    expect(stripFits(697, 140)).toBe(true);
  });
  it("is false without a width or without pages", () => {
    expect(stripFits(0, 8)).toBe(false);
    expect(stripFits(-20, 8)).toBe(false);
    expect(stripFits(Number.NaN, 8)).toBe(false);
    expect(stripFits(500, 0)).toBe(false);
  });
  it("whenever the ticks are buttons (44 px a page), a strip would fit too, so the bar never has to choose the strip over buttons", () => {
    for (const total of [1, 5, 10, 12, 30, 60, 140]) {
      for (const width of [0, 100, 294, 440, 700, 1200, 1440, 6200]) {
        if (ticksAreButtons(width, total)) {
          // 44 px a page is always room for a 5 px a page strip too: the Reader picks buttons first
          expect(stripFits(width, total)).toBe(true);
        }
      }
    }
  });
});

describe("read scale", () => {
  const d = { w: 1440, h: 784 };
  it("fills the width up to READ_SCALE on a desktop", () => {
    expect(restScale(d, 28)).toBe(READ_SCALE);
    expect(restScale(d, 28, "whole")).toBeCloseTo(fitScale(PAGE, d, 28));
    expect(22 * restScale(d, 28)).toBeGreaterThanOrEqual(14);
  });
  it("is the whole-page fit on a phone", () => {
    const p = { w: 390, h: 680 };
    expect(restScale(p, 10)).toBeCloseTo(fitScale(PAGE, p, 10));
    expect(overflows(p, restScale(p, 10))).toBe(false);
  });
  it("never drops below the whole-page fit on a tall screen", () => {
    const big = { w: 2560, h: 2400 };
    expect(restScale(big, 28)).toBeCloseTo(Math.max(fitScale(PAGE, big, 28), READ_SCALE));
  });
  it("overflows on a desktop in read view only", () => {
    expect(overflows(d, restScale(d, 28))).toBe(true);
    expect(overflows(d, restScale(d, 28, "whole"))).toBe(false);
  });
  it("limits zoom to the same absolute scale", () => {
    const base = restScale(d, 28);
    expect(base * maxZoom(d, 28, base)).toBeCloseTo(fitScale(PAGE, d, 28) * MAX_FIT_MULTIPLE);
    expect(maxZoom(d, 28, 100)).toBe(1);
  });
});

describe("scrolling", () => {
  const d = { w: 1440, h: 784 };
  const base = restScale(d, 28);
  it("rests at the top, then scrolls to the bottom and reports the edge", () => {
    const top = zoomCam(d, 28, 1, 500, 0, base);
    expect(top.cam.y).toBeCloseTo(-28 / base);
    let z = { z: 1, cx: top.cx, cy: top.cy };
    let edge = false;
    for (let i = 0; i < 10 && !edge; i++) {
      const r = scrollStep(d, 28, base, z, 1, 0.85);
      z = r.zoom;
      edge = r.atEdge;
    }
    expect(edge).toBe(true);
    const cam = zoomCam(d, 28, 1, z.cx, z.cy, base).cam;
    expect(cam.y + cam.h).toBeCloseTo(PAGE.h + 28 / base);
    expect(scrollStep(d, 28, base, z, -1, 0.85).atEdge).toBe(false);
  });
  it("centres a page that fits", () => {
    const w = zoomCam(d, 28, 1, 500, 0, restScale(d, 28, "whole"));
    expect(w.cy).toBe(750);
    expect(w.cx).toBe(500);
  });
});

describe("wrapIndex", () => {
  it("loops forward and back", () => {
    expect(wrapIndex(0, 1, 2)).toBe(1);
    expect(wrapIndex(1, 1, 2)).toBe(0);
    expect(wrapIndex(0, -1, 2)).toBe(1);
    expect(wrapIndex(0, 1, 1)).toBe(0);
    expect(wrapIndex(0, -1, 0)).toBe(0);
  });
});
