import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ReportedBook } from "@/lib/api";
import { addressed, emptyPage, stage } from "@/lib/testing/stage";
import { REPORTS } from "@/lib/words";
import { Button } from "@/components/ui";
import { HideDialog } from "./HideDialog";
import { ReportCard } from "./ReportCard";
import { HOLD_MS, ReportsPanel } from "./ReportsPanel";

const server = vi.hoisted(() => ({ asked: [] as string[], answer: async (): Promise<unknown> => ({}) }));
/** `back`: the site owner comes back to the tab. `later`: what waits for that long runs. */
const page = vi.hoisted(() => ({ back: () => undefined as unknown, later: (_: number) => {}, waiting: () => 0 }));
vi.mock("@/lib/hooks", async (original) => ({ ...(await original<typeof import("@/lib/hooks")>()), useComeBack: (task: () => unknown) => void (page.back = task) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  setHidden: (id: string, hidden: boolean) => (server.asked.push(`${hidden ? "hide" : "show"}:${id}`), server.answer()),
  closeReport: (id: string, lastAt: string) => (server.asked.push(`close:${id}:${lastAt.slice(8, 10)}`), server.answer()),
}));

const report = (over: Partial<ReportedBook> = {}): ReportedBook => ({
  book_id: "b1", title: "Two Tales", owner_handle: "writer", hidden: false, reasons: { copyright: 2, other: 1 }, notes: ["first", "second"],
  first_at: "2026-12-20T10:00:00+00:00", last_at: "2026-12-22T10:00:00+00:00", open: true, ...over,
});
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const words = (html: string) => unescape(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));

beforeEach(() => {
  Object.assign(server, { asked: [], answer: async () => ({}) });
  const { later, setTimeout: set, clearTimeout: clear, ...rest } = addressed("/settings");
  const waiting = new Set<number>();
  const start = (run: () => void, ms: number) => {
    const id = set(() => (waiting.delete(id), run()), ms);
    waiting.add(id);
    return id;
  };
  const empty = emptyPage({ window: { ...rest, setTimeout: start, clearTimeout: (id: number) => (waiting.delete(id), clear(id)) } });
  Object.assign(page, { later, waiting: () => waiting.size });
  vi.stubGlobal("window", empty.window);
  vi.stubGlobal("document", empty.document);
  return () => vi.unstubAllGlobals();
});

describe("one report", () => {
  const card = (over: Partial<ReportedBook> = {}) => renderToStaticMarkup(createElement(ReportCard, { report: report(over), busy: null, off: false, problem: "", onPress: () => undefined }));
  const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) => words(m[1]).trim());

  it("names the manga with a way to it, its maker, how often each reason came, and the day of the last one", () => {
    const html = card();
    expect(html).toContain('href="/books/b1"');
    expect(words(html)).toMatch(/Two Tales .*Made by @writer · Last report on 22 December 2026 .*2 It copies a book it should not 1 Something else/);
    expect(words(card({ owner_handle: null }))).not.toContain("Made by");
  });
  it("shows what strangers wrote as text, the newest first: no link, no markup", () => {
    const html = card({ notes: ["old", '<img src=x onerror="alert(1)"> https://example.test/x'] });
    expect(html).not.toContain("<img");
    expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(["/books/b1"]);
    expect(words(html).indexOf("example.test")).toBeLessThan(words(html).indexOf("old"));
  });
  it("folds the older ones away when there are many", () => {
    const html = card({ notes: Array.from({ length: 20 }, (_, i) => `note ${i + 1}.`) });
    expect(words(html)).toContain("17 older notes");
    expect(html.indexOf("note 18.")).toBeLessThan(html.indexOf("aria-expanded"));
    expect(html.indexOf("note 17.")).toBeGreaterThan(html.indexOf("aria-expanded"));
  });
  it("offers what can be done with it, and says when nothing more is needed", () => {
    expect(buttons(card())).toEqual(["Hide this manga", "Nothing wrong"]);
    expect(words(card())).not.toMatch(/Closed|Hidden/);
    const closed = card({ open: false });
    expect([buttons(closed), words(closed).includes("Closed")]).toEqual([["Hide this manga"], true]);
    const hidden = card({ open: false, hidden: true });
    expect([buttons(hidden), words(hidden).includes("Hidden"), words(hidden).includes("Closed")]).toEqual([["Show it again"], true, false]);
    // its maker, who still sees it, or somebody at the same moment
    expect(buttons(card({ hidden: true }))).toEqual(["Show it again", "Nothing wrong"]);
  });
  it("its buttons look off while they do nothing, and only the one that was pressed is at work", () => {
    const state = (over: object) => {
      const html = renderToStaticMarkup(createElement(ReportCard, { report: report(), busy: null, off: false, problem: "", onPress: () => undefined, ...over }));
      return [...html.matchAll(/<button\b[^>]*>/g)].map(([tag]) => [tag.includes('aria-disabled="true"'), tag.includes('aria-busy="true"')]);
    };
    expect(state({})).toEqual([[false, false], [false, false]]);
    expect(state({ off: true })).toEqual([[true, false], [true, false]]);
    expect(state({ off: true, busy: "close" })).toEqual([[true, false], [true, true]]);
  });
});

