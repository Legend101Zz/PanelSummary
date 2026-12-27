import "react"; // before the first `pageLoad`: its hooks have to be those of the stage that is imported here
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import type { FilmProps } from "./Film";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));

/** The address as Next gives it to the page; the feed writes the manga on the screen into it. */
const next = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useSearchParams: () => new URLSearchParams(next.search) }));

/** The feed's own request. */
const feedAsked = vi.hoisted(() => ({ times: 0 }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  getFeed: async () => {
    feedAsked.times++;
    return { items: [{ book_id: "a", edition_id: "e", title: "Four Tales", author: "", owner_handle: "writer", pages: [1], drawing: false, mine: false, saved: false }], next_cursor: null, has_newer: false };
  },
}));

const Film = (_: FilmProps) => null;
/** The film's own file: how often it was asked for, and when it comes. */
const file = vi.hoisted(() => ({ asked: 0, come: (_: string | null) => undefined as void, fail: () => undefined as void }));
vi.mock("./introFile", () => ({
  LIMIT_MS: 4000,
  loadIntro: () => {
    file.asked++;
    return new Promise((resolve, reject) => {
      file.come = (example) => resolve({ Film, example: Promise.resolve(example) });
      file.fail = () => reject(new Error("late"));
    });
  },
}));

const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "open", canDelete: false, refresh: async () => {} };
const ASKING: MeState = { ...GUEST, status: "loading", making: "owner", signup: "owner", google: false };
const MEMBER = { ...GUEST, user: { id: "u1", role: "member" } } as unknown as MeState;

let kept: Map<string, string>;
let storage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem: (k: string) => void };
let heard: Map<string, Set<(e: object) => void>>;
let page: { visibilityState: string; body: { children: unknown[] } };
let loaded: string;
/** The timers of the window that have not run. */
let timers: Map<number, { run: () => void; ms: number }>;

class El {
  attrs = new Set<string>();
  tagName = "DIV";
  hasAttribute = (k: string) => this.attrs.has(k);
  setAttribute = (k: string) => void this.attrs.add(k);
  removeAttribute = (k: string) => void this.attrs.delete(k);
}
let feed: El;
let timerIds = 0;
/** The clock of the page. It goes on with each look. */
let clock = 0;

beforeEach(() => {
  next.search = "";
  loaded = "https://site.test/feed";
  Object.assign(file, { asked: 0 });
  feedAsked.times = 0;
  for (const name of ["IntersectionObserver", "ResizeObserver"]) vi.stubGlobal(name, class { observe() {} disconnect() {} });
  timers = new Map();
  kept = new Map();
  storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };
  heard = new Map();
  feed = new El();
  const listen = {
    addEventListener: (type: string, run: (e: object) => void) => void (heard.get(type) ?? heard.set(type, new Set()).get(type)!).add(run),
    removeEventListener: (type: string, run: (e: object) => void) => void heard.get(type)?.delete(run),
  };
  const { window, document } = emptyPage({
    window: { ...listen, setTimeout: (run: () => void, ms: number) => (timers.set(++timerIds, { run, ms }), timerIds), clearTimeout: (id: number) => void timers.delete(id), localStorage: { getItem: (k: string) => storage.getItem(k), setItem: (k: string, v: string) => storage.setItem(k, v), removeItem: (k: string) => storage.removeItem(k) }, location: { origin: "https://site.test", pathname: "/feed", href: "https://site.test/feed", search: "" } },
    document: { ...listen, body: { children: [feed] } },
  });
  page = document as unknown as typeof page;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("HTMLElement", El);
  vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
  vi.stubGlobal("performance", { getEntriesByType: () => [{ name: loaded, type: "navigate" }], now: () => ++clock });
});
afterEach(() => vi.unstubAllGlobals());

