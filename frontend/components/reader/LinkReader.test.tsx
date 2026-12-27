import Link from "next/link";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { LinkReader } from "./LinkReader";
import { Reader } from "./Reader";
import { WholeWays } from "./WholeWays";

const LINK = "sEcret_link-0123456789abcdefghijklmnopqrstu";
const B = "0123456789abcdef01234567";
const server = vi.hoisted(() => ({ whose: {} as unknown, asked: 0, query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(server.query) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  withLink: () => ({ whose: async () => (server.asked++, server.whose instanceof Error ? Promise.reject(server.whose) : server.whose) }),
}));

describe("what a secret link opens", () => {
  beforeEach(() => void Object.assign(server, { whose: { book_id: B, card: "c4rd" }, asked: 0, query: "" }));
  const props = { link: LINK, bookId: B, book: { title: "Four Tales", maker: "writer" }, signedIn: false };
  const open = async (over: object = {}) => {
    const s = stage(LinkReader, { ...props, ...over });
    await s.settle();
    return { ...s, says: s.all("p").map((p) => p.props.children) };
  };

  it("is the reader of its book, from page 1", async () => {
    const s = await open();
    expect(s.props(Reader)).toEqual({ bookId: B, shared: { page: 1, link: LINK, part: null, book: props.book, signedIn: false } });
    expect(server.asked).toBe(0);
  });

  it("of the part that the address names, also where the browser had to ask whose link it is", async () => {
    const part = "76543210fedcba9876543210";
    server.query = `part=${part}`;
    for (const over of [{}, { bookId: null, book: null }]) expect((await open(over)).props(Reader)).toMatchObject({ bookId: B, shared: { link: LINK, part } });
    for (const query of [`part=${part}&part=${part}`, "part=", `part=${LINK}`]) {
      server.query = query;
      expect((await open()).props(Reader)?.shared?.part, query).toBeNull();
    }
  });

  it("where the web server got no answer, the browser asks whose link it is", async () => {
    const s = await open({ bookId: null, book: null });
    expect(s.props(Reader)).toMatchObject({ bookId: B, shared: { link: LINK, book: null } });
  });

  it("one that opens nothing is not here, and one without an answer could not be loaded", async () => {
    server.whose = new ApiError("Nothing is here.", 404);
    const none = await open({ bookId: null, book: null });
    expect([none.says, none.all(Link)[0].props.href]).toEqual([["This manga is not here.", "The link may be old, or the manga was made private or removed."], "/feed"]);
    server.whose = new ApiError("no answer", 0);
    const lost = await open({ bookId: null, book: null });
    expect([lost.says, lost.all("button").map((b) => b.props.children), none.all("button")]).toEqual([["The manga could not be loaded. Try again in a minute."], ["Reload"], []]);
  });
});

describe("the ways out of a page with a secret address", () => {
  /** Presses a link on the page at `from`: what the page did with it. */
  const press = (from: string, to: string, over: { target?: string; download?: true; button?: number; ctrlKey?: true; metaKey?: true; shiftKey?: true; altKey?: true } = {}) => {
    let heard = (_: object) => {};
    const site = addressed(from);
    const went: string[] = [];
    const window = emptyPage({ window: { ...site, addEventListener: (_: string, run: typeof heard, capture: unknown) => void (capture === true && (heard = run)) } }).window;
    vi.stubGlobal("window", window);
    Object.assign(site.location, { origin: "http://site.test", assign: (href: string) => went.push(href) });
    stage(WholeWays, {});
    const { target = "", download, ...keys } = over;
    const { href, origin, pathname, search, hash } = new URL(to, new URL(from, "http://site.test"));
    const a = { href, origin, pathname, search, hash, target, hasAttribute: () => !!download };
    let kept = false;
    heard({ button: 0, ...keys, target: { closest: () => a }, preventDefault: () => (kept = true) });
    vi.unstubAllGlobals();
    return kept ? went : went.length ? "both" : "as it is";
  };
  it("the router is left out: the browser loads the page anew", () => {
    for (const to of ["/feed", `/feed?book=${B}&after=1`, "/shelf", `/books/${B}`]) expect(press(`/s/${LINK}`, to), to).toEqual([`http://site.test${to}`]);
  });
  it("what the browser does by itself stays as it is: another tab, a step within the page, another site", () => {
    for (const over of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { target: "_blank" }, { download: true }] as const) expect(press(`/s/${LINK}`, "/feed", over), JSON.stringify(over)).toBe("as it is");
    expect(press(`/s/${LINK}`, "#main")).toBe("as it is");
    expect(press(`/s/${LINK}`, "https://other.example.test/")).toBe("as it is");
  });
  it("on every other page the router stays", () => {
    for (const from of ["/feed", `/m/${B}`, "/nope"]) expect(press(from, "/shelf"), from).toBe("as it is");
  });
});
