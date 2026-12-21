import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// One hover and one press (v0.4 step 2, part E, task 16). The tests read the CSS as text.
const read = (rel: string) => readFileSync(resolve(__dirname, "../..", rel), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const interact = strip(read("components/ui/interact.module.css"));
const button = strip(read("components/ui/Button.module.css"));

/** The `@media (...) { ... }` blocks whose query starts with `query`, as their inner text. */
function mediaBlocks(css: string, query: string): string[] {
  const out: string[] = [];
  let at = css.indexOf(`@media ${query}`);
  while (at >= 0) {
    const open = css.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < css.length) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
      i += 1;
    }
    out.push(css.slice(open + 1, i - 1));
    at = css.indexOf(`@media ${query}`, i);
  }
  return out;
}

/** A transition value split at its top-level commas (not the commas inside var(...) or cubic-bezier(...)). */
function splitTop(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Every `transition` declaration value in a stylesheet. */
const transitions = (css: string) => [...css.matchAll(/transition\s*:\s*([^;}]+)/g)].map((m) => m[1].trim());

describe("interact.module.css", () => {
  it("has every :hover rule inside @media (hover: hover)", () => {
    const hoverBlocks = mediaBlocks(interact, "(hover: hover)");
    expect(hoverBlocks.length).toBeGreaterThan(0);
    let outside = interact;
    for (const b of hoverBlocks) outside = outside.replace(b, "");
    expect(outside).not.toContain(":hover");
    expect(hoverBlocks.join("\n")).toContain(":hover");
  });

  it("gives the three hovers and the press, and no transition on a hover", () => {
    for (const name of ["hoverLine", "hoverOutline", "hoverLift", "press"]) expect(interact).toContain(`.${name}`);
    expect(interact).toMatch(/\.hoverLine:hover[^{]*\{[^}]*4px/);
    // the rail's hover: a 2 px ink outline on a link that is not the current page; the fill is the current page's alone
    expect(interact).toMatch(/\.hoverOutline:hover:not\(\[aria-current="page"\]\)[^{]*\{[^}]*2px solid var\(--app-ink\)/);
    expect(interact).not.toContain("hoverFill");
    expect(interact).toMatch(/\.hoverLift:hover[^{]*\{[^}]*translateY\(-2px\)/);
    expect(interact).toMatch(/\.press:active[^{]*\{[^}]*translateY\(1px\)/);
    for (const b of mediaBlocks(interact, "(hover: hover)")) expect(b).not.toContain("transition");
  });

  it("transitions only transform or opacity, at the press time", () => {
    const list = transitions(interact);
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) {
      for (const part of splitTop(t)) expect(part).toMatch(/^(transform|opacity) var\(--app-press\)/);
      expect(t).not.toMatch(/\ball\b|background|color|box-shadow|text-decoration/);
    }
  });

  it("uses tokens only for colour", () => {
    expect(interact).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  });
});

describe("Button.module.css", () => {
  it("transitions only transform, at the press time, and has no :hover", () => {
    const list = transitions(button);
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) for (const part of splitTop(t)) expect(part).toMatch(/^(transform|opacity) var\(--app-press\)/);
    expect(button).not.toContain(":hover");
  });
});

describe("--app-press", () => {
  it("is 70ms in both token files", () => {
    expect(read("app/tokens.css")).toMatch(/--app-press:\s*70ms;/);
    expect(read("../docs/design/tokens.css")).toMatch(/--app-press:\s*70ms;/);
  });
});

const FROM = /from\s+"(\.\.?\/)+(ui\/)?interact\.module\.css"/;

/** The names composed in the single-class rule `.name { composes: ... from "<path>/interact.module.css"; }`. */
function composedBy(file: string, cls: string): string[] {
  const css = strip(read(file));
  const re = new RegExp(`(^|\\n)\\s*\\.${cls}\\s*\\{[^}]*composes:\\s*([^;}]+?)\\s+from\\s+"([^"]*interact\\.module\\.css)"`);
  const m = css.match(re);
  expect(m, `${file} .${cls} composes from interact.module.css`).not.toBeNull();
  expect(`from "${m![3]}"`).toMatch(FROM);
  return m![2].trim().split(/\s+/).sort();
}

describe("what composes the shared hover and press", () => {
  const line = ["hoverLine", "press"];
  const outline = ["hoverOutline", "press"];
  const lift = ["hoverLift", "press"];
  const cases: Array<[string, string, string[]]> = [
    ["components/ui/TextLink.module.css", "lined", line],
    ["components/ui/TextLink.module.css", "nav", outline],
    ["components/ui/Disclosure.module.css", "toggle", line],
    ["components/shell/shell.module.css", "nav", outline],
    ["components/shell/shell.module.css", "tab", lift],
    ["components/landing/landing.module.css", "thumb", lift],
    ["components/settings/settings.module.css", "radio", lift],
    ["components/settings/settings.module.css", "tocLink", line],
    ["components/book/Book.module.css", "contentsLink", line],
    ["components/landing/landing.module.css", "linkButton", line],
  ];
  for (const [file, cls, want] of cases) {
    it(`${file} .${cls} composes ${want.join(" + ")}`, () => {
      expect(composedBy(file, cls)).toEqual([...want].sort());
    });
  }
});
