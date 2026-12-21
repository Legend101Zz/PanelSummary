// What the book page says after a paid request was sent: never that a drawing did not start, or that nothing was spent, unless the
// server refused the request. No React, no DOM, no fetch: the page passes in what it can ask, so every outcome is tested here.
import { ApiError, isActive, type EditionDetail, type EditionStatus } from "../../lib/api";
import { START_LOADING, START_NONE, START_UNSURE } from "../../lib/words";

/** The paid buttons of the book page. Retry and Resume send the same request; the page words them differently. */
export type PaidKind = "generate" | "continue" | "resume" | "retry" | "approve" | "redraw";

/** How often the page asks for an accepted edition it cannot load yet (the page's own poll for a run), and how often it looks for one it cannot see. */
export const RUN_LOAD_MS = 2000;
export const RUN_LOOK_MS = 5000;
/** The looks that find nothing before the page says so. The server may still be making the run at the first one. */
export const LOOKS_BEFORE_NONE = 2;

// ---------------------------------------------------------------------------------------------------------------------------
// The answer to the paid request
// ---------------------------------------------------------------------------------------------------------------------------

export type Failure = { kind: "refused"; status: number; reason: string } | { kind: "no-answer" };

/**
 * What a failed paid request proves. Only an answer of the server's own that says no (400 to 499, except 408 which a proxy
 * sends) proves that nothing was started: the book routes check who may ask, the state of the book and the scope before they
 * make any edition or job. A 5xx is an answer, but a route can fail after it made the run (and a proxy sends 502 and 504 for a
 * run it passed on), and status 0 and a broken body are no answer: all of these are "cannot tell".
 */
export const isRefusal = (status: number | null): boolean => status !== null && status >= 400 && status < 500 && status !== 408;

export function classifyFailure(e: unknown): Failure {
  if (e instanceof ApiError && isRefusal(e.status)) return { kind: "refused", status: e.status, reason: e.message };
  return { kind: "no-answer" };
}

/** What the page can ask. `stale` is true once the person left the page or opened another book: nothing may be applied then. */
export interface FlowDeps {
  fetch: (editionId: string) => Promise<EditionDetail>;
  apply: (edition: EditionDetail) => void;
  stale: () => boolean;
}
export interface StartDeps extends FlowDeps {
  /** The paid request. Called once, never again by anything here. */
  send: () => Promise<unknown>;
}

export type StartOutcome =
  | { kind: "refused"; status: number; reason: string }
  | { kind: "loaded"; editionId: string }
  | { kind: "accepted-not-loaded"; editionId: string }
  | { kind: "no-answer" }
  | { kind: "stale" };

const editionIdOf = (result: unknown): string | null => {
  const id = (result as { edition?: { id?: unknown } } | null)?.edition?.id;
  return typeof id === "string" && id ? id : null;
};

/** Fetch an edition and apply it. true: applied. false: it did not answer. null: the person left. */
async function fetchAndApply(editionId: string, d: FlowDeps): Promise<boolean | null> {
  let edition: EditionDetail;
  try {
    edition = await d.fetch(editionId);
  } catch {
    return d.stale() ? null : false;
  }
  if (d.stale()) return null;
  d.apply(edition);
  return true;
}

/**
 * Send the paid request once. The message depends on the request only: once the server accepted it, a load that fails changes nothing
 * about what the page says (accepted-not-loaded), and an accepted answer that has no edition in it cannot be told from no answer.
 */
export async function startRun(d: StartDeps): Promise<StartOutcome> {
  let result: unknown;
  try {
    result = await d.send();
  } catch (e) {
    if (d.stale()) return { kind: "stale" };
    return classifyFailure(e);
  }
  if (d.stale()) return { kind: "stale" };
  const editionId = editionIdOf(result);
  if (!editionId) return { kind: "no-answer" };
  const loaded = await fetchAndApply(editionId, d);
  if (loaded === null) return { kind: "stale" };
  return loaded ? { kind: "loaded", editionId } : { kind: "accepted-not-loaded", editionId };
}

// ---------------------------------------------------------------------------------------------------------------------------
// After no answer: what to look for
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * What the page knew before the press, so that it can tell a run it made from one it did not. Generate and Continue make a new
 * edition: look for one newer than `newest`. Resume, Retry, Approve and Draw this page again make a new job on the same edition.
 */
export type Before = { mode: "new"; newest: string | null } | { mode: "same"; editionId: string; jobId: string | null; status: EditionStatus };

export function beforeFor(kind: PaidKind, edition: { id: string; status: EditionStatus; job_id: string | null } | null): Before {
  if (kind === "generate" || kind === "continue" || !edition) return { mode: "new", newest: edition && kind === "continue" ? edition.id : null };
  return { mode: "same", editionId: edition.id, jobId: edition.job_id, status: edition.status };
}

/** The id of an edition in the list (newest first) that the page did not know, or null. */
export function newEditionIn(before: Extract<Before, { mode: "new" }>, list: readonly { id: string }[]): string | null {
  const newest = list[0]?.id ?? null;
  return newest && newest !== before.newest ? newest : null;
}

/** The same edition now has another job (a run was made, even one that has ended since), or went from not running to running. */
export function startedSince(before: Extract<Before, { mode: "same" }>, after: { status: EditionStatus; job_id: string | null }): boolean {
  return after.job_id !== before.jobId || (isActive(after.status) && !isActive(before.status));
}

