import { describe, expect, it, vi } from "vitest";
import type { BookDetail, EditionDetail, Lane } from "@/lib/api";
import { stage } from "@/lib/testing/stage";
import { PaidButton, PaidLineSlot } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import { GoOnButtons, type GoOnKind } from "./OwnKeyRun";
import { BeatRow } from "./PagesGrid";
import { PhoneBarContent } from "./PhoneBarContent";
import { PlanReview, PlanReviewBarButton } from "./PlanReview";
import { WHOLE_BOOK } from "./bookLogic";
import { oneWay, waysOn, type Ways } from "./goOn";

// A press on the free pages can be refused, and the next one is then on the person's own key. Where one button stands for both, another payer is another
// button (its guard starts anew) with other words.
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

const LEFT = { limit: 10, used: 10, left: 0, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" };
const OUT = { code: "FREE_PAGES_OUT", message: null, resetsAt: null, times: null } as unknown as NonNullable<FreeView["block"]>;
const view = (block: FreeView["block"]): FreeView => ({ state: LEFT, block, now: 0, said: block !== null, ownKey: true });
const after = (lanes: Lane[], lane: Lane, block: FreeView["block"]): Ways => waysOn({ lanes, lane, stop: null, goOn: null, key: { saved: true, tested_at: "2026-12-20T10:00:00Z" }, refused: null, oursBlocked: block !== null });
const free = after(["free", "own_key"], "free", null);
const refused = after(["free", "own_key"], "free", OUT);
const BOTH = [[free, null], [refused, OUT]] as const;
const PLAN = { id: "e1", status: "awaiting_plan_review", lane: "free", page_total: 1, pages: [{ page_number: 1, status: "pending", beat: "A beat." }], totals: { cost_usd: 0.1 }, draw_estimate_usd: { low: 0.2, high: 0.6 }, scope: null } as unknown as EditionDetail;
const BOOK = { id: "b1", sections: [] } as unknown as BookDetail;

const differ = (buttons: { key: string | null; words: unknown }[], words: string[]) => {
  expect(buttons.map((b) => b.words)).toEqual(words);
  expect(buttons[1].key).not.toBe(buttons[0].key);
};

describe("free pages refused, then the own key", () => {
  it("Draw the pages: the plan says why, and the button is another one", () => {
    const onApprove = vi.fn();
    const stages = BOTH.map(([ways, block]) => stage(PlanReview, { book: BOOK, edition: PLAN, pending: null, actionError: null, narrow: false, onApprove, onStop: () => {}, free: view(block), ways }));
    const buttons = stages.map((s) => s.all(PaidButton)[0]);
    differ(buttons.map((b) => ({ key: b.key, words: b.props.children })), ["Draw the pages", "Draw with my own key"]);
    buttons.forEach((b) => (b.props.onClick as () => void)());
    expect(onApprove.mock.calls).toEqual([["ours"], ["own"]]);
    expect(stages.map((s) => s.props(FreeReason)?.block)).toEqual([undefined, OUT]);
  });

  it("the same in the bar of a phone", () => {
    const buttons = BOTH.map(([ways, block]) => {
      const bar = stage(PhoneBarContent, { kind: "review", book: BOOK, edition: PLAN, choice: WHOLE_BOOK, limits: null, generateButton: null, free: view(block), ways, pending: null, onApprove: () => {}, runState: null, readHref: "#", readLabel: "", stopping: false, onStop: () => {} });
      const slot = stage(() => bar.props(PaidLineSlot)!.children(null) as never, {});
      const found = slot.all(PlanReviewBarButton)[0];
      return { key: found.key, words: stage(PlanReviewBarButton, slot.props(PlanReviewBarButton)!).props(PaidButton)!.children };
    });
    differ(buttons, ["Draw the pages", "Draw with my own key"]);
  });

  it("Draw this page again: also while a refused press covers the note that says who pays", () => {
    const buttons = BOTH.map(([ways, block]) => {
      const row = stage(BeatRow, { bookId: "b1", editionId: "e1", page: { page_number: 3, section_id: "s1", status: "accepted", attempts: 1, beat: "A beat.", error: null } as never, canRedraw: true, redrawing: false, onRedraw: () => {}, free: view(block), on: oneWay(ways) });
      const slot = stage(() => row.props(PaidLineSlot)!.children("Press again to draw this page again.") as never, {});
      const found = slot.all(PaidButton)[0];
      return { key: found.key, words: found.props.children, name: found.props.accessibleName };
    });
    differ(buttons, ["Draw this page again", "Draw again with my key"]);
    expect(buttons.map((b) => b.name)).toEqual(["Draw page 3 again", "Draw page 3 again with my key"]);
  });
});

describe("the buttons that go on: no words stand for both payers", () => {
  const words = (kind: GoOnKind, ways: Ways, plain: boolean) => {
    const s = stage(GoOnButtons, { ways, kind, plain, oursIs: "free", oursBlocked: false, view: view(null), busy: null, onGo: () => {} });
    const of = (payer: string) => s.all(PaidButton).find((b) => b.key === payer)?.props.children;
    return { ours: of("ours"), own: of("own") };
  };
  it.each([
    ["resume", "Resume drawing", "Keep drawing"],
    ["tryAgain", "Try again", "Try again with my key"],
    ["retry", "Retry failed pages", "Retry with my key"],
  ] as const)("%s", (kind, ours, own) => {
    // the only way there is, on the one key and on the other
    expect(words(kind, after(["free"], "own_key", null), true)).toEqual({ ours, own: undefined });
    expect(words(kind, after(["own_key"], "own_key", null), true)).toEqual({ ours: undefined, own });
    // a free manga: both ways are open
    expect(words(kind, free, false)).toEqual({ ours, own: kind === "resume" ? "Keep drawing with my key" : own });
  });
});
