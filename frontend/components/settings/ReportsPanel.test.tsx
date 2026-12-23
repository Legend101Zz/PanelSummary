import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ReportedBook } from "@/lib/api";
import { emptyPage, stage } from "@/lib/testing/stage";
import { REPORTS } from "@/lib/words";
import { Button } from "@/components/ui";
import { HideDialog } from "./HideDialog";
import { ReportCard } from "./ReportCard";
import { ReportsPanel } from "./ReportsPanel";

const server = vi.hoisted(() => ({ asked: [] as string[], answer: async (): Promise<unknown> => ({}) }));
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("react-dom", async (original) => ({ ...(await original<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  setHidden: (id: string, hidden: boolean) => (server.asked.push(`${hidden ? "hide" : "show"}:${id}`), server.answer()),
  closeReport: (id: string) => (server.asked.push(`close:${id}`), server.answer()),
}));

const report = (over: Partial<ReportedBook> = {}): ReportedBook => ({
  book_id: "b1", title: "Two Tales", owner_handle: "writer", hidden: false, reasons: { copyright: 2, other: 1 }, notes: ["first", "second"],
  first_at: "2026-12-20T10:00:00+00:00", last_at: "2026-12-22T10:00:00+00:00", open: true, ...over,
});
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const words = (html: string) => unescape(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));

beforeEach(() => {
  Object.assign(server, { asked: [], answer: async () => ({}) });
  const page = emptyPage();
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  return () => vi.unstubAllGlobals();
});

describe("one report", () => {
  const card = (over: Partial<ReportedBook> = {}) => renderToStaticMarkup(createElement(ReportCard, { report: report(over), busy: null, problem: "", onPress: () => undefined }));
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
});

function panel(first: ReportedBook[] | null | undefined, next: () => ReportedBook[] | null = () => first ?? []) {
  const focused: string[] = [];
  let reports = first;
  const load = vi.fn(async () => {
    const answer = next();
    if (answer) reports = answer;
    return answer;
  });
  const props = () => ({ reports, load, handle: "sample_owner" });
  const s = stage(ReportsPanel, props(), [], (el) => ({ focus: () => focused.push(String(el.props["data-said"] ?? el.type)) }));
  const settle = async () => {
    await s.settle();
    s.again(props());
    await s.settle();
  };
  const cards = () => s.all(ReportCard).map((c) => c.props as unknown as Parameters<typeof ReportCard>[0]);
  return { ...s, load, focused, settle, cards, press: (id: string, what: "hide" | "show" | "close") => cards().find((c) => c.report.book_id === id)!.onPress(what, {} as HTMLElement), said: () => s.all("p").find((p) => p.props["data-said"] !== undefined)?.props.children, dialog: () => s.props(HideDialog) };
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
    for (const [what, sent, says] of [["close", "close:b1", "Closed: Two Tales"], ["show", "show:b1", "Shown again: Two Tales"]] as const) {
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
    p.press("b1", "hide");
    p.draw();
    expect(await p.dialog()!.onHide()).toBe(says);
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
});
