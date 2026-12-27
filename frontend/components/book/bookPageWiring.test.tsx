import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type EditionDetail, type MeUser, type Preflight } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import BookPage from "@/app/(app)/books/[id]/page";
import { EstimateCard } from "./EstimateCard";
import { ContinueNext } from "./Parts";
import { BookHero } from "./BookHero";
import { HiddenNote } from "./HiddenNote";
import { KeepPrivate } from "./KeepPrivate";
import { RemoveBook } from "./RemoveBook";
import { RunPanel } from "./RunPanel";
import { StatusRegions } from "./StatusRegions";
import { VisitorBook, type VisitorBookProps } from "./VisitorBook";

// The book page on a stage, for a person who may not make on the book: whether they may stop its run.
const server = vi.hoisted(() => ({
  book: {} as unknown,
  edition: {} as unknown,
  parts: null as unknown,
  cancelled: [] as string[],
  estimate: async (): Promise<unknown> => null,
  me: { free: null } as unknown,
  paid: async (): Promise<unknown> => ({}),
}));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => server.book,
  listEditions: async () => (server.edition ? [server.edition] : []),
  getEdition: async () => server.edition,
  getBookParts: async () => server.parts,
  getPreflight: () => server.estimate(),
  generateEdition: () => server.paid(),
  continueEdition: () => server.paid(),
  resumeEdition: () => server.paid(),
  getStatus: async () => null,
  getMe: async () => server.me,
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
  Object.assign(server, { edition: running, parts: null, cancelled: [], estimate: async () => null, me: { free: null }, paid: async () => ({}) });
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

describe("the next loading view is sized by the book that was seen last", () => {
  it("a reader's page after somebody else's book, the maker's after one's own", async () => {
    const kept: Record<string, string> = {};
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
    await page(book({}), "member");
    expect(kept).toEqual({ "ps-view-book": "other" });
    await page(book({ mine: true, can_edit: true, can_make: true }), "member");
    expect(kept).toEqual({});
  });
});

describe("Keep private says who sees the book now", () => {
  const undrawn = async (over: Partial<BookDetail>, firstPage: string) => {
    server.edition = { ...running, pages: [{ page_number: 1, status: firstPage }, { page_number: 2, status: "accepted" }] };
    const shown = (await page(book({ can_edit: true, visibility: "public", ...over }), "owner")).visitor().keepPrivate as ReactElement<{ book: BookDetail }>;
    return shown.props.book.undrawn;
  };
  it("a book that others don't see yet, until page 1 itself is drawn, also when that happens while the page is open", async () => {
    expect(await undrawn({ undrawn: true }, "drawing")).toBe(true);
    expect(await undrawn({ undrawn: true }, "accepted")).toBe(false);
  });
  it("a book that others see stays one while its page 1 is drawn again", async () => {
    expect(await undrawn({ undrawn: false }, "drawing")).toBe(false);
  });
});

