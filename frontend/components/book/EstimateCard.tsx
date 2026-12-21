"use client";

import { Fragment, useRef, type ReactNode } from "react";
import type { BookDetail, EditionScope, Preflight } from "@/lib/api";
import { ESTIMATE_PICK, preflightLines } from "@/lib/words";
import { Button, EstimatePanel, Notice, ProblemIcon, Skeleton, TextLink, UploadIcon, formatCount } from "@/components/ui";
import { drawsLine } from "./bookLogic";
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
 * hidden, aria-hidden, nothing in it takes focus. The words are only the right length; they are not an estimate of anything.
 */
function EstimateGhost() {
  return (
    <div className={styles.ghost} aria-hidden="true" data-reserve="estimate">
      <EstimatePanel
        className={styles.estimate}
        tab="Estimate for your choice"
        rows={[
          { label: "Manga pages", value: "00 to 00 pages" },
          { label: "Page 1 is ready in", value: "0 to 0 min" },
          { label: "The chosen pages are ready in", value: "0 to 00 min" },
          { label: "Cost (estimate)", value: "0.00 to 0.00" },
        ]}
        basis="Estimate at MiniMax-M3 rates, not a bill."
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
  wholeBlocked,
  chooserOpen,
  keepPrivate,
  mode,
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
  wholeBlocked: boolean;
  chooserOpen: boolean;
  /** The maker's Keep private row: under Generate (the sticky column when choosing, B3BookChoose). */
  keepPrivate?: ReactNode;
  /** What the chooser is on (default: some sections): with nothing chosen, sections say "Pick a section", PDF pages say nothing. */
  mode?: "whole" | "sections" | "range";
}) {
  // The block under the estimate box (Generate manga, Keep private, the refusal) slides to its new place when the choice changes.
  const slideRef = useRef<HTMLDivElement>(null);
  useFlip(slideRef, `${chooserOpen ? "choose" : "before"}|${mode ?? "sections"}|${scope === undefined ? "-" : JSON.stringify(scope)}`);

  const l = preflight ? preflightLines(preflight) : null;
  const scoped = scope !== null && scope !== undefined;
  const rows = l
    ? [
        { label: "Manga pages", value: l.pages },
        { label: "Page 1 is ready in", value: l.firstPage },
        { label: scoped ? "The chosen pages are ready in" : "The whole book is ready in", value: l.total },
        { label: "Cost (estimate)", value: l.cost },
      ]
    : [];
  const inside = preflight?.within_limits !== false;

  const content =
    l && inside ? (
      <EstimatePanel
        className={styles.estimate}
        tab={chooserOpen ? "Estimate for your choice" : "Estimate"}
        rows={rows}
        basis={preflight?.estimated_cost_usd.basis_short ?? "Estimates, not a bill."}
        detail={basisDetail(preflight?.estimated_cost_usd.basis)}
      />
    ) : preflight === null ? (
      <p className={styles.note}>There is no estimate for this book, so the time and the cost are known only after the run.</p>
    ) : l && !inside && scoped ? (
      <p className={styles.note}>{preflight?.blocking_reasons.join(" ")}</p>
    ) : preflight === undefined && !(chooserOpen && scope === undefined) ? (
      // the estimate panel's own height, so Generate manga and Keep private do not move when the estimate arrives
      <div className={styles.estimateHold} aria-hidden="true" data-reserve="estimate">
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
        You can still read the PDF here. <TextLink href="/upload">Add a shorter book</TextLink> or go back to <TextLink href="/">My shelf</TextLink>.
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
  return (
    <>
      <RunNote role="alert" icon={<ProblemIcon />} title="We couldn’t read this PDF.">
        <p>{book.error ?? "The PDF has no text we can select."}</p>
        <p>Add a copy where you can select the text, or run this one through a text recognition (OCR) tool first.</p>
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
