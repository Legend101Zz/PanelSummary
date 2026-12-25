import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signOut } from "@/lib/api";
import { PENDING_SAVE_KEY, PENDING_SAVE_MS, leaveSave } from "@/lib/pendingSave";
import { READER_MODE_PREF, drawWith, readReviewPlan, setDrawWith, writeReviewPlan } from "@/lib/prefs";
import { markKeyStayed, takeKeyStayed } from "@/lib/keyStayed";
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

  it("whose key draws is stored as ps-draw-with: ours or own, and nothing else. Anything else in it counts as ours", () => {
    const data = fakeStorage();
    expect(drawWith()).toBe("ours");
    setDrawWith("own");
    expect([...data]).toEqual([["ps-draw-with", "own"]]);
    expect(drawWith()).toBe("own");
    setDrawWith("ours");
    expect([...data]).toEqual([["ps-draw-with", "ours"]]);
    data.set("ps-draw-with", "yours");
    expect(drawWith()).toBe("ours");
  });

  it("whose key draws lasts for the page only where storage is blocked, and says ours", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("blocked"); } });
    expect(() => setDrawWith("own")).not.toThrow();
    expect(drawWith()).toBe("ours");
  });

  it("the next person in this browser starts with ours: signing out takes the choice back, once the server has said yes", async () => {
    const data = fakeStorage();
    Object.assign(window, { setTimeout, clearTimeout });
    setDrawWith("own");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    await expect(signOut()).rejects.toBeTruthy();
    expect(drawWith()).toBe("own");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } }));
    await signOut();
    expect(data.get("ps-draw-with")).toBe("ours");
  });

  it("a key that could not be removed when its person left is noted as ps-key-stayed: 1, for this tab only, until the next page has said it", () => {
    const local = fakeStorage();
    const session = new Map<string, string>();
    Object.assign(window, { sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) } });
    expect(takeKeyStayed()).toBe(false);
    markKeyStayed();
    expect([...session]).toEqual([["ps-key-stayed", "1"]]);
    expect(takeKeyStayed()).toBe(true);
    expect(takeKeyStayed()).toBe(false);
    expect([session.size, local.size]).toEqual([0, 0]);
  });

  it("the theme is stored as ps-theme", () => {
    expect(THEME_KEY).toBe("ps-theme");
  });
});

describe("what is kept while a person signs in to save", () => {
  it("is one book id, a time and the random mark of that one sign-in, in session storage as ps:pending-save, for ten minutes at most", () => {
    const [tab, device] = [new Map<string, string>(), new Map<string, string>()];
    const storage = (data: Map<string, string>) => ({ setItem: (k: string, v: string) => void data.set(k, v) });
    vi.stubGlobal("sessionStorage", storage(tab));
    vi.stubGlobal("localStorage", storage(device));
    leaveSave("1299c0bd0f84fc7722eeb820", "back=save0a1b2c3d", 1_800_000_000_000);
    expect(PENDING_SAVE_KEY).toBe("ps:pending-save");
    expect([...tab]).toEqual([["ps:pending-save", '{"book":"1299c0bd0f84fc7722eeb820","at":1800000000000,"mark":"back=save0a1b2c3d"}']]);
    expect([...device]).toEqual([]);
    expect(PENDING_SAVE_MS).toBe(10 * 60 * 1000);
  });
});

/** Source text without comments, so a name that only a comment or a string mentions is not a call. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
/**
 * Is `callee(` in the source, as a call: `name(` with any space or line breaks before the bracket, and (for a call that passes
 * a first argument) `firstArg` right after it, again with any whitespace. An import list or a comment does not count.
 */
function calls(text: string, callee: string, firstArg?: string): boolean {
  const arg = firstArg ? `\\s*${firstArg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b` : "";
  return new RegExp(`(?<![\\w$.])${callee}\\s*\\(${arg}`).test(code(text));
}

describe("the matcher of these tests", () => {
  it("takes a call, with any whitespace or line breaks, and not an import or a comment", () => {
    expect(calls("savePreference(READER_MODE_PREF, m)", "savePreference", "READER_MODE_PREF")).toBe(true);
    expect(calls("savePreference (\n  READER_MODE_PREF,\n  m)", "savePreference", "READER_MODE_PREF")).toBe(true);
    expect(calls("savePreference(\"reader-mode\", m)", "savePreference", "READER_MODE_PREF")).toBe(false);
    expect(calls('import { writeReviewPlan } from "@/lib/prefs";', "writeReviewPlan")).toBe(false);
    expect(calls("// writeReviewPlan(true)\nconst x = 1", "writeReviewPlan")).toBe(false);
    expect(calls("/* readReviewPlan() */", "readReviewPlan")).toBe(false);
    expect(calls("lib.readReviewPlan()", "readReviewPlan")).toBe(false);
    expect(calls("const r = readReviewPlan() ?? d", "readReviewPlan")).toBe(true);
  });
});

describe("Settings, the reader and the book page use the same constants", () => {
  it("Settings saves the reader mode under READER_MODE_PREF and writes the plan review with writeReviewPlan, with no key written out", () => {
    const s = src("components/settings/SettingsScreen.tsx");
    expect(calls(s, "savePreference", "READER_MODE_PREF")).toBe(true);
    expect(calls(s, "writeReviewPlan")).toBe(true);
    expect(s).not.toMatch(/["']reader-mode["']|["']ps-review-plan["']|ps:pref:/);
  });
  it("the reader resolves its mode and saves it under the same constant", () => {
    const r = src("components/reader/Reader.tsx");
    expect(calls(r, "resolveReaderMode")).toBe(true);
    expect(calls(r, "readPreference", "READER_MODE_PREF")).toBe(true);
    expect(calls(r, "savePreference", "READER_MODE_PREF")).toBe(true);
    expect(r).not.toMatch(/["']reader-mode["']/);
  });
  it("the book page reads the plan review choice with readReviewPlan", () => {
    const b = src("app/(app)/books/[id]/page.tsx");
    expect(calls(b, "readReviewPlan")).toBe(true);
    expect(b).not.toMatch(/ps-review-plan/);
  });
});