describe("a book that was asked for before its Keep private was saved, and is answered after", () => {
  it("does not take the saved choice back; the next answer has the word again", async () => {
    const s = await page(book({ mine: true, can_edit: true, visibility: "public", status: "parsing" }), "member");
    const keep = () => (s.visitor().keepPrivate as ReactElement<{ book: BookDetail; onChanged: (now: string) => void; onGone: () => void }>).props;
    let come = (_: unknown) => {};
    server.book = new Promise((r) => (come = r));
    keep().onGone(); // looks again, as the page does every 2 s while the PDF is read
    let comeAfter = (_: unknown) => {};
    server.book = new Promise((r) => (comeAfter = r));
    keep().onChanged("private");
    come(book({ mine: true, can_edit: true, visibility: "public", status: "parsed" }));
    await s.settle();
    expect([keep().book.visibility, keep().book.status]).toEqual(["private", "parsed"]);
    comeAfter(book({ mine: true, can_edit: true, visibility: "private", status: "parsed" }));
    await s.settle();
    expect(keep().book.visibility).toBe("private");
    server.book = book({ mine: true, can_edit: true, visibility: "public" });
    keep().onGone();
    await s.settle();
    expect(keep().book.visibility).toBe("public");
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

// ---- the page of a member who may make on the book
const FREE = { limit: 10, used: 0, left: 10, goes_on_left: 5, resets_at: "2099-01-01T00:00:00Z" };
const estimate = (pages: number | null): Preflight =>
  ({ book_id: "b1", scope: null, pdf_pages: 26, source_words: 5794, sections: 2, within_limits: true, blocking_reasons: [], estimated_manga_pages: { low: 16, high: 22 }, estimated_cost_usd: { low: 0.5, high: 1.2, basis: "", basis_short: "" }, estimated_minutes: { first_page: { low: 1, high: 8 }, total: { low: 3, high: 21 } }, limits: { max_pdf_pages: 75, max_source_words: 17000 }, free: pages === null ? null : { pages, can_start: true, code: null, message: null, resets_at: null } }) as unknown as Preflight;
const mine = (over: Partial<BookDetail> = {}) => book({ mine: true, can_edit: true, can_make: true, page_count: 26, word_count: 5794, sections: [{ id: "s1", title: "One" }, { id: "s2", title: "Two" }] as BookDetail["sections"], ...over });
/** A tab that can be left and come back to. */
const tab = () => {
  const heard = new Set<() => void>();
  (window as { addEventListener: unknown }).addEventListener = (type: string, run: () => void) => void (type === "focus" && heard.add(run));
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  return {
    async back(s: { settle: () => Promise<void> }) {
      now += 6000; // the page asks at most once in 5 s
      heard.forEach((run) => run());
      await s.settle();
    },
    over: () => clock.mockRestore(),
  };
};

describe("a member comes back to the tab", () => {
  it("twice, and the first answer comes last: the newer estimate stays", async () => {
    const t = tab();
    server.edition = null;
    server.me = { user: { id: "u1", role: "member" }, free: FREE };
    server.estimate = async () => estimate(10);
    server.book = mine();
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE }]]);
    await s.settle();
    const shown = () => s.props(EstimateCard)?.preflight?.free?.pages;
    expect(shown()).toBe(10);
    const answers: ((p: Preflight) => void)[] = [];
    server.estimate = () => new Promise((answer) => answers.push(answer as (p: Preflight) => void));
    await t.back(s);
    await t.back(s);
    expect(answers).toHaveLength(2);
    answers[1](estimate(3));
    await s.settle();
    expect(shown()).toBe(3);
    answers[0](estimate(7));
    await s.settle();
    expect(shown()).toBe(3);
    t.over();
  });
  it("and the site owner has signed in meanwhile: the page asks who is here, and says nothing about closed making to them", async () => {
    const t = tab();
    server.edition = null;
    server.me = { user: { id: "u1", role: "member" }, free: FREE };
    server.estimate = async () => estimate(10);
    server.book = mine();
    const owner = { ...me("owner"), user: { id: "u9", role: "owner" } as MeUser, canMake: true, making: "open" as const };
    const refresh = vi.fn(async () => {});
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE, refresh }]]);
    await s.settle();
    expect(refresh).not.toHaveBeenCalled();
    server.me = { user: owner.user, free: null };
    server.estimate = async () => estimate(null);
    await t.back(s);
    expect(refresh).toHaveBeenCalled();
    s.again({}, [[MeContext, owner]]); // what the refresh brings
    await s.settle();
    expect(s.props(EstimateCard)?.free).toBeNull();
    t.over();
  });
});

describe("Continue with the next section: a member comes back twice, and the first answer comes last", () => {
  it("the newer estimate stays", async () => {
    const t = tab();
    server.estimate = async () => estimate(10);
    const told: (number | undefined)[] = [];
    const next = [{ id: "s2", title: "Two", word_count: 100, page_start: 1, page_end: 2 }];
    const props = {
      bookId: "b1",
      parts: { parts: [], remaining: next, can_continue: true, continue_from: "e1" } as unknown as Parameters<typeof ContinueNext>[0]["parts"],
      pending: false,
      refusal: null,
      narrow: false,
      onContinue: () => undefined,
      free: { state: null, block: null, now: 0, said: false, onStart: (f: { pages?: number } | null | undefined) => void told.push(f?.pages) },
    };
    const s = stage(ContinueNext, props as Parameters<typeof ContinueNext>[0]);
    await new Promise((r) => setTimeout(r, 250)); // the card asks 0.2 s after a choice
    await s.settle();
    const answers: ((p: Preflight) => void)[] = [];
    server.estimate = () => new Promise((answer) => answers.push(answer as (p: Preflight) => void));
    await t.back(s);
    await t.back(s);
    expect(answers).toHaveLength(2);
    answers[1](estimate(3));
    await s.settle();
    answers[0](estimate(7));
    await s.settle();
    expect(told).toEqual([10, 3]);
    t.over();
  });
});

