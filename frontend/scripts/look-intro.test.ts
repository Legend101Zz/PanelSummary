// The look scripts and the first-visit film (scripts/look/kit.mjs `hasSeenIntro`): the check of a page that a visitor opens starts as a browser that has seen
// the film. The scripts can't import the site's constants, so the note is written out there, and here it is put in front of the site's own reader of it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INTRO_KEY, introSeen } from "@/lib/intro";
// @ts-expect-error a plain .mjs module, not typed
import { hasSeenIntro, INTRO_NOTE } from "../../scripts/look/kit.mjs";

type Script = (note: [string, string]) => void;
const LOOK_DIR = fileURLToPath(new URL("../../scripts/look", import.meta.url));

afterEach(() => vi.unstubAllGlobals());

/** What the helper gives the browser to run before each page. */
const given = async () => {
  const addInitScript = vi.fn(async (_script: Script, _note: [string, string]) => {});
  await hasSeenIntro({ addInitScript });
  expect(addInitScript).toHaveBeenCalledTimes(1);
  return addInitScript.mock.calls[0];
};

describe("hasSeenIntro", () => {
  it("leaves the note that the site takes for a film that was seen", async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    expect(introSeen()).toBe(false);
    const [script, note] = await given();
    script(note);
    expect([...kept.keys()]).toEqual([INTRO_KEY]);
    expect(introSeen()).toBe(true);
  });

  it("is quiet on a page that has no storage", async () => {
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("denied");
      },
    });
    const [script, note] = await given();
    expect(() => script(note)).not.toThrow();
  });

  it("is the one place that writes the note: no other script but the film's own check names it", () => {
    const others = readdirSync(LOOK_DIR).filter((f) => f.endsWith(".mjs") && !["kit.mjs", "intro-check.mjs"].includes(f));
    expect(others.filter((f) => readFileSync(join(LOOK_DIR, f), "utf8").includes(INTRO_NOTE[0]))).toEqual([]);
  });
});
