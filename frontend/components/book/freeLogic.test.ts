import { describe, expect, it } from "vitest";
import { ApiError, type FreeStart, type FreeState, type GoOn, type Preflight } from "@/lib/api";
import { backAt } from "@/lib/localTime";
import { failedStage, runningSeconds, tookSeconds } from "./bookLogic";
import { REFUSAL_STANDS_MS, blockRow, dayOver, freeDoor, freeRefusal, goOnBlock, isFreeMember, lastFreeStart, mayEnd, refusalAfter, type FreeBlock, type FreeRefusal } from "./freeLogic";

const RESET = "2026-12-23T00:00:00Z";
const NOW = Date.parse("2026-12-22T18:00:00Z");
const state = (over: Partial<FreeState> = {}): FreeState => ({ limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: RESET, ...over });
const start = (over: Partial<FreeStart> = {}): FreeStart => ({ pages: 6, can_start: true, code: null, message: null, resets_at: null, ...over });
const no = (code: FreeStart["code"], over: Partial<FreeStart> = {}): FreeStart => start({ can_start: false, code, message: `why ${code}`, resets_at: code?.startsWith("FREE_") && code !== "FREE_PAGES_OUT" ? RESET : null, ...over });
const pre = (free: FreeStart | null | undefined): Preflight => ({ free }) as unknown as Preflight;
const refusedAs = (code: FreeBlock["code"], over: Partial<FreeRefusal> = {}): FreeRefusal => ({ kind: "generate", scopeKey: "null", at: NOW, block: { code, message: "m", resetsAt: RESET, times: null }, ...over });

describe("isFreeMember: who draws with free pages", () => {
  it("a signed-in member does, the site owner does not", () => {
    expect(isFreeMember({ ready: true, siteOwner: false }, undefined, null)).toBe(true);
    expect(isFreeMember({ ready: true, siteOwner: true }, undefined, null)).toBe(false);
  });
  it("while nobody says who this is, the answers of the book do: `free` in the estimate, the lane of the manga", () => {
    const unknown = { ready: false, siteOwner: false };
    expect(isFreeMember(unknown, undefined, null)).toBeNull();
    expect(isFreeMember(unknown, start(), null)).toBe(true);
    expect(isFreeMember(unknown, null, null)).toBe(false);
    expect(isFreeMember(unknown, undefined, "free")).toBe(true);
    expect(isFreeMember(unknown, undefined, "owner")).toBe(false);
  });
  it("a press refused with a code was a member's, whatever is still unknown; the site owner stays the site owner", () => {
    const unknown = { ready: false, siteOwner: false };
    for (const [estimate, lane] of [[undefined, null], [null, null], [undefined, "owner"]] as const) expect(isFreeMember(unknown, estimate, lane, true)).toBe(true);
    expect(isFreeMember({ ready: true, siteOwner: true }, undefined, null, true)).toBe(false);
  });
});

describe("freeRefusal: what a refused press proves", () => {
  it("reads the five codes of a 409, with the time, and how often a free manga was continued", () => {
    const e = new ApiError("You continued a free manga 5 times today. Try again tomorrow.", 409, { code: "FREE_AGAIN_TODAY", resetsAt: RESET });
    expect(freeRefusal(e, "resume", "null", NOW)).toEqual({ kind: "resume", scopeKey: "null", at: NOW, block: { code: "FREE_AGAIN_TODAY", message: e.message, resetsAt: RESET, times: 5 } });
    for (const code of ["FREE_PAGES_OUT", "FREE_RUN_TODAY", "FREE_DAY_BUDGET", "ONE_RUN"]) expect(freeRefusal(new ApiError("x", 409, { code }), "generate", "k", NOW)?.block.code).toBe(code);
  });
  it("anything else is not one: another status, no code, a code this page does not know, no answer", () => {
    expect(freeRefusal(new ApiError("x", 422, { code: "FREE_PAGES_OUT" }), "generate", "k", NOW)).toBeNull();
    expect(freeRefusal(new ApiError("This book already has a newer part.", 409), "continue", "k", NOW)).toBeNull();
    expect(freeRefusal(new ApiError("x", 409, { code: "SOMETHING_NEW" }), "generate", "k", NOW)).toBeNull();
    expect(freeRefusal(new Error("x"), "generate", "k", NOW)).toBeNull();
  });
});