describe("a press that is refused with a code this page does not know says the server's sentence and nothing after it", () => {
  const SAID = "Free manga rest on Sundays";
  const refuse = (code?: string) => (server.paid = async () => Promise.reject(new ApiError(SAID, 409, { code })));
  const open = async (person: "owner" | "member" = "member") => {
    server.book = mine();
    server.estimate = async () => estimate(person === "member" ? 10 : null);
    const s = stage(BookPage, {}, [[MeContext, { ...me(person), canMake: true, making: "open" }]]);
    await s.settle();
    return s;
  };
  const stopped = { ...running, status: "cancelled", go_on: { can_start: true, code: null, message: null, resets_at: null } };

  it("Resume drawing", async () => {
    server.edition = stopped;
    const s = await open();
    for (const [code, said] of [["FREE_LATER_RULE", `${SAID}.`], [undefined, `Drawing could not be resumed. ${SAID}. Try again in a moment.`]] as const) {
      refuse(code);
      s.props(RunPanel)!.onResume();
      await s.settle();
      expect(s.props(RunPanel)!.actionError).toBe(said);
    }
  });
  it("Generate manga: nor that another book should be chosen", async () => {
    server.edition = null;
    const s = await open();
    for (const [code, said] of [["FREE_LATER_RULE", `${SAID}.`], [undefined, `${SAID}. Nothing was started and nothing was spent. Choose a different book, or change the book and try again.`]] as const) {
      refuse(code);
      const press = (s.props(EstimateCard)!.button as { props: { onClick: () => void } }).props.onClick;
      press();
      await s.settle();
      expect(s.props(EstimateCard)!.refusal).toBe(said);
    }
  });
  it("Continue with the next section", async () => {
    server.edition = { ...stopped, status: "complete", page_total: 1, pages: [{ page_number: 1, status: "accepted" }] };
    server.parts = { can_continue: true, continue_from: "e1", remaining: [{ id: "s2", title: "Two", word_count: 100, page_start: 1, page_end: 2 }], parts: [] };
    const s = await open();
    server.paid = async () => Promise.reject(new ApiError(SAID, 422, { code: "FREE_LATER_RULE" }));
    s.props(ContinueNext)!.onContinue("e1", ["s2"]);
    await s.settle();
    expect(s.props(ContinueNext)!.refusal).toBe(`${SAID}.`);
  });
});

describe("Keep private: the maker may switch it in every state of the book", () => {
  const at = (status: string, over: object = {}) => ({ ...running, status, ...over }) as unknown as EditionDetail;
  const done = (n: number) => Array.from({ length: n }, (_, i) => ({ page_number: i + 1, status: "accepted" }));
  const STATES: Record<string, [Partial<BookDetail>, EditionDetail | null, object?]> = {
    reading: [{ status: "parsing" }, null],
    unreadable: [{ status: "failed" }, null],
    before: [{}, null],
    ink: [{}, null, { ...FREE, used: 10, left: 0 }],
    queued: [{}, at("queued", { pages: [], page_total: 0, queue: { ahead: 1, closed: false } })],
    drawing: [{}, at("drawing")],
    review: [{}, at("awaiting_plan_review", { plan: null })],
    stopped: [{}, at("cancelled")],
    "run-failed": [{}, at("failed", { pages: [], page_total: 0 })],
    partial: [{}, at("completed_with_failures", { pages: [...done(3), { page_number: 4, status: "failed" }], pages_failed: 1 })],
    finished: [{}, at("complete", { pages: done(4) })],
  };

  it.each(Object.keys(STATES))("%s: one switch, and nothing moves for it", async (state) => {
    const [over, edition, free = FREE] = STATES[state];
    Object.assign(server, { book: mine(over), edition, me: { user: { id: "u1", role: "member" }, free } });
    const cannot = { can_start: false, code: "FREE_PAGES_OUT", message: "", resets_at: null };
    server.estimate = async () => (state === "ink" ? ({ ...estimate(0), free: { pages: 0, ...cannot } } as Preflight) : estimate(10));
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free }]]);
    await s.settle();
    expect(elementsWith(s.tree(), "data-state")[0].props["data-state"]).toBe(state);

    const [body, under] = s.props(BookHero)!.children as { type: unknown; props: object }[];
    const isSwitch = (x: unknown) => (x as { type?: unknown } | null)?.type === KeepPrivate;
    const inTheBody = elementsWith(body, "onGone").filter(isSwitch).length;
    // the run panel is handed the switch in every state, and has a place for it (right after the read button) in one
    const drawn = body.type === RunPanel && state !== "finished" ? 0 : inTheBody;
    expect(drawn + (isSwitch(under) ? 1 : 0)).toBe(1);
    // where it is not a part of what the state shows, it comes after all of it: no button makes way
    expect(isSwitch(under)).toBe(!["before", "ink", "finished"].includes(state));
  });
});

