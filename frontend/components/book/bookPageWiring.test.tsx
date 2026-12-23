import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import BookPage from "@/app/(app)/books/[id]/page";
import { StatusRegions } from "./StatusRegions";
import { VisitorBook, type VisitorBookProps } from "./VisitorBook";

// The book page on a stage, for a person who may not make on the book: whether they may stop its run.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: {} as unknown, cancelled: [] as string[] }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => server.book,
  listEditions: async () => [server.edition],
  getEdition: async () => server.edition,
  getBookParts: async () => null,
  getStatus: async () => null,
  getMe: async () => ({ free: null }),
  loadPage: async () => ({ status: "pending" }),
  cancelEdition: async (id: string) => {
    server.cancelled.push(id);
    server.edition = { ...(server.edition as object), status: "cancelled" };
    return server.edition;
  },
}));

const book = (over: Partial<BookDetail>) => ({ id: "b1", title: "Two Tales", status: "parsed", sections: [], mine: false, can_edit: false, can_make: false, can_see_source: false, ...over }) as unknown as BookDetail;
const running = { id: "e1", book_id: "b1", status: "drawing", lane: "free", page_total: 4, pages_accepted: 1, pages_failed: 0, provider_stop: null, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "drawing" }] } as unknown as EditionDetail;
const me = (role: "owner" | "member" | null): MeState => ({ status: "ready", user: role ? ({ id: "u1", role } as MeUser) : null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} });
const page = async (b: BookDetail, role: "owner" | "member" | null) => {
  server.book = b;
  const s = stage(BookPage, {}, [[MeContext, me(role)]]);
  await s.settle();
  return { ...s, visitor: () => s.props(VisitorBook)! };
};

beforeEach(() => {
  Object.assign(server, { edition: running, cancelled: [] });
  const empty = emptyPage();
  vi.stubGlobal("window", empty.window);
  vi.stubGlobal("document", empty.document);
  return () => vi.unstubAllGlobals();
});

describe("Stop drawing for a person who may not make on the book", () => {
  it("the site owner may stop a member's run, though the book is not theirs", async () => {
    const { visitor, settle } = await page(book({ can_edit: true }), "owner");
    visitor().onStop!();
    await settle();
    expect(server.cancelled).toEqual(["e1"]);
    expect(visitor().edition?.status).toBe("cancelled");
  });
  it("so may its maker while making is closed", async () => {
    expect((await page(book({ mine: true, can_edit: true }), "member")).visitor().onStop).toBeTypeOf("function");
  });
  it("nobody else, whatever the book says about whose it is", async () => {
    expect((await page(book({}), null)).visitor().onStop).toBeUndefined();
    expect((await page(book({ mine: true }), "member")).visitor().onStop).toBeUndefined();
  });
});

describe("after the Stop: where the button was it says how far the drawing got", () => {
  const start = (over: Partial<VisitorBookProps> = {}) => {
    const props: VisitorBookProps = { bookId: "b1", book: book({ can_edit: true }), edition: running, coverSvg: null, lastRead: null, onStop: () => undefined, ...over };
    const focus = vi.fn();
    (document as { activeElement: unknown }).activeElement = document.body;
    const s = stage(VisitorBook, props, [], (el) => (el.props["data-stop-answer"] === undefined ? null : { focus, matches: () => false }));
    const words = () => (s.props(StatusRegions) as { run: string } | undefined)?.run;
    const line = () => elementsWith(s.tree(), "data-stop-answer").map((e) => e.props.children);
    return { focus, words, line, next: (o: Partial<VisitorBookProps>) => s.again({ ...props, ...o }) };
  };
  const at = (status: string, over: object = {}) => ({ ...running, status, ...over }) as unknown as EditionDetail;

  it("it is announced, and it takes the focus that the button lost", () => {
    const { focus, words, line, next } = start();
    expect([words(), line()]).toEqual(["", []]);
    next({ stopping: true });
    expect([words(), line()]).toEqual(["Stopping", []]);
    next({ edition: at("cancelled") });
    expect([words(), line()]).toEqual(["Stopped at 1 of 4 pages", ["Stopped at 1 of 4 pages"]]);
    expect(focus).toHaveBeenCalledTimes(1);
    // drawn again later: the answer is over
    next({ edition: at("drawing") });
    expect([words(), line()]).toEqual(["", []]);
  });
  it("a manga that waited in line, and one that was done before the Stop came", () => {
    const waits = start({ edition: at("queued", { pages: [], page_total: 0, queue: { ahead: 1, closed: false } }) });
    waits.next({ edition: at("queued", { pages: [], page_total: 0 }), stopping: true });
    waits.next({ edition: at("cancelled", { pages: [], page_total: 0 }) });
    expect(waits.line()).toEqual(["Stopped before drawing"]);
    const done = start();
    done.next({ stopping: true });
    done.next({ edition: at("complete", { page_total: 2, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }] }) });
    expect(done.line()).toEqual(["All 2 pages are drawn"]);
  });
  it("a Stop that did not go through says its error, and a run that ends by itself says nothing here", () => {
    const failed = start();
    failed.next({ stopping: true });
    failed.next({ stopError: "Drawing could not be stopped." });
    expect([failed.words(), failed.line()]).toEqual(["", []]);
    failed.next({ edition: at("cancelled") });
    expect(failed.line()).toEqual([]);
  });
  it("a reader has none of it", () => {
    const { words, next, line } = start({ book: book({}), onStop: undefined });
    next({ edition: at("cancelled") });
    expect([words(), line()]).toEqual([undefined, []]);
  });
});
