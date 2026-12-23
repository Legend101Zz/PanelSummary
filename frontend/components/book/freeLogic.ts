// Whether a member's free manga may start or go on, from what the server said. No React, no fetch: the page passes in the answers it has.
// The server decides; everything here only keeps a button off the page that it would refuse, and puts the reason in its place.
import { ApiError, type FreeCode, type FreeStart, type FreeState, type GoOn, type Lane, type Preflight } from "../../lib/api";
import { backAt } from "../../lib/localTime";
import { freeBlockWords } from "../../lib/words";
import type { ScopedEstimate } from "./bookLogic";
import type { PaidKind } from "./startCheck";

/**
 * Why a free manga cannot start or go on now. CLOSED is the page's own: making was closed while the page was open. The code is the server's, so it
 * may be one that this page does not know: a table that is looked up by it needs an answer for that.
 */
export interface FreeBlock {
  code: FreeCode | "CLOSED";
  /** The server's sentence (shown for ONE_RUN, whose words are the server's). */
  message: string | null;
  /** When the day ends, ISO: only for a reason of the day. */
  resetsAt: string | null;
  /** How often a free manga was continued today: only the refusal says it. */
  times: number | null;
}

/** A press the server refused with a code, and the choice it was for. */
export interface FreeRefusal {
  kind: PaidKind;
  /** The choice on the page at the press (the budget depends on what is drawn). */
  scopeKey: string;
  /** When, in ms: a refusal is not taken back at once (refusalAfter). */
  at: number;
  block: FreeBlock;
  /** The press was to draw on the person's own key: the reason says nothing about the free pages. */
  lane?: "own_key";
}

const CODES: ReadonlySet<string> = new Set<FreeCode>(["FREE_PAGES_OUT", "FREE_RUN_TODAY", "FREE_AGAIN_TODAY", "FREE_DAY_BUDGET", "ONE_RUN", "OWN_KEY_TODAY"]);
/** These hold whatever the person presses. The others are about starting (one a day), about going on (five a day), or about one choice. */
const ABOUT_THE_PERSON: ReadonlySet<FreeBlock["code"]> = new Set(["FREE_PAGES_OUT", "ONE_RUN", "CLOSED"]);

/**
 * Whether the person on the page draws with free pages: a member does, the site owner does not. While nobody says who this is, the
 * book's answers do: a press that was refused with a code (`refused`: the site owner gets none), the estimate, which has `free` for a member
 * and null for the site owner, and the lane of a manga. null: not known yet.
 */
export function isFreeMember(me: { ready: boolean; siteOwner: boolean }, start: FreeStart | null | undefined, lane: Lane | null | undefined, refused = false): boolean | null {
  if (me.ready) return !me.siteOwner;
  if (refused) return true;
  if (start !== undefined) return start !== null;
  if (lane && lane !== "own_key") return lane === "free"; // on their own key both draw
  return null;
}

/** The code of a refused press, or null when the refusal is another one (then the page shows it as it always did). */
export function freeRefusal(e: unknown, kind: PaidKind, scopeKey: string, now: number, lane?: Lane): FreeRefusal | null {
  if (!(e instanceof ApiError) || e.status !== 409 || !e.code || !CODES.has(e.code)) return null;
  const block = blockOf({ can_start: false, code: e.code as FreeCode, message: e.message, resets_at: e.resetsAt ?? null })!;
  return { kind, scopeKey, at: now, block, ...(lane === "own_key" ? { lane } : {}) };
}

const closed: FreeBlock = { code: "CLOSED", message: null, resetsAt: null, times: null };
/** The server's no, from an estimate, from an edition or from a refused press. No code: making is closed. */
export function blockOf(s: GoOn): FreeBlock | null {
  if (s.can_start) return null;
  if (!s.code) return closed;
  // how often a free manga was continued is only in the sentence
  const times = s.code === "FREE_AGAIN_TODAY" ? Number(/(\d+) times?\b/.exec(s.message ?? "")?.[1] ?? 0) || null : null;
  return { code: s.code, message: s.message, resetsAt: s.resets_at, times };
}
const aboutFree = (r: FreeRefusal | null) => (r?.lane === "own_key" ? null : r);
const outOfPages: FreeBlock = { code: "FREE_PAGES_OUT", message: null, resetsAt: null, times: null };

/** The newest answer about starting that the page has: the last chosen part's, else the whole book's. undefined: none yet. */
export const lastFreeStart = (whole: Preflight | null | undefined, scoped: ScopedEstimate | null): FreeStart | null | undefined => scoped?.estimate?.free ?? whole?.free;