describe("freeDoor: may Generate be on the page", () => {
  const base = { preflight: pre(start()) as Preflight | null | undefined, last: undefined as FreeStart | null | undefined, chosen: true, scopeKey: "null", free: state() as FreeState | null, refused: null as FreeRefusal | null };
  it("open when the server says a free manga can start", () => {
    expect(freeDoor(base)).toBe("open");
  });
  it("closed with the server's reason", () => {
    for (const code of ["FREE_PAGES_OUT", "FREE_RUN_TODAY", "FREE_DAY_BUDGET", "ONE_RUN"] as const)
      expect(freeDoor({ ...base, preflight: pre(no(code)) }), code).toMatchObject({ code, message: `why ${code}` });
  });
  it("no page left is known from the account, before the estimate answers", () => {
    expect(freeDoor({ ...base, preflight: undefined, free: state({ left: 0, used: 10 }) })).toMatchObject({ code: "FREE_PAGES_OUT" });
  });
  it("waits while the estimate is on its way: a button that may be refused does not flash up", () => {
    expect(freeDoor({ ...base, preflight: undefined })).toBe("wait");
  });
  it("an estimate that did not come does not take the button away: the press asks the server", () => {
    expect(freeDoor({ ...base, preflight: null })).toBe("open");
  });
  it("a member for whom the server gives no free pages cannot make manga now: making was closed while the page was open", () => {
    expect(freeDoor({ ...base, preflight: pre(null) })).toMatchObject({ code: "CLOSED" });
  });
  it("while the estimate of a new choice loads, what is known of the person stands", () => {
    expect(freeDoor({ ...base, preflight: undefined, last: no("ONE_RUN") })).toMatchObject({ code: "ONE_RUN" });
    expect(freeDoor({ ...base, preflight: undefined, last: start() })).toBe("open");
  });
  it("with nothing chosen, the day's budget says nothing: it is about what a choice costs", () => {
    expect(freeDoor({ ...base, chosen: false, preflight: undefined, last: no("FREE_DAY_BUDGET") })).toBe("open");
    expect(freeDoor({ ...base, chosen: false, preflight: undefined, last: no("FREE_RUN_TODAY") })).toMatchObject({ code: "FREE_RUN_TODAY" });
  });
  it("a refused press stands over a forecast that says yes; the budget only for the choice that was refused", () => {
    expect(freeDoor({ ...base, refused: refusedAs("FREE_DAY_BUDGET") })).toMatchObject({ code: "FREE_DAY_BUDGET" });
    expect(freeDoor({ ...base, scopeKey: "other", refused: refusedAs("FREE_DAY_BUDGET") })).toBe("open");
    expect(freeDoor({ ...base, scopeKey: "other", refused: refusedAs("ONE_RUN") })).toMatchObject({ code: "ONE_RUN" });
  });
  it("a refusal of another button (Resume) says nothing about starting, unless it is about the person", () => {
    expect(freeDoor({ ...base, refused: refusedAs("FREE_AGAIN_TODAY", { kind: "resume" }) })).toBe("open");
    expect(freeDoor({ ...base, refused: refusedAs("ONE_RUN", { kind: "resume" }) })).toMatchObject({ code: "ONE_RUN" });
  });
});

describe("lastFreeStart: the newest answer the page has", () => {
  it("the last choice's, else the whole book's, else nothing", () => {
    expect(lastFreeStart(pre(no("ONE_RUN")), { key: "a", estimate: pre(start({ pages: 2 })) })).toMatchObject({ pages: 2 });
    expect(lastFreeStart(pre(no("ONE_RUN")), { key: "a", estimate: null })).toMatchObject({ code: "ONE_RUN" });
    expect(lastFreeStart(null, null)).toBeUndefined();
    expect(lastFreeStart(undefined, null)).toBeUndefined();
  });
});