function panel(first: ReportedBook[] | null | undefined, next: () => ReportedBook[] | null = () => first ?? []) {
  const focused: string[] = [];
  let reports = first;
  const load = vi.fn(async () => {
    const answer = next();
    if (answer) reports = answer;
    return answer;
  });
  const change = vi.fn();
  const props = () => ({ reports, load, change, handle: "sample_owner" });
  const s = stage(ReportsPanel, props(), [], (el) => ({ focus: () => focused.push(String(el.props["data-said"] ?? el.type)) }));
  const settle = async () => {
    await s.settle();
    s.again(props());
    await s.settle();
  };
  const cards = () => s.all(ReportCard).map((c) => c.props as unknown as Parameters<typeof ReportCard>[0]);
  /** The moment after a press is over. */
  const free = () => (page.later(HOLD_MS), s.draw());
  return { ...s, load, change, focused, settle, cards, free, off: () => cards().map((c) => c.off), press: (id: string, what: "hide" | "show" | "close") => cards().find((c) => c.report.book_id === id)!.onPress(what, {} as HTMLElement), said: () => s.all("p").find((p) => p.props["data-said"] !== undefined)?.props.children, dialog: () => s.props(HideDialog) };
}

describe("the list of reports", () => {
  it("is empty, on its way, or could not be loaded", async () => {
    expect(JSON.stringify(panel([]).tree())).toContain("No reports.");
    expect(JSON.stringify(panel(undefined).tree())).not.toContain("No reports.");
    const failed = panel(null, () => [report()]);
    expect(JSON.stringify(failed.tree())).toContain(REPORTS.loadFailed);
    failed.props(Button)!.onClick!({} as never);
    await failed.settle();
    expect(failed.cards()).toHaveLength(1);
  });

  it("has the open ones on top, each part in the order of the server", () => {
    const ids = (part: ReturnType<typeof panel>) => part.cards().map((c) => c.report.book_id);
    expect(ids(panel([report({ book_id: "x", open: false }), report({ book_id: "a" }), report({ book_id: "b" })]))).toEqual(["a", "b", "x"]);
  });

  it("nothing wrong, and show it again: one press each, then the list is asked for again and it says what was done", async () => {
    for (const [what, sent, says] of [["close", "close:b1:22", "Closed: Two Tales"], ["show", "show:b1", "Shown again: Two Tales"]] as const) {
      server.asked = [];
      const p = panel([report({ hidden: what === "show" })], () => [report({ open: false })]);
      p.press("b1", what);
      p.press("b1", what);
      await p.settle();
      expect([server.asked, p.load.mock.calls.length]).toEqual([[sent], 1]);
      expect(JSON.stringify(p.said())).toContain(says);
      expect(p.focused).toContain("");
    }
  });

  it("hiding asks once: nothing is sent before the answer", async () => {
    const p = panel([report()], () => [report({ hidden: true, open: false })]);
    p.press("b1", "hide");
    p.draw();
    expect(server.asked).toEqual([]);
    expect(p.dialog()).toMatchObject({ title: "Two Tales", alone: false, closing: false });
    expect(await p.dialog()!.onHide()).toBe("");
    await p.settle();
    expect(server.asked).toEqual(["hide:b1"]);
    expect(JSON.stringify(p.said())).toContain("Hidden: Two Tales");
  });

  it("the site owner's own, and one that is nobody's: only they will see it", () => {
    for (const owner_handle of ["sample_owner", null]) {
      const p = panel([report({ owner_handle })]);
      p.press("b1", "hide");
      p.draw();
      expect(p.dialog()!.alone).toBe(true);
    }
  });

  it.each<[string, ApiError, () => ReportedBook[] | null, string]>([
    ["refused", new ApiError("no", 422), () => [report()], REPORTS.failed],
    ["no answer, and the list says that nothing changed", new ApiError("x", 0), () => [report()], REPORTS.failed],
    ["no answer, and no list either", new ApiError("x", 0), () => null, REPORTS.unclear],
  ])("a press that did not work, %s", async (_, error, next, says) => {
    server.answer = async () => Promise.reject(error);
    const p = panel([report()], next);
    p.press("b1", "close");
    await p.settle();
    expect(p.cards()[0].problem).toBe(says);
    p.free();
    p.press("b1", "hide");
    p.draw();
    // the dialog stays: another press sends again, at once
    for (const _ of [1, 2]) expect(await p.dialog()!.onHide()).toBe(says);
    expect(server.asked).toEqual(["close:b1:22", "hide:b1", "hide:b1"]);
  });

  it("the answer was lost, and the list says that it worked", async () => {
    server.answer = async () => Promise.reject(new ApiError("x", 0));
    const p = panel([report()], () => [report({ open: false })]);
    p.press("b1", "close");
    await p.settle();
    expect(JSON.stringify(p.said())).toContain("Closed: Two Tales");
  });

  it("a manga that its maker took away meanwhile", async () => {
    server.answer = async () => Promise.reject(new ApiError("x", 404));
    const p = panel([report()], () => []);
    p.press("b1", "close");
    await p.settle();
    expect(JSON.stringify(p.said())).toContain("This manga is not here any more.");
  });

  const two = () => [report(), report({ book_id: "b2", title: "Next" })];
  it.each(["close", "hide"] as const)("a double press: %s leaves the next one alone, which has come under the finger", async (what) => {
    const p = panel(two(), () => [two()[1], report({ open: false, hidden: what === "hide" })]);
    p.press("b1", what);
    p.draw();
    if (what === "hide") await p.dialog()!.onHide();
    await p.settle();
    expect(p.cards().map((c) => c.report.book_id)).toEqual(["b2", "b1"]);
    for (const again of ["close", "hide"] as const) p.press("b2", again);
    await p.settle();
    expect([server.asked.length, p.dialog()?.title, p.off()]).toEqual([1, what === "hide" ? "Two Tales" : undefined, [true, true]]);
    p.free();
    expect(p.off()).toEqual([false, false]);
    p.press("b2", "close");
    await p.settle();
    expect(server.asked[1]).toBe("close:b2:22");
  });

  it("while a press is under way no other button takes one, and they look so", async () => {
    let come = (_: unknown) => {};
    server.answer = () => new Promise((r) => (come = r));
    const p = panel(two());
    p.press("b1", "close");
    p.draw();
    expect(p.cards().map((c) => [c.busy, c.off])).toEqual([["close", true], [null, true]]);
    p.press("b2", "hide");
    p.draw();
    expect(p.dialog()).toBeUndefined();
    come({});
    await p.settle();
  });

  const newer = () => report({ last_at: "2026-12-23T10:00:00+00:00", notes: ["first", "second", "third"] });
  it.each<[string, () => Promise<unknown>]>([
    ["came in since the list", async () => Promise.reject(new ApiError("A new report came in.", 409))],
    ["came in right after it was closed", async () => ({})],
    ["came in, and the answer was lost", async () => Promise.reject(new ApiError("x", 0))],
  ])("a newer report that %s is open, and the panel asks to read it: nothing is closed before the next press", async (_, answer) => {
    server.answer = answer;
    const p = panel(two(), () => [newer(), two()[1]]);
    p.press("b1", "close");
    await p.settle();
    expect(JSON.stringify(p.said())).toContain("A new report came in. Read it first.");
    expect(p.cards()[0]).toMatchObject({ report: { open: true, notes: ["first", "second", "third"] }, problem: "" });
    p.press("b1", "close"); // the second of a double press
    expect(server.asked).toEqual(["close:b1:22"]);
    p.free();
    p.press("b1", "close");
    expect(server.asked).toEqual(["close:b1:22", "close:b1:23"]);
  });
  it("a newer report, and the list did not come: it says that it did not work, and closes nothing", async () => {
    server.answer = async () => Promise.reject(new ApiError("A new report came in.", 409));
    const p = panel([report()], () => null);
    p.press("b1", "close");
    await p.settle();
    expect([p.cards()[0].problem, p.change.mock.calls]).toEqual([REPORTS.failed, []]);
  });

  it.each([
    ["close", { open: false }, "Closed: Two Tales"],
    ["hide", { hidden: true, open: false }, "Hidden: Two Tales"],
    ["show", { hidden: false }, "Shown again: Two Tales"],
  ] as const)("it worked but the list did not come (%s): the row is changed here", async (what, now, says) => {
    const p = panel([report({ hidden: what === "show" })], () => null);
    p.press("b1", what);
    p.draw();
    if (what === "hide") await p.dialog()!.onHide();
    await p.settle();
    expect(p.change.mock.calls).toEqual([["b1", now]]);
    expect(JSON.stringify(p.said())).toContain(says);
  });

  it("coming back to the tab asks for the list again, but not while a press is under way", async () => {
    const p = panel(two());
    await page.back();
    expect([p.load.mock.calls.length, p.off()]).toEqual([1, [false, false]]);
    let come = (_: unknown) => {};
    server.answer = () => new Promise((r) => (come = r));
    p.press("b1", "close");
    await page.back();
    expect(p.load).toHaveBeenCalledTimes(1);
    come({});
    await p.settle();
    expect(p.load).toHaveBeenCalledTimes(2);
  });
  it("a list that has changed meanwhile takes no press at once: another card can be under the finger", async () => {
    const p = panel(two(), () => [report({ book_id: "b3" }), ...two()]);
    await page.back();
    await p.settle();
    p.press("b3", "close");
    expect([server.asked, p.off()]).toEqual([[], [true, true, true]]);
    p.free();
    expect(p.off()).toEqual([false, false, false]);
  });
  it("which does not count for the dialog: it stays where it is, and its press is sent, and holds to its end", async () => {
    const p = panel(two(), () => [report({ book_id: "b3" }), ...two()]);
    p.press("b1", "hide");
    p.draw();
    await page.back();
    await p.settle();
    let come = (_: unknown) => {};
    server.answer = () => new Promise((r) => (come = r));
    void p.dialog()!.onHide();
    p.free(); // the time of the new list is over, the press is not
    expect([server.asked, p.off()]).toEqual([["hide:b1"], [true, true, true]]);
    come({});
    await p.settle();
  });
  it("a double press on Cancel, Close or beside the dialog closes it, and no report behind it", async () => {
    const p = panel(two());
    p.press("b1", "hide");
    p.draw();
    p.dialog()!.onClose();
    p.draw();
    for (const what of ["close", "hide"] as const) p.press("b2", what);
    p.draw();
    expect([server.asked, p.dialog()?.title, p.dialog()?.closing, p.off()]).toEqual([[], "Two Tales", true, [true, true]]);
    p.free();
    p.press("b2", "close");
    await p.settle();
    expect(server.asked).toEqual(["close:b2:22"]);
  });
  it("closed right after a new list came: the pause is a whole one", async () => {
    const p = panel(two(), () => [report({ book_id: "b3" }), ...two()]);
    p.press("b1", "hide");
    p.draw();
    await page.back();
    await p.settle();
    p.dialog()!.onClose();
    expect(page.waiting()).toBe(1);
  });
});
