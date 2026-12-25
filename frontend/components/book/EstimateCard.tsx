"use client";

import { Fragment, useRef, type ReactNode } from "react";
import type { BookDetail, EditionScope, Preflight } from "@/lib/api";
import { ESTIMATE_HOLD_BASIS, ESTIMATE_HOLD_LINES, ESTIMATE_PICK, ESTIMATE_TAB, ESTIMATE_TAB_CHOICE, WHOLE_BLOCKED_SOFT, WHO_DRAWS, estimateRows, preflightLines, failedReason, isNoTextReason } from "@/lib/words";
import { Button, EstimatePanel, Notice, ProblemIcon, Skeleton, TextLink, UploadIcon, formatCount } from "@/components/ui";
import { drawsLine } from "./bookLogic";
import { START_NOTE_ID, type StartNote } from "./startCheck";
import { BeforeGenerate, FreeEstimate, FreeEstimateGhost, FreeReason, WhoPays, type FreeView } from "./FreePages";
import type { FreeBlock } from "./freeLogic";
import { OwnEstimate, OwnEstimateGhost, OwnStart, WhoDraws, type OwnBefore } from "./OwnEstimate";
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

/** A member's free pages before a run: what the page knows of them, and whether the server lets a manga start. */
export interface FreeBefore extends FreeView {
  /** "open": Generate is on the page. "wait": the server has not said it yet, and the button's place is held. Else the reason, in its place. */
  door: "open" | "wait" | FreeBlock;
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
  free = null,
  own = null,
  ownerChoice = false,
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
  /** A member's free pages; null for the site owner, whose page has none of these words. */
  free?: FreeBefore | null;
  /** The manga would be drawn on the person's own key. Then the free pages say nothing here, and `free` tells only that this is a member. */
  own?: OwnBefore | null;
  /** The site owner may choose between PanelSummary's key and one of their own: the page says which. */
  ownerChoice?: boolean;
}) {
  // The block under the estimate box (Generate manga, Keep private, the refusal) slides to its new place when the choice changes.
  const slideRef = useRef<HTMLDivElement>(null);
  useFlip(slideRef, slideKey ?? "");

  const l = preflight ? preflightLines(preflight) : null;
  const scoped = scope !== null && scope !== undefined;
  const rows = l ? estimateRows(l, scoped) : [];
  const inside = preflight?.within_limits !== false;

  const holdRows = (
    // the estimate panel's own height, so Generate manga and Keep private do not move when the estimate arrives (in the chooser, and for a
    // member, the invisible copy holds the height, and is the one reserve)
    <div className={styles.estimateHold} aria-hidden="true" data-reserve={chooserOpen || free || own ? undefined : "estimate"}>
      <div className={styles.skRows}>
        <Skeleton shape="line" width="60%" height={20} />
        <Skeleton shape="line" width="80%" height={20} />
        <Skeleton shape="line" width="50%" height={20} />
      </div>
    </div>
  );
  const door = own ? own.door : free?.door;
  // choosing a part starts nothing either while no manga can start
  const shut = typeof door === "object";
  // making is closed: no word promises free pages, so there is no estimate and no line about who pays
  const closed = shut && door.code === "CLOSED";
  const content =
    closed ? null : own && preflight !== undefined && inside ? (
      <OwnEstimate
        tab={chooserOpen ? ESTIMATE_TAB_CHOICE : ESTIMATE_TAB}
        money={own.start ? { low: own.start.low_usd, high: own.start.high_usd } : null}
        pages={preflight?.estimated_manga_pages}
        time={preflight?.estimated_minutes}
        mb={own.start?.data_mb}
      />
    ) : free && !own && preflight !== undefined && inside ? (
      // no estimate (null): it uses no more than the pages that are left, and that is all that is known
      <FreeEstimate
        tab={chooserOpen ? ESTIMATE_TAB_CHOICE : ESTIMATE_TAB}
        pages={preflight?.free?.pages || (free.state?.left ?? null)}
        left={free.state?.left ?? null}
        wants={preflight?.estimated_manga_pages}
        whole={!scoped}
        firstPage={l?.firstPage}
        ownKey={free.ownKey}
      />
    ) : l && inside ? (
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
      holdRows
    ) : chooserOpen && scope === undefined && (mode ?? "sections") === "sections" ? (
      // nothing chosen yet: the box stays, with words and no number
      <p className={styles.estimatePick}>{ESTIMATE_PICK}</p>
    ) : null;
  // The chooser's estimate box is always there, as tall as a filled estimate, so nothing under it moves when a choice is made.
  // Before the chooser it is drawn only when it has something in it (the hold, the estimate or its note). A member's box is held there too:
  // its height does not come from the panel of labels and values that the hold was measured on.
  const heldBox = chooserOpen || ((!!free || !!own) && inside && !closed);
  const estimate =
    chooserOpen || content ? (
      <div className={heldBox ? `${styles.estimateSlot} ${styles.estimateSlotHeld}` : styles.estimateSlot} data-slot="estimate">
        {!heldBox ? null : own ? <OwnEstimateGhost className={styles.ghost} /> : free ? <FreeEstimateGhost className={styles.ghost} ownKey={free.ownKey} /> : <EstimateGhost />}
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

  // A member: who pays, and what is told before Generate, then the button; or the reason in their place. On a phone that is choosing, the
  // button is in the bar (`button` is null) and the words stay here.
  const told = <BeforeGenerate isPublic={book.visibility === "public"} />;
  const start = own ? (
    <OwnStart before={own} view={{ now: free?.now ?? 0 }} told={free ? told : null} button={button} />
  ) : !free ? (
    ownerChoice ? (
      <div className={styles.freeStart}>
        <WhoDraws who={WHO_DRAWS.site.title} />
        {button}
      </div>
    ) : (
      button
    )
  ) : (
    <div className={styles.freeStart}>
      {closed ? null : <WhoPays state={free.state} ownKey={free.ownKey} />}
      {door === "open" ? (
        <>
          {told}
          {button}
        </>
      ) : door === "wait" || door === undefined ? (
        <div className={styles.freeStartHold} aria-hidden="true" data-reserve="generate">
          {told}
          {button ? <span className={styles.ctaHold} /> : null}
        </div>
      ) : typeof door === "object" ? (
        <FreeReason block={door} view={free} />
      ) : null}
    </div>
  );

  if (!chooserOpen) {
    return (
      <div className={styles.before}>
        {estimate}
        {start}
        {keepPrivate}
        {shut ? null : toggle}
        {refusalNote}
      </div>
    );
  }

  const below: ReactNode[] = [];
  if (start) below.push(<Fragment key="button">{start}</Fragment>);
  if (keepPrivate) below.push(<Fragment key="keep">{keepPrivate}</Fragment>);
  if (wholeBlocked && !scoped)
    below.push(
      <p key="soft" className={styles.soft}>
        {WHOLE_BLOCKED_SOFT.lead}
        <TextLink href="/upload">{WHOLE_BLOCKED_SOFT.add}</TextLink>
        {WHOLE_BLOCKED_SOFT.or}
        <TextLink href="/shelf">{WHOLE_BLOCKED_SOFT.shelf}</TextLink>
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
