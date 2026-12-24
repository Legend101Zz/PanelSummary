import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus, FreeState, Lane, OwnKeyStop, PageStatus, Preflight } from "@/lib/api";
import { isActive } from "@/lib/api";
import { MeProvider, type MeState } from "@/lib/me";
import type { KeyHere } from "@/components/relay/RelayProvider";
import { BookHero } from "./BookHero";
import { EstimateCard } from "./EstimateCard";
import type { FreeView } from "./FreePages";
import { oneWay, waysOn } from "./goOn";
import type { OwnRunView } from "./OwnKeyRun";
import { PagesGrid } from "./PagesGrid";
import { PhoneBarContent } from "./PhoneBarContent";
import { PlanReview } from "./PlanReview";
import { RunPanel, runLiveLine, type RunPanelProps, type RunState } from "./RunPanel";
import { WHOLE_BOOK } from "./bookLogic";
import { bookPageState } from "./pageState";

// Every row of the table of words in the plan (step 3d, Task 7), drawn in its state, for a member and for the site owner.
const NOW = Date.parse("2026-12-22T18:00:00Z");
const STOPPED_AT = "2026-12-22T17:30:00Z";
const LEFT: FreeState = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" };
const SAVED: KeyHere = { saved: true, tested_at: "2026-12-20T10:00:00Z" };
const NONE: KeyHere = { saved: false, tested_at: null };
const LOOKING: KeyHere = { saved: null, tested_at: null };
const A = "accepted" as const, P = "pending" as const, F = "failed" as const, D = "drawing" as const;

const BOOK = {
  id: "b1", title: "The Happy Prince", author: "Oscar Wilde", status: "parsed", error: null, page_count: 68, word_count: 16159, section_count: 1, parser: "pymupdf", created_at: "2026-12-18T00:00:00Z",
  owner_handle: "sample", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true, sections: [{ id: "s1", title: "One", page_start: 1, page_end: 9, word_count: 900 }],
} as unknown as BookDetail;
function edition(status: EditionStatus, statuses: PageStatus[], over: Partial<EditionDetail> = {}): EditionDetail {
  const pages: EditionPageSummary[] = statuses.map((s, i) => ({ page_number: i + 1, section_id: "s1", status: s, attempts: 1, beat: "A beat.", error: s === "failed" ? "MAX_SUBMITS: rejected on every submit" : null }));
  return {
    id: "e1", book_id: BOOK.id, status, page_total: statuses.length, pages_accepted: 0, pages_failed: 0, coverage: {}, totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0.42 }, policy: {}, error: null, provider_stop: null,
    job_id: "j", created_at: "2026-12-22T17:00:00Z", finished_at: null, job: { created_at: "2026-12-22T17:00:00Z" }, pages, has_plan: statuses.length > 0, lane: "own_key", pair: "minimax-flash", queue: null, failed_stage: null,
    go_on: isActive(status) ? null : { can_start: true, code: null, message: null, resets_at: null }, go_on_lanes: isActive(status) ? null : ["own_key"], own_key_calls: 41, own_key_cost_usd: 0.38, ...over,
  } as unknown as EditionDetail;
}
const stopped = (code: OwnKeyStop, over: Partial<EditionDetail> = {}, statuses: PageStatus[] = [A, A, P, P, P]) =>
  edition("failed", statuses, { provider_stop: { code, at: STOPPED_AT, stage: "drawing", page: 3, resets_at: null, lane: "own_key" } as EditionDetail["provider_stop"], failed_stage: "drawing", ...over });

