import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail, type MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { elementsWith, emptyPage, stage } from "@/lib/testing/stage";
import { PaidButton } from "@/components/ui";
import { RelayContext, type Ready, type Relay } from "@/components/relay/RelayProvider";
import BookPage from "@/app/(app)/books/[id]/page";
import { EstimateCard } from "./EstimateCard";
import { OutOfInk } from "./FreePages";
import { AddKeyButton } from "./OwnKeyRun";
import { OwnStart } from "./OwnEstimate";
import { ContinueNext, type OwnNext } from "./Parts";
import { PagesGrid } from "./PagesGrid";
import { PlanReview } from "./PlanReview";
import { RunPanel } from "./RunPanel";

// The book page on a stage, with a person who may draw on a key of their own: whose key every paid press names, and what the open tab is told.
const server = vi.hoisted(() => ({ book: {} as unknown, edition: null as unknown, parts: null as unknown, estimate: null as unknown, free: null as unknown, choice: "own" as "own" | "ours", sent: [] as unknown[][], refuse: null as Error | null, asked: [] as unknown[][] }));
const sent = vi.hoisted(() => (what: string) => async (...args: unknown[]) => {
  server.sent.push([what, ...args]);
  if (server.refuse) throw server.refuse;
  return { edition: { id: "e9", book_id: "b1" } };
});
vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "b1" }), useRouter: () => ({ push: () => undefined }) }));
vi.mock("@/lib/prefs", async (original) => ({ ...(await original<typeof import("@/lib/prefs")>()), drawWith: () => server.choice, readReviewPlan: () => null }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getBook: async () => server.book,
  listEditions: async () => (server.edition ? [server.edition] : []),
  getEdition: async () => server.edition,
  getBookParts: async () => server.parts,
  getPreflight: async (...args: unknown[]) => (server.asked.push(args), server.estimate),
  generateEdition: sent("generate"),
  continueEdition: sent("continue"),
  resumeEdition: sent("resume"),
  approvePlan: sent("approve"),
  redrawPage: sent("redraw"),
  getStatus: async () => null,
  getMe: async () => ({ free: server.free }),
  loadPage: async () => ({ status: "pending" }),
}));

const OWN = { lane: "own_key", pair: "minimax-flash" };
const FREE = { limit: 10, used: 0, left: 10, goes_on_left: 5, resets_at: "2026-12-24T00:00:00Z" };
const START = { pages: 6, can_start: true, code: null, message: null, resets_at: null };
const ESTIMATE = { book_id: "b1", within_limits: true, blocking_reasons: [], estimated_manga_pages: { low: 5, high: 8 }, estimated_minutes: { first_page: { low: 2, high: 6 }, total: { low: 5, high: 20 } }, estimated_cost_usd: { low: 0.3, high: 0.9, basis: "An estimate.", basis_short: "Estimate" }, free: START, own_key: { pair: "minimax-flash", label: "MiniMax M3.1 Flash", low_usd: 0.3, high_usd: 0.9, data_mb: 100 } };
const RESTS = { id: "e1", book_id: "b1", job_id: "j1", status: "cancelled", lane: "own_key", pair: "minimax-flash", page_total: 2, provider_stop: null, go_on: { can_start: true, code: null, message: null, resets_at: null }, go_on_lanes: ["own_key", "free"], own_key_calls: 3, own_key_cost_usd: 0.1, pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "pending" }] };

let relay: Relay & { began: unknown[]; asked: number };
const tab = (over: Partial<Relay> & { answers?: Ready } = {}) => {
  relay = { state: "off", calls: 0, run: null, key: { saved: true, tested_at: "2026-12-20T10:00:00Z" }, began: [], asked: 0, ready: async () => ((relay.asked += 1), over.answers ?? "open"), start: (run) => void relay.began.push(run), ...over } as typeof relay;
  return relay;
};
const open = async (o: { role?: "owner" | "member"; ownKey?: boolean } = {}) => {
  const role = o.role ?? "member";
  const free = role === "member" ? (server.free ?? FREE) : null;
  server.free = free;
  const me = { status: "ready", user: { id: "u1", role } as MeUser, signup: "open", google: true, canMake: true, making: "open", canDelete: false, ownKey: o.ownKey ?? true, free, refresh: async () => {} } as unknown as MeState;
  const s = stage(BookPage, {}, [[MeContext, me], [RelayContext, relay]]);
  await s.settle();
  return s;
};
type Stage = Awaited<ReturnType<typeof open>>;
const generate = async (s: Stage) => {
  (s.props(EstimateCard)!.button as ReactElement<{ onClick: () => void }>).props.onClick();
  await s.settle();
};

