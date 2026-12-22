import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const css = ["app/tokens.css", "app/globals.css"].map((f) => readFileSync(join(root, f), "utf8")).join("\n");
const faces = [...css.matchAll(/@font-face\s*{[^}]*}/g)].map((m) => m[0]);

function face(family: string, weight: number, subset: string) {
  return faces.find(
    (b) =>
      b.includes(`font-family: "${family}"`) &&
      new RegExp(`font-weight:\\s*${weight}\\b`).test(b) &&
      b.includes(`-${weight}-${subset}.woff2`),
  );
}

describe("self-hosted fonts", () => {
  it("every @font-face src points at a file in public/", () => {
    const urls = [...css.matchAll(/url\("(\/fonts\/[^"]+)"\)/g)].map((m) => m[1]);
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(existsSync(join(root, "public", u)), u).toBe(true);
  });

  it("the new faces exist, latin and latin-ext", () => {
    for (const [family, weight] of [["Dela Gothic One", 400], ["Anton", 400], ["Zen Kaku Gothic New", 900]] as const) {
      for (const subset of ["latin", "latin-ext"]) {
        const b = face(family, weight, subset);
        expect(b, `${family} ${weight} ${subset}`).toBeTruthy();
        expect(b).toContain("unicode-range:");
        expect(b).toContain("font-display: swap");
      }
    }
  });

  it("Roboto Medium (latin only) is there for the Google button", () => {
    const b = faces.find((f) => f.includes('font-family: "Roboto"'));
    expect(b).toBeTruthy();
    expect(b).toMatch(/font-weight:\s*500\b/);
    expect(b).toContain("/fonts/ui/roboto-500-latin.woff2");
    expect(b).toContain("unicode-range:");
    expect(b).toContain("font-display: swap");
  });

  it("each family has its licence", () => {
    for (const f of ["OFL-DelaGothicOne.txt", "OFL-Anton.txt", "OFL-ZenKakuGothicNew.txt", "OFL-Roboto.txt"]) {
      const p = join(root, "public/fonts/ui", f);
      expect(existsSync(p), f).toBe(true);
      expect(readFileSync(p, "utf8")).toContain("SIL Open Font License");
    }
  });

  it("uses no font CDN", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p !== __filename && /\.(tsx?|css|mjs|js|json)$/.test(name)) {
          const t = readFileSync(p, "utf8");
          if (t.includes("fonts.googleapis.com") || t.includes("fonts.gstatic.com")) hits.push(p);
        }
      }
    };
    for (const d of ["app", "components", "lib"]) if (existsSync(join(root, d))) walk(join(root, d));
    expect(hits).toEqual([]);
  });
});
