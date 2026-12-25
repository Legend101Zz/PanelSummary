import { describe, expect, it } from "vitest";
import { ApiError, type GoOn, type Lane, type ProviderStop } from "@/lib/api";
import { freeRefusal } from "./freeLogic";
import { goOnAnswer, newMangaBy, ownDoor, oneWay, waysOn, whoPays, type Ways } from "./goOn";

const HERE = { saved: true, tested_at: "2026-12-23T10:00:00Z" };
const UNTESTED = { saved: true, tested_at: null };
const NONE = { saved: false, tested_at: null };
const YES: GoOn = { can_start: true, code: null, message: null, resets_at: null };
const NO: GoOn = { can_start: false, code: "ONE_RUN", message: "You already have a manga being drawn.", resets_at: null };
const stop = (code: string, at = "2026-12-23T11:00:00Z") => ({ code, at, lane: "own_key" }) as unknown as ProviderStop;
const ways = (lanes: Lane[] | null | undefined, over: Partial<Parameters<typeof waysOn>[0]> = {}): Ways => waysOn({ lanes, lane: "free", stop: null, goOn: YES, key: HERE, refused: null, oursBlocked: false, ...over });

describe("waysOn: who may draw a manga that rests, and what stands there", () => {
  it("only on ours: an older server, a site without own keys, and a page that was told nothing", () => {
    for (const lanes of [undefined, null, ["free"], ["owner"]] as const) expect(ways(lanes as Lane[])).toEqual({ own: null, ours: true, first: "ours" });
  });

  it("a stopped free manga: the free pages first, and beside them a key that was seen to work", () => {
    expect(ways(["free", "own_key"])).toEqual({ own: { does: "draw" }, ours: true, first: "ours" });
    expect(ways(["free", "own_key"], { key: UNTESTED }).own).toBeNull();
    expect(ways(["free", "own_key"], { key: NONE }).own).toBeNull();
    expect(ways(["free", "own_key"], { oursBlocked: true }).first).toBe("own");
    expect(ways(["free", "own_key"], { oursBlocked: true, key: NONE }).first).toBe("ours"); // the reason is there
  });

  it("a manga on the own key: this browser has the key or it has not", () => {
    const own = { lane: "own_key" } as const;
    expect(ways(["own_key"], own)).toEqual({ own: { does: "draw" }, ours: false, first: "own" });
    expect(ways(["own_key"], { ...own, key: UNTESTED }).own).toEqual({ does: "draw" });
    expect(ways(["own_key"], { ...own, key: NONE }).own).toEqual({ does: "add" });
    expect(ways(["own_key"], { ...own, key: { saved: null, tested_at: null } }).own).toEqual({ does: "look" });
    expect(ways(["own_key", "free"], { ...own, key: NONE })).toEqual({ own: { does: "add" }, ours: true, first: "own" });
  });

  it("the key was wrong: it is looked at first, until one was tested after that", () => {
    const wrong = { lane: "own_key", stop: stop("OWN_KEY_WRONG") } as const;
    expect(ways(["own_key"], wrong).own).toEqual({ does: "check" });
    expect(ways(["own_key"], { ...wrong, key: UNTESTED }).own).toEqual({ does: "check" });
    expect(ways(["own_key"], { ...wrong, key: { saved: true, tested_at: "2026-12-23T11:00:01Z" } }).own).toEqual({ does: "draw" });
    expect(ways(["own_key"], { ...wrong, key: NONE }).own).toEqual({ does: "add" });
  });

  it("a free manga that was tried with a key and got nothing keeps the words of the try, whatever the server names first", () => {
    const w = ways(["free", "own_key"], { lane: "own_key", stop: stop("OWN_KEY_NO_CREDIT"), key: UNTESTED });
    expect(w).toEqual({ own: { does: "draw" }, ours: true, first: "own" });
  });

  it("the server's no stands in the place of the way that it is about", () => {
    expect(ways(["own_key"], { lane: "own_key", goOn: NO }).own).toMatchObject({ does: "wait", why: { code: "ONE_RUN" } });
    expect(ways(["free", "own_key"], { goOn: NO }).own).toEqual({ does: "draw" }); // it is about the free pages
  });

  it("a refused press on the own key says so there, and never about the free pages", () => {
    const refused = freeRefusal(new ApiError("No more today.", 409, { code: "OWN_KEY_TODAY" }), "resume", "", 0, "own_key");
    expect(ways(["free", "own_key"], { refused }).own).toMatchObject({ does: "wait", why: { code: "OWN_KEY_TODAY" } });
    const free = freeRefusal(new ApiError("No more today.", 409, { code: "FREE_AGAIN_TODAY" }), "resume", "", 0);
    expect(ways(["free", "own_key"], { refused: free }).own).toEqual({ does: "draw" });
  });

  it("no way at all: the reason, and nothing to press", () => {
    const shut: GoOn = { can_start: false, code: "OWN_KEY_NOT_OPEN", message: "Drawing with your own key is not open yet.", resets_at: null };
    expect(ways([], { lane: "own_key", goOn: shut })).toMatchObject({ ours: false, own: { does: "wait", why: { code: "OWN_KEY_NOT_OPEN" } } });
    expect(ways([], { lane: "own_key", goOn: null })).toMatchObject({ ours: false, own: { does: "wait", why: { code: "CLOSED" } } });
  });
});