beforeEach(() => {
  Object.assign(server, { book: { id: "b1", title: "Two Tales", status: "parsed", sections: [], mine: true, can_edit: true, can_make: true } as unknown as BookDetail, edition: null, parts: null, estimate: ESTIMATE, free: null, choice: "own", sent: [], refuse: null, asked: [] });
  tab();
  const empty = emptyPage();
  vi.stubGlobal("window", empty.window);
  vi.stubGlobal("document", empty.document);
  return () => vi.unstubAllGlobals();
});

describe("Generate manga", () => {
  it("on the own key: it waits for the line to our server, names lane and model, and this tab draws it", async () => {
    let connected: (r: Ready) => void = () => {};
    tab({ ready: () => new Promise<Ready>((yes) => (connected = yes)) });
    const s = await open();
    await generate(s);
    expect(server.sent).toEqual([]);
    connected("open");
    await s.settle();
    expect(server.sent).toEqual([["generate", "b1", OWN]]);
    expect(relay.began).toEqual([{ edition_id: "e9", book_id: "b1" }]);
  });
  it("no key, no line, or nobody who says that the person is still here: nothing is sent, and the page says why", async () => {
    const said = [
      ["no-key", "There is no key in this browser."],
      ["no-line", "This browser could not connect to PanelSummary, so nothing was started. Try again in a moment."],
      ["no-answer", "PanelSummary did not answer, so nothing was started. Check your connection, then try again."],
      ["gone", "You are not signed in here any more, so nothing was started."],
    ] as const;
    for (const [answers, words] of said) {
      tab({ answers });
      const s = await open();
      await generate(s);
      expect(server.sent).toEqual([]);
      expect(relay.began).toEqual([]);
      expect(JSON.stringify(elementsWith(s.tree(), "refusal").map((e) => e.props.refusal)) + JSON.stringify(elementsWith(s.tree(), "children").map((e) => (typeof e.props.children === "string" ? e.props.children : null)))).toContain(words);
    }
  });
  it("PanelSummary's key was chosen: the lane is the person's, and the line is not asked for", async () => {
    server.choice = "ours";
    for (const [role, lane] of [["member", "free"], ["owner", "owner"]] as const) {
      server.sent = [];
      const s = await open({ role });
      expect(s.props(EstimateCard)!.own).toBeNull();
      expect(s.props(EstimateCard)!.ownerChoice).toBe(role === "owner");
      await generate(s);
      expect(server.sent).toEqual([["generate", "b1", { lane }]]);
      expect(relay.asked).toBe(0);
    }
  });
  it("where nobody may use an own key, nothing is said about lanes, whatever Settings kept", async () => {
    for (const role of ["member", "owner"] as const) {
      server.sent = [];
      const s = await open({ role, ownKey: false });
      expect(s.props(EstimateCard)).toMatchObject({ own: null, ownerChoice: false });
      await generate(s);
      expect(server.sent).toEqual([["generate", "b1", undefined]]);
    }
  });
  it("the server has no own-key estimate for this person: PanelSummary's key, as the page says", async () => {
    server.estimate = { ...ESTIMATE, own_key: null };
    const s = await open();
    expect(s.props(EstimateCard)!.own).toBeNull();
    await generate(s);
    expect(server.sent).toEqual([["generate", "b1", { lane: "free" }]]);
  });
  it("no key here: the free pages for this manga only, and the estimate changes with the choice", async () => {
    tab({ key: { saved: false, tested_at: null } });
    const s = await open();
    expect(s.props(EstimateCard)!.own).toMatchObject({ door: "no-key", instead: { label: "Draw with free pages" } });
    s.props(EstimateCard)!.own!.instead!.onPress();
    await s.settle();
    expect(s.props(EstimateCard)!.own).toBeNull();
    await generate(s);
    expect(server.sent).toEqual([["generate", "b1", { lane: "free" }]]);
  });
  it("in the bar of a phone too, another payer is another button: its guard starts anew", async () => {
    const keys = [];
    for (const choice of ["own", "ours"] as const) {
      server.choice = choice;
      keys.push(((await open()).props(EstimateCard)!.button as ReactElement).key);
    }
    expect(new Set(keys).size).toBe(2);
  });
  it("no key here and no free page left: there is nothing to go back to", async () => {
    server.free = { ...FREE, used: 10, left: 0 };
    server.estimate = { ...ESTIMATE, free: { ...START, can_start: false, code: "FREE_PAGES_OUT" } };
    tab({ key: { saved: false, tested_at: null } });
    expect((await open()).props(EstimateCard)!.own).toMatchObject({ door: "no-key", instead: null });
  });
  it("too many own-key manga today: the reason, and no word about free pages", async () => {
    server.refuse = new ApiError("You started many manga today.", 409, { code: "OWN_KEY_TODAY", resetsAt: "2099-12-24T00:00:00Z" });
    for (const role of ["member", "owner"] as const) {
      const s = await open({ role });
      await generate(s);
      expect(s.props(EstimateCard)!.own).toMatchObject({ door: { code: "OWN_KEY_TODAY" }, said: true });
      if (role === "member") expect(s.props(EstimateCard)!.free!.door).toBe("open");
    }
  });
});