/**
 * May Generate (or Continue) be on the page: "open"; "wait" while the first answer is on its way (the button's place is held, so a button
 * that would be refused does not flash up); or the reason that takes its place.
 */
export function freeDoor(o: {
  /** The estimate of the choice on the page: undefined while it loads, null when it did not come. */
  preflight: Preflight | null | undefined;
  /** lastFreeStart: what is known while the estimate loads. */
  last: FreeStart | null | undefined;
  /** Something is chosen (the whole book is a choice too). */
  chosen: boolean;
  scopeKey: string;
  free: FreeState | null;
  refused: FreeRefusal | null;
  /** The button this is about. */
  kind?: "generate" | "continue";
}): "open" | "wait" | FreeBlock {
  const r = aboutFree(o.refused);
  if (r && (ABOUT_THE_PERSON.has(r.block.code) || r.block.code === "FREE_RUN_TODAY" || (r.kind === (o.kind ?? "generate") && r.scopeKey === o.scopeKey))) return r.block;
  if (o.free?.left === 0) return outOfPages;
  const start = o.preflight ? o.preflight.free : o.last;
  if (start === undefined) return o.preflight === undefined ? "wait" : "open";
  if (start === null) return closed;
  const block = blockOf(start);
  if (!block || (block.code === "FREE_DAY_BUDGET" && !o.chosen)) return "open";
  return block;
}

/**
 * May a manga that rests go on: Resume, Try again, Retry and Draw this page again ("again": each uses one of the day's turns), or
 * Draw the pages after the plan ("approve": it does not). The edition says it (`go_on`), never the estimate: that one is about a new manga.
 * A press that was refused says its own reason, also when the edition says another one. null: yes, as far as the page knows.
 */
export function goOnBlock(o: { kind: "again" | "approve"; goOn: GoOn | null | undefined; refused: FreeRefusal | null }): FreeBlock | null {
  const r = aboutFree(o.refused);
  if (r && (ABOUT_THE_PERSON.has(r.block.code) || !isStart(r.kind))) return r.block;
  const block = o.goOn ? blockOf(o.goOn) : null;
  return o.kind === "approve" && block?.code === "FREE_AGAIN_TODAY" ? null : block;
}

/** Generate, and Continue with the next section, begin a manga: the estimate answers for them. The other paid buttons go on with one. */
export const isStart = (kind: PaidKind): boolean => kind === "generate" || kind === "continue";

/** The time has come (by this browser's clock). */
export const dayOver = (resetsAt: string | null | undefined, now: number): boolean => !!resetsAt && now >= Date.parse(resetsAt);

/**
 * The reason may have ended by now, so the server is worth asking again and again: another manga ends, the day is over. Closed making may stay
 * closed for days: that is asked again when the person comes back to the tab, like everything else (useComeBack).
 */
export const mayEnd = (b: FreeBlock | null, now: number): boolean => !!b && (b.code === "ONE_RUN" || dayOver(b.resetsAt, now));

/** How often the page asks again while a reason that may have ended is on it. */
export const FREE_ASK_MS = 15_000;

/** A refused press is an answer about this very press; the forecast that is read right after it is not. The refusal stands at least this long. */
export const REFUSAL_STANDS_MS = 10_000;

/**
 * The refusal after the server was asked again: `answer` is the estimate's (Generate, Continue) or the edition's (the others), and `now` is when
 * it came. The refusal ends when the server no longer gives its reason, and never at once: a button that was refused a moment ago does not come
 * back for a forecast that differs. A reason of the day ends only with the day. No answer changes nothing.
 */
export function refusalAfter(r: FreeRefusal, answer: GoOn | null | undefined, now: number): FreeRefusal | null {
  if (answer === undefined || now - r.at < REFUSAL_STANDS_MS || (r.block.resetsAt && !dayOver(r.block.resetsAt, now))) return r;
  return answer?.code === r.block.code ? r : null;
}

/** When the reason ends, by the reader's own day and clock: "tomorrow at 5:30 am". null: it says no time. */
export const blockEnds = (b: FreeBlock, now: number): string | null => (b.resetsAt ? backAt(b.resetsAt, new Date(now)) || null : null);

/** The reason in one sentence, as its box says it first: where "Draw this page again" would be, in the phone bar and in the live line. */
export const blockRow = (b: FreeBlock | null, limit: number | null = null, now: number = Date.now()): string | null => (b ? freeBlockWords(b, { limit, when: blockEnds(b, now) }).title : null);
