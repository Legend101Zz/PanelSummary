import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeUser } from "./api";
import { canKeepIntro, INTRO_KEY, introSeen, keepIntroSeen, playsFor, playsHere } from "./intro";
import { newMark } from "./pendingSave";
import { INTRO } from "./words";

const SITE = "https://site.test";
const SOMEBODY = { id: "u1", handle: "sample", role: "member" } as unknown as MeUser;
type Asked = Parameters<typeof playsHere>[0];
/** A visitor who opens the feed for the first time. */
const first = (over: Partial<Asked> = {}): Asked => ({ pathname: "/feed", search: "", loaded: `${SITE}/feed`, seen: false, used: false, ...over });

describe("where the first-visit film plays", () => {
  it("over the plain feed, for a visitor who has not seen it", () => {
    expect(playsHere(first())).toBe(true);
  });
  it("not a second time", () => {
    expect(playsHere(first({ seen: true }))).toBe(false);
  });
  it("not when somebody has used the page already", () => {
    expect(playsHere(first({ used: true }))).toBe(false);
  });
  it("only for a visitor: not known before the server has said who this is, no for somebody who is signed in and when the server says nothing", () => {
    expect(playsFor({ status: "loading", user: null })).toBeNull();
    expect(playsFor({ status: "ready", user: null })).toBe(true);
    expect(playsFor({ status: "ready", user: SOMEBODY })).toBe(false);
    expect(playsFor({ status: "offline", user: null })).toBe(false);
  });
  it("not on another page", () => {
    for (const pathname of ["/shelf", "/upload", "/m/abc", "/s/abc", "/feed/x", "/"]) expect(playsHere(first({ pathname, loaded: SITE + pathname })), pathname).toBe(false);
  });
  it("not over a link that somebody was sent, nor over any other address with something in it", () => {
    for (const search of ["?book=x", "?book=x&page=3", "?save=x", "?signin=failed", "?x"]) expect(playsHere(first({ search, loaded: `${SITE}/feed${search}` })), search).toBe(false);
  });
  it("not after a sign-in that came back: the page takes that out of the address, the address it was loaded with still says it", () => {
    for (const back of ["signin=closed", "signin=failed", "x=1&signin=closed", "%73ignin=closed", newMark()]) {
      expect(playsHere(first({ loaded: `${SITE}/feed?${back}` })), back).toBe(false);
      expect(playsHere(first({ loaded: `${SITE}/m/abc?${back}#top` })), back).toBe(false);
    }
  });
  it("for a visitor who came in on another page and went to the feed themselves", () => {
    expect(playsHere(first({ loaded: `${SITE}/m/abc` }))).toBe(true);
    expect(playsHere(first({ loaded: `${SITE}/m/abc?page=4` }))).toBe(true);
  });
});

describe("the note that this browser has seen it", () => {
  afterEach(() => vi.unstubAllGlobals());
  const browser = (localStorage: object) => vi.stubGlobal("window", { localStorage });
  /** `keeps`: a browser can take a note and not keep it. */
  const storage = (keeps = true) => {
    const kept = new Map<string, string>();
    return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void (keeps && kept.set(k, v)), removeItem: (k: string) => void kept.delete(k) };
  };

  it("is one entry, ps-intro = seen", () => {
    const s = storage();
    browser(s);
    expect(introSeen()).toBe(false);
    expect(keepIntroSeen()).toBe(true);
    expect([...s.kept]).toEqual([["ps-intro", "seen"]]);
    expect(INTRO_KEY).toBe("ps-intro");
    expect(introSeen()).toBe(true);
  });
  it("a browser that does not let us read counts as one that has seen it, and one that does not let us write has not kept it", () => {
    const no = () => {
      throw new Error("SecurityError");
    };
    browser({ getItem: no, setItem: no });
    expect(introSeen()).toBe(true);
    expect(keepIntroSeen()).toBe(false);
    // the property itself can throw too
    vi.stubGlobal("window", Object.defineProperty({}, "localStorage", { get: no }));
    expect(introSeen()).toBe(true);
    expect(keepIntroSeen()).toBe(false);
  });
  it("a note that was taken and is not there afterwards was not kept", () => {
    browser(storage(false));
    expect(keepIntroSeen()).toBe(false);
  });
  it("whether a browser can keep it is tried with another key, which is gone at once", () => {
    const s = storage();
    const written: string[] = [];
    browser({ ...s, setItem: (k: string, v: string) => (written.push(k), s.setItem(k, v)) });
    expect(canKeepIntro()).toBe(true);
    expect([written.length, written.includes(INTRO_KEY), [...s.kept]]).toEqual([1, false, []]);
    expect(introSeen()).toBe(false);
    browser(storage(false));
    expect(canKeepIntro()).toBe(false);
    browser({
      ...storage(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(canKeepIntro()).toBe(false);
    vi.stubGlobal("window", Object.defineProperty({}, "localStorage", { get: () => { throw new Error("SecurityError"); } }));
    expect(canKeepIntro()).toBe(false);
  });
});

describe("the words of the film", () => {
  it("are the approved ones", () => {
    const { over, ...words } = INTRO;
    expect(over(["Add a PDF", "Close"])).toBe("The film is over. You can choose: Add a PDF, Close.");
    expect(words).toEqual({
      label: "How PanelSummary works",
      lines: ["You drop in a book.", "The AI reads the story.", "Then it draws, panel by panel.", "You read it as manga."],
      turn: "YOUR TURN!",
      steps: ["Add a PDF.", 'Press "Generate manga".', "Read while it draws."],
      add: "Add a PDF",
      example: "Read the example first",
      skip: "Skip",
      close: "Close",
      loading: "Loading.",
      again: "Watch the intro",
      notLoaded: "The intro could not be loaded. Try again.",
    });
  });
  it("name the button as the book page does", () => {
    const page = readFileSync(new URL("../app/(app)/books/[id]/page.tsx", import.meta.url), "utf8");
    const label = page.match(/\{pending === "generate" \? "Starting" : "([^"]+)"\}/)?.[1];
    expect(label).toBeTruthy();
    expect(INTRO.steps[1]).toContain(`"${label}"`);
  });
});