describe("OUT OF INK, and a key of one's own", () => {
  const out = async (key: Relay["key"]) => {
    server.choice = "ours";
    server.free = { ...FREE, used: 10, left: 0 };
    server.estimate = { ...ESTIMATE, free: { ...START, can_start: false, code: "FREE_PAGES_OUT" } };
    tab({ key });
    const s = await open();
    expect(s.props(OutOfInk)).toBeDefined();
    return s;
  };
  it("a tested key draws it: first the estimate, then the press", async () => {
    const s = await out({ saved: true, tested_at: "2026-12-20T10:00:00Z" });
    const press = elementsWith(s.tree(), "onClick").find((e) => e.props.children === "Draw with my own key")!;
    (press.props.onClick as () => void)();
    await s.settle();
    expect(server.sent).toEqual([]);
    expect(s.props(EstimateCard)!.own).toMatchObject({ door: "open" });
    await generate(s);
    expect(server.sent).toEqual([["generate", "b1", OWN]]);
  });
  it("without one: no such button", async () => {
    const s = await out({ saved: false, tested_at: null });
    expect(elementsWith(s.tree(), "onClick").some((e) => e.props.children === "Draw with my own key")).toBe(false);
  });
});

describe("a manga that rests", () => {
  it("each button names its own lane: Keep drawing, the free pages, and Retry", async () => {
    server.edition = RESTS;
    const s = await open();
    for (const [press, who] of [["own", OWN], ["ours", { lane: "free" }]] as const) {
      s.props(RunPanel)!.onResume(press);
      await s.settle();
      expect(server.sent.pop()).toEqual(["resume", "e1", who]);
      s.props(RunPanel)!.onRetry(press);
      await s.settle();
      expect(server.sent.pop()).toEqual(["resume", "e1", who]);
    }
    expect(relay.began).toHaveLength(2);
  });
  it("a manga on the free pages that can only go on with them sends no lane, as before", async () => {
    server.edition = { ...RESTS, lane: "free", pair: null, go_on_lanes: ["free"] };
    const s = await open();
    s.props(RunPanel)!.onResume("ours");
    await s.settle();
    expect(server.sent).toEqual([["resume", "e1", undefined]]);
  });
  it("Draw the pages and Draw this page again follow the main way", async () => {
    server.edition = { ...RESTS, status: "awaiting_plan_review" };
    const plan = await open();
    plan.props(PlanReview)!.onApprove("own");
    await plan.settle();
    server.edition = { ...RESTS, status: "complete", pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }] };
    const done = await open();
    expect(done.props(PagesGrid)!.redrawOn).toBe("own");
    done.props(PagesGrid)!.onRedraw(2);
    await done.settle();
    expect(server.sent).toEqual([["approve", "e1", OWN], ["redraw", "e1", 2, OWN]]);
  });
  it("a refusal of the own key leaves the free pages open", async () => {
    server.edition = { ...RESTS, lane: "free", go_on_lanes: ["free", "own_key"] };
    server.refuse = new ApiError("You started many manga today.", 409, { code: "OWN_KEY_TODAY", resetsAt: "2099-12-24T00:00:00Z" });
    const s = await open();
    s.props(RunPanel)!.onResume("own");
    await s.settle();
    expect(s.props(RunPanel)!.free!.block).toBeNull();
    expect(s.props(RunPanel)!.ways).toMatchObject({ own: { does: "wait", why: { code: "OWN_KEY_TODAY" } }, ours: true, first: "ours" });
  });
});