describe("a manga that the site owner hid", () => {
  const HIDDEN = { hidden: true, visibility: "private" } as const;
  it("says so where Keep private was, and has no switch", async () => {
    const theirs = await page(book({ mine: true, can_edit: true, ...HIDDEN }), "member");
    expect(theirs.visitor().keepPrivate).toMatchObject({ type: HiddenNote, props: { book: { mine: true } } });
    Object.assign(server, { book: mine(HIDDEN), edition: null, estimate: async () => estimate(10), me: { user: { id: "u1", role: "member" }, free: FREE } });
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE }]]);
    await s.settle();
    expect(s.props(EstimateCard)!.keepPrivate).toMatchObject({ type: HiddenNote });
    expect(s.all(KeepPrivate)).toEqual([]);
  });
  it("one that was hidden while its page is open says so after the next press of the switch", async () => {
    const s = await page(book({ mine: true, can_edit: true, visibility: "public" }), "member");
    const keep = () => s.visitor().keepPrivate as ReactElement<{ onChanged: (now: string) => void }>;
    expect(keep().type).toBe(KeepPrivate);
    server.book = book({ mine: true, can_edit: true, ...HIDDEN });
    keep().props.onChanged("private");
    await s.settle();
    expect(keep()).toMatchObject({ type: HiddenNote });
  });
  it("for others there is nothing of it", async () => {
    expect((await page(book({}), null)).visitor().keepPrivate).toBeUndefined();
  });
});

describe("a press that is refused because the person signed out, or may not make any more", () => {
  it.each([
    [401, "Sign in first."],
    [403, "Making manga is only open to the site owner right now."],
  ])("%i: the page asks who is here and what the book is now, and does not say to try again", async (status, said) => {
    const refresh = vi.fn(async () => {});
    server.estimate = async () => estimate(10);
    server.me = { user: { id: "u1", role: "member" }, free: FREE };
    server.paid = async () => Promise.reject(new ApiError(said, status));
    const open = async (edition: object | null) => {
      refresh.mockClear();
      Object.assign(server, { book: mine(), edition });
      const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE, refresh }]]);
      await s.settle();
      expect(refresh).not.toHaveBeenCalled();
      return s;
    };
    const go_on = { can_start: true, code: null, message: null, resets_at: null };

    let s = await open(null);
    (s.props(EstimateCard)!.button as { props: { onClick: () => void } }).props.onClick();
    await s.settle();
    expect(s.props(EstimateCard)!.refusal).toBe(said);
    expect(refresh).toHaveBeenCalledTimes(1);

    s = await open({ ...running, status: "cancelled", go_on });
    s.props(RunPanel)!.onResume();
    await s.settle();
    expect(s.props(RunPanel)!.actionError).toBe(`Drawing could not be resumed. ${said}`);
    expect(refresh).toHaveBeenCalledTimes(1);

    server.parts = { can_continue: true, continue_from: "e1", remaining: [{ id: "s2", title: "Two", word_count: 100, page_start: 1, page_end: 2 }], parts: [] };
    s = await open({ ...running, status: "complete", page_total: 1, pages: [{ page_number: 1, status: "accepted" }], go_on });
    s.props(ContinueNext)!.onContinue("e1", ["s2"]);
    await s.settle();
    expect(s.props(ContinueNext)!.refusal).toBe(said);

    // what the book is now: a reader's page, with no button to make
    server.book = book({});
    s.props(ContinueNext)!.onContinue("e1", ["s2"]);
    await s.settle();
    expect(s.props(VisitorBook)).toBeDefined();
    expect(s.props(ContinueNext)).toBeUndefined();
  });
});

