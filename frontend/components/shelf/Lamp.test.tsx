import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LAMP, lampLabel, lampNext } from "@/lib/words";
import { NightLamp, SWING_KEYFRAMES, SWING_MS, lampKeyDown, shouldSwing } from "./Lamp";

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
    const first = html.match(/<ellipse\b[^>]*>/)?.[0] ?? "";
    expect(first).toContain("bulbOff");
    expect(first).not.toContain("bulbOn");
    expect(html.indexOf("<ellipse")).toBeGreaterThan(html.indexOf("<svg"));
  });

  it("the bulb's colour is one local property, not four literals", () => {
    const css = readFileSync(resolve(__dirname, "Lamp.module.css"), "utf8");
    expect(css.match(/#FFD9A0/gi)).toHaveLength(1);
    expect(css).toMatch(/--lamp-bulb\s*:\s*#FFD9A0/i);
    expect(css.match(/var\(--lamp-bulb\)/g)?.length).toBeGreaterThanOrEqual(4);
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

describe("a held key", () => {
  const press = (key: string, repeat: boolean) => {
    let prevented = 0;
    lampKeyDown({ key, repeat, preventDefault: () => void prevented++ });
    return prevented;
  };

  it("the first press of Enter or Space goes through, a repeat of either does not", () => {
    expect(press("Enter", false)).toBe(0);
    expect(press(" ", false)).toBe(0);
    expect(press("Enter", true)).toBe(1);
    expect(press(" ", true)).toBe(1);
  });

  it("other keys are left alone, repeat or not (Tab must still move on)", () => {
    expect(press("Tab", true)).toBe(0);
    expect(press("ArrowRight", true)).toBe(0);
    expect(press("a", false)).toBe(0);
  });
});

describe("when the lamp swings", () => {
  it("only when the page animates the change: a reveal or a fade", () => {
    expect(shouldSwing("reveal")).toBe(true);
    expect(shouldSwing("fade")).toBe(true);
    expect(shouldSwing("instant")).toBe(false);
    expect(shouldSwing(null)).toBe(false);
  });
});
