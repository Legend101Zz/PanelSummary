"use client";

import { useId } from "react";
import type { BookDetail } from "@/lib/api";
import { Checkbox, Meter, NumberField, ProblemIcon, SegmentedControl, formatCount } from "@/components/ui";
import { plural } from "@/lib/words";
import { checkRange, limitState, pdfRange, toggleSection, usageOf, scopeOf, WHOLE_BOOK, type Choice } from "./bookLogic";
import styles from "./Book.module.css";

export interface Limits {
  max_pdf_pages: number;
  max_source_words: number;
}

/**
 * 6A, choose what to draw (#40), in the 2b look: the sections of the PDF as a list of ticked rows (or the whole book, or a
 * range of PDF pages when Contents has one section or looks wrong). It never holds the words of the Generate button;
 * the totals and the button sit beside it (ChoiceTotals).
 */
export function ChooseSections({
  book,
  choice,
  onChange,
  wholeBlocked,
}: {
  book: BookDetail;
  choice: Choice;
  onChange: (c: Choice) => void;
  /** The whole book is over the limit: that option is off, with the reason. */
  wholeBlocked: boolean;
}) {
  const range = choice.mode === "range" ? checkRange(choice.from, choice.to, book.page_count) : null;
  const rangeStarted = choice.from !== "" || choice.to !== "";
  const showHint = !!range && !range.ok && rangeStarted;
  const hintId = useId();

  return (
    <div className={styles.choose}>
      <SegmentedControl
        name="scope-mode"
        legend="What to draw"
        value={choice.mode}
        onChange={(v) => onChange({ ...choice, mode: v as Choice["mode"] })}
        options={[
          { value: "whole", label: "The whole book", disabledReason: wholeBlocked ? "Over the limit" : undefined },
          { value: "sections", label: "Some sections", disabledReason: book.sections.length === 0 ? "No sections found" : undefined },
          { value: "range", label: "PDF pages" },
        ]}
      />

      {choice.mode === "whole" ? (
        <p className={styles.note}>
          The whole book: {formatCount(book.page_count)} PDF pages, {formatCount(book.word_count)} words. To draw one part, choose some sections.
        </p>
      ) : null}

      {choice.mode === "sections" ? (
        <div className={styles.sectionList} role="group" aria-labelledby="sections-legend">
          <p className={`${styles.kick} ${styles.legend}`} id="sections-legend">
            Sections in this PDF
          </p>
          <ul>
            {book.sections.map((s) => (
              <li key={s.id}>
                <Checkbox
                  checked={choice.sectionIds.includes(s.id)}
                  onChange={() => onChange({ ...choice, sectionIds: toggleSection(choice.sectionIds, s.id, book.sections) })}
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
          <p className={styles.soft} style={{ marginTop: 12 }}>
            PanelSummary finds the sections from the size of the headings, so they can be wrong. If they are, choose a range of PDF pages.
          </p>
        </div>
      ) : null}

      {choice.mode === "range" ? (
        <div className={styles.rangeBox}>
          <p className={styles.kick}>A range of PDF pages</p>
          <div className={styles.rangeFields}>
            <NumberField
              label="From PDF page"
              min={1}
              max={book.page_count}
              value={choice.from}
              onChange={(e) => onChange({ ...choice, from: e.target.value })}
              invalid={showHint}
              aria-describedby={showHint ? hintId : undefined}
            />
            <NumberField
              label="To PDF page"
              min={1}
              max={book.page_count}
              value={choice.to}
              onChange={(e) => onChange({ ...choice, to: e.target.value })}
              invalid={showHint}
              aria-describedby={showHint ? hintId : undefined}
              suffix={`of ${formatCount(book.page_count)}`}
            />
          </div>
          {showHint ? (
            // not a live region: the live total (ChoiceTotals) is the one that speaks on this change; the hint is read with
            // the two fields (aria-describedby)
            <p className={styles.rangeHint} id={hintId}>
              {range.hint}
            </p>
          ) : (
            <p className={styles.soft}>Use this when Contents shows one section, or the sections are wrong. The run uses the whole text on these PDF pages.</p>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** "3 sections chosen", "PDF pages 3\u201340" or "The whole book": what the choice holds, beside its total. */
function chosenLine(book: BookDetail, choice: Choice): string {
  if (choice.mode === "whole") return "The whole book";
  if (choice.mode === "sections") return choice.sectionIds.length === 0 ? "No section chosen" : `${plural(choice.sectionIds.length, "section")} chosen`;
  const scope = scopeOf(choice, book.page_count);
  return scope && "pdf_page_from" in scope ? `PDF pages ${pdfRange(scope.pdf_page_from, scope.pdf_page_to)}` : "No PDF pages chosen";
}

/**
 * The live total of a choice, against the limits, in the 2b frame's words: "10,730 of 17,500 words", "3 sections chosen",
 * one sky meter, "6,770 words left under the limit." or "That is N words over the limit. Untick a section to go on."
 * The PDF pages meter stays under it (that limit is real too; the frame has none). `compact` is the phone's bottom bar:
 * the total and its meter only, plus the over sentence when the choice is over a limit.
 */
export function ChoiceTotals({
  book,
  choice,
  limits,
  compact = false,
  id,
}: {
  book: BookDetail;
  choice: Choice;
  limits: Limits | null;
  compact?: boolean;
  /** For the Generate button in the bar to point at (aria-describedby): the totals say why it is off. */
  id?: string;
}) {
  if (!limits) return null;
  const scope = scopeOf(choice, book.page_count);
  const usage = usageOf(book, scope === undefined ? { section_ids: [] } : scope);
  const state = limitState(usage, limits);
  const lessWhat = choice.mode === "sections" ? "Untick a section to go on." : "Choose fewer PDF pages to go on.";
  const overWords = state.overWords > 0 ? `That is ${formatCount(state.overWords)} words over the limit. ${lessWhat}` : null;
  const overPages = state.overPages > 0 ? `That is ${plural(state.overPages, "PDF page")} over the limit. ${lessWhat}` : null;
  const wordsNote =
    scope === undefined
      ? choice.mode === "range"
        ? "Enter a range of PDF pages."
        : "Tick at least one section."
      : (overWords ?? `${formatCount(limits.max_source_words - usage.words)} words left under the limit.`);
  const total = `${usage.estimated ? "About " : ""}${formatCount(usage.words)} of ${formatCount(limits.max_source_words)} words`;
  const head = (
    <div className={compact ? styles.totalRow : styles.totalHead}>
      <p className={styles.totalWords}>{total}</p>
      <p className={styles.totalChosen}>{chosenLine(book, choice)}</p>
    </div>
  );
  if (compact) {
    // one short line, so the bar stays about 150 px tall (the words of what to do are on the page above)
    const over = state.overWords > 0 ? `${formatCount(state.overWords)} words over the limit.` : state.overPages > 0 ? `${plural(state.overPages, "PDF page")} over the limit.` : null;
    return (
      <div className={styles.totalsBar} aria-live="polite" id={id}>
        {head}
        {/* the words are the head above; the meter is the picture of them, so it has no label of its own */}
        <Meter bare className={styles.barMeter} label="Words in this choice" valueText={total} value={usage.words} limit={limits.max_source_words} />
        {over ? (
          <p className={styles.overNote}>
            <ProblemIcon size={18} />
            {over}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className={styles.totals} aria-live="polite">
      <div>
        {head}
        <Meter bare className={styles.wordsMeter} label="Words in this choice" valueText={total} value={usage.words} limit={limits.max_source_words} note={wordsNote} />
      </div>
      <Meter
        label="PDF pages"
        value={usage.pages}
        limit={limits.max_pdf_pages}
        valueText={`${formatCount(usage.pages)} of ${formatCount(limits.max_pdf_pages)}`}
        note={overPages ?? undefined}
      />
    </div>
  );
}

export { WHOLE_BOOK };