export interface LookDeps extends FlowDeps {
  list: () => Promise<readonly { id: string }[]>;
}
export type Looking = { before: Before; looks: number };

export type LookOutcome =
  | { kind: "found-loaded"; editionId: string }
  | { kind: "found-not-loaded"; editionId: string }
  | { kind: "again"; looks: number }
  | { kind: "nothing" }
  | { kind: "no-answer" }
  | { kind: "stale" };

/** Look once. A look the server did not answer is no look: it does not count towards "nothing". Sends no paid request. */
export async function lookOnce(c: Looking, d: LookDeps): Promise<LookOutcome> {
  let found: string | null;
  if (c.before.mode === "same") {
    const before = c.before;
    let edition: EditionDetail;
    try {
      edition = await d.fetch(before.editionId);
    } catch {
      return d.stale() ? { kind: "stale" } : { kind: "no-answer" };
    }
    if (d.stale()) return { kind: "stale" };
    if (startedSince(before, edition)) {
      d.apply(edition);
      return { kind: "found-loaded", editionId: before.editionId };
    }
    found = null;
  } else {
    let list: readonly { id: string }[];
    try {
      list = await d.list();
    } catch {
      return d.stale() ? { kind: "stale" } : { kind: "no-answer" };
    }
    if (d.stale()) return { kind: "stale" };
    found = newEditionIn(c.before, list);
    if (found) {
      const loaded = await fetchAndApply(found, d);
      if (loaded === null) return { kind: "stale" };
      return loaded ? { kind: "found-loaded", editionId: found } : { kind: "found-not-loaded", editionId: found };
    }
  }
  const looks = c.looks + 1;
  return looks >= LOOKS_BEFORE_NONE ? { kind: "nothing" } : { kind: "again", looks };
}

/** An accepted edition the page could not load: ask for it again. */
export async function loadOnce(editionId: string, d: FlowDeps): Promise<"loaded" | "waiting" | "stale"> {
  const loaded = await fetchAndApply(editionId, d);
  return loaded === null ? "stale" : loaded ? "loaded" : "waiting";
}

// ---------------------------------------------------------------------------------------------------------------------------
// The state the page keeps
// ---------------------------------------------------------------------------------------------------------------------------

export type StartCheck =
  | { id: number; kind: PaidKind; phase: "loading"; editionId: string }
  | { id: number; kind: PaidKind; phase: "looking"; before: Before; looks: number }
  /** Two looks found nothing. The buttons are on again; the page still looks now and then, so a run that was being made is not left unreported. */
  | { id: number; kind: PaidKind; phase: "none"; before: Before };

/** What the page does with the outcome of the press: the refusal to show (the server's words), and the check to keep (undefined: leave as it is). */
export function afterStart(outcome: StartOutcome, kind: PaidKind, before: Before, id: number): { refusal: { status: number; reason: string } | null; check: StartCheck | null | undefined } {
  switch (outcome.kind) {
    case "refused":
      return { refusal: { status: outcome.status, reason: outcome.reason }, check: null };
    case "loaded":
      return { refusal: null, check: null };
    case "accepted-not-loaded":
      return { refusal: null, check: { id, kind, phase: "loading", editionId: outcome.editionId } };
    case "no-answer":
      return { refusal: null, check: { id, kind, phase: "looking", before, looks: 0 } };
    case "stale":
      return { refusal: null, check: undefined };
  }
}

/** The check after a look (undefined: leave as it is; null: the check is over). */
export function afterLook(c: Extract<StartCheck, { phase: "looking" | "none" }>, outcome: LookOutcome): StartCheck | null | undefined {
  switch (outcome.kind) {
    case "found-loaded":
      return null;
    case "found-not-loaded":
      return { id: c.id, kind: c.kind, phase: "loading", editionId: outcome.editionId };
    case "stale":
      return undefined;
    case "again":
      return c.phase === "looking" ? { ...c, looks: outcome.looks } : c;
    case "nothing":
      return c.phase === "looking" ? { id: c.id, kind: c.kind, phase: "none", before: c.before } : c;
    case "no-answer":
      return c;
  }
}

/** The check looks at one more page of the same run: the edition the page holds now already shows what the check is waiting for. */
export function settledBy(c: StartCheck | null, edition: { id: string; status: EditionStatus; job_id: string | null } | null): boolean {
  if (!c || !edition) return false;
  if (c.phase === "loading") return (c.kind === "generate" || c.kind === "continue") && edition.id === c.editionId;
  if (c.before.mode === "new") return edition.id !== c.before.newest;
  return edition.id === c.before.editionId && startedSince(c.before, edition);
}

/** The paid buttons are off while the page finds out whether a drawing started. */
export const holdsPaidButtons = (c: StartCheck | null): boolean => c !== null && c.phase !== "none";

/** The words of the check, with the tone of the notice that carries them. */
export type StartNote = { tone: "wait" | "info"; text: string };

export function startNote(c: StartCheck | null): StartNote | null {
  if (!c) return null;
  if (c.phase === "loading") return { tone: "wait", text: START_LOADING };
  if (c.phase === "looking") return { tone: "wait", text: START_UNSURE };
  return { tone: "info", text: START_NONE };
}