/** A new page load: nothing is decided yet. */
async function pageLoad() {
  vi.resetModules();
  const [{ IntroGate }, { MeContext }] = [await import("./IntroGate"), await import("@/lib/me")];
  return (me: MeState) => {
    const layer = new El();
    const s = stage(IntroGate, {}, [[MeContext, me]], () => layer);
    return {
      ...s,
      film: () => (s.all(Film)[0] as unknown as ReactElement<FilmProps> | undefined)?.props,
      cover: () => s.tree() !== null && !s.all(Film).length,
      nothing: () => s.tree() === null,
      /** The server says who this is. */
      answer: (now: MeState) => s.again({}, [[MeContext, now]]),
      async come(example: string | null = null) {
        file.come(example);
        await s.settle();
      },
      async fail() {
        file.fail();
        await s.settle();
      },
    };
  };
}
const note = () => kept.get("ps-intro") ?? null;
/** Something happens in the window. Says whether it was taken away from everybody else on the page. */
const does = (type: string, over: object = {}) => {
  let taken = false;
  const event = { type, repeat: false, detail: 1, preventDefault: () => undefined, stopImmediatePropagation: () => void (taken = true), ...over };
  heard.get(type)?.forEach((run) => run(event));
  return taken;
};
/** The 4 s are over. */
const later = () => [...timers].filter(([, t]) => t.ms === 4000).map(([id, t]) => (timers.delete(id), t.run()));

