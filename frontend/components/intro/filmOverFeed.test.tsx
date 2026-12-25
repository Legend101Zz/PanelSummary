import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedCard } from "@/components/feed/FeedCard";
import { FeedScreen } from "@/components/feed/FeedScreen";
import { MeContext, type MeState } from "@/lib/me";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { Film } from "./Film";

// The film and the feed behind it on one page: what a press in the film does to the feed, whose listeners are on the document.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));
for (const n of [1, 3, 4, 5]) vi.doMock(`./art/page-${n}.webp`, () => ({ default: { src: `/page-${n}.webp` } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  getFeed: async () => ({ items: [{ book_id: "a", edition_id: "e", title: "Four Tales", author: "", owner_handle: "writer", pages: [1, 2, 3, 4, 5], drawing: false, mine: false, saved: false }], next_cursor: null, has_newer: false }),
}));

const GUEST: MeState = { status: "ready", user: null, signup: "open", google: true, canMake: false, making: "open", canDelete: false, refresh: async () => {} };
type Heard = { on: "window" | "document"; type: string; capture: boolean; run: (e: object) => void };
let heard: Heard[];
let site: ReturnType<typeof addressed>;

class El {
  isConnected = true;
  tagName = "DIV";
  constructor(private link: object | null = null) {}
  closest = (selector: string) => (selector.startsWith("a") ? this.link : null);
  contains = () => true;
  hasAttribute = () => false;
  setAttribute = () => undefined;
  removeAttribute = () => undefined;
  focus = () => undefined;
}
const FILM = new El();
/** "Add a PDF" on the last scene. */
const ADD = new El({ target: "", protocol: "https:", pathname: "/upload" });

beforeEach(() => {
  heard = [];
  site = addressed("/feed");
  const listen = (on: Heard["on"]) => ({
    addEventListener: (type: string, run: Heard["run"], how?: boolean | { capture?: boolean }) => void heard.push({ on, type, run, capture: typeof how === "object" ? !!how.capture : !!how }),
    removeEventListener: (type: string, run: Heard["run"]) => void (heard = heard.filter((h) => !(h.on === on && h.type === type && h.run === run))),
  });
  vi.stubGlobal("window", emptyPage({ window: { ...site, ...listen("window") } }).window);
  vi.stubGlobal("document", emptyPage({ document: { ...listen("document"), body: { children: [] } } }).document);
  vi.stubGlobal("Element", El);
  vi.stubGlobal("HTMLElement", El);
  for (const name of ["IntersectionObserver", "ResizeObserver"]) vi.stubGlobal(name, class { observe() {} disconnect() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An event on its way through the page, in the order of a browser: down through the window and the document, and up again. True when it came to its end. */
function happens(type: string, over: object): boolean {
  let stopped = false;
  let atOnce = false;
  const e = { type, detail: 1, timeStamp: performance.now(), defaultPrevented: false, preventDefault: () => undefined, stopPropagation: () => void (stopped = true), stopImmediatePropagation: () => void (stopped = atOnce = true), ...over };
  for (const [on, capture] of [["window", true], ["document", true], ["document", false], ["window", false]] as const) {
    for (const h of heard.filter((x) => x.on === on && x.capture === capture && x.type === type)) if (!atOnce) h.run(e);
    if (stopped) return false;
  }
  return true;
}

/** The feed with its first manga, and the film over it on its last scene. */
async function lastScene() {
  const list = { scrollTop: 0, clientHeight: 800, scrollHeight: 4000, style: { setProperty: () => {} }, getBoundingClientRect: () => ({ height: 800 }), querySelectorAll: () => [], querySelector: () => ({ offsetTop: 0 }), addEventListener: () => {}, removeEventListener: () => {} };
  const feed = stage(FeedScreen, {}, [[MeContext, GUEST]], () => list);
  await feed.settle();
  const film = stage(Film, { onClose: () => undefined, add: "/upload", example: null }, [], () => FILM);
  for (let n = 0; n < 4; n++) {
    happens("keydown", { key: "ArrowRight", target: FILM });
    film.draw();
  }
  expect((film.tree() as ReactElement<Record<string, unknown>>).props["data-scene"]).toBe(5);
  return {
    /** What stands here has been there for a while. */
    rests: () => vi.spyOn(performance, "now").mockReturnValue(performance.now() + 401),
    /** The person comes to this page of the manga, and the feed has its time to write that into the address. */
    turnTo(page: number) {
      (feed.all(FeedCard)[0].props as { onPage: (page: number) => void }).onPage(page);
      feed.draw();
      site.later(400);
      return site.location.search;
    },
  };
}

describe("a press in the film, and the feed behind it", () => {
  it("one that comes too early for the button under it does not reach the feed, which would take it for leaving and never write its address again", async () => {
    const page = await lastScene();
    expect(page.turnTo(2)).toContain("page=2");
    const through = happens("click", { target: ADD });
    expect(page.turnTo(3)).toContain("page=3");
    expect(through).toBe(false);
  });

  it("one that opens the page does: the feed writes no address any more while the new page is on its way", async () => {
    const page = await lastScene();
    page.turnTo(2);
    page.rests();
    expect(happens("click", { target: ADD })).toBe(true);
    expect(page.turnTo(3)).toContain("page=2");
  });

  it("a press anywhere else in the film leaves the feed as it was", async () => {
    const page = await lastScene();
    page.turnTo(2);
    happens("click", { target: FILM });
    expect(page.turnTo(3)).toContain("page=3");
  });
});
