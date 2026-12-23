// What the reader says after "Retry failed pages" (or "Resume drawing") was pressed: never that a paid run did not start, unless the server
// refused the request. The engine is the book page's (components/book/startCheck.ts); this file only joins it to the reader's one button.
// No React, no DOM, no fetch: the reader passes in what it can ask.
import { resumeRefusedText } from "@/components/book/bookLogic";
import {
  afterStart,
  holdsPaidButtons,
  refusalsShown,
  settleRefusal,
  startNote,
  startRun,
  type Before,
  type FlowDeps,
  type PressOutcome,
  type StartCheck,
} from "@/components/book/startCheck";

/** The two words of the button: Retry failed pages (a failed page) and Resume drawing (a page the run never reached). Both send the same request. */
export type RetryKind = "retry" | "resume";

export interface RetryDeps extends FlowDeps {
  /** The paid request. Called once, never again by anything here. */
  send: () => Promise<unknown>;
}

/** check: the check to keep (undefined: leave the check as it is; null: none). refusal: the server's own sentence, or null. */
export type RetryResult = { stale: true } | { stale: false; check: StartCheck | null | undefined; refusal: string | null };

/**
 * Send the request once and say what is known. A refusal (a 4xx with a reason) shows the server's sentence; a 409 is first read once, as on the
 * book page, because a run may already be going. No answer, a 5xx and a read that does not answer give a check that looks for the run. An accepted
 * request whose reload failed gives a check that loads the run. Neither says that a drawing did not start.
 */
export async function runRetry(kind: RetryKind, before: Before, checkId: number, d: RetryDeps): Promise<RetryResult> {
  let error: unknown = null;
  const send = () =>
    d.send().catch((e: unknown) => {
      error = e;
      throw e;
    });
  const sent = await startRun({ ...d, send });
  if (sent.kind === "stale") return { stale: true };
  let outcome: PressOutcome = sent;
  if (sent.kind === "refused") {
    // only the edition is read: the book's list of editions is not asked for (a retry makes a new job on the same edition)
    const settled = await settleRefusal(sent.status, before, { ...d, list: async () => [] });
    if (settled.kind === "stale") return { stale: true };
    outcome = settled.kind === "refusal" ? { ...sent, newerShown: settled.newerShown } : settled;
  }
  const after = afterStart(outcome, kind, before, checkId);
  return { stale: false, check: after.check, refusal: after.refusal ? resumeRefusedText(after.refusal, error) : null };
}

export interface RetryView {
  /** Retry is off: a request is out, or the reader is finding out whether a drawing started. */
  held: boolean;
  /** The words of the check, shown as long as the button is off for them (and START_NONE once it is on again). */
  note: string | null;
  /** The server's sentence about a refused press, shown unless a check holds the button (its words take the place). */
  refusal: string | null;
}

export function retryView(check: StartCheck | null, sending: boolean, refusal: string | null): RetryView {
  const kind = sending ? "retry" : null;
  return { held: holdsPaidButtons(check, kind), note: startNote(check, kind)?.text ?? null, refusal: refusalsShown(check) ? refusal : null };
}
