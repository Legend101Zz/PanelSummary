"use client";

import Link from "next/link";
import type { BookDetail, BookParts, EditionDetail } from "@/lib/api";
import { plural, formatTokens, readableReason, STAND_INS_NOTE, STAND_INS_TITLE, standInDetail } from "@/lib/words";
import { ChapterLabel, Disclosure, cx } from "@/components/ui";
import { pdfRange, seriesRanges } from "./bookLogic";
import styles from "./Book.module.css";

/** E. Contents: one row for each section, with its PDF pages and, once the plan exists, its manga pages. */
export function Contents({
  bookId,
  book,
  edition,
  parts,
  canSeeSource = true,
}: {
  bookId: string;
  book: BookDetail;
  edition: EditionDetail | null;
  parts?: BookParts | null;
  /** The PDF pages open the source viewer: only for a person who may see the source. For everyone else the row has no PDF words at all. */
  canSeeSource?: boolean;
}) {
  if (book.sections.length === 0) return null;
  const ranges = seriesRanges(parts, edition);
  // The plan names its own section ids (s1, s2 ...). They match the book's section ids when the run drew the whole book.
  return (
    <section className={cx(styles.box, styles.contents)} aria-labelledby="contents-title">
      <div className={styles.contentsHead}>
        <ChapterLabel id="contents-title" className={styles.pagesLabel}>
          Contents
        </ChapterLabel>
        <p className={styles.pagesHint}>{canSeeSource ? "As found in the PDF" : "As found in the book"}</p>
      </div>
      <ol>
        {book.sections.map((s, i) => {
          const r = ranges.get(s.id);
          return (
            <li key={s.id}>
              <span className={styles.contentsNum}>{String(i + 1).padStart(2, "0")}</span>
              <span className={styles.contentsTitle}>{s.title}</span>
              <span className={styles.contentsLinks}>
                {canSeeSource ? (
                  <Link className={styles.contentsLink} href={`/books/${bookId}/source?page=${s.page_start}`}>
                    PDF pages {pdfRange(s.page_start, s.page_end)}
                  </Link>
                ) : null}
                {r ? <span className={styles.contentsManga}>manga pages {pdfRange(r[0], r[1])}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** F. About this adaptation: coverage, the three lists and how it was made. Closed by default; shown after a run. */
export function About({ edition }: { edition: EditionDetail }) {
  const cov = edition.coverage ?? {};
  const claims = new Map((edition.book?.claims ?? []).map((c) => [c.id, c.text]));
  const total = cov.claims_total ?? 0;
  const conveyed = cov.conveyed?.length ?? 0;
  const text = (id: string) => claims.get(id) ?? "A key point of the book";
  // The view a reader gets has no policy and no spend: no model names, no tokens, and no provider words.
  const reduced = edition.reduced === true;
  const policy = edition.policy as Record<string, unknown>;
  const models = [...new Set([policy.understanding_model, policy.plan_model, policy.page_model].filter((m): m is string => typeof m === "string" && m !== ""))];
  const tokens = edition.totals.input_tokens + edition.totals.output_tokens;
  const omitted = cov.omitted_by_plan ?? [];
  const lost = cov.lost_to_failed_pages ?? [];
  const notPlanned = cov.not_planned ?? [];
  const standIns = edition.book?.stand_ins ?? [];
  return (
    <section className={cx(styles.box, styles.about)}>
      <Disclosure label="About this adaptation">
        <div className={styles.aboutBody}>
          {/* the one-line story was under the title before; design B keeps the hero to title, badge and PDF line */}
          {edition.book?.logline ? (
            <>
              <h3>The story in one line</h3>
              <p>{edition.book.logline}</p>
            </>
          ) : null}
          <h3>Coverage</h3>
          {total > 0 ? (
            <p>
              The model marked {conveyed} of the {plural(total, "key point")} as shown on the pages.
            </p>
          ) : (
            <p>Coverage is reported when every page has been attempted.</p>
          )}
          {total > 0 ? (
            <>
              <h3>Left out on purpose</h3>
              {omitted.length ? (
                <ul>
                  {omitted.map((o) => (
                    <li key={o.claim}>
                      <strong>{text(o.claim)}</strong> <span>Reason: {o.reason ? readableReason(o.reason, claims) : "No reason was given."}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className={styles.none}>None.</p>
              )}
              <h3>Lost with the {lost.length === 1 ? "page" : "pages"} that could not be drawn</h3>
              {lost.length ? (
                <ul>
                  {lost.map((id) => (
                    <li key={id}>{text(id)}</li>
                  ))}
                </ul>
              ) : (
                <p className={styles.none}>None. Every page was drawn.</p>
              )}
              <h3>Not planned into any page</h3>
              {notPlanned.length ? (
                <ul>
                  {notPlanned.map((id) => (
                    <li key={id}>{text(id)}</li>
                  ))}
                </ul>
              ) : (
                <p className={styles.none}>None. Every key point was planned into a page or left out with a reason.</p>
              )}
            </>
          ) : null}
          {standIns.length ? (
            <>
              <h3>{STAND_INS_TITLE}</h3>
              <p>{STAND_INS_NOTE}</p>
              <ul>
                {standIns.map((row, i) => (
                  <li key={`${row.type}-${i}`}>
                    <strong>{row.wanted}</strong> <span>({standInDetail(row)})</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3>How it was made</h3>
          {reduced ? (
            <p>A language model read the book, planned the pages and wrote the lettering. The PanelSummary renderer drew each page as SVG. No image-generation model was used.</p>
          ) : (
            <p>
              MiniMax{models.length ? ` (${models.join(", ")})` : ""} read the book, planned the pages and wrote the lettering. The PanelSummary renderer drew each page as SVG. No image-generation model was used.
              {tokens > 0 ? ` ${formatTokens(tokens)} tokens were used.` : ""}
            </p>
          )}
        </div>
      </Disclosure>
    </section>
  );
}