describe("one press, one request", () => {
  const stopped = { ...running, status: "cancelled", go_on: { can_start: true, code: null, message: null, resets_at: null } };
  const open = async (edition: object | null) => {
    Object.assign(server, { book: mine(), edition, me: { user: { id: "u1", role: "member" }, free: FREE }, estimate: async () => estimate(10) });
    const refuse: ((e: ApiError) => void)[] = [];
    server.paid = () => new Promise((_, no) => refuse.push(no));
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE }]]);
    await s.settle();
    return { s, refuse };
  };

  it("Generate manga pressed three times at once, and again while the answer is out, is sent once", async () => {
    const { s, refuse } = await open(null);
    // the same handler, as a double click has it: nothing was drawn between the presses
    const press = (s.props(EstimateCard)!.button as { props: { onClick: () => void } }).props.onClick;
    press();
    press();
    press();
    await s.settle();
    (s.props(EstimateCard)!.button as { props: { onClick: () => void } }).props.onClick();
    await s.settle();
    expect(refuse).toHaveLength(1);
  });
  it("no other paid button goes out beside it, and after a refusal the next press does", async () => {
    const { s, refuse } = await open(stopped);
    const { onResume, onRetry } = s.props(RunPanel)!;
    onResume();
    onRetry();
    await s.settle();
    s.props(RunPanel)!.onRetry();
    expect(refuse).toHaveLength(1);
    refuse[0](new ApiError("Not now.", 422));
    await s.settle();
    s.props(RunPanel)!.onResume();
    expect(refuse).toHaveLength(2);
  });
});

describe("what the run panel knows of a person's free pages", () => {
  const OUT = { can_start: false, code: "FREE_PAGES_OUT", message: "Your free pages are used up.", resets_at: null };
  const panel = async (person: "owner" | "member", edition: object, free = FREE) => {
    const lane = person === "owner" ? "owner" : "free";
    Object.assign(server, { book: mine(), edition: { ...running, lane, ...edition }, me: { user: { id: "u1", role: person }, free: person === "owner" ? null : free } });
    const s = stage(BookPage, {}, [[MeContext, { ...me(person), canMake: true, making: "open", free: person === "owner" ? null : free }]]);
    await s.settle();
    return s.props(RunPanel)!.free;
  };

  it("a member's stopped manga: the pages left, and why it can't go on", async () => {
    expect(await panel("member", { status: "cancelled", go_on: { ...OUT, can_start: true, code: null, message: null } })).toMatchObject({ state: { left: 10, limit: 10 }, block: null, said: false });
    const none = { ...FREE, used: 10, left: 0 };
    expect(await panel("member", { status: "cancelled", go_on: OUT }, none)).toMatchObject({ state: { left: 0, limit: 10 }, block: { code: "FREE_PAGES_OUT" }, said: false });
  });
  it("while it is being drawn there is nothing to go on with, so no reason either", async () => {
    expect(await panel("member", { status: "drawing", go_on: OUT })).toMatchObject({ state: { left: 10 }, block: null });
  });
  it("the site owner has no free pages: the panel is told nothing of them", async () => {
    expect(await panel("owner", { status: "cancelled", go_on: null })).toBeNull();
  });
});

describe("Remove this book: the dialog is told when pages are being drawn with free pages", () => {
  it.each([
    ["a page is at work", { status: "drawing" }, true],
    ["the site owner's own", { status: "drawing", lane: "owner" }, false],
    ["it waits in line", { status: "drawing", queue: { ahead: 1, closed: false } }, false],
    ["the book is still being read", { status: "understanding", pages: [] }, false],
    ["it was stopped", { status: "cancelled" }, false],
  ])("%s", async (_what, over, told) => {
    Object.assign(server, { book: mine({ can_remove: true }), edition: { ...running, ...over } });
    const s = stage(BookPage, {}, [[MeContext, { ...me("member"), canMake: true, making: "open", free: FREE }]]);
    await s.settle();
    expect(s.props(RemoveBook)!.pagesAtWork).toBe(told);
  });
});