describe("a run on the own key that the page finds at work", () => {
  const AT_WORK = { ...RESTS, status: "drawing", go_on: null, go_on_lanes: null };
  it("this tab draws it too, once, and shows the larger count of calls", async () => {
    server.edition = AT_WORK;
    tab({ state: "open", calls: 7, run: { edition_id: "e1", book_id: "b1" } });
    const s = await open();
    expect(relay.began).toEqual([{ edition_id: "e1", book_id: "b1" }]);
    expect(s.props(RunPanel)!.own).toEqual({ at: "here", calls: 7 });
  });
  it("without the key it says that another browser draws it, and opens nothing", async () => {
    server.edition = AT_WORK;
    tab({ key: { saved: false, tested_at: null } });
    const s = await open();
    expect(relay.began).toEqual([]);
    expect(s.props(RunPanel)!.own).toEqual({ at: "elsewhere", calls: 3 });
  });
  it.each<[string, Partial<Relay>, "here" | "elsewhere" | null]>([
    ["it is connecting", { state: "connecting" }, "here"],
    ["the line was lost, and it tries again", { state: "lost" }, "here"],
    ["there is no line: nothing is drawn from here now", { state: "off" }, null],
    ["there is no key here", { state: "off", key: { saved: false, tested_at: null } }, "elsewhere"],
    ["the key was taken out of this browser while it drew: no other browser draws it", { state: "off", key: { saved: false, tested_at: null }, stoppedHere: "e1" }, null],
    ["another manga stopped that way: this one is drawn somewhere else", { state: "off", key: { saved: false, tested_at: null }, stoppedHere: "e0" }, "elsewhere"],
    ["nobody has looked for the key yet", { state: "off", key: { saved: null, tested_at: null } }, null],
  ])("%s", async (_, over, at) => {
    server.edition = AT_WORK;
    tab(over);
    expect((await open()).props(RunPanel)!.own!.at).toBe(at);
  });
  it("a free manga opens no line", async () => {
    server.edition = { ...AT_WORK, lane: "free" };
    const s = await open();
    expect(relay.began).toEqual([]);
    expect(s.props(RunPanel)!.own).toBeNull();
  });
});