describe("goOnAnswer: which word of the server ends a refusal", () => {
  it("the one about its own lane", () => {
    const own = freeRefusal(new ApiError("No more today.", 409, { code: "OWN_KEY_TODAY" }), "resume", "", 0, "own_key")!;
    const free = freeRefusal(new ApiError("No more today.", 409, { code: "FREE_AGAIN_TODAY" }), "resume", "", 0)!;
    expect(goOnAnswer(own, { go_on: NO, go_on_lanes: ["own_key"] })).toBe(NO);
    expect(goOnAnswer(own, { go_on: NO, go_on_lanes: ["free", "own_key"] })).toBeNull();
    expect(goOnAnswer(free, { go_on: NO, go_on_lanes: ["free", "own_key"] })).toBe(NO);
    expect(goOnAnswer(free, { go_on: NO, go_on_lanes: ["own_key", "free"] })).toBeNull();
    expect(goOnAnswer(free, { go_on: NO })).toBe(NO);
  });
});

describe("whoPays: what a press sends", () => {
  it("the lane, and for an own key the model", () => {
    expect(whoPays("own_key", "minimax-flash")).toEqual({ lane: "own_key", pair: "minimax-flash" });
    expect(whoPays("free")).toEqual({ lane: "free" });
    expect(whoPays("owner")).toEqual({ lane: "owner" });
  });
});

describe("oneWay: Draw this page again has one way, the first that is open", () => {
  it("names who pays, or why nobody does", () => {
    expect(oneWay(ways(["free", "own_key"]))).toBe("ours");
    expect(oneWay(ways(["own_key", "free"], { lane: "own_key" }))).toBe("own");
    expect(oneWay(ways(["own_key"], { lane: "own_key", key: NONE }))).toBe("There is no key in this browser.");
    expect(oneWay(ways(["own_key"], { lane: "own_key", stop: stop("OWN_KEY_WRONG") }))).toBe("MiniMax said your key is wrong.");
    expect(oneWay(ways(["own_key"], { lane: "own_key", goOn: NO }))).toBe("You already have a manga being drawn.");
  });
});

describe("a new manga", () => {
  const OWN = { pair: "minimax-flash", label: "MiniMax M3.1 Flash", low_usd: 0.4, high_usd: 1.2, data_mb: 12 };
  it("is drawn by what the person chose in Settings, and by ours when the server knows no own key for this book", () => {
    expect(newMangaBy({ may: true, choice: "own", start: OWN })).toBe("own");
    expect(newMangaBy({ may: true, choice: "own", start: undefined })).toBe("own"); // not known yet: nothing can be pressed
    expect(newMangaBy({ may: true, choice: "own", start: null })).toBe("ours");
    expect(newMangaBy({ may: true, choice: "ours", start: OWN })).toBe("ours");
    expect(newMangaBy({ may: false, choice: "own", start: OWN })).toBe("ours");
  });

  it("starts on the own key when there is a key and the estimate has come", () => {
    const door = (over: Partial<Parameters<typeof ownDoor>[0]> = {}) => ownDoor({ key: HERE, estimate: true, refused: null, ...over });
    expect(door()).toBe("open");
    expect(door({ key: UNTESTED })).toBe("open");
    expect(door({ key: NONE })).toBe("no-key");
    expect(door({ key: { saved: null, tested_at: null } })).toBe("wait");
    expect(door({ estimate: false })).toBe("wait");
    expect(door({ refused: freeRefusal(new ApiError("Another one.", 409, { code: "ONE_RUN" }), "generate", "", 0, "own_key") })).toMatchObject({ code: "ONE_RUN" });
    expect(door({ refused: freeRefusal(new ApiError("Another one.", 409, { code: "ONE_RUN" }), "generate", "", 0) })).toBe("open");
  });
});
