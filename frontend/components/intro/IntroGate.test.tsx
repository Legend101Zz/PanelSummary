import "react"; // before the first `pageLoad`: its hooks have to be those of the stage that is imported here
import type { ReactElement } from "react";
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
let storage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
let heard: Map<string, Set<(e: object) => void>>;
let page: { visibilityState: string; body: { children: unknown[] } };
let loaded: string;

class El {
  attrs = new Set<string>();
  tagName = "DIV";
  hasAttribute = (k: string) => this.attrs.has(k);
  setAttribute = (k: string) => void this.attrs.add(k);
  removeAttribute = (k: string) => void this.attrs.delete(k);
}
let feed: El;

beforeEach(() => {
  next.search = "";
  loaded = "https://site.test/feed";
  Object.assign(file, { asked: 0 });
  feedAsked.times = 0;
  for (const name of ["IntersectionObserver", "ResizeObserver"]) vi.stubGlobal(name, class { observe() {} disconnect() {} });
  kept = new Map();
  storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
  heard = new Map();
  feed = new El();
  const listen = {
    addEventListener: (type: string, run: (e: object) => void) => void (heard.get(type) ?? heard.set(type, new Set()).get(type)!).add(run),
    removeEventListener: (type: string, run: (e: object) => void) => void heard.get(type)?.delete(run),
  };
  const { window, document } = emptyPage({
    window: { ...listen, localStorage: { getItem: (k: string) => storage.getItem(k), setItem: (k: string, v: string) => storage.setItem(k, v) }, location: { pathname: "/feed", href: "https://site.test/feed", search: "" } },
    document: { ...listen, body: { children: [feed] } },
  });
  page = document as unknown as typeof page;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("HTMLElement", El);
  vi.stubGlobal("performance", { getEntriesByType: () => [{ name: loaded, type: "navigate" }], now: () => 0 });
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
const does = (type: string) => heard.get(type)?.forEach((run) => run({ type }));

describe("the film over the feed", () => {
  it("nothing before the server has said who this is; then a cover at once, and the film when it is here. The note is written with the film, not before", async () => {
    const g = (await pageLoad())(ASKING);
    expect([g.nothing(), file.asked]).toEqual([true, 0]);
    g.answer(GUEST);
    expect([g.cover(), file.asked, note()]).toEqual([true, 1, null]);
    await g.come();
    expect(g.film()).toBeTruthy();
    expect(note()).toBe("seen");
    g.film()!.onClose();
    g.draw();
    expect(g.nothing()).toBe(true);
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
    const Cover = (g.tree() as ReactElement).type as () => ReactElement;
    const c = stage(Cover, {}, [], () => new El());
    expect(elementsWith(c.tree(), "data-account-modal")).toHaveLength(1);
    expect(feed.hasAttribute("inert")).toBe(true);
    c.leave();
    expect(feed.hasAttribute("inert")).toBe(false);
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

  it.each(["pointerdown", "wheel", "keydown"])("somebody who has used the feed already (%s) gets neither cover nor film this time", async (type) => {
    const g = (await pageLoad())(ASKING);
    does(type);
    g.answer(GUEST);
    expect([g.nothing(), file.asked, note()]).toEqual([true, 0, null]);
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

  it("not for somebody who is signed in, and not when the server does not answer", async () => {
    for (const me of [MEMBER, { ...GUEST, status: "offline" } as MeState]) expect((await pageLoad())(me).nothing()).toBe(true);
    expect(file.asked).toBe(0);
  });

  it("a browser that keeps no note gets no film", async () => {
    storage.setItem = () => {
      throw new Error("full");
    };
    const g = (await pageLoad())(GUEST);
    await g.come();
    expect(g.nothing()).toBe(true);
    expect(g.history(Film)).toHaveLength(0);
  });

  it("a tab in the background waits with it until somebody looks, and leaves it when another tab has shown it by then", async () => {
    page.visibilityState = "hidden";
    const g = (await pageLoad())(GUEST);
    await g.settle();
    expect([g.cover(), file.asked, note()]).toEqual([true, 0, null]); // its time runs only while somebody looks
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

  it("its two ways on: Add a PDF where a guest could make one after signing in, the example when the server has named it", async () => {
    const g = (await pageLoad())(GUEST);
    await g.come("/books/s1/read?edition=e1&page=1");
    expect(g.film()).toMatchObject({ add: "/upload", example: "/books/s1/read?edition=e1&page=1" });
    kept.clear();
    const closed = (await pageLoad())({ ...GUEST, making: "owner" });
    await closed.come(null);
    expect(closed.film()).toMatchObject({ add: null, example: null });
  });
});
