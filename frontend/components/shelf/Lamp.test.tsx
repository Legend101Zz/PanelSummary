import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LAMP, lampLabel, lampNext } from "@/lib/words";
import { NightLamp, SWING_KEYFRAMES, SWING_MS } from "./Lamp";

const html = renderToStaticMarkup(createElement(NightLamp, {}));

describe("NightLamp", () => {
  it("is a real button with a plain name, drawn by an svg that screen readers skip", () => {
    expect(html).toContain('<button type="button"');
    expect(html).toContain('data-lamp=""');
    expect(html).toContain('aria-label="Turn the lamp on (dark theme)"');
    const svg = html.match(/<svg\b[^>]*>/)?.[0] ?? "";
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
  });

  it("is one button and nothing else that can take focus", () => {
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).not.toMatch(/tabindex/i);
    expect(html).not.toMatch(/<a\b/);
  });

  it("draws the unlit bulb as the first ellipse, which the look check measures the bulb from", () => {
    expect(html.indexOf("<ellipse")).toBeGreaterThan(-1);
    expect(html.indexOf("<ellipse")).toBeGreaterThan(html.indexOf("<svg"));
  });
});

describe("the lamp's words", () => {
  it("names what a click does, for each theme", () => {
    expect(LAMP).toEqual({ turnOff: "Turn the lamp off (light theme)", turnOn: "Turn the lamp on (dark theme)" });
    expect(lampLabel("dark")).toBe("Turn the lamp off (light theme)");
    expect(lampLabel("light")).toBe("Turn the lamp on (dark theme)");
  });

  it("a click asks for the other theme", () => {
    expect(lampNext("dark")).toBe("light");
    expect(lampNext("light")).toBe("dark");
  });
});

describe("the swing", () => {
  const angle = (k: Keyframe) => {
    const m = String(k.transform).match(/^rotate\((-?[\d.]+)deg\)$/);
    expect(m, `a rotate() in ${JSON.stringify(k)}`).not.toBeNull();
    return Number(m![1]);
  };

  it("lasts 600 ms or less", () => {
    expect(SWING_MS).toBe(600);
  });

  it("sets only transform", () => {
    for (const k of SWING_KEYFRAMES) expect(Object.keys(k).filter((p) => p !== "offset" && p !== "easing")).toEqual(["transform"]);
  });

  it("starts and ends at rest, and each turn is smaller than the one before", () => {
    const a = SWING_KEYFRAMES.map(angle);
    expect(a[0]).toBe(0);
    expect(a[a.length - 1]).toBe(0);
    const turns = a.slice(1, -1).map(Math.abs);
    expect(turns.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < turns.length; i++) expect(turns[i]).toBeLessThan(turns[i - 1]);
    // it swings both ways
    expect(a.some((x) => x > 0) && a.some((x) => x < 0)).toBe(true);
  });
});
