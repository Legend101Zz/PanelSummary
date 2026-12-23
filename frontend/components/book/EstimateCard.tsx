"use client";

import { Fragment, useRef, type ReactNode } from "react";
import type { BookDetail, EditionScope, Preflight } from "@/lib/api";
import { ESTIMATE_HOLD_BASIS, ESTIMATE_HOLD_LINES, ESTIMATE_PICK, ESTIMATE_TAB, ESTIMATE_TAB_CHOICE, WHOLE_BLOCKED_SOFT, estimateRows, preflightLines, failedReason, isNoTextReason } from "@/lib/words";
import { Button, EstimatePanel, Notice, ProblemIcon, Skeleton, TextLink, UploadIcon, formatCount } from "@/components/ui";
import { drawsLine } from "./bookLogic";
import { START_NOTE_ID, type StartNote } from "./startCheck";
import { RunNote } from "./RunNote";
import { useFlip } from "./flip";
import styles from "./Book.module.css";

/** The detail behind "How the estimate is made": the long basis text from the server, in plain words. */
function basisDetail(basis: string | undefined) {
  const text = (basis ?? "").trim();
  if (!text) return null;
  return <p>{text.replace(/^Pi catalog estimate, not a bill\.\s*/i, "These are estimates, not a bill. ")}</p>;
}

/**
 * A filled estimate of a typical choice, drawn invisibly in the chooser's estimate box so the box is as tall as a filled
 * estimate at every width (the labels wrap differently in the narrow column beside the chooser). It is never read or reached:
 * hidden, aria-hidden, nothing in it takes focus. The words (lib/words.ts) are only the right length; they are not an estimate of anything.
 */
function EstimateGhost() {
  return (
    <div className={styles.ghost} aria-hidden="true" data-reserve="estimate">
      <EstimatePanel
        className={styles.estimate}
        tab={ESTIMATE_TAB_CHOICE}
        rows={estimateRows(ESTIMATE_HOLD_LINES, true)}
        basis={ESTIMATE_HOLD_BASIS}
        detail={<p>-</p>}
      />
    </div>
  );
}

/**
 * 2a and 2b: parsed, not drawn yet. The estimate, the ONE Generate button and, when choosing, the sections beside the
 * totals. `button` is that button (null on a phone while choosing: it sits in the bottom bar). `chooser` is the section
 * list, `totals` the live total of the choice, `toggle` the quiet "Draw only part of the book".
 */