const me = (role: "owner" | "member") => ({ status: "ready", user: { id: "u1", name: "Sample", handle: "sample", email: "reader@example.test", role, default_visibility: "public", welcomed: true, handle_can_change_on: null }, signup: "open", google: true, canMake: true, making: "open", canDelete: false, ownKey: true, refresh: async () => {} }) as unknown as MeState;
const draw = (el: ReactNode, role: "owner" | "member" = "member") => renderToStaticMarkup(createElement(MeProvider, { value: me(role) }, el));
/** What a person reads. Invisible reserves and pictures are out. */
const said = (html: string) => {
  let out = html;
  for (let m = /<(\w+)\b[^>]*\saria-hidden="true"[^>]*>/.exec(out); m; m = /<(\w+)\b[^>]*\saria-hidden="true"[^>]*>/.exec(out)) {
    const tag = new RegExp(`<(/?)${m[1]}\\b[^>]*>`, "g");
    tag.lastIndex = m.index;
    let depth = 0;
    let end = m.index + m[0].length;
    if (!m[0].endsWith("/>") && !/^<(img|br|input)\b/.test(m[0]))
      for (let t = tag.exec(out); t; t = tag.exec(out)) {
        depth += t[1] ? -1 : 1;
        if (depth === 0) {
          end = tag.lastIndex;
          break;
        }
      }
    out = out.slice(0, m.index) + " " + out.slice(end);
  }
  return out.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1").trim();
};
/** The orange controls that are on. */
const orange = (html: string) => [...html.matchAll(/<(a|button)\b[^>]*class="[^"]*primary[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)].filter((m) => !m[0].includes('aria-disabled="true"')).map((m) => said(m[2]));
const LINK = /<a [^>]*href="\/settings#model"[^>]*>/;

const free = (over: Partial<FreeView> = {}): FreeView => ({ state: LEFT, block: null, now: NOW, said: false, ownKey: true, ...over });
interface Case { key?: KeyHere; role?: "owner" | "member"; view?: FreeView; at?: OwnRunView["at"]; narrow?: boolean; canRead?: boolean }
const ways = (e: EditionDetail, o: Case = {}) => waysOn({ lanes: e.go_on_lanes, lane: e.lane, stop: e.provider_stop ?? null, goOn: e.go_on, key: o.key ?? SAVED, refused: null, oursBlocked: !!o.view?.block });
const panelProps = (state: RunState, e: EditionDetail, o: Case = {}): RunPanelProps =>
  ({
    bookId: BOOK.id, book: BOOK, state, edition: e, scope: null, readFrom: 1, now: NOW, hasSvg: () => false, preflight: null, preflightPending: false, canRead: o.canRead ?? false, readHref: "/read/b1", readLabel: "Read the drawn pages",
    pending: null, stopping: false, actionError: null, stopError: null, held: false, note: null, pageConcurrency: 2, narrow: o.narrow ?? false, onStop: () => {}, onResume: () => {}, onRetry: () => {}, keepPrivate: null,
    free: (o.role ?? "member") === "member" ? (o.view ?? free()) : null, own: e.lane === "own_key" ? { at: o.at ?? null, calls: e.own_key_calls ?? 0 } : null, ways: ways(e, o),
  }) as unknown as RunPanelProps;
const panel = (state: RunState, e: EditionDetail, o: Case = {}) => draw(createElement(RunPanel, panelProps(state, e, o)), o.role);