describe("goOnBlock: may a manga that rests go on (Resume, Retry, Draw this page again)", () => {
  const goOn = (over: Partial<GoOn> = {}): GoOn => ({ can_start: false, code: null, message: null, resets_at: null, ...over });
  const base = { kind: "again" as const, goOn: null as GoOn | null | undefined, refused: null as FreeRefusal | null };
  it("yes, when the server says so, and when it says nothing (the site owner, an older server)", () => {
    expect(goOnBlock({ ...base, goOn: goOn({ can_start: true }) })).toBeNull();
    expect(goOnBlock({ ...base, goOn: null })).toBeNull();
    expect(goOnBlock({ ...base, goOn: undefined })).toBeNull();
  });
  it("no: the code, the sentence and the time are the server's", () => {
    expect(goOnBlock({ ...base, goOn: goOn({ code: "FREE_DAY_BUDGET", message: "Free pages are used up for today.", resets_at: RESET }) })).toEqual({ code: "FREE_DAY_BUDGET", message: "Free pages are used up for today.", resetsAt: RESET, times: null });
    expect(goOnBlock({ ...base, goOn: goOn({ code: "ONE_RUN", message: "why" }) })).toEqual({ code: "ONE_RUN", message: "why", resetsAt: null, times: null });
    expect(goOnBlock({ ...base, goOn: goOn({ code: "FREE_PAGES_OUT" }) })).toMatchObject({ code: "FREE_PAGES_OUT" });
  });
  it("continued too often today: how often is in the server's sentence", () => {
    const again = goOn({ code: "FREE_AGAIN_TODAY", message: "You continued a free manga 5 times today. Try again tomorrow.", resets_at: RESET });
    expect(goOnBlock({ ...base, goOn: again })).toMatchObject({ code: "FREE_AGAIN_TODAY", times: 5, resetsAt: RESET });
    // Draw the pages after the plan is not one of the day's turns
    expect(goOnBlock({ ...base, kind: "approve", goOn: again })).toBeNull();
    expect(goOnBlock({ ...base, kind: "approve", goOn: goOn({ code: "FREE_PAGES_OUT" }) })).toMatchObject({ code: "FREE_PAGES_OUT" });
  });
  it("no, and no code: making is closed", () => {
    expect(goOnBlock({ ...base, goOn: goOn() })).toMatchObject({ code: "CLOSED" });
    expect(goOnBlock({ ...base, kind: "approve", goOn: goOn() })).toMatchObject({ code: "CLOSED" });
  });
  it("a refused press says its own code, whatever the forecast says; one of Generate or Continue only when it is about the person", () => {
    const budget = refusedAs("FREE_DAY_BUDGET", { kind: "resume" });
    expect(goOnBlock({ ...base, goOn: goOn({ can_start: true }), refused: budget })).toMatchObject({ code: "FREE_DAY_BUDGET" });
    expect(goOnBlock({ ...base, goOn: goOn({ code: "FREE_AGAIN_TODAY" }), refused: budget })).toMatchObject({ code: "FREE_DAY_BUDGET" });
    expect(goOnBlock({ ...base, refused: refusedAs("FREE_RUN_TODAY", { kind: "continue" }) })).toBeNull();
    expect(goOnBlock({ ...base, refused: refusedAs("ONE_RUN", { kind: "continue" }) })).toMatchObject({ code: "ONE_RUN" });
  });
});

describe("refusalAfter: a refusal is not taken back at once", () => {
  const late = NOW + REFUSAL_STANDS_MS;
  const person = (code: FreeBlock["code"]): FreeRefusal => ({ ...refusedAs(code), block: { code, message: "m", resetsAt: null, times: null } });
  it("an answer that says yes right after the refusal does not bring the button back", () => {
    expect(refusalAfter(person("ONE_RUN"), start(), NOW + 1000)).not.toBeNull();
  });
  it("later the reason ends when the server no longer gives it", () => {
    expect(refusalAfter(person("ONE_RUN"), start(), late)).toBeNull();
    expect(refusalAfter(person("ONE_RUN"), no("FREE_PAGES_OUT"), late)).toBeNull(); // the page shows that one now
    expect(refusalAfter(person("ONE_RUN"), no("ONE_RUN"), late)).not.toBeNull();
    expect(refusalAfter(person("FREE_PAGES_OUT"), no("FREE_PAGES_OUT"), late)).not.toBeNull();
  });
  it("a reason of the day stands until the day has ended, whatever the forecast says", () => {
    for (const code of ["FREE_DAY_BUDGET", "FREE_RUN_TODAY", "FREE_AGAIN_TODAY"] as const) {
      expect(refusalAfter(refusedAs(code), start(), late), code).not.toBeNull();
      expect(refusalAfter(refusedAs(code), start(), Date.parse(RESET) + 1), code).toBeNull();
      expect(refusalAfter(refusedAs(code), no(code), Date.parse(RESET) + 1), code).not.toBeNull();
    }
  });
  it("no answer changes nothing", () => {
    expect(refusalAfter(person("ONE_RUN"), undefined, late)).not.toBeNull();
  });
});

