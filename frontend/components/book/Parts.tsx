"use client";

import { useEffect, useState } from "react";
import { getPreflight, type BookParts, type Preflight } from "@/lib/api";
import {
  CONTINUE_CHOOSE,
  CONTINUE_CHOOSE_DONE,
  CONTINUE_CHOOSE_LEGEND,
  CONTINUE_ESTIMATE_HOLD,
  CONTINUE_LEAD,
  CONTINUE_TITLE,
  PAID_AGAIN,
  PARTS_NOTE,
  PARTS_TITLE,
  continueLabel,
  partLabel,
  partStatusWord,
  preflightLines,
} from "@/lib/words";
import { Button, Card, Checkbox, Notice, PaidButton, TextLink, formatCount } from "@/components/ui";
import { continueSelection, pdfRange, toggleSection } from "./bookLogic";
import { START_NOTE_ID, type StartNote } from "./startCheck";
import styles from "./Parts.module.css";

/**
 * The parts of a book as one series (D39): "Part 2 · pages 23–40", each with a link to its own reader.
 * The reader keeps numbering an edition from 1. The series numbers are only on this page.
 */
export function PartsList({ bookId, parts }: { bookId: string; parts: BookParts }) {
  return (
    <Card as="section" className={styles.card}>
      <div className={styles.head}>
        <h2 className={styles.title} id="parts-title">
          {PARTS_TITLE}
        </h2>
        <p className={styles.meta}>{PARTS_NOTE}</p>
      </div>
      <ol className={styles.list} aria-labelledby="parts-title">
        {parts.parts.map((p) => {
          const word = partStatusWord(p.status, p.pages_failed);
          const readable = p.pages_accepted > 0 || p.pages_failed > 0;
          return (
            <li key={p.edition_id} className={styles.row}>
              <div className={styles.what}>
                <span className={styles.label}>{partLabel(p.part, p.first_page_number, p.last_page_number)}</span>
                <span className={styles.sections}>{p.section_titles.length > 0 ? p.section_titles.join(", ") : "The whole book"}</span>
                {word ? <span className={styles.status}>{word}</span> : null}
              </div>
              {readable ? (
                <TextLink href={`/books/${bookId}/read?edition=${p.edition_id}&page=1`} className={styles.read}>
                  Read part {p.part}
                </TextLink>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/**
 * "Continue with the next section" (D39): shown after a finished part when sections remain after it. One button starts the next
 * part with `continue_from`; "Choose other sections" lets the person pick several. It never holds the words of the Generate button.
 */
export function ContinueNext({
  bookId,
  parts,
  pending,
  refusal,
  held = false,
  note = null,
  narrow,
  onContinue,
}: {
  bookId: string;
  parts: BookParts;
  pending: boolean;
  refusal: string | null;
  /** The page is finding out whether a drawing started: the button is off. */
  held?: boolean;
  /** The words of that check (startCheck.ts); they show where the refusal shows. */
  note?: StartNote | null;
  narrow: boolean;
  onContinue: (continueFrom: string, sectionIds: string[]) => void;
}) {
  // the choice belongs to the part it continues: when the page shows a newer part, the next section is chosen again
  const from = parts.continue_from;
  const [picked, setPicked] = useState<{ from: string | null; ids: string[] } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const selected = continueSelection(picked && picked.from === from ? picked.ids : null, parts.remaining);
  const titles = parts.remaining.filter((s) => selected.includes(s.id)).map((s) => s.title);
  const [estimate, setEstimate] = useState<Preflight | null | undefined>(undefined);
  const key = selected.join(",");

  // The estimate of a continuation is the estimate of its scope: the new text only (the prior adds a little reading).
  useEffect(() => {
    if (selected.length === 0) {
      setEstimate(null);
      return;
    }
    let live = true;
    setEstimate(undefined);
    const t = setTimeout(() => {
      // a failed estimate is no estimate (null): the held line then goes, it never stays as a blank
      getPreflight(bookId, { section_ids: key.split(",") })
        .then((p) => live && setEstimate(p))
        .catch(() => live && setEstimate(null));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, key]);

  const lines = estimate ? preflightLines(estimate) : null;
  const off = selected.length === 0 || pending || held || estimate?.within_limits === false;
  const why = pending ? undefined : selected.length === 0 ? "Choose at least one section." : estimate?.within_limits === false ? estimate.blocking_reasons.join(" ") : undefined;
  if (!from) return null;

  return (
    <Card as="section" className={styles.card}>
      <h2 className={styles.title} id="continue-title">
        {CONTINUE_TITLE}
      </h2>
      <p className={styles.lead}>{CONTINUE_LEAD}</p>
      {choosing ? (
        <div className={styles.choose} role="group" aria-label={CONTINUE_CHOOSE_LEGEND}>
          <p className={styles.sub}>{CONTINUE_CHOOSE_LEGEND}</p>
          <ul>
            {parts.remaining.map((s) => (
              <li key={s.id}>
                <Checkbox
                  checked={selected.includes(s.id)}
                  onChange={() => setPicked({ from, ids: toggleSection(selected, s.id, parts.remaining) })}
                  label={
                    <span className={styles.sectionLabel}>
                      <span>{s.title}</span>
                      <span className={styles.sectionPages}>PDF pages {pdfRange(s.page_start, s.page_end)}</span>
                    </span>
                  }
                  extra={`${formatCount(s.word_count)} words`}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className={styles.next}>
          Next: <strong>{titles[0] ?? "no section"}</strong>
          {parts.remaining.length > 1 ? ` (${parts.remaining.length - 1} more after it)` : null}
        </p>
      )}
      {lines && estimate?.within_limits !== false ? (
        <p className={styles.estimate}>
          This part: about {lines.pages}, {lines.cost}, ready in {lines.total}. Estimates, not a bill.
        </p>
      ) : null}
      {estimate?.within_limits === false ? <p className={styles.estimate}>{estimate.blocking_reasons.join(" ")}</p> : null}
      {estimate === undefined && selected.length > 0 ? (
        // the estimate is on its way: its line is held (same words as a typical one, not drawn), so the button below does not move
        <p className={`${styles.estimate} ${styles.estimateHold}`} aria-hidden="true" data-reserve="continue-estimate">
          {CONTINUE_ESTIMATE_HOLD}
        </p>
      ) : null}
      <div className={styles.actions}>
        <PaidButton
          again={PAID_AGAIN.continueNext}
          variant="secondary"
          size="md"
          fullWidth={narrow}
          loading={pending}
          accessibleName={pending ? "Continue: starting" : undefined}
          disabled={off}
          why={off && !pending ? why : undefined}
          aria-describedby={held && note ? START_NOTE_ID : undefined}
          onClick={() => onContinue(from, selected)}
        >
          {pending ? "Starting" : continueLabel(titles)}
        </PaidButton>
        {parts.remaining.length > 1 ? (
          <Button variant="quiet" size="sm" onClick={() => setChoosing((v) => !v)} aria-expanded={choosing}>
            {choosing ? CONTINUE_CHOOSE_DONE : CONTINUE_CHOOSE}
          </Button>
        ) : null}
      </div>
      {refusal ? (
        <Notice tone="needs" title="The next part did not start." role="alert">
          {refusal}
        </Notice>
      ) : note ? (
        <Notice tone={note.tone} id={START_NOTE_ID}>
          {note.text}
        </Notice>
      ) : null}
    </Card>
  );
}
