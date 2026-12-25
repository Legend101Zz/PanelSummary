import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type FeedItem } from "@/lib/api";
import { emptyPage, stage } from "@/lib/testing/stage";
import { SvgPage } from "@/components/SvgPage";
import { Button, DotsIcon, IconButton } from "@/components/ui";
import { FeedCard, type FeedCardProps } from "./FeedCard";
import { PageTicks } from "./PageTicks";

const line = vi.hoisted(() => ({ slow: false }));
const server = vi.hoisted(() => ({ asked: [] as string[], cached: null as { svg: string } | null, answer: (async () => ({ svg: "<svg/>" })) as () => Promise<unknown> }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/link", async (original) => ({ ...(await original<typeof import("next/link")>()), useLinkStatus: () => ({ pending: line.slow }) }));
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), loadPage: (edition: string, page: number) => (server.asked.push(`${edition}:${page}`), server.answer()), loadedPage: () => server.cached }));

const ITEM: FeedItem = { book_id: "b1", edition_id: "e1", title: "Four Tales", author: "Hans Christian Andersen", owner_handle: "sample", pages: Array.from({ length: 18 }, (_, i) => i + 1), drawing: false, mine: false, saved: false };
const NEXT: FeedItem = { ...ITEM, book_id: "b2", edition_id: "e2", title: "The Happy Prince and Other Tales", owner_handle: "writer" };
const card = (over: Partial<FeedCardProps> = {}) => renderToStaticMarkup(createElement(FeedCard, { item: ITEM, current: true, page: 3, onPage: () => {}, next: NEXT, onNext: () => {}, onGone: () => {}, ...over }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** The opening tag of the control with this accessible name. */
const control = (html: string, name: string) => new RegExp(`<(?:button|a)[^>]*aria-label="${name}"[^>]*>`).exec(html)?.[0];

describe("FeedCard", () => {
  const html = card();

  it("says which page this is and how to turn it", () => {
    expect(html).toContain('aria-label="Page 3 of 18. Use the left and right arrow keys to turn."');
    expect(text(html)).toContain("Page 3 of 18");
  });

  it("names the manga, its writer and who made it", () => {
    expect(html).toMatch(/<h1[^>]*>Four Tales<\/h1>/);
    expect(text(html)).toContain("Book by Hans Christian Andersen");
    expect(text(html)).toMatch(/Made by @sample/);
  });

  it("has no line about the writer when the book names none", () => {
    expect(text(card({ item: { ...ITEM, author: "" } }))).not.toContain("Book by");
  });

  it("reads on from this page", () => {
    const read = control(html, "Read from page 3");
    expect(read).toContain('href="/books/b1/read?edition=e1&amp;page=3"');
  });

  it("Read shows the three dots while the reader is on its way, and keeps its name", () => {
    const dots = renderToStaticMarkup(createElement(DotsIcon, { size: 22 }));
    const read = () => /<a[^>]*aria-label="Read from page 3"[^]*?<\/a>/.exec(card())![0];
    expect(read()).not.toContain(dots);
    line.slow = true;
    expect(read()).toContain(dots);
    expect(read().match(/<svg/g)).toHaveLength(1);
    line.slow = false;
  });

  it("turns with two buttons that are off at the ends", () => {
    for (const name of ["Previous page", "Next page"]) expect(control(html, name)).not.toContain("aria-disabled");
    expect(control(card({ page: 1 }), "Previous page")).toContain('aria-disabled="true"');
    expect(control(card({ page: 1 }), "Next page")).not.toContain("aria-disabled");
    expect(control(card({ page: 18 }), "Next page")).toContain('aria-disabled="true"');
    expect(control(card({ page: 18 }), "Previous page")).not.toContain("aria-disabled");
  });

  it("counts the drawn pages, and reads from the page's own number", () => {
    const gaps = card({ item: { ...ITEM, pages: [1, 2, 5, 6] }, page: 5 });
    expect(text(gaps)).toContain("Page 3 of 4");
    expect(control(gaps, "Read from page 5")).toContain("page=5");
  });

  it("names the one after it, and leaves its place out when there is none", () => {
    expect(text(html)).toMatch(/Up next The Happy Prince and Other Tales made by @writer/);
    expect(text(card({ next: null }))).not.toContain("Up next");
  });

  it("speaks of a swipe only when there is a page to turn to", () => {
    expect(text(html)).toContain("swipe to turn");
    expect(text(card({ item: { ...ITEM, pages: [1] }, page: 1 }))).not.toContain("swipe to turn");
  });

  it("is out of reach when it is not the current card", () => {
    expect(html).not.toMatch(/ inert(?:=|>| )/);
    expect(card({ current: false })).toMatch(/^<article[^>]* inert=""/);
  });

  it("has room for Save and the menu, and shows neither by itself", () => {
    expect(html).not.toMatch(/Share|Save/);
    const filled = card({ save: createElement("button", null, "Save"), menu: createElement("button", null, "More") });
    expect(filled).toContain("<button>Save</button><button>More</button>");
  });
});

describe("FeedCard, used", () => {
  beforeEach(() => {
    Object.assign(server, { asked: [], cached: null, answer: async () => ({ svg: "<svg/>" }) });
    const page = emptyPage();
    vi.stubGlobal("window", page.window);
    vi.stubGlobal("document", page.document);
    return () => vi.unstubAllGlobals();
  });
  /** The card with a parent that does what it says. */
  const used = async (over: Partial<FeedCardProps> = {}) => {
    const props: FeedCardProps = { item: { ...ITEM, pages: [1, 2, 5, 6] }, current: true, page: 2, onPage: (page) => s.again({ ...props, page: (props.page = page) }), next: NEXT, onNext: () => {}, onGone: () => {}, ...over };
    const s = stage(FeedCard, props);
    await s.settle();
    const press = async (label: string) => {
      const button = s.all(IconButton).find((b) => b.props.label === label)!;
      (button.props.onClick as () => void)();
      await s.settle();
    };
    return { ...s, press, page: () => props.page };
  };

  it("asks for its own page only, and for the one after it once a page was turned", async () => {
    const s = await used();
    expect(server.asked).toEqual(["e1:2"]);
    await s.press("Next page");
    expect(s.page()).toBe(5); // 3 and 4 are not drawn
    expect(server.asked.slice(1).sort()).toEqual(["e1:5", "e1:6"]);
    await s.press("Next page");
    await s.press("Next page");
    expect(s.page()).toBe(6);
    await s.press("Previous page");
    expect(s.page()).toBe(5);
  });

  it("a link to the reader is not fetched before it is pressed: the server would learn what is on the screen", async () => {
    const read = (await used()).all(Button).find((b) => b.props.href);
    expect(read?.props.prefetch).toBe(false);
  });

  it("keeps the drawing it got, also when the cache of the tab has thrown it out since", async () => {
    // loadPage answers here, and the cache holds nothing: what loadedPage finds after 64 pages of another manga
    expect((await used({ current: false })).all(SvgPage).map((e) => e.props.svg)).toEqual(["<svg/>"]);
  });

  it("shows a page that did not load as soon as the cache of the tab has it", async () => {
    server.answer = async () => Promise.reject(new ApiError("no answer", 0));
    const s = await used();
    expect(s.all(SvgPage)).toHaveLength(0);
    server.cached = { svg: "<svg/>" };
    s.draw();
    expect(s.all(SvgPage)).toHaveLength(1);
  });

  it("Try again on a page that did not load keeps the focus on the page: the button goes away", async () => {
    server.answer = async () => Promise.reject(new ApiError("no answer", 0));
    const s = await used();
    const again = s.all(Button).find((b) => b.props.children === "Try again")!;
    server.answer = async () => ({ svg: "<svg/>" });
    const focus = vi.fn();
    (again.props.onClick as (e: object) => void)({ currentTarget: { closest: (what: string) => (what === "[data-focus]" ? { focus } : null) } });
    await s.settle();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(s.all(SvgPage)).toHaveLength(1);
  });

  it("tells when the manga is not there, and not when a page only failed to load", async () => {
    const onGone = vi.fn();
    server.answer = async () => Promise.reject(new ApiError("no answer", 0));
    await used({ onGone });
    expect(onGone).not.toHaveBeenCalled();
    server.answer = async () => Promise.reject(new ApiError("Edition not found", 404));
    await used({ onGone });
    expect(onGone).toHaveBeenCalledTimes(1);
  });
});

describe("PageTicks", () => {
  it("draws one tick a page: read, this one, to come. The words beside it say the same", () => {
    const out = renderToStaticMarkup(createElement(PageTicks, { count: 5, at: 2 }));
    expect(out.match(/data-tick="[a-z]+"/g)).toEqual(['data-tick="read"', 'data-tick="read"', 'data-tick="now"', 'data-tick="ahead"', 'data-tick="ahead"']);
    expect(out).toMatch(/^<[a-z]+ aria-hidden="true"/);
  });
});
