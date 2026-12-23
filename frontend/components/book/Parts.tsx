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
  OWN_KEY,
  ownEstimateLine,
  partLabel,
  partStatusWord,
  preflightLines,
  WHO_DRAWS,
} from "@/lib/words";
import { Button, Card, Checkbox, Notice, PaidButton, TextLink, formatCount } from "@/components/ui";
import { FreeReason, type FreeView } from "./FreePages";
import { continueSelection, pdfRange, toggleSection } from "./bookLogic";
import { newMangaBy, ownDoor } from "./goOn";
import { OwnStart, WhoDraws, type OwnBefore } from "./OwnEstimate";
import { PAIR, type KeyHere } from "@/components/relay/RelayProvider";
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

/** What the card knows of the person's own key. */
export interface OwnNext {
  key: KeyHere;
  refused: FreeRefusal | null;
  /** The way without a key of their own; null when it is not open. */
  instead: OwnBefore["instead"];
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
  own = null,
  ownerChoice = false,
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
  /** `pair`: the model, when the next part is drawn on the person's own key. */
  onContinue: (continueFrom: string, sectionIds: string[], pair?: string | null) => void;
  /** A member's free pages. The next part is a new manga, so the estimate of the chosen sections says whether it can start. Null for the site owner. */
  free?: FreeNext | null;
  /** The next part would be drawn on the person's own key: they chose it, or the part before was (`needs_own_key`). */
  own?: OwnNext | null;
  /** The site owner may choose whose key draws: the card says which. */
  ownerChoice?: boolean;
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
      getPreflight(bookId, { section_ids: key.split(",") }, from ?? undefined)
        .then((p) => live && take() && setEstimate(p))
        .catch(() => live && take() && setEstimate(null));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, key, from]);

  // A member: the last answer of the server stands while the next choice is asked about, so a new choice does not turn the button off and on.
  const [last, setLast] = useState<FreeStart | null | undefined>(undefined);
  const onStart = useRef(free?.onStart);
  onStart.current = free?.onStart;
  useEffect(() => {
    if (!estimate) return;
    setLast(estimate.free);
    onStart.current?.(estimate.free);
  }, [estimate]);
  // on whose key: the person's choice, as long as the server knows an own key for this part; after a part on the own key there is no other
  const must = !!parts.needs_own_key;
  const [known, setKnown] = useState<Preflight | null>(null);
  useEffect(() => {
    if (estimate) setKnown(estimate);
  }, [estimate]);
  const byOwn = own !== null && (must || newMangaBy({ may: true, choice: "own", start: (estimate ?? known)?.own_key }) === "own");
  const door = byOwn ? "open" : free ? freeDoor({ kind: "continue", preflight: estimate, last, chosen: selected.length > 0, scopeKey: key, free: free.state, refused: free.refused ?? null }) : "open";
  const block = typeof door === "object" ? door : null;
  const keyNow = useRef(key);
  keyNow.current = key;
  const askAgain = async () => {
    const take = askEstimate();
    const p = await getPreflight(bookId, { section_ids: key.split(",") }, from ?? undefined);
    if (p && keyNow.current === key && take()) setEstimate(p);
  };
  usePoll(askAgain, FREE_ASK_MS, !!free && selected.length > 0 && mayEnd(byOwn ? (own?.refused?.block ?? null) : block, free.now));
  useComeBack(askAgain, !!free && selected.length > 0 && !pending && !held);

  const lines = estimate ? preflightLines(estimate) : null;
  const checking = door === "wait" && estimate === undefined && selected.length > 0;
  const off = door === "wait" || selected.length === 0 || pending || held || estimate?.within_limits === false;
  const why = pending ? undefined : selected.length === 0 ? "Choose at least one section." : estimate?.within_limits === false ? estimate.blocking_reasons.join(" ") : undefined;
  const heldLine = (
    <p className={`${styles.estimate} ${styles.estimateHold}`} aria-hidden="true" data-reserve="continue-estimate">
      {byOwn ? OWN_KEY.nextHold : free ? `${freeUses(10, null)} ${FREE_COSTS_NOTHING}` : CONTINUE_ESTIMATE_HOLD}
    </p>
  );
  const button = (
    <PaidButton
      key={byOwn ? "own" : "ours"} // another payer is a new button with a new guard; WhoDraws over it says who that is
      again={PAID_AGAIN.continueNext}
      variant="secondary"
      size="md"
      fullWidth={narrow}
      className={styles.go}
      loading={pending}
      accessibleName={pending ? "Continue: starting" : undefined}
      disabled={off || (byOwn && estimate === undefined)}
      why={off && !pending ? why : undefined}
      aria-describedby={held && note ? START_NOTE_ID : checking ? CHECKING_ID : undefined}
      onClick={() => from && onContinue(from, selected, byOwn ? (estimate?.own_key?.pair ?? PAIR) : null)}
    >
      {pending ? "Starting" : continueLabel(titles)}
    </PaidButton>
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
      {must && estimate?.free?.code === "OWN_KEY_NEEDED" ? <p className={styles.lead}>{estimate.free.message}</p> : null}
      {byOwn && estimate && estimate.within_limits !== false ? <p className={styles.estimate}>{ownEstimateLine(estimate)}</p> : null}
      {free && block ? <FreeReason block={block} view={{ ...free, said: free.refused?.block === block }} /> : null}
      {free && !byOwn && estimate && estimate.within_limits !== false && !block ? (
        <p className={styles.estimate}>
          {estimate.free?.pages ? `${freeUses(estimate.free.pages, free.state?.left ?? null)} ` : null}
          {FREE_COSTS_NOTHING}
        </p>
      ) : null}
      {!free && !byOwn && ownerChoice ? <WhoDraws who={WHO_DRAWS.site.title} /> : null}
      {!free && !byOwn && lines && estimate?.within_limits !== false ? (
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
      {byOwn && own ? (
        <OwnStart
          before={{ start: estimate?.own_key, door: ownDoor({ key: own.key, estimate: true, refused: own.refused }), instead: must ? null : own.instead, said: own.refused !== null }}
          view={{ now: free?.now ?? Date.now() }}
          told={null}
          button={button}
          main={false}
        />
      ) : null}
      <div className={styles.actions}>
        {block || byOwn ? null : button}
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
