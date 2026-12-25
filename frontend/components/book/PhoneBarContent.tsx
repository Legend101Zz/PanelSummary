import type { ReactNode } from "react";
import type { BookDetail, EditionDetail } from "@/lib/api";
import { stageLine } from "@/lib/words";
import { PaidLineCover, PaidLineSlot, PaidLineText, cx } from "@/components/ui";
import type { Choice } from "./bookLogic";
import { ChoiceTotals } from "./ChooseSections";
import type { FreeView } from "./FreePages";
import { blockRow } from "./freeLogic";
import { ONLY_OURS, oneWay, type Ways } from "./goOn";
import { PlanReviewBarButton } from "./PlanReview";
import type { PhoneBarKind } from "./phoneBar";
import { RunBar, type Pending, type RunState } from "./RunPanel";
import styles from "./Book.module.css";

type Limits = Parameters<typeof ChoiceTotals>[0]["limits"];

export interface PhoneBarContentProps {
  /** From phoneBar: what the bar holds. */
  kind: Exclude<PhoneBarKind, "none">;
  book: BookDetail;
  edition: EditionDetail | null;
  /** "generate": the choice and the limits of the live total, and the page's ONE Generate button (built by the page). */
  choice: Choice;
  limits: Limits;
  generateButton: ReactNode;
  /** "review" and the run kinds. */
  pending: Pending;
  /** The page is finding out whether a drawing started (startCheck.ts): the paid button of the bar is off. */
  held?: boolean;
  /** The words of a check that holds the bar's paid button, or its result, short, for the bar's status line (where "Press again" shows). */
  heldLine?: string | null;
  onApprove: (on?: "own" | "ours") => void;
  runState: RunState | null;
  readHref: string;
  readLabel: string;
  stopping: boolean;
  onStop: () => void;
  /** A member's free pages; null for the site owner. */
  free?: FreeView | null;
  /** A plan that the person's own key made is drawn on that key. */
  ways?: Ways;
}

/** The short reason in the place of the bar's paid button, in a box of the button's height. The whole reason is in the page. */
export function BarReason({ size, children }: { size: "sm" | "lg"; children: ReactNode }) {
  return (
    <p className={cx(styles.barReason, size === "lg" && styles.barReasonLg)} aria-hidden="true">
      {children}
    </p>
  );
}

/**
 * What the book page puts in its phone bar for each kind of phoneBar. Only "generate" (Generate manga) and "review" (Draw
 * the pages) hold a paid button; the run kinds hold the read button, Stop, or a turned-off button (RunBar).
 */
export function PhoneBarContent(p: PhoneBarContentProps) {
  if (p.kind === "generate") {
    // a refused press of Generate manga shows its line over the live total, which keeps its box: the bar keeps its height
    return (
      <PaidLineSlot>
        {(line) => (
          <>
            <PaidLineCover line={line ?? p.heldLine ?? null}>
              <ChoiceTotals book={p.book} choice={p.choice} limits={p.limits} compact id="choice-total" />
            </PaidLineCover>
            {p.generateButton}
          </>
        )}
      </PaidLineSlot>
    );
  }
  if (!p.edition) return null;
  if (p.kind === "review") {
    const edition = p.edition;
    const on = oneWay(p.ways ?? ONLY_OURS);
    const reason = on === "own" ? null : on === "ours" ? blockRow(p.free?.block ?? null, p.free?.state?.limit, p.free?.now) : on;
    // a refused press of Draw the pages, and a check of one, show their line in place of the status sentence: the bar keeps its height
    return (
      <PaidLineSlot>
        {(line) => (
          <>
            <p className={styles.barStatus} aria-hidden="true">
              {line ? <PaidLineText>{line}</PaidLineText> : p.heldLine ? p.heldLine : stageLine("awaiting_plan_review", edition.pages, edition.page_total || edition.pages.length)}
            </p>
            {reason ? <BarReason size="sm">{reason}</BarReason> : <PlanReviewBarButton key={on} own={on === "own"} pending={p.pending} onApprove={() => p.onApprove(on === "own" ? "own" : "ours")} held={p.held} />}
          </>
        )}
      </PaidLineSlot>
    );
  }
  return <RunBar kind={p.kind} edition={p.edition} state={p.runState ?? "drawing"} readHref={p.readHref} readLabel={p.readLabel} stopping={p.stopping} pending={p.pending} onStop={p.onStop} free={p.free} />;
}
