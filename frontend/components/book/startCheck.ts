// What the book page says after a paid request was sent: never that a drawing did not start, or that nothing was spent, unless the
// server refused the request. No React, no DOM, no fetch: the page passes in what it can ask, so every outcome is tested here.
import { PAID_LINE_MS } from "../ui/paidGuard";
import { ApiError, isActive, type EditionDetail, type EditionStatus } from "../../lib/api";
import type { PhoneBarKind } from "./phoneBar";
import { START_BAR_FOUND, START_BAR_LOADING, START_BAR_NONE, START_BAR_UNSURE, START_FOUND, START_LOADING, START_NONE, START_UNSURE } from "../../lib/words";

/** The paid buttons of the book page. Retry and Resume send the same request; the page words them differently. */
export type PaidKind = "generate" | "continue" | "resume" | "retry" | "approve" | "redraw";

/** The id of the box that says what the check is doing: a button that went off points at it (aria-describedby), so it keeps the same element. */
export const START_NOTE_ID = "start-note";

/** What a check belongs to: a paid button, or the run watch (the page found an edition by itself and cannot load it). */
export type CheckKind = PaidKind | "found";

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

/**
 * The same edition is no longer where it was at the press: a run was made or is going, or its status changed without one (the plan was
 * stopped, by a Stop that got no answer or in another tab, so nothing started and nothing can). Both answer what the check asks, and
 * the page shows the edition as it is now.
 */
