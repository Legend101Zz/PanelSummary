import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// frontend/app/tokens.css must stay a byte copy of docs/design/tokens.css.
describe("tokens.css", () => {
  it("is a byte copy of docs/design/tokens.css", () => {
    const app = readFileSync(resolve(__dirname, "../app/tokens.css"));
    const design = readFileSync(resolve(__dirname, "../../docs/design/tokens.css"));
    expect(app.equals(design)).toBe(true);
  });

  it("does not redefine a reader token", () => {
    const css = readFileSync(resolve(__dirname, "../app/tokens.css"), "utf8");
    // strip comments first: the file lists the reader tokens in a comment on purpose
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/--(graphite|on-graphite|pencil|redpen|sheet|ink|rule|board|font-title|font-ui|ease|page-ratio|gutter)\b/);
  });
});

// ---- design B colour tokens (v0.4 step 1, task 2) ----

const raw = readFileSync(resolve(__dirname, "../app/tokens.css"), "utf8");
const code = raw.replace(/\/\*[\s\S]*?\*\//g, "");

/** Declarations of the block that starts with `selector {`, as a name -> value map. */
function block(selector: string, from = 0): Record<string, string> {
  const start = code.indexOf(selector, from);
  if (start < 0) throw new Error(`no block for ${selector}`);
  const open = code.indexOf("{", start);
  const close = code.indexOf("}", open);
  const out: Record<string, string> = {};
  for (const m of code.slice(open + 1, close).matchAll(/(--[a-z0-9-]+|color-scheme)\s*:\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

const light = block(":root {");
const darkAttr = block(':root[data-theme="dark"]');
const darkMedia = block(':root:not([data-theme="light"])', code.indexOf("prefers-color-scheme: dark"));

function luminance(hex: string): number {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Files under `dir` (css, ts, tsx, svg; not tokens.css, not tests) that mention one of the names; "path: name" each, path from the repo root. */
function bridgeHits(dir: string, names: string[]): string[] {
  const hits: string[] = [];
  const repo = resolve(__dirname, "../..");
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = resolve(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(css|tsx?|svg)$/.test(e.name) && e.name !== "tokens.css" && !/\.test\.tsx?$/.test(e.name)) {
        const text = readFileSync(p, "utf8");
        for (const n of names) if (new RegExp(`${n}(?![a-z0-9-])`).test(text)) hits.push(`${p.slice(repo.length + 1)}: ${n}`);
      }
    }
  };
  walk(dir);
  return hits;
}

describe("the bridge scan", () => {
  it("finds a name in a nested file of a folder it is given, and not a longer name", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "bridge-scan-"));
    try {
      mkdirSync(resolve(dir, "deep"));
      writeFileSync(resolve(dir, "deep", "a.ts"), 'const c = "var(--app-text)";\n');
      writeFileSync(resolve(dir, "b.css"), ".x { color: var(--app-text-fancy); }\n");
      const found = bridgeHits(dir, ["--app-text"]).map((h) => h.split(": ")[1]);
      expect(found).toEqual(["--app-text"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("the page renderer is in the scan: its folder exists and is read", () => {
    expect(readdirSync(resolve(__dirname, "../../packages/manga-render/src")).length).toBeGreaterThan(0);
  });
});

describe("design B colour tokens", () => {
  it("light values", () => {
    expect(light["--app-paper"]).toBe("#F4EFE3");
    expect(light["--app-ink"]).toBe("#17140F");
    expect(light["--app-ink2"]).toBe("#4A4438");
    expect(light["--app-card"]).toBe("#FBF8F1");
    expect(light["--app-action"]).toBe("#F26B1D");
    expect(light["--app-on-action"]).toBe("#17140F");
    expect(light["--app-sky"]).toBe("#5BB8EA");
    expect(light["--app-focus"]).toBe("#1560B8");
    expect(light["color-scheme"]).toBe("light");
  });

  it("dark values in both dark blocks", () => {
    expect(darkAttr).toEqual(darkMedia);
    for (const d of [darkAttr, darkMedia]) {
      expect(d["--app-paper"]).toBe("#0E1424");
      expect(d["--app-ink"]).toBe("#F2E9D6");
      expect(d["--app-shadow"]).toBe("#2C3858");
      expect(d["--app-on-action"]).toBe("#0E1424");
      expect(d["--app-focus"]).toBe("#8FD3FA");
      expect(d["color-scheme"]).toBe("dark");
    }
  });

  it("every themed role has a dark value", () => {
    const themed = [
      "paper", "card", "tint-sky", "tint-sun", "ink", "ink2", "line", "shadow", "action", "on-action",
      "sky", "sky-soft", "focus", "dot", "speed", "wall", "plank", "grain", "lamp", "lampdisp", "glow",
      "scrim", "sk", "sheen", "sun", "warn-bg", "g-bg", "g-line", "g-text",
    ];
    for (const t of themed) {
      expect(light[`--app-${t}`], `light --app-${t}`).toBeTruthy();
      expect(darkAttr[`--app-${t}`], `dark --app-${t}`).toBeTruthy();
    }
  });

  it("the Google button colours are Google's own, light and night", () => {
    expect([light["--app-g-bg"], light["--app-g-line"], light["--app-g-text"]]).toEqual(["#FFFFFF", "#747775", "#1F1F1F"]);
    for (const d of [darkAttr, darkMedia]) expect([d["--app-g-bg"], d["--app-g-line"], d["--app-g-text"]]).toEqual(["#131314", "#8E918F", "#E3E3E3"]);
  });

  it("contrast", () => {
    const sets: Array<[string, Record<string, string>]> = [
      ["light", light],
      ["dark", darkAttr],
    ];
    for (const [name, t] of sets) {
      expect(contrast(t["--app-ink"], t["--app-paper"]), `${name} ink/paper`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["--app-ink2"], t["--app-paper"]), `${name} ink2/paper`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["--app-ink2"], t["--app-card"]), `${name} ink2/card`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["--app-on-action"], t["--app-action"]), `${name} on-action/action`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t["--app-focus"], t["--app-paper"]), `${name} focus/paper`).toBeGreaterThanOrEqual(3);
    }
  });

  it("spines are never orange", () => {
    const spines = Object.entries(light).filter(([k]) => k.startsWith("--app-spine-"));
    expect(spines.length).toBeGreaterThanOrEqual(4);
    for (const [, v] of spines) expect(v.toUpperCase()).not.toBe("#F26B1D");
  });

  it("fixed colours do not change with the theme", () => {
    expect(light["--app-page-paper"]).toBe("#FBF9F4");
    expect(light["--app-fixed-ink"]).toBe("#17140F");
    expect(light["--app-blank"]).toBe("#FFFDF6");
    expect(light["--app-pencil"]).toBe("#68635A");
    for (const k of ["--app-page-paper", "--app-fixed-ink", "--app-blank", "--app-pencil", "--app-spine-green"]) {
      expect(darkAttr[k]).toBeUndefined();
    }
  });

  it("the PDF viewer's dark room has the same declarations as the two dark blocks", () => {
    const room = block(".app-reading-room");
    expect(room).toEqual(darkAttr);
    expect(room).toEqual(darkMedia);
  });

  it("no bridge", () => {
    // the v0.2 names that were declared only in the bridge block (Task 2) and have no meaning in design B
    const bridgeNames = [
      "--app-bg", "--app-surface", "--app-surface-2", "--app-text", "--app-text-2", "--app-line-strong",
      "--app-action-hover", "--app-action-pressed", "--app-action-wash", "--app-action-wash-2", "--app-on-fill",
      "--app-track", "--app-done", "--app-needs-you", "--app-moment", "--app-tone", "--app-seg-drawn",
      "--app-seg-wait-tone", "--app-note", "--app-on-note", "--app-page-edge", "--app-skeleton", "--app-font",
      "--app-moment-ease", "--app-focus-on-moment", "--app-leading-body", "--app-tracking-body",
      "--app-tracking-heading", "--app-numbers", "--app-space-1", "--app-space-2", "--app-space-3",
      "--app-space-4", "--app-space-5", "--app-space-6", "--app-space-7", "--app-space-8", "--app-space-10",
      "--app-space-12", "--app-space-14", "--app-space-16", "--app-space-18", "--app-space-24", "--app-gutter",
      "--app-max", "--app-target", "--app-radius-mark", "--app-radius-range", "--app-radius-sm",
      "--app-radius-input", "--app-radius-cover", "--app-radius-control", "--app-radius-card",
      "--app-radius-full", "--app-line-hair", "--app-line-seg", "--app-line-control", "--app-line-error",
      "--app-line-now", "--app-focus-width", "--app-focus-offset", "--app-moment-duration",
    ];
    expect(raw).not.toContain("BRIDGE");
    // no declaration of one in tokens.css either (it would be a bridge by another name)
    for (const n of bridgeNames) expect(code, `${n} declared in tokens.css`).not.toMatch(new RegExp(`${n}\\s*:`));
    // the app, and the page renderer (read only: this test never writes there)
    const roots = ["../app", "../components", "../lib", "../public", "../../packages/manga-render/src"].map((r) => resolve(__dirname, r));
    const hits = roots.flatMap((r) => bridgeHits(r, bridgeNames));
    expect(hits).toEqual([]);
  });

  it("every --app-* name used under app/ and components/ is declared in tokens.css", () => {
    const defined = new Set<string>([...Object.keys(light), ...Object.keys(block(".app-reading-room"))]);
    const used = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = resolve(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(css|tsx?)$/.test(e.name) && e.name !== "tokens.css" && !/\.test\.tsx?$/.test(e.name)) {
          for (const m of readFileSync(p, "utf8").matchAll(/var\((--app-[a-z0-9-]+)/g)) used.add(m[1]);
        }
      }
    };
    walk(resolve(__dirname, "../app"));
    walk(resolve(__dirname, "../components"));
    // set at runtime by BottomBar, with a fallback in the CSS
    used.delete("--app-bar-h");
    // set by the app frame (components/shell/shell.module.css): 0 on desktop, the tab bar height on a phone
    used.delete("--app-tabbar-h");
    const missing = [...used].filter((n) => !defined.has(n));
    expect(missing).toEqual([]);
  });
});
