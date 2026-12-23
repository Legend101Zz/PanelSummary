"use client";

import { useEffect, useRef, useState } from "react";
import { getPreflight, type BookParts, type FreeStart, type Preflight } from "@/lib/api";
import { createInOrder, useComeBack, usePoll } from "@/lib/hooks";
import {
  CONTINUE_CHOOSE,
  CONTINUE_CHOOSE_DONE,
  CONTINUE_CHOOSE_LEGEND,
  CONTINUE_ESTIMATE_HOLD,
  CONTINUE_LEAD,
  CONTINUE_TITLE,
  FREE_CHECKING,
  FREE_COSTS_NOTHING,
  PAID_AGAIN,
  PARTS_NOTE,
  PARTS_TITLE,
  continueLabel,
  freeUses,
  partLabel,
  partStatusWord,
  preflightLines,
} from "@/lib/words";
import { Button, Card, Checkbox, Notice, PaidButton, TextLink, formatCount } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import { continueSelection, pdfRange, toggleSection } from "./bookLogic";
import { FREE_ASK_MS, freeDoor, mayEnd, type FreeBlock, type FreeRefusal } from "./freeLogic";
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

const CHECKING_ID = "continue-checking";

/** What the card knows of a member's free pages. */
export interface FreeNext extends FreeView {
  /** A press it refused. */
  refused?: FreeRefusal | null;
  /** The reason that the run panel over this card says already. */
  shown?: FreeBlock | null;
  /** Each answer of the server about a new manga. */
  onStart?: (free: FreeStart | null | undefined) => void;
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
  free = null,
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
  /** A member's free pages. The next part is a new manga, so the estimate of the chosen sections says whether it can start. Null for the site owner. */
  free?: FreeNext | null;
}) {
  // the choice belongs to the part it continues: when the page shows a newer part, the next section is chosen again
  const from = parts.continue_from;
  const [picked, setPicked] = useState<{ from: string | null; ids: string[] } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const selected = continueSelection(picked && picked.from === from ? picked.ids : null, parts.remaining);
  const titles = parts.remaining.filter((s) => selected.includes(s.id)).map((s) => s.title);
  const [estimate, setEstimate] = useState<Preflight | null | undefined>(undefined);
  const key = selected.join(",");
  const [askEstimate] = useState(createInOrder);

  // The estimate of a continuation is the estimate of its scope: the new text only (the prior adds a little reading).
  useEffect(() => {
    if (selected.length === 0) {
      setEstimate(null);
      return;
    }
    let live = true;
    setEstimate(undefined);
    const t = setTimeout(() => {
      const take = askEstimate();
      // a failed estimate is no estimate (null): the held line then goes, it never stays as a blank
      getPreflight(bookId, { section_ids: key.split(",") })
        .then((p) => live && take() && setEstimate(p))
        .catch(() => live && take() && setEstimate(null));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, key]);

  // A member: the last answer of the server stands while the next choice is asked about, so a new choice does not turn the button off and on.
  const [last, setLast] = useState<FreeStart | null | undefined>(undefined);
  const onStart = useRef(free?.onStart);
  onStart.current = free?.onStart;
  useEffect(() => {
    if (!estimate) return;
    setLast(estimate.free);
    onStart.current?.(estimate.free);
  }, [estimate]);
  const door = free ? freeDoor({ kind: "continue", preflight: estimate, last, chosen: selected.length > 0, scopeKey: key, free: free.state, refused: free.refused ?? null }) : "open";
  const block = typeof door === "object" ? door : null;
  const keyNow = useRef(key);
  keyNow.current = key;
  const askAgain = async () => {
    const take = askEstimate();
    const p = await getPreflight(bookId, { section_ids: key.split(",") });
    if (p && keyNow.current === key && take()) setEstimate(p);
  };
  usePoll(askAgain, FREE_ASK_MS, !!free && selected.length > 0 && mayEnd(block, free.now));
  useComeBack(askAgain, !!free && selected.length > 0 && !pending && !held);

  const lines = estimate ? preflightLines(estimate) : null;
  const checking = door === "wait" && estimate === undefined && selected.length > 0;
  const off = door === "wait" || selected.length === 0 || pending || held || estimate?.within_limits === false;
  const why = pending ? undefined : selected.length === 0 ? "Choose at least one section." : estimate?.within_limits === false ? estimate.blocking_reasons.join(" ") : undefined;
  const heldLine = (
    <p className={`${styles.estimate} ${styles.estimateHold}`} aria-hidden="true" data-reserve="continue-estimate">
      {free ? `${freeUses(10, null)} ${FREE_COSTS_NOTHING}` : CONTINUE_ESTIMATE_HOLD}
    </p>
  );
  if (!from) return null;
  // the panel over this card says the same reason already
  if (block && free?.shown?.code === block.code) return null;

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
      {free && block ? <FreeReason block={block} view={{ ...free, said: free.refused?.block === block }} /> : null}
      {free && estimate && estimate.within_limits !== false && !block ? (
        <p className={styles.estimate}>
          {estimate.free?.pages ? `${freeUses(estimate.free.pages, free.state?.left ?? null)} ` : null}
          {FREE_COSTS_NOTHING}
        </p>
      ) : null}
      {!free && lines && estimate?.within_limits !== false ? (
        <p className={styles.estimate}>
          This part: about {lines.pages}, {lines.cost}, ready in {lines.total}. Estimates, not a bill.
        </p>
      ) : null}
      {estimate?.within_limits === false ? <p className={styles.estimate}>{estimate.blocking_reasons.join(" ")}</p> : null}
      {estimate === undefined && selected.length > 0 ? (
        // the estimate is on its way: its line is held (same words as a typical one, not drawn), so the button below does not move
        // A member's button is off until the first answer: that stands in the held line's place.
        checking ? (
          <div className={styles.estimateSlot}>
            {heldLine}
            <p id={CHECKING_ID} className={styles.estimate}>
              {FREE_CHECKING}
            </p>
          </div>
        ) : (
          heldLine
        )
      ) : null}
      <div className={styles.actions}>
        {block ? null : (
          <PaidButton
            again={PAID_AGAIN.continueNext}
            variant="secondary"
            size="md"
            fullWidth={narrow}
            loading={pending}
            accessibleName={pending ? "Continue: starting" : undefined}
            disabled={off}
            why={off && !pending ? why : undefined}
            aria-describedby={held && note ? START_NOTE_ID : checking ? CHECKING_ID : undefined}
            onClick={() => onContinue(from, selected)}
          >
            {pending ? "Starting" : continueLabel(titles)}
          </PaidButton>
        )}
        {/* the day's budget is about what a choice costs, so another choice may still start; no other reason depends on it */}
        {parts.remaining.length > 1 && (!block || block.code === "FREE_DAY_BUDGET") ? (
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