describe("mayEnd: the server is asked again only about a reason that can end while the page is open", () => {
  const b = (code: FreeBlock["code"], resetsAt: string | null = null): FreeBlock => ({ code, message: null, resetsAt, times: null });
  it("another run ends, the day ends; pages of an account do not come back, and closed making may stay closed for days: nobody asks about it again and again", () => {
    expect(mayEnd(b("ONE_RUN"), NOW)).toBe(true);
    expect(mayEnd(b("CLOSED"), NOW)).toBe(false);
    expect(mayEnd(b("LATER_RULE" as FreeBlock["code"]), NOW)).toBe(false);
    expect(mayEnd(b("LATER_RULE" as FreeBlock["code"], RESET), Date.parse(RESET))).toBe(true);
    expect(mayEnd(b("FREE_DAY_BUDGET", RESET), NOW)).toBe(false);
    expect(mayEnd(b("FREE_DAY_BUDGET", RESET), Date.parse(RESET))).toBe(true);
    expect(mayEnd(b("FREE_PAGES_OUT"), NOW)).toBe(false);
    expect(mayEnd(null, NOW)).toBe(false);
  });
});

describe("small free facts", () => {
  it("dayOver: the time has come", () => {
    expect(dayOver(RESET, NOW)).toBe(false);
    expect(dayOver(RESET, Date.parse(RESET))).toBe(true);
    expect(dayOver(null, NOW)).toBe(false);
  });
  it("blockRow: what stands where Draw this page again would be", () => {
    expect(blockRow(null)).toBeNull();
    expect(blockRow({ code: "FREE_PAGES_OUT", message: null, resetsAt: null, times: null }, 10)).toBe("You used your 10 free pages.");
  });
  it("blockRow knows the reader's own day, as the box does: the free pages that come back today are not used up for today", () => {
    const day: FreeBlock = { code: "FREE_DAY_BUDGET", message: null, resetsAt: new Date(new Date(2026, 11, 22, 16).getTime()).toISOString(), times: null };
    const at = (h: number, d = 22) => new Date(2026, 11, d, h).getTime();
    expect(backAt(day.resetsAt!, new Date(at(13)))).toMatch(/^today /);
    expect(blockRow(day, 10, at(13))).toBe("Free pages are used up for now.");
    expect(blockRow(day, 10, at(23, 21))).toBe("Free pages are used up for today.");
  });
  it("the time a free manga waited in line is not time it was drawn", () => {
    const at = { created_at: "2026-12-22T17:00:00Z", job: { created_at: "2026-12-22T17:00:00Z" } } as unknown as Parameters<typeof runningSeconds>[0];
    expect(runningSeconds(at, NOW)).toBe(3600);
    expect(runningSeconds({ ...at, lane: "free" }, NOW)).toBeNull();
    expect(runningSeconds({ ...at, lane: "free", timings: { generate_started_at: "2026-12-22T17:50:00Z" } }, NOW)).toBe(600);
    // a second go of the same manga: when it began is not known, so nothing is said
    expect(runningSeconds({ ...at, lane: "free", active_seconds: 90, timings: { generate_started_at: "2026-12-22T17:10:00Z" } }, NOW)).toBeNull();
    const done = { created_at: "2026-12-22T17:00:00Z", finished_at: "2026-12-22T18:00:00Z", job: null, active_seconds: null } as Parameters<typeof tookSeconds>[0];
    expect(tookSeconds(done)).toBe(3600);
    expect(tookSeconds({ ...done, lane: "free" })).toBeNull();
    expect(tookSeconds({ ...done, lane: "free", active_seconds: 120 })).toBe(120);
  });
});

describe("failedStage reads the server's field", () => {
  const base = { error: null, has_plan: false, page_total: 0, provider_stop: null, pages: [] };
  it("the field decides, whatever the error text says", () => {
    expect(failedStage({ ...base, failed_stage: "plan", error: "RuntimeError: understanding failed" })).toBe("planning");
    expect(failedStage({ ...base, failed_stage: "understanding", error: "plan failed" })).toBe("reading");
    expect(failedStage({ ...base, failed_stage: "drawing" })).toBe("drawing");
  });
  it("an answer with the field never has its error text read; an old answer without it has", () => {
    expect(failedStage({ ...base, failed_stage: null, error: "plan failed after 2 attempts" })).toBe("reading");
    expect(failedStage({ ...base, error: "plan failed after 2 attempts" })).toBe("planning");
  });
});