describe("the film over the feed", () => {
  it("a cover from the first draw in the browser, before the server has said who this is, and the film when it is here. The note is written with the film, not before", async () => {
    const g = (await pageLoad())(ASKING);
    expect([g.cover(), file.asked, note()]).toEqual([true, 0, null]);
    g.answer(GUEST);
    expect([g.cover(), file.asked, note()]).toEqual([true, 1, null]);
    await g.come();
    expect(g.film()).toBeTruthy();
    expect(note()).toBe("seen");
    g.film()!.onClose();
    g.draw();
    expect(g.nothing()).toBe(true);
  });

  it("the server draws nothing of it, and the first draw in the browser is the same", async () => {
    vi.resetModules();
    const { IntroGate } = await import("./IntroGate");
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    expect(renderToStaticMarkup(createElement(IntroGate))).toBe("");
  });

  it("the answer takes the cover away in the same draw when it is not for them: signed in, or no answer from the server. Nothing of the film was loaded", async () => {
    for (const me of [MEMBER, { ...GUEST, status: "offline" } as MeState]) {
      const g = (await pageLoad())(ASKING);
      expect(g.cover()).toBe(true);
      g.answer(me);
      expect([g.nothing(), file.asked, note()]).toEqual([true, 0, null]); // (the note of a signed-in person is for reportMe, lib/me.tsx)
      g.answer(GUEST);
      expect([g.nothing(), file.asked]).toEqual([true, 0]);
    }
  });

  it("4 s for everything together, from the cover on: an answer that takes longer, or files that do, are the feed without a note", async () => {
    const silent = (await pageLoad())(ASKING);
    expect(later()).toHaveLength(1);
    silent.draw();
    expect(silent.nothing()).toBe(true);
    silent.answer(GUEST);
    expect([silent.nothing(), file.asked]).toEqual([true, 0]);

    const slow = (await pageLoad())(ASKING);
    slow.answer(GUEST); // the answer does not start the time again
    expect([timers.size, file.asked]).toEqual([1, 1]);
    later();
    slow.draw();
    await slow.come();
    expect([slow.nothing(), slow.history(Film).length, note()]).toEqual([true, 0, null]);

    // files that come between the end of the time and the next draw
    const between = (await pageLoad())(GUEST);
    later();
    await between.come();
    expect([between.nothing(), note()]).toEqual([true, null]);

    // and once the film is here no time runs
    const g = (await pageLoad())(GUEST);
    await g.come();
    expect([!!g.film(), timers.size]).toEqual([true, 0]);
  });

  it("a press on the cover is for nobody: it does not turn the film off, and its click does nothing on what stands there when the finger leaves", async () => {
    const g = (await pageLoad())(ASKING);
    does("pointerdown");
    g.answer(GUEST);
    await g.come();
    expect(g.film()).toBeTruthy();
    expect(does("click")).toBe(true);
    does("pointerdown"); // the next one is for the film
    expect(does("click")).toBe(false);

    // a finger that slid away made no click: a key on a button of the feed is not taken for it
    kept.clear();
    const other = (await pageLoad())(ASKING);
    does("pointerdown");
    other.answer(MEMBER);
    expect(does("click", { detail: 0 })).toBe(false);
  });

  it("nor is a key: neither the press nor its repeats, when the cover has gone, reach the film or the feed. The next press does", async () => {
    for (const who of [GUEST, MEMBER]) {
      kept.clear();
      const g = (await pageLoad())(ASKING);
      expect(does("keydown", { key: "ArrowDown", code: "ArrowDown" })).toBe(true);
      g.answer(who);
      if (who === GUEST) await g.come();
      expect([!!g.film(), g.cover()]).toEqual([who === GUEST, false]);
      expect(does("keydown", { key: "ArrowDown", code: "ArrowDown", repeat: true })).toBe(true);
      expect(does("keydown", { key: "ArrowDown", code: "ArrowDown" })).toBe(false);
      expect(does("keydown", { key: "ArrowDown", code: "ArrowDown", repeat: true })).toBe(false);
      g.leave();
    }
  });

  it("Escape ends the cover, and no film comes this time", async () => {
    const g = (await pageLoad())(ASKING);
    expect(does("keydown", { key: "Escape", code: "Escape" })).toBe(true);
    g.draw();
    expect(g.nothing()).toBe(true);
    g.answer(GUEST);
    expect([g.nothing(), file.asked, note()]).toEqual([true, 0, null]);
    // and when the film is on its way already
    const late = (await pageLoad())(GUEST);
    does("keydown", { key: "Escape", code: "Escape" });
    await late.come();
    expect([late.nothing(), late.history(Film).length, note()]).toEqual([true, 0, null]);
  });

  it("the feed behind it loads as if there were no film: it has asked and has its cards while the film is still on its way", async () => {
    const start = await pageLoad();
    const { default: Page } = await import("@/app/(app)/feed/page");
    const [{ FeedScreen }, { FeedCard }, { IntroGate }, { MeContext }] = [await import("@/components/feed/FeedScreen"), await import("@/components/feed/FeedCard"), await import("./IntroGate"), await import("@/lib/me")];
    const parts = (Page() as ReactElement<{ children: ReactElement[] }>).props.children;
    expect(parts.map((part) => part.type)).toEqual([FeedScreen, IntroGate]);

    const g = start(GUEST);
    const list = { scrollTop: 0, clientHeight: 800, scrollHeight: 800, style: { setProperty: () => {} }, getBoundingClientRect: () => ({ height: 800 }), querySelectorAll: () => [], querySelector: () => ({ offsetTop: 0 }), addEventListener: () => {}, removeEventListener: () => {} };
    const behind = stage(FeedScreen, {}, [[MeContext, GUEST]], () => list);
    expect([g.cover(), feedAsked.times]).toEqual([true, 1]);
    await behind.settle();
    expect([g.cover(), behind.all(FeedCard).length]).toEqual([true, 1]);
  });

  it("the cover is a dialog for the keys of the feed, and the page behind it is out of reach as long as it stands", async () => {
    const g = (await pageLoad())(GUEST);
    expect(elementsWith(g.tree(), "data-account-modal")).toHaveLength(0); // it is a part of its own
    const { type: Cover, props } = g.tree() as ReactElement<{ inView: boolean }, (props: { inView: boolean }) => ReactElement>;
    const c = stage(Cover, props, [], () => new El());
    expect(elementsWith(c.tree(), "data-account-modal")).toHaveLength(1);
    expect(feed.hasAttribute("inert")).toBe(true);
    c.leave();
    expect(feed.hasAttribute("inert")).toBe(false);
  });

  it("the cover tells a screen reader, politely, that something is loading: not for an answer that comes at once, and only when somebody looks", async () => {
    page.visibilityState = "hidden";
    const g = (await pageLoad())(ASKING);
    const { type: Cover, props } = g.tree() as ReactElement<{ inView: boolean }, (props: { inView: boolean }) => ReactElement>;
    timers.clear();
    const c = stage(Cover, props, [], () => new El());
    /** What the region says: it is there from the start, for a region that comes with its words is not read. */
    const says = () => {
      const region = elementsWith(c.tree(), "role");
      expect(region.map((r) => [r.props.role, r.props.className])).toEqual([["status", "sr-only"]]);
      return region[0].props.children;
    };
    expect([says(), timers.size]).toEqual([null, 0]);
    page.visibilityState = "visible";
    does("visibilitychange");
    g.draw();
    c.again((g.tree() as ReactElement<{ inView: boolean }>).props);
    expect(says()).toBeNull();
    const [id, wait] = [...timers].find(([, t]) => t.ms !== 4000)!;
    expect(wait.ms).toBeLessThanOrEqual(500);
    timers.delete(id);
    wait.run();
    c.draw();
    expect(says()).toBe("Loading.");
    c.leave();
  });

  it("when it does not come in time, or not at all, the cover goes, no note is written, and it is not tried again on this page load", async () => {
    const open = await pageLoad();
    const g = open(GUEST);
    await g.fail();
    expect([g.nothing(), note()]).toEqual([true, null]);
    g.leave();
    const again = open(GUEST);
    expect([again.nothing(), file.asked]).toEqual([true, 1]);
    // the next visit tries it again
    expect((await pageLoad())(GUEST).cover()).toBe(true);
  });

  it("somebody who pressed something on the server's picture of the feed, before our script ran, gets neither cover nor film this time", async () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
    const g = (await pageLoad())(ASKING);
    g.answer(GUEST);
    expect([g.nothing(), file.asked, note()]).toEqual([true, 0, null]);
    // on a page that was loaded elsewhere that press was the way to the feed
    loaded = "https://site.test/m/b1";
    expect((await pageLoad())(ASKING).cover()).toBe(true);
    // a browser that does not say
    loaded = "https://site.test/feed";
    vi.stubGlobal("navigator", {});
    expect((await pageLoad())(ASKING).cover()).toBe(true);
    // a browser that has no address for the way here: then the one in its bar counts, and the feed goes on in any case
    for (const name of ["document", "", "https://[", "about:blank"]) {
      loaded = name;
      vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
      expect((await pageLoad())(ASKING).nothing(), name).toBe(true);
      vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
      expect((await pageLoad())(ASKING).cover(), name).toBe(true);
    }
  });

  it("goes by the address with which the feed was opened, not by the one that the feed gives itself 300 ms after its first card", async () => {
    const g = (await pageLoad())(ASKING);
    next.search = "book=b1";
    g.answer(GUEST);
    expect(g.cover()).toBe(true);
  });

  it("not over a link to a manga, not after a sign-in that came back, and not a second time", async () => {
    next.search = "book=b1";
    expect((await pageLoad())(GUEST).nothing()).toBe(true);
    next.search = "";
    loaded = "https://site.test/feed?signin=cancelled";
    expect((await pageLoad())(GUEST).nothing()).toBe(true);
    loaded = "https://site.test/feed";
    kept.set("ps-intro", "seen");
    expect((await pageLoad())(GUEST).nothing()).toBe(true);
    expect(file.asked).toBe(0);
  });

  it("for a visitor who came in on another page and went to the feed from there", async () => {
    loaded = "https://site.test/m/b1";
    expect((await pageLoad())(GUEST).cover()).toBe(true);
  });

  it("no cover at all where it is known already that somebody is signed in, or that the server does not answer: on a way from another page", async () => {
    for (const me of [MEMBER, { ...GUEST, status: "offline" } as MeState]) expect((await pageLoad())(me).nothing()).toBe(true);
    expect([file.asked, timers.size]).toEqual([0, 0]);
  });

  it("a browser that keeps no note gets neither cover nor film, and nothing of it is loaded", async () => {
    const [full, forgets] = [() => { throw new Error("full"); }, () => undefined];
    for (const setItem of [full, forgets]) {
      storage.setItem = setItem;
      const g = (await pageLoad())(GUEST);
      expect([g.nothing(), file.asked, timers.size]).toEqual([true, 0, 0]);
    }
  });

  it("one that is full by the time the film is here gets no film: it would come at every visit", async () => {
    const g = (await pageLoad())(GUEST);
    storage.setItem = () => {
      throw new Error("full");
    };
    await g.come();
    expect([g.nothing(), g.history(Film).length]).toEqual([true, 0]);
  });

  it("nothing of the try is left in the browser, and nothing is tried where the film can't play", async () => {
    const g = (await pageLoad())(ASKING);
    expect([g.cover(), [...kept]]).toEqual([true, []]);
    const written: string[] = [];
    storage.setItem = (k) => void written.push(k);
    kept.set("ps-intro", "seen");
    (await pageLoad())(GUEST);
    kept.clear();
    next.search = "book=b1&page=2";
    (await pageLoad())(GUEST);
    expect(written).toEqual([]);
  });

  it("a tab in the background waits with it until somebody looks, and leaves it when another tab has shown it by then", async () => {
    page.visibilityState = "hidden";
    const g = (await pageLoad())(GUEST);
    await g.settle();
    expect([g.cover(), file.asked, note(), timers.size]).toEqual([true, 0, null, 0]); // its time begins when somebody looks
    does("visibilitychange");
    await g.settle();
    expect(file.asked).toBe(0);
    page.visibilityState = "visible";
    does("visibilitychange");
    await g.settle();
    await g.come();
    expect(g.film()).toBeTruthy();

    kept.clear();
    page.visibilityState = "hidden";
    const other = (await pageLoad())(GUEST);
    kept.set("ps-intro", "seen");
    page.visibilityState = "visible";
    does("visibilitychange");
    await other.settle();
    expect([other.nothing(), other.history(Film).length]).toEqual([true, 0]);

    // who is signed in finds the feed there when they look
    kept.clear();
    page.visibilityState = "hidden";
    const member = (await pageLoad())(ASKING);
    member.answer(MEMBER);
    expect([member.nothing(), timers.size]).toEqual([true, 0]);
  });

  it("who leaves the feed while it loads has not seen it", async () => {
    const g = (await pageLoad())(GUEST);
    g.leave();
    await g.come();
    expect(note()).toBeNull();
    // nor is it loaded for somebody who left before they looked at the tab
    page.visibilityState = "hidden";
    const unseen = (await pageLoad())(GUEST);
    unseen.leave();
    page.visibilityState = "visible";
    does("visibilitychange");
    await unseen.settle();
    expect([file.asked, note()]).toEqual([1, null]);
  });

  it("ends when somebody turns out to be signed in: it is gone in the same draw, so that the site's own dialog finds the page free", async () => {
    const g = (await pageLoad())(GUEST);
    await g.come();
    const drawn = g.history(Film).length;
    g.answer(MEMBER);
    expect([g.nothing(), g.history(Film).length]).toEqual([true, drawn]);
    g.answer(GUEST); // signed out again: it does not come back
    expect(g.nothing()).toBe(true);
    // and with the cover
    kept.clear();
    const early = (await pageLoad())(GUEST);
    early.answer(MEMBER);
    expect(early.nothing()).toBe(true);
    kept.set("ps-intro", "seen"); // reportMe (lib/me.tsx) does that with the answer
    await early.come();
    expect(early.nothing()).toBe(true);
  });

  it("once it plays, only a person who is signed in ends it: not a server that is asked again and does not answer", async () => {
    const g = (await pageLoad())(GUEST);
    await g.come();
    for (const me of [{ ...GUEST, status: "offline" } as MeState, ASKING, GUEST]) {
      g.answer(me);
      expect(g.film(), me.status).toBeTruthy();
    }
    g.answer(MEMBER);
    expect(g.nothing()).toBe(true);
  });

  it("its two ways on: Add a PDF, and the example when the server has named it. They stay when the server is asked again and does not answer", async () => {
    const g = (await pageLoad())(GUEST);
    await g.come("/books/s1/read?edition=e1&page=1");
    expect(g.film()).toMatchObject({ add: "/upload", example: "/books/s1/read?edition=e1&page=1" });
    g.answer({ ...GUEST, status: "offline", making: "owner" } as MeState);
    expect(g.film()).toMatchObject({ add: "/upload" });
  });

  it("while a visitor could not make a manga here there is no film, and no note: it comes on the day when the site opens", async () => {
    for (const closed of [{ making: "owner" }, { signup: "owner" }, { google: false }] as Partial<MeState>[]) {
      const g = (await pageLoad())(ASKING);
      expect(g.cover()).toBe(true);
      g.answer({ ...GUEST, ...closed });
      expect([g.nothing(), file.asked, note()], JSON.stringify(closed)).toEqual([true, 0, null]);
    }
    const open = (await pageLoad())(GUEST);
    await open.come();
    expect(open.film()).toBeTruthy();
  });

  it("comes to somebody whom another site has sent here with its marks on the address", async () => {
    next.search = "utm_source=x&fbclid=1";
    loaded = "https://site.test/feed?utm_source=x&fbclid=1";
    expect((await pageLoad())(ASKING).cover()).toBe(true);
  });
});