export function EstimateCard({
  book,
  preflight,
  scope,
  limits,
  chooser,
  totals,
  toggle,
  button,
  refusal,
  note = null,
  wholeBlocked,
  chooserOpen,
  keepPrivate,
  mode,
  slideKey,
}: {
  book: BookDetail;
  /** undefined = not asked yet; null = no estimate for this book (the panel is hidden, Generate still works). */
  preflight: Preflight | null | undefined;
  scope: EditionScope | null | undefined;
  limits: { max_pdf_pages: number; max_source_words: number } | null;
  chooser: ReactNode;
  totals: ReactNode;
  toggle: ReactNode;
  button: ReactNode;
  refusal: string | null;
  /** The words of the check after a Generate that got no clear answer, or whose edition is not loaded yet (startCheck.ts). */
  note?: StartNote | null;
  wholeBlocked: boolean;
  chooserOpen: boolean;
  /** The maker's Keep private row: under Generate (the sticky column when choosing, B3BookChoose). */
  keepPrivate?: ReactNode;
  /** What the chooser is on (default: some sections): with nothing chosen, sections say "Pick a section", PDF pages say nothing. */
  mode?: "whole" | "sections" | "range";
  /** What the block under the box slides on (the page builds it once): when it changes, the block slides to its new place. */
  slideKey?: string;
}) {
  // The block under the estimate box (Generate manga, Keep private, the refusal) slides to its new place when the choice changes.
  const slideRef = useRef<HTMLDivElement>(null);
  useFlip(slideRef, slideKey ?? "");

  const l = preflight ? preflightLines(preflight) : null;
  const scoped = scope !== null && scope !== undefined;
  const rows = l ? estimateRows(l, scoped) : [];
  const inside = preflight?.within_limits !== false;

  const content =
    l && inside ? (
      <EstimatePanel
        className={styles.estimate}
        tab={chooserOpen ? ESTIMATE_TAB_CHOICE : ESTIMATE_TAB}
        rows={rows}
        basis={preflight?.estimated_cost_usd.basis_short ?? "Estimates, not a bill."}
        detail={basisDetail(preflight?.estimated_cost_usd.basis)}
      />
    ) : preflight === null ? (
      <p className={styles.note}>There is no estimate for this book, so the time and the cost are known only after the run.</p>
    ) : l && !inside && scoped ? (
      <p className={styles.note}>{preflight?.blocking_reasons.join(" ")}</p>
    ) : preflight === undefined && !(chooserOpen && scope === undefined) ? (
      // the estimate panel's own height, so Generate manga and Keep private do not move when the estimate arrives (in the chooser the
      // invisible copy holds the height, and is the one reserve)
      <div className={styles.estimateHold} aria-hidden="true" data-reserve={chooserOpen ? undefined : "estimate"}>
        <div className={styles.skRows}>
          <Skeleton shape="line" width="60%" height={20} />
          <Skeleton shape="line" width="80%" height={20} />
          <Skeleton shape="line" width="50%" height={20} />
        </div>
      </div>
    ) : chooserOpen && scope === undefined && (mode ?? "sections") === "sections" ? (
      // nothing chosen yet: the box stays, with words and no number
      <p className={styles.estimatePick}>{ESTIMATE_PICK}</p>
    ) : null;
  // The chooser's estimate box is always there, as tall as a filled estimate, so nothing under it moves when a choice is made.
  // Before the chooser it is drawn only when it has something in it (the hold, the estimate or its note).
  const estimate =
    chooserOpen || content ? (
      <div className={chooserOpen ? `${styles.estimateSlot} ${styles.estimateSlotHeld}` : styles.estimateSlot} data-slot="estimate">
        {chooserOpen ? <EstimateGhost /> : null}
        {content}
      </div>
    ) : null;

  const refusalNote = refusal ? (
    <Notice tone="needs" title="Generate did not start." role="alert">
      {refusal}
    </Notice>
  ) : note ? (
    <Notice tone={note.tone} id={START_NOTE_ID}>
      {note.text}
    </Notice>
  ) : null;

  if (!chooserOpen) {
    return (
      <div className={styles.before}>
        {estimate}
        {button}
        {keepPrivate}
        {toggle}
        {refusalNote}
      </div>
    );
  }

  const below: ReactNode[] = [];
  if (button) below.push(<Fragment key="button">{button}</Fragment>);
  if (keepPrivate) below.push(<Fragment key="keep">{keepPrivate}</Fragment>);
  if (wholeBlocked && !scoped)
    below.push(
      <p key="soft" className={styles.soft}>
        {WHOLE_BLOCKED_SOFT.lead}
        <TextLink href="/upload">{WHOLE_BLOCKED_SOFT.add}</TextLink>
        {WHOLE_BLOCKED_SOFT.or}
        <TextLink href="/">{WHOLE_BLOCKED_SOFT.shelf}</TextLink>
        {WHOLE_BLOCKED_SOFT.end}
      </p>,
    );
  if (refusalNote) below.push(<Fragment key="refusal">{refusalNote}</Fragment>);

  return (
    <>
      {wholeBlocked && limits ? (
        <p className={styles.intro}>
          <b>This book is longer than one manga.</b> Choose the sections to draw, up to {formatCount(limits.max_source_words)} words and{" "}
          {formatCount(limits.max_pdf_pages)} PDF pages in all.
        </p>
      ) : null}
      <div className={styles.chooseGrid}>
        <div className={styles.chooseLeft}>{chooser}</div>
        <div className={styles.chooseRight}>
          {totals}
          {estimate}
          {scoped ? <p className={`${styles.drawsLine} ${styles.reveal}`}>{drawsLine(book, scope)}</p> : null}
          {below.length > 0 ? (
            <div ref={slideRef} className={styles.slide} data-slide="below">
              {below}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** 2g, the PDF could not be read: what happened, what to do, and the way to another PDF. Nothing was drawn. */
export function UnreadableCard({ book }: { book: BookDetail }) {
  const reason = failedReason(book.error);
  return (
    <>
      <RunNote role="alert" icon={<ProblemIcon />} title="We couldn’t read this PDF.">
        <p>{reason}</p>
        {isNoTextReason(reason) ? <p>Add a copy where you can select the text, or run this one through a text recognition (OCR) tool first.</p> : null}
      </RunNote>
      <div className={styles.actions}>
        <Button variant="primary" size="lg" href="/upload" iconStart={<UploadIcon size={22} />}>
          Choose another PDF
        </Button>
      </div>
      <p className={styles.soft}>Nothing was drawn, so nothing was spent.</p>
    </>
  );
}