describe("while a manga is drawn on the person's own key", () => {
  const drawing = edition("drawing", [A, D, P]);
  it("this browser draws it: Keep this tab open, the calls and what they cost", () => {
    for (const state of ["drawing", "ready1"] as const) {
      const html = panel(state, drawing, { at: "here" });
      expect(said(html)).toContain("Keep this tab open. Your key draws from this browser.");
      expect(said(html)).toContain("Calls to MiniMax: 41 your cost so far about $0.38");
      expect(html).toContain('role="note"');
      expect(said(html)).not.toMatch(/You can close this page|free page/i);
    }
  });
  it("no cost while nothing has been paid", () => {
    expect(said(panel("drawing", edition("drawing", [D, P], { own_key_calls: 1, own_key_cost_usd: 0 }), { at: "here" }))).not.toContain("your cost so far");
  });
  it("another browser draws it", () => {
    const t = said(panel("drawing", drawing, { at: "elsewhere" }));
    expect(t).toContain("This manga draws with the key in another browser. Keep that tab open.");
    expect(t).not.toContain("Keep this tab open.");
  });
  it("it waits in line: the tab stays open too, so nobody reads that they can close it", () => {
    const html = panel("queued", edition("queued", [], { queue: { ahead: 1, closed: false } as EditionDetail["queue"] }), { at: "here" });
    expect(said(html)).toContain("Keep this tab open.");
    expect(said(html)).not.toContain("You can close this page");
  });
  it("no number of pages at the same time: the server's is for its own key, and a call here can wait for a place", () => {
    const at = (e: EditionDetail) => said(draw(createElement(RunPanel, { ...panelProps("drawing", e, { at: "here" }), pageConcurrency: 4 })));
    expect(at(drawing)).toContain("This page updates itself, so you can leave it open.");
    expect(at(drawing)).not.toMatch(/at the same time/);
    expect(at(edition("drawing", [A, D, P], { lane: "free" }))).toContain("Four pages are drawn at the same time.");
  });
  it("a manga on free pages has none of these words", () => {
    expect(said(panel("drawing", edition("drawing", [A, D, P], { lane: "free" })))).not.toMatch(/your key|MiniMax|your cost/i);
  });
});

