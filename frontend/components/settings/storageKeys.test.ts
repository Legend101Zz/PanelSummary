import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_PREF, readReviewPlan, writeReviewPlan } from "@/lib/prefs";
import { THEME_KEY } from "@/lib/theme";
import { readPreference, savePreference } from "@/lib/position";

// Settings writes what the reader and the book page read. A rename in one place must fail here.
const src = (rel: string) => readFileSync(resolve(__dirname, "../..", rel), "utf8");

function fakeStorage() {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  vi.stubGlobal("window", { localStorage: storage });
  return data;
}

afterEach(() => vi.unstubAllGlobals());

describe("the keys Settings writes", () => {
  it("the reading choice is stored as ps:pref:reader-mode", () => {
    const data = fakeStorage();
    expect(READER_MODE_PREF).toBe("reader-mode");
    savePreference(READER_MODE_PREF, "panel");
    expect(data.get("ps:pref:reader-mode")).toBe("panel");
    expect(readPreference(READER_MODE_PREF)).toBe("panel");
  });

  it("the plan review choice is stored as ps-review-plan: 1 or 0", () => {
    const data = fakeStorage();
    writeReviewPlan(true);
    expect(data.get("ps-review-plan")).toBe("1");
    expect(readReviewPlan()).toBe(true);
    writeReviewPlan(false);
    expect(data.get("ps-review-plan")).toBe("0");
    expect(readReviewPlan()).toBe(false);
  });

  it("the theme is stored as ps-theme", () => {
    expect(THEME_KEY).toBe("ps-theme");
  });
});

describe("Settings, the reader and the book page use the same constants", () => {
  it("Settings takes the reader mode key and the plan review functions from lib/prefs, with no key written out", () => {
    const s = src("components/settings/SettingsScreen.tsx");
    expect(s).toMatch(/READER_MODE_PREF[\s\S]*from "@\/lib\/prefs"/);
    expect(s).toMatch(/readReviewPlan[\s\S]*writeReviewPlan[\s\S]*from "@\/lib\/prefs"/);
    expect(s).not.toMatch(/["']reader-mode["']|["']ps-review-plan["']|ps:pref:/);
  });
  it("the reader saves and reads its mode under the same constant", () => {
    const r = src("components/reader/Reader.tsx");
    expect(r).toContain('import { READER_MODE_PREF, resolveReaderMode } from "@/lib/prefs"');
    expect(r).toContain("readPreference(READER_MODE_PREF)");
    expect(r).toContain("savePreference(READER_MODE_PREF,");
    expect(r).not.toMatch(/["']reader-mode["']/);
  });
  it("the book page reads the plan review choice with readReviewPlan", () => {
    const b = src("app/(app)/books/[id]/page.tsx");
    expect(b).toContain('import { readReviewPlan } from "@/lib/prefs"');
    expect(b).not.toMatch(/ps-review-plan/);
  });
});