const REST = [{ id: "s2", title: "Two", word_count: 100, page_start: 1, page_end: 2 }];
describe("the next part", () => {
  const next = async (needs: boolean, choice: "own" | "ours") => {
    server.choice = choice;
    server.edition = { ...RESTS, status: "complete", pages: [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }] };
    server.parts = { parts: [], can_continue: true, continue_from: "e1", remaining: REST, needs_own_key: needs };
    return (await open()).props(ContinueNext)!;
  };
  it("after a part on the own key it is on the own key, whatever was chosen", async () => {
    expect((await next(true, "ours")).own).toMatchObject({ key: { saved: true } });
    expect((await next(false, "ours")).own).toBeNull();
    expect((await next(false, "own")).own).not.toBeNull();
  });
  it("names the lane and the model", async () => {
    const p = await next(true, "own");
    p.onContinue("e1", ["s2"], "minimax-flash");
    await new Promise((r) => setTimeout(r, 0));
    expect(server.sent[0]).toMatchObject(["continue", "b1", { continue_from: "e1", ...OWN }]);
  });
  describe("the card", () => {
    const card = async (o: { needs?: boolean; own?: Partial<OwnNext> | null; estimate?: unknown }) => {
      if (o.estimate !== undefined) server.estimate = o.estimate;
      const onContinue = vi.fn();
      const s = stage(ContinueNext, {
        bookId: "b1", parts: { book_id: "b1", parts: [], remaining: REST, can_continue: true, continue_from: "e1", needs_own_key: o.needs }, pending: false, refusal: null, narrow: false, onContinue,
        own: o.own === null ? null : { key: { saved: true, tested_at: null }, refused: null, instead: null, ...o.own }, free: { state: FREE, block: null, now: 0, said: false },
      } as unknown as Parameters<typeof ContinueNext>[0]);
      await new Promise((r) => setTimeout(r, 220)); // it asks 200 ms after the choice
      await s.settle();
      return { s, onContinue, before: s.props(OwnStart)?.before };
    };
    it("the estimate is asked for with the part before", async () => {
      await card({});
      expect(server.asked.at(-1)).toEqual(["b1", { section_ids: ["s2"] }, "e1"]);
    });
    it("on the own key: its estimate, and the press carries the model of that estimate", async () => {
      const { s, onContinue, before } = await card({});
      expect(before).toMatchObject({ door: "open", start: { pair: "minimax-flash" } });
      const button = s.props(OwnStart)!.button as ReactElement<{ onClick: () => void }>;
      button.props.onClick();
      expect(onContinue).toHaveBeenCalledWith("e1", ["s2"], "minimax-flash");
    });
    it("no key here: after a part on the own key there is no other way", async () => {
      const instead = { label: "Draw with free pages", onPress: () => undefined };
      const none = { saved: false, tested_at: null };
      expect((await card({ own: { key: none, instead } })).before).toMatchObject({ door: "no-key", instead });
      const NEEDED = { ...ESTIMATE, free: { ...START, can_start: false, code: "OWN_KEY_NEEDED", message: "The part before was drawn with your own key, so this one needs your own key too." } };
      const must = await card({ needs: true, own: { key: none, instead }, estimate: NEEDED });
      expect(must.before).toMatchObject({ door: "no-key", instead: null });
      expect(elementsWith(must.s.tree(), "children").map((e) => e.props.children)).toContain(NEEDED.free.message);
    });
    it("no key here: Add my key is not orange, the page over this card has its orange button", async () => {
      const { s } = await card({ own: { key: { saved: false, tested_at: null } } });
      const inside = stage(OwnStart, s.props(OwnStart)!);
      expect(inside.props(AddKeyButton)).toMatchObject({ main: false });
    });
    it("not chosen, or not possible for this person: as before", async () => {
      for (const o of [{ own: null }, { estimate: { ...ESTIMATE, own_key: null } }]) expect((await card(o)).before).toBeUndefined();
    });
    it("another payer is another button: its guard starts anew, and the line over it says whose key it is", async () => {
      const button = async (own: null | undefined) => (await card({ own })).s.all(PaidButton)[0];
      expect((await button(undefined)).key).not.toBe((await button(null)).key);
    });
    it("no estimate came: the press still names the key that the card names", async () => {
      server.estimate = null;
      const { s, onContinue } = await card({});
      const button = s.props(OwnStart)!.button as ReactElement<{ onClick: () => void; disabled: boolean }>;
      expect(button.props.disabled).toBe(false);
      button.props.onClick();
      expect(onContinue).toHaveBeenCalledWith("e1", ["s2"], "minimax-flash");
    });
  });
});
