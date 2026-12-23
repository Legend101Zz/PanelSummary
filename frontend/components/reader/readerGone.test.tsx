import { beforeEach, describe, expect, it, vi } from "vitest";
import Link from "next/link";
import { ApiError, type BookDetail, type EditionDetail, type MeUser } from "@/lib/api";
import { CardMenu } from "@/components/feed/CardMenu";
import { MeContext, type MeState } from "@/lib/me";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { Fin } from "./FinView";
import { PageState, Reader } from "./Reader";

// Somebody else's manga in the reader: the menu in the bar, and what is said when the manga goes away under the person who reads it.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, pages: {} as Record<number, unknown> }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("edition=e1&page=1") }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), usePoll: () => undefined }));
const say = async (what: unknown) => (what instanceof Error ? Promise.reject(what) : what);
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: () => say(server.book),
  getEdition: () => say(server.edition),
  loadPage: (_: string, n: number) => say(server.pages[n] ?? { page_number: n, status: "accepted", svg: "<svg/>", panels: [], error: null }),
}));

const gone = () => new ApiError("not found", 404);
const book = (over: Partial<BookDetail> = {}) => ({ id: "b1", title: "Two Tales", mine: false, visibility: "public", owner_handle: "writer", saved: false, can_make: false, sections: [], ...over }) as unknown as BookDetail;
const EDITION = { id: "e1", book_id: "b1", status: "complete", page_total: 2, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }] } as unknown as EditionDetail;
const ME: MeState = { status: "ready", user: { id: "u1", role: "member" } as MeUser, signup: "open", google: true, canMake: false, making: "owner", canDelete: true, refresh: async () => {} };

const read = async (person: MeState = ME) => {
  const focused: unknown[] = [];
  const s = stage(Reader, { bookId: "b1" }, [[MeContext, person]], (el) => (el.type === "p" ? { focus: () => focused.push(el.props.children) } : null));
  await s.settle();
  return {
    ...s,
    focused,
    menu: () => s.props(CardMenu),
    words: () => s.all("p").map((p) => p.props.children).flat().filter((x) => typeof x === "string"),
    way: () => s.all(Link)[0].props,
    async next() {
      (s.all("button").find((b) => b.props["aria-label"] === "Next page")!.props.onClick as () => void)();
      await s.settle();
    },
  };
};

beforeEach(() => {
  Object.assign(server, { book: book(), edition: EDITION, pages: {} });
  const page = emptyPage({ window: addressed("/books/b1/read?edition=e1&page=1") });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("HTMLElement", class {});
  return () => vi.unstubAllGlobals();
});

describe("the menu in the reader's bar", () => {
  it("is on somebody else's manga, for a guest and the site owner too, and still there at the end", async () => {
    for (const user of [null, { id: "u1", role: "member" }, { id: "o1", role: "owner" }] as (MeUser | null)[]) {
      const s = await read({ ...ME, user });
      expect(s.menu()).toMatchObject({ bookId: "b1" });
      await s.next();
      await s.next();
      expect([s.props(Fin) !== undefined, s.menu() !== undefined]).toEqual([true, true]);
    }
  });
  it("is not on their own, and not before anybody has said whose it is", async () => {
    server.book = book({ mine: true });
    expect((await read()).menu()).toBeUndefined();
    server.book = new ApiError("no answer", 0);
    expect((await read()).menu()).toBeUndefined();
  });
});

describe("a manga that goes away while it is open", () => {
  it("the next page says that it is not here, with the way to the shelf", async () => {
    const s = await read();
    Object.assign(server, { book: gone(), edition: gone(), pages: { 2: gone() } });
    expect(s.focused).toEqual([]);
    await s.next();
    expect(s.words()).toContain("This manga is not here.");
    expect(s.way()).toMatchObject({ href: "/shelf" });
    expect(s.focused).toEqual(["This manga is not here."]); // the button that was pressed is gone
  });
  it("so does the report of it", async () => {
    const s = await read();
    Object.assign(server, { book: gone(), edition: gone() });
    s.menu()!.onGone();
    await s.settle();
    expect(s.words()).toContain("This manga is not here.");
    expect(s.way()).toMatchObject({ href: "/shelf" });
  });
  it("only this edition: the way back is its book", async () => {
    const s = await read();
    Object.assign(server, { edition: gone(), pages: { 2: gone() } });
    await s.next();
    expect(s.words()).toContain("This manga is not here.");
    expect(s.way()).toMatchObject({ href: "/books/b1" });
  });
  it("a page that is not in the plan is still only that", async () => {
    const s = await read();
    server.pages = { 2: gone() };
    await s.next();
    expect(s.props(PageState)).toMatchObject({ missing: true, pageNumber: 2 });
  });
  it("a page of a manga that is there, and an answer that is lost, say nothing of the sort", async () => {
    const s = await read();
    Object.assign(server, { edition: new ApiError("no answer", 0), pages: { 2: gone() } });
    await s.next();
    expect(s.props(PageState)).toMatchObject({ missing: true });
  });
});
