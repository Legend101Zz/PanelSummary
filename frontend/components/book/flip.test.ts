import { describe, expect, it } from "vitest";
import { FLIP_EASING, FLIP_MS, flipFrom, flipPlan } from "./flip";

describe("flipFrom", () => {
  it("is the distance the block was above or below where it is now, as a translateY", () => {
    expect(flipFrom(400, 31)).toBe("translateY(369px)");
    expect(flipFrom(0, -419)).toBe("translateY(419px)");
    expect(flipFrom(31, 400)).toBe("translateY(-369px)");
  });
  it("is null when the block moved less than a pixel", () => {
    expect(flipFrom(10, 10.4)).toBeNull();
    expect(flipFrom(10, 10)).toBeNull();
    expect(flipFrom(10, 9.2)).toBeNull();
  });
  it("is null for a number that is not a position", () => {
    expect(flipFrom(Number.NaN, 4)).toBeNull();
    expect(flipFrom(4, Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("the slide is 200 ms and eases out", () => {
  it("has the brief's duration and curve", () => {
    expect(FLIP_MS).toBe(200);
    expect(FLIP_EASING).toBe("cubic-bezier(.2,.7,.2,1)");
  });
});

describe("flipPlan: when the slide plays", () => {
  const still = { reduced: false, offset: 0 };
  it("does not play on the first draw", () => {
    expect(flipPlan(null, { key: "a", top: 100 }, still)).toBeNull();
  });
  it("does not play when only the layout changed, as when the estimate or the parts arrive late (the key is the same)", () => {
    expect(flipPlan({ key: "a", top: 100 }, { key: "a", top: 480 }, still)).toBeNull();
  });
  it("plays when the key changed and the block moved", () => {
    expect(flipPlan({ key: "a", top: 400 }, { key: "b", top: 31 }, still)).toBe("translateY(369px)");
  });
  it("does not play when the key changed and the block did not move", () => {
    expect(flipPlan({ key: "a", top: 100 }, { key: "b", top: 100.3 }, still)).toBeNull();
  });
  it("plays nothing under reduced motion, whatever moved", () => {
    expect(flipPlan({ key: "a", top: 400 }, { key: "b", top: 31 }, { reduced: true, offset: 0 })).toBeNull();
  });
  it("a new slide starts from where the block is on screen: its old place plus the slide it was still in", () => {
    // it sat at 400, was sliding (60 px short of its place), and now belongs at 340: it shows at 460, so it starts 120 px below
    expect(flipPlan({ key: "a", top: 400 }, { key: "b", top: 340 }, { reduced: false, offset: 60 })).toBe("translateY(120px)");
  });
  it("a block that moves farther than a screen does not slide: it is at its new place", () => {
    expect(flipPlan({ key: "a", top: 1620 }, { key: "b", top: 0 }, { ...still, screen: 844 })).toBeNull();
    expect(flipPlan({ key: "a", top: 0 }, { key: "b", top: 1124 }, { ...still, screen: 900 })).toBeNull();
    // the distance counts from where the block shows, slide still running included
    expect(flipPlan({ key: "a", top: 400 }, { key: "b", top: 0 }, { reduced: false, offset: 500, screen: 844 })).toBeNull();
  });
  it("a distance of a screen or less still slides", () => {
    expect(flipPlan({ key: "a", top: 844 }, { key: "b", top: 0 }, { ...still, screen: 844 })).toBe("translateY(844px)");
    expect(flipPlan({ key: "a", top: 400 }, { key: "b", top: 31 }, { ...still, screen: 844 })).toBe("translateY(369px)");
  });
  it("compares keys by identity of value, so an unchanged scope is not a change", () => {
    expect(flipPlan({ key: JSON.stringify({ a: 1 }), top: 10 }, { key: JSON.stringify({ a: 1 }), top: 90 }, still)).toBeNull();
    expect(flipPlan({ key: NaN, top: 10 }, { key: NaN, top: 90 }, still)).toBeNull();
  });
});