export const movedOn = (before: Extract<Before, { mode: "same" }>, after: { status: EditionStatus; job_id: string | null }): boolean => startedSince(before, after) || after.status !== before.status;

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
    if (movedOn(before, edition)) {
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
  | { id: number; kind: CheckKind; phase: "loading"; editionId: string }
  | { id: number; kind: PaidKind; phase: "looking"; before: Before; looks: number }
  /** Two looks found nothing. The buttons are on again; the page still looks now and then, so a run that was being made is not left unreported. */
  | { id: number; kind: PaidKind; phase: "none"; before: Before };

/** The refusal to show: the server's answer, and for Continue whether the page now shows the newer part it was behind on. */
export type Refusal = { status: number; reason: string; newerShown?: boolean };

/** A refused press, after the page read once whether a run is going (settleRefusal). */
export type PressOutcome = Exclude<StartOutcome, { kind: "refused" }> | ({ kind: "refused" } & Refusal) | { kind: "running"; editionId: string; loaded: boolean } | { kind: "unsure" };

/**
 * What the page does with the outcome of a press: the refusal to show (the server's words), and the check to keep (undefined: leave
 * the check as it is; null: none). A refusal says only that THIS press started nothing, so it never ends a check an earlier press left
 * open, unless the newer part that check looks for came on the page with it.
 */
export function afterStart(outcome: PressOutcome, kind: PaidKind, before: Before, id: number): { refusal: Refusal | null; check: StartCheck | null | undefined } {
  switch (outcome.kind) {
    case "refused": {
      const { kind: _refused, ...refusal } = outcome;
      return { refusal, check: refusal.newerShown ? null : undefined };
    }
    case "loaded":
      return { refusal: null, check: null };
    case "running":
      return { refusal: null, check: outcome.loaded ? null : { id, kind, phase: "loading", editionId: outcome.editionId } };
    case "accepted-not-loaded":
      return { refusal: null, check: { id, kind, phase: "loading", editionId: outcome.editionId } };
    case "no-answer":
    case "unsure":
      return { refusal: null, check: { id, kind, phase: "looking", before, looks: 0 } };
    case "stale":
      return { refusal: null, check: undefined };
  }
}

export type RefusalOutcome = { kind: "refusal"; newerShown?: boolean } | { kind: "running"; editionId: string; loaded: boolean } | { kind: "unsure" } | { kind: "stale" };

/**
 * A 409 can mean that a run is already going (a late run from an earlier press, another tab). Before the page says the press failed, it
 * reads once: a run found is drawn and the refusal is dropped (so is it when the plan was stopped meanwhile: the page then shows that);
 * a read that answers and finds nothing leaves the refusal, and the page shows what was read. Another refusal
 * proves nothing about a run and asks nothing. A read that does not answer is "cannot tell" (unsure): a run may be going, so the page
 * looks, as after no answer, and does not state the refusal.
 *
 * Continue is refused with a 409 when the book has a newer part than the page shows. (A run that is going or waiting is not refused: the
 * server answers with that run.) So its refusal always stands, whatever the read says, and the page shows the newest part when it could read it.
 */
export async function settleRefusal(status: number, before: Before, d: LookDeps): Promise<RefusalOutcome> {
  if (status !== 409) return { kind: "refusal" };
  let read: EditionDetail | null = null;
  const seen = await lookOnce({ before, looks: 0 }, { ...d, fetch: async (id) => (read = await d.fetch(id)) });
  if (seen.kind === "stale") return { kind: "stale" };
  if (before.mode === "new" && before.newest !== null) return { kind: "refusal", newerShown: seen.kind === "found-loaded" };
  if (seen.kind === "found-loaded") return { kind: "running", editionId: seen.editionId, loaded: true };
  if (seen.kind === "found-not-loaded") return { kind: "running", editionId: seen.editionId, loaded: false };
  if (seen.kind === "no-answer") return { kind: "unsure" };
  if (read) d.apply(read);
  return { kind: "refusal" };
}

/**
 * A look counts as one only a full poll interval after the last counted one: a tab that was hidden and is shown again asks at once,
 * and that look must not give the buttons back. A run that is found counts at any time.
 */
export function discountEarlyLook(outcome: LookOutcome, looks: number, sinceLastCountedMs: number): LookOutcome {
  if (outcome.kind === "nothing" && sinceLastCountedMs < RUN_LOOK_MS) return { kind: "again", looks };
  return outcome;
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

/** The page's own edition shows what the check is waiting for: the check is over (null), else it is left as it is (undefined). */
export function afterEdition(c: StartCheck | null, edition: { id: string; status: EditionStatus; job_id: string | null } | null): StartCheck | null | undefined {
  return settledBy(c, edition) ? null : undefined;
}

/** The check after one more try to load the edition it waits for: loaded ends it (null), else it is left as it is (undefined). */
export function afterLoad(_c: Extract<StartCheck, { phase: "loading" }>, outcome: "loaded" | "waiting" | "stale"): StartCheck | null | undefined {
  return outcome === "loaded" ? null : undefined;
}

/** The check looks at one more page of the same run: the edition the page holds now already shows what the check is waiting for. */
export function settledBy(c: StartCheck | null, edition: { id: string; status: EditionStatus; job_id: string | null } | null): boolean {
  if (!c || !edition) return false;
  if (c.phase === "loading") return (c.kind === "generate" || c.kind === "continue" || c.kind === "found") && edition.id === c.editionId;
  if (c.before.mode === "new") return edition.id !== c.before.newest;
  return edition.id === c.before.editionId && movedOn(c.before, edition);
}

/**
 * True when the check the page has after this change shows that a run exists: the check is over because the run was found (null), or it
 * is the run's own loading. The page ends every refusal and error of a paid press then, in the one place that changes the check, so no
 * way of finding the run can leave an old "did not start" on the page. undefined (leave the check as it is) is no proof.
 */
export const runFound = (next: StartCheck | null | undefined): boolean => next === null || next?.phase === "loading";

/** The paid buttons are off while one request is out (any button's) and while the page finds out whether a drawing started. */
export const holdsPaidButtons = (c: StartCheck | null, sending: PaidKind | null = null): boolean => sending !== null || (c !== null && c.phase !== "none");

/** The words of the check, with the tone of the notice that carries them. */
export type StartNote = { tone: "wait" | "info"; text: string };

export function startNote(c: StartCheck | null, sending: PaidKind | null = null): StartNote | null {
  if (!c) return null;
  // the result of a finished look says "you can try again": not while a request for that is out
  if (c.phase === "none" && sending !== null) return null;
  if (c.phase === "loading") return { tone: "wait", text: c.kind === "found" ? START_FOUND : START_LOADING };
  if (c.phase === "looking") return { tone: "wait", text: START_UNSURE };
  return { tone: "info", text: START_NONE };
}

/**
 * Refusals and errors of a paid press show unless a check holds the paid buttons: the check's words are in the place of the press's
 * words then, and the buttons that went off point at them. (After two empty looks the buttons are on and a refusal shows again.)
 */
export const refusalsShown = (c: StartCheck | null): boolean => !holdsPaidButtons(c);

/**
 * The one short line for a phone's bottom bar (its status line has one line of fixed height): what a check is doing while it holds the
 * paid buttons, and the result of a finished look (the note is behind the bar there), unless a request is out.
 */
export function startBarLine(c: StartCheck | null, sending: PaidKind | null = null, resultUp = false): string | null {
  if (!c) return null;
  if (c.phase === "none") return sending !== null || !resultUp ? null : START_BAR_NONE;
  if (c.phase === "loading") return c.kind === "found" ? START_BAR_FOUND : START_BAR_LOADING;
  return START_BAR_UNSURE;
}

/** The result of a look shows in the phone's bar for as long as "Press again" does. */
export const RESULT_LINE_MS = PAID_LINE_MS;

/**
 * Whether the bar's result line is up: it is armed (6 s from the look's end; the page disarms it when the choice changes) and
 * nothing has happened since: no press is out and none was refused. In the bar with Generate manga, that button must also not be off for a
 * reason of its own, which the live total above it says and the line would cover (the bar with Draw the pages has neither).
 */
export const barResultUp = (o: { kind: PhoneBarKind; armed: boolean; sending: PaidKind | null; refusal: boolean; generateOff: boolean }): boolean =>
  o.armed && o.sending === null && !o.refusal && !(o.kind === "generate" && o.generateOff);

/** What the check's live region says: its words, unless a refusal is on the screen in their place (the old sentence is not read out again). */
export const saidByCheck = (note: StartNote | null, refusalOnScreen: boolean): string | null => (refusalOnScreen ? null : (note?.text ?? null));