describe("it stopped: each reason with its words and one orange control", () => {
  it.each<[OwnKeyStop, string, string]>([
    ["OWN_KEY_AWAY", "Paused while you were away. 2 of 5 pages are drawn.", "Keep drawing"],
    ["OWN_KEY_WRONG", "MiniMax said your key is wrong. The pages drawn so far stay.", "Check my key"],
    ["OWN_KEY_NO_CREDIT", "Your MiniMax account has no credit left. Add credit at MiniMax, then keep drawing.", "Keep drawing"],
    ["OWN_KEY_LIMIT", "Your MiniMax key reached its limit. The pages drawn so far stay. Try again later.", "Keep drawing"],
    ["OWN_KEY_UNAVAILABLE", "MiniMax did not answer. The pages drawn so far stay.", "Keep drawing"],
    ["OWN_KEY_BAD_ANSWER", "The answers from MiniMax could not be used. Try again later.", "Keep drawing"],
    ["OWN_KEY_CLOSED", "PanelSummary stopped drawing with your own key. The pages drawn so far stay. Try again later.", "Keep drawing"],
  ])("%s", (code, words, press) => {
    for (const role of ["member", "owner"] as const)
      for (const narrow of [false, true]) {
        const html = panel("stopped", stopped(code), { role, narrow, canRead: true });
        expect(said(html)).toContain(words);
        expect(orange(html)).toEqual([press]);
        expect(LINK.test(html)).toBe(press === "Check my key");
        expect(said(html)).not.toMatch(/free page|PanelSummary's (MiniMax|account)/i);
      }
    expect(runLiveLine("stopped", stopped(code), false)).toBe(words.split(/(?<=[a-z])\. /)[0].replace(/\.$/, ""));
  });
  it("away: how to avoid it the next time, only with a key here and only then", () => {
    const why = "Your key draws from this browser, so drawing pauses when the tab closes. Keep it open this time.";
    expect(said(panel("stopped", stopped("OWN_KEY_AWAY")))).toContain(why);
    expect(said(panel("stopped", stopped("OWN_KEY_AWAY"), { key: NONE }))).not.toContain(why);
    expect(said(panel("stopped", stopped("OWN_KEY_LIMIT")))).not.toContain(why);
  });
  it("away is a pause, the others are a stop: the badge of the page", () => {
    const badge = (e: EditionDetail) => said(draw(createElement(BookHero, { book: BOOK, state: bookPageState(BOOK, e, { choosing: false, firstPageJustArrived: false }), edition: e } as unknown as Parameters<typeof BookHero>[0])));
    expect(badge(stopped("OWN_KEY_AWAY"))).toContain("Paused");
    expect(badge(stopped("OWN_KEY_LIMIT"))).toContain("Stopped");
  });
  it("a wrong key that was tested again since then is not asked for once more", () => {
    expect(orange(panel("stopped", stopped("OWN_KEY_WRONG"), { key: { saved: true, tested_at: "2026-12-22T17:45:00Z" } }))).toEqual(["Keep drawing"]);
  });
  it("stopped by the person: Keep drawing, and the sentence names that button", () => {
    const html = panel("stopped", edition("cancelled", [A, P, P]));
    expect(orange(html)).toEqual(["Keep drawing"]);
    expect(said(html)).toContain("Keep drawing");
    expect(said(html)).not.toContain("Resume drawing");
  });
  it("no key in this browser: it says so and leads to Settings", () => {
    const html = panel("stopped", stopped("OWN_KEY_AWAY"), { key: NONE });
    expect(said(html)).toContain("There is no key in this browser.");
    expect(orange(html)).toEqual(["Add my key"]);
    expect(html).toMatch(LINK);
  });
  it("while this browser looks for the key nothing is offered and nothing is said", () => {
    const html = panel("stopped", stopped("OWN_KEY_AWAY"), { key: LOOKING });
    expect(orange(html)).toEqual([]);
    expect(html).toContain('data-reserve="own-key"');
    expect(said(html)).not.toContain("There is no key");
  });
});

describe("two ways on: the main one is orange, the other stands beside it", () => {
  const freeStop = edition("failed", [A, A, P], { lane: "free", pair: null, own_key_calls: 0, own_key_cost_usd: 0, provider_stop: { code: "FREE_PAGES_OUT", at: STOPPED_AT, stage: "drawing", page: 3, resets_at: null } as EditionDetail["provider_stop"], go_on: { can_start: true, code: null, message: null, resets_at: null }, go_on_lanes: ["free", "own_key"] } as Partial<EditionDetail>);
  const OUT = { code: "FREE_PAGES_OUT", message: null, resetsAt: null, times: null } as unknown as FreeView["block"];

  it("a free manga that stopped, and a tested key is here: Keep drawing with my key", () => {
    const both = panel("stopped", freeStop);
    expect(orange(both)).toEqual(["Resume drawing"]);
    expect(said(both)).toContain("Keep drawing with my key");
    const out = panel("stopped", freeStop, { view: free({ state: { ...LEFT, used: 10, left: 0 }, block: OUT }) });
    expect(orange(out)).toEqual(["Keep drawing with my key"]);
    expect(said(out)).not.toContain("Resume drawing");
  });
  it("a key that nobody has tested, or none, offers nothing beside the free pages", () => {
    for (const key of [NONE, LOOKING, { saved: true, tested_at: null }]) expect(said(panel("stopped", freeStop, { key }))).not.toContain("with my key");
  });
  it("a manga on the own key that may also go on with free pages", () => {
    const html = panel("stopped", stopped("OWN_KEY_NO_CREDIT", { go_on_lanes: ["own_key", "free"] as Lane[] }));
    expect(orange(html)).toEqual(["Keep drawing"]);
    expect(said(html)).toContain("Keep drawing with free pages");
    const owner = panel("stopped", stopped("OWN_KEY_NO_CREDIT", { go_on_lanes: ["own_key", "owner"] as Lane[] }), { role: "owner" });
    expect(said(owner)).toContain("Keep drawing with PanelSummary's key");
  });
  it("no way on: the server's reason, and no button", () => {
    const html = panel("stopped", stopped("OWN_KEY_CLOSED", { go_on_lanes: [], go_on: { can_start: false, code: null, message: null, resets_at: null } }));
    expect(orange(html)).toEqual([]);
    expect(said(html)).toContain("PanelSummary stopped drawing with your own key.");
  });
  it("too many starts today: the reason stands where the button was", () => {
    const html = panel("stopped", stopped("OWN_KEY_AWAY", { go_on: { can_start: false, code: "OWN_KEY_TODAY", message: "You started many manga today.", resets_at: LEFT.resets_at } as EditionDetail["go_on"] }));
    expect(orange(html)).toEqual([]);
    expect(said(html)).not.toContain("Keep it open this time.");
  });
});

describe("the end, on the own key", () => {
  it("finished: what it cost is at least that much, and nothing is compared with an estimate", () => {
    const t = said(panel("finished", edition("complete", [A, A, A], { finished_at: "2026-12-22T17:20:00Z" } as Partial<EditionDetail>), { canRead: true }));
    expect(t).toContain("Your cost was about $0.38. The bill of MiniMax can be a little higher.");
    expect(t).not.toMatch(/free page|\$0\.42/i);
  });
  it("some pages failed: the button says whose money it spends, and who sends the bill", () => {
    const html = panel("partial", edition("completed_with_failures", [A, F, A]), { canRead: true });
    expect(said(html)).toContain("Retry with my key");
    expect(said(html)).not.toContain("Retry failed pages");
    expect(said(html)).toContain("Retry with my key tries the missing pages again.");
    expect(said(html)).toContain("Your provider bills you for each page it draws.");
    expect(orange(html)).toEqual(["Read the drawn pages"]);
  });
  it("it failed before a page: the sentence names the button that is there", () => {
    const html = panel("run-failed", edition("failed", [P, P], { error: "It broke." }));
    expect(orange(html)).toEqual(["Try again with my key"]);
    expect(said(html)).toContain("Press Try again with my key.");
  });
  it("every page was refused by the provider: each says that it could not be drawn, and nothing blames PanelSummary's plan", () => {
    const e = edition("completed_with_failures", [F, F]);
    e.pages.forEach((p) => (p.error = "MiniMax answered 400: usage limit of the token plan"));
    const t = said(panel("partial", e));
    expect(t).toContain("0 of 2 pages are drawn. 2 pages could not be drawn.");
    expect(t).toContain("This page could not be drawn.");
    expect(t).not.toMatch(/The MiniMax plan|token plan/);
    // no page is drawn: none stays, and there is no story to read
    expect(t).toContain("Retry with my key tries the missing pages again. Your provider bills you for each page it draws.");
    expect(t).not.toMatch(/The story still reads|pages that are drawn stay/);
  });
  it("Draw this page again: about a cent, from their provider", () => {
    const e = edition("complete", [A, A]);
    const grid = (key: KeyHere) => said(draw(createElement(PagesGrid, { bookId: BOOK.id, edition: e, defaultBeats: true, sectionTitles: {}, narrow: false, canRedraw: true, onRedraw: () => {}, held: false, free: free(), redrawOn: oneWay(ways(e, { key })) } as unknown as Parameters<typeof PagesGrid>[0])));
    expect(grid(SAVED)).toContain("Your provider bills you about $0.01.");
    expect(grid(NONE)).toContain("There is no key in this browser.");
    expect(grid(SAVED)).toContain("Draw again with my key");
    expect(grid(SAVED)).not.toContain("Draw this page again");
    expect(grid(NONE)).not.toContain("Draw this page again");
  });
});

describe("a plan that waits for the person, made with their own key", () => {
  const e = edition("awaiting_plan_review", [P, P], { draw_estimate_usd: { low: 0.2, high: 0.6 }, own_draw_estimate_usd: { low: 0.1, high: 0.3 }, own_key_cost_usd: 0.05, plan: null } as unknown as Partial<EditionDetail>);
  const review = (o: Case) => draw(createElement(PlanReview, { book: BOOK, edition: e, pending: null, actionError: null, stopError: null, held: false, note: null, narrow: !!o.narrow, onApprove: () => {}, onStop: () => {}, free: free(), ways: ways(e, o) } as unknown as Parameters<typeof PlanReview>[0]));
  it("Draw with my own key, with what the provider will ask for it", () => {
    const html = review({});
    expect(said(html)).toContain("Draws with your own key (MiniMax M3.1 Flash). Your provider bills you about $0.10 to $0.30.");
    expect(said(html)).toContain("Your cost so far is about $0.05.");
    expect(orange(html)).toEqual(["Draw with my own key"]);
    expect(said(html)).not.toMatch(/free page/i);
  });
  it("no key in this browser: Add my key, also in the bar of a phone", () => {
    const html = review({ key: NONE });
    expect(orange(html)).toEqual(["Add my key"]);
    expect(said(html)).toContain("There is no key in this browser.");
    const bar = (key: KeyHere) => draw(createElement(PhoneBarContent, { kind: "review", book: BOOK, edition: e, choice: WHOLE_BOOK, limits: null, generateButton: null, free: free(), ways: ways(e, { key }), pending: null, onApprove: () => {}, runState: null, readHref: "#", readLabel: "", stopping: false, onStop: () => {} } as unknown as Parameters<typeof PhoneBarContent>[0]));
    expect(bar(SAVED)).toContain("Draw with my own key");
    expect(bar(NONE)).toContain("There is no key in this browser.");
  });
});

describe("the estimate of a new manga on the own key", () => {
  const preflight = {
    book_id: BOOK.id, scope: null, pdf_pages: 68, source_words: 16159, sections: 1, estimated_manga_pages: { low: 16, high: 24 }, estimated_cost_usd: { low: 0.4, high: 1.2, basis: "Pi catalog estimate, not a bill.", basis_short: "Estimate" },
    estimated_minutes: { first_page: { low: 2, high: 6 }, total: { low: 5, high: 58 } }, limits: { max_pdf_pages: 75, max_source_words: 17500 }, within_limits: true, blocking_reasons: [], free: { pages: 6, can_start: true, code: null, message: null, resets_at: null },
    own_key: { pair: "minimax-flash", label: "MiniMax M3.1 Flash", low_usd: 0.33, high_usd: 0.87, data_mb: 100 },
  } as unknown as Preflight;
  type Card = Parameters<typeof EstimateCard>[0];
  const GEN = createElement("button", { type: "button", className: "primary" }, "Generate manga");
  const card = (over: Partial<Card> = {}, role: "owner" | "member" = "member") =>
    draw(
      createElement(EstimateCard, {
        book: BOOK, preflight, scope: null, limits: { max_pdf_pages: 75, max_source_words: 17500 }, chooser: null, totals: null, toggle: null, button: GEN, refusal: null, wholeBlocked: false, chooserOpen: false, keepPrivate: null,
        free: role === "member" ? { ...free(), door: "open" as const } : null, own: { start: preflight.own_key, door: "open" as const, instead: null, said: false }, ...over,
      } as unknown as Card),
      role,
    );
  it("who draws, who sends the bill, how much, how much of the connection; no free page is named", () => {
    for (const role of ["member", "owner"] as const) {
      const html = card({}, role);
      const t = said(html);
      expect(t).toContain("Draws with your own key (MiniMax M3.1 Flash). Your provider bills you about $0.33 to $0.87.");
      expect(t).toContain("Estimates, not a bill.");
      expect(t).toContain("Drawing uses about 100 MB of your internet connection.");
      expect(t).toContain("Draw with My own key, MiniMax M3.1 Flash Change in Settings");
      expect(html).toMatch(LINK);
      expect(t).not.toMatch(/free page|cost you nothing/i);
      expect(orange(html)).toEqual(["Generate manga"]);
    }
  });
  it("no key in this browser: Add my key, and the free pages beside it", () => {
    const html = card({ own: { start: preflight.own_key, door: "no-key", instead: { label: "Draw with free pages", onPress: () => {} }, said: false } });
    expect(said(html)).toContain("There is no key in this browser.");
    expect(said(html)).toContain("Draw with free pages");
    expect(orange(html)).toEqual(["Add my key"]);
  });
  it("the site owner reads whose key draws only where there is a choice", () => {
    expect(said(card({ own: null, ownerChoice: true }, "owner"))).toContain("Draw with PanelSummary's key Change in Settings");
    expect(said(card({ own: null }, "owner"))).not.toContain("Draw with");
  });
});
