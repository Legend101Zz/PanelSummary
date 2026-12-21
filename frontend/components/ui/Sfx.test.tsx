import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Burst, Sfx, Starburst } from "./Sfx";

describe("Sfx", () => {
  it("is hidden from assistive technology and shows the word", () => {
    const out = renderToStaticMarkup(createElement(Sfx, { text: "FWOOSH", size: 22 }));
    expect(out).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(out).toContain(">FWOOSH<");
    expect(out).toContain("font-size:22px");
  });
  it("leans by the tilt it is given, with the skew of the lettering", () => {
    const out = renderToStaticMarkup(createElement(Sfx, { text: "?!", size: 48, tilt: -5 }));
    expect(out).toContain("rotate(-5deg) skewX(-8deg)");
  });
});

describe("Starburst", () => {
  it("is decoration: hidden from assistive technology", () => {
    const out = renderToStaticMarkup(createElement(Starburst, { text: "SAVED!", colour: "sky", size: 18 }));
    expect(out).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(out).toContain("SAVED!");
    expect(out).not.toContain('role="status"');
  });
  it("keeps a line break in the lettering", () => {
    const out = renderToStaticMarkup(createElement(Starburst, { text: "PAGE 1\nIS READY!", colour: "sun", size: 36 }));
    expect(out).toContain("PAGE 1\nIS READY!");
  });
});

describe("Burst", () => {
  it("is a hidden square of the size it is given", () => {
    const out = renderToStaticMarkup(createElement(Burst, { size: 820 }));
    expect(out).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(out).toContain("width:820px");
    expect(out).toContain("height:820px");
  });

  it("fades back to transparent before its box edge, so no straight edge shows", () => {
    const css = readFileSync(join(__dirname, "motifs.module.css"), "utf8");
    const block = css.match(/\n\.burst\s*\{[^}]*\}/)?.[0] ?? "";
    expect(block).not.toBe("");
    expect(block).toMatch(/-webkit-mask-image:[^;]*#000 86%, transparent 100%\)/);
    expect(block).toMatch(/(?<!-webkit-)mask-image:[^;]*#000 86%, transparent 100%\)/);
  });
});
