"use client";

import type { BookDetail } from "@/lib/api";
import { Checkbox, Meter, NumberField, ProblemIcon, SegmentedControl, formatCount } from "@/components/ui";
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
              invalid={!!range && !range.ok && rangeStarted}
            />
            <NumberField
              label="To PDF page"
              min={1}
              max={book.page_count}
              value={choice.to}
              onChange={(e) => onChange({ ...choice, to: e.target.value })}
              invalid={!!range && !range.ok && rangeStarted}
              suffix={`of ${formatCount(book.page_count)}`}
            />
          </div>
          {range && !range.ok && rangeStarted ? (
            <p className={styles.rangeHint} role="status">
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

/** The live total of a choice, against the limits: the words and PDF pages meters, and the over-limit sentence (2b, "the bar turns peach"). */
export function ChoiceTotals({ book, choice, limits }: { book: BookDetail; choice: Choice; limits: Limits | null }) {
  if (!limits) return null;
  const scope = scopeOf(choice, book.page_count);
  const usage = usageOf(book, scope === undefined ? { section_ids: [] } : scope);
  const state = limitState(usage, limits);
  return (
    <div className={styles.totals} aria-live="polite">
      <Meter
        label="Words"
        value={usage.words}
        limit={limits.max_source_words}
        valueText={`${usage.estimated ? "about " : ""}${formatCount(usage.words)} of ${formatCount(limits.max_source_words)}`}
        note={!state.inside && state.overWords > 0 ? `${formatCount(state.overWords)} words over the limit.` : undefined}
      />
      <Meter
        label="PDF pages"
        value={usage.pages}
        limit={limits.max_pdf_pages}
        valueText={`${formatCount(usage.pages)} of ${formatCount(limits.max_pdf_pages)}`}
        note={state.overPages > 0 ? `${formatCount(state.overPages)} pages over the limit.` : undefined}
      />
      {!state.inside && scope !== undefined ? (
        <p className={styles.overNote}>
          <ProblemIcon size={18} />
          This choice is over the limit. Choose less to turn Generate on.
        </p>
      ) : null}
    </div>
  );
}

/** The choice in one line, for the phone's bottom bar: the words against the limit, or what to do next. */
export function choiceLine(book: BookDetail, choice: Choice, limits: Limits | null): string {
  const scope = scopeOf(choice, book.page_count);
  if (scope === undefined) return choice.mode === "range" ? "Enter a range of PDF pages." : "Tick at least one section.";
  const usage = usageOf(book, scope);
  const words = `${usage.estimated ? "About " : ""}${formatCount(usage.words)}`;
  if (!limits) return `${words} words chosen.`;
  if (!limitState(usage, limits).inside) return "Over the limit: choose less.";
  return `${words} of ${formatCount(limits.max_source_words)} words`;
}

export { WHOLE_BOOK };
