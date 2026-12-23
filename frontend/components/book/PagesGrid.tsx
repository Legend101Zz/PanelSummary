"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { loadPage, type EditionDetail, type EditionPageSummary } from "@/lib/api";
import { useNearViewport } from "@/lib/hooks";
import { FREE_REDRAW, OWN_KEY, PAID_AGAIN } from "@/lib/words";
import { SvgPage } from "@/components/SvgPage";
import { ChapterLabel, PageFrame, PaidButton, PaidLineSlot, PaidLineText, Sfx, Skeleton, Switch, cx, motifs } from "@/components/ui";
import type { FreeView } from "./FreePages";
import { groupBySection, mangaRanges, pdfRange } from "./bookLogic";
import { blockRow } from "./freeLogic";
import { asWaiting, type BookPageState } from "./pageState";
import styles from "./Book.module.css";

function usePageSvg(editionId: string, page: EditionPageSummary) {
  const [svg, setSvg] = useState<string | null>(null);
  const [ref, near] = useNearViewport<HTMLLIElement>("400px");
  const accepted = page.status === "accepted";
  useEffect(() => {
    if (!accepted || !near || svg) return;
    let live = true;
    loadPage(editionId, page.page_number)
      .then((p) => live && p.svg && setSvg(p.svg))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [accepted, near, svg, editionId, page.page_number]);
  return { ref, svg };
}

const hrefFor = (bookId: string, editionId: string, n: number) => `/books/${bookId}/read?edition=${editionId}&page=${n}`;
const two = (n: number) => String(n).padStart(2, "0");

/**
 * One page slot (book-page.md section 3): a drawn page is a link "Read from page N"; the page drawing now is a sky slot with
 * FWOOSH; a page not drawn yet is a dashed slot; a page that could not be drawn is a torn, hatched slot with "?!". It still
 * opens the page in the reader, which says why and offers Retry failed pages.
 */
function PageCell({ bookId, editionId, page }: { bookId: string; editionId: string; page: EditionPageSummary }) {
  const { ref, svg } = usePageSvg(editionId, page);
  const n = page.page_number;
  const drawn = page.status === "accepted";
  const failed = page.status === "failed";
  const drawing = page.status === "drawing";

  if (drawn) {
    return (
      <li ref={ref} className={styles.cell}>
        <Link href={hrefFor(bookId, editionId, n)} className={styles.cellLink} aria-label={`Read from page ${n}`}>
          {svg ? (
            <PageFrame state="drawn" variant="thumbnail">
              <SvgPage svg={svg} decorative />
            </PageFrame>
          ) : (
            <Skeleton shape="cover" />
          )}
        </Link>
        <span className={styles.cellNum} aria-hidden="true">
          {two(n)}
        </span>
      </li>
    );
  }
  if (failed) {
    return (
      <li ref={ref} className={styles.cell}>
        <Link href={hrefFor(bookId, editionId, n)} className={styles.cellLink} aria-label={`Page ${n}, could not be drawn`}>
          <span className={cx(styles.slot, styles.slotFailed, motifs.hatch)} aria-hidden="true">
            <span className={styles.slotWords}>
              <span className={styles.slotHuh}>?!</span>
              Could not be drawn
            </span>
          </span>
        </Link>
        <span className={styles.cellNum} aria-hidden="true">
          {two(n)}
        </span>
      </li>
    );
  }
  return (
    <li ref={ref} className={styles.cell}>
      {drawing ? (
        <span className={cx(styles.slot, styles.slotDrawing, motifs.tone)} role="img" aria-label={`Page ${n}, drawing now`}>
          <span className={cx(motifs.burst, styles.slotBurst)} aria-hidden="true" />
          <span className={styles.slotWords} aria-hidden="true">
            <Sfx text="FWOOSH" size={16} />
            Drawing now
          </span>
        </span>
      ) : (
        <span className={cx(styles.slot, styles.slotWaiting)} role="img" aria-label={`Page ${n}, not drawn yet`} />
      )}
      <span className={cx(styles.cellNum, styles.cellNumSoft)} aria-hidden="true">
        {two(n)}
      </span>
    </li>
  );
}

export function BeatRow({
  bookId,
  editionId,
  page,
  canRedraw,
  redrawing,
  onRedraw,
  held = false,
  free = null,
  on = "ours",
}: {
  bookId: string;
  editionId: string;
  page: EditionPageSummary;
  canRedraw: boolean;
  redrawing: boolean;
  onRedraw: (n: number) => void;
  /** The page is finding out whether a drawing started (startCheck.ts): the button is off. */
  held?: boolean;
  /** A member's free pages: what one more drawing uses, or why there is none (`block`). Null for the site owner. */
  free?: FreeView | null;
  /** On whose key one more drawing goes, or the sentence that says why there is none (goOn.ts, oneWay). */
  on?: string;
}) {
  const own = on === "own";
  const noRedraw = own ? null : on !== "ours" ? on : blockRow(free?.block ?? null, free?.state?.limit, free?.now);
  const { ref, svg } = usePageSvg(editionId, page);
  const n = page.page_number;
  const drawn = page.status === "accepted";
  const failed = page.status === "failed";
  const state = drawn ? "drawn" : failed ? "failed" : page.status === "drawing" ? "drawing" : "waiting";
  const thumb =
    drawn && !svg ? (
      <Skeleton shape="cover" />
    ) : (
      <PageFrame state={state} variant="thumbnail">
        {drawn && svg ? <SvgPage svg={svg} decorative /> : null}
      </PageFrame>
    );
  return (
    <li ref={ref} className={styles.beatRow}>
      <div className={styles.beatThumb}>
        {drawn || failed ? (
          <Link href={hrefFor(bookId, editionId, n)} className={styles.cellLink} aria-label={drawn ? `Read from page ${n}` : `Page ${n}, could not be drawn`}>
            {thumb}
          </Link>
        ) : (
          thumb
        )}
        <span className={cx(styles.cellNum, !drawn && styles.cellNumSoft)} aria-hidden="true">
          {two(n)}
        </span>
      </div>
      <div className={styles.beatBody}>
        <p>{page.beat || "No beat was recorded for this page."}</p>
        {!drawn && !failed ? <p className={styles.beatState}>{page.status === "drawing" ? "Drawing now." : "Not drawn yet."}</p> : null}
        {failed ? <p className={styles.beatState}>This page could not be drawn.</p> : null}
        {drawn && canRedraw && noRedraw ? (
          <p className={styles.beatState}>{noRedraw}</p>
        ) : drawn && canRedraw ? (
          <div className={styles.redraw}>
            {/* a refused press shows its line in the note's place; the note comes back when the line clears */}
            <PaidLineSlot>
              {(line) => (
                <>
                  {/* the note says who pays, and that line covers it: so the button says it too, and another payer is a new button with a new guard */}
                  <PaidButton key={own ? "own" : "ours"} again={PAID_AGAIN.redraw} variant="secondary" size="sm" onClick={() => onRedraw(n)} loading={redrawing} disabled={held} accessibleName={`Draw page ${n} again${own ? " with my key" : ""}`}>
                    {redrawing ? "Drawing again" : own ? OWN_KEY.redrawOwn : "Draw this page again"}
                  </PaidButton>
                  {line ? <PaidLineText>{line}</PaidLineText> : <span className={styles.redrawNote}>{own ? OWN_KEY.redraw : free ? FREE_REDRAW : "About $0.02 (estimate)"}</span>}
                </>
              )}
            </PaidLineSlot>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** The hint beside the Pages label, per state (book-page.md section 3). */
function hintOf(state: BookPageState, drawn: number, total: number): string {
  switch (state) {
    case "drawing":
      return "Pages appear here as they are drawn. Pick one to start reading there.";
    case "ready1":
      return "Pages appear here as they are drawn.";
    case "queued":
      return drawn > 0 ? `${drawn} of ${total} drawn. Pick one to start reading there.` : "";
    case "partial":
    case "stopped":
      return `${drawn} of ${total} drawn. Pick one to start reading there.`;
    case "finished":
      return "Pick one to start reading there.";
    case "review":
      return "The plan of the pages. They are drawn when you start the drawing.";
    default:
      return drawn > 0 ? `${drawn} of ${total} drawn.` : "";
  }
}

/** D. The Pages section: the slashed "18 Pages" label, a hint, and the grid. "Show page beats" turns it into a list with one beat for each page. */
export function PagesGrid({
  bookId,
  edition: given,
  state,
  sectionTitles,
  canRedraw,
  redrawing,
  onRedraw,
  held = false,
  showBeats = true,
  defaultBeats = false,
  free = null,
  redrawOn,
}: {
  bookId: string;
  edition: EditionDetail;
  state: BookPageState;
  sectionTitles: Record<string, string>;
  canRedraw: boolean;
  redrawing: number | null;
  onRedraw: (n: number) => void;
  /** The page is finding out whether a drawing started (startCheck.ts): every Draw this page again is off. */
  held?: boolean;
  /** The "Show page beats" switch: a reader of someone else's book has no use for the plan's beats. */
  showBeats?: boolean;
  /** The beat list is shown from the start (the tests render it so). */
  defaultBeats?: boolean;
  /** A member's free pages, for Draw this page again. Null for the site owner. */
  free?: FreeView | null;
  /** On whose key Draw this page again goes, or why it does not (goOn.ts, oneWay). */
  redrawOn?: string;
}) {
  const [beats, setBeats] = useState(defaultBeats);
  const edition = state === "queued" ? asWaiting(given) : given;
  const total = edition.page_total || edition.pages.length;
  if (edition.pages.length === 0) return null;
  const drawn = edition.pages.filter((p) => p.status === "accepted").length;
  const ranges = mangaRanges(edition.pages);
  // a free manga can stop before a page is drawn: then there is none to pick
  const hint = free && state === "stopped" && drawn === 0 ? `${drawn} of ${total} drawn.` : hintOf(state, drawn, total);
  return (
    <section className={styles.pages} aria-labelledby="pages-title">
      <div className={styles.pagesHead}>
        <ChapterLabel number={String(total)} id="pages-title" className={styles.pagesLabel}>
          Pages
        </ChapterLabel>
        {hint ? <p className={styles.pagesHint}>{hint}</p> : null}
        {showBeats ? (
          <div className={styles.beatSwitch}>
            <Switch label="Show page beats" checked={beats} onChange={(e) => setBeats(e.target.checked)} />
          </div>
        ) : null}
      </div>
      {!beats || !showBeats ? (
        <ol className={styles.grid}>
          {edition.pages.map((p) => (
            <PageCell key={p.page_number} bookId={bookId} editionId={edition.id} page={p} />
          ))}
        </ol>
      ) : (
        <div className={styles.beats}>
          {groupBySection(edition.pages).map((g) => {
            const r = ranges.get(g.section_id);
            return (
              <section key={`${g.section_id}-${g.pages[0].page_number}`} aria-label={sectionTitles[g.section_id] ?? "Pages"}>
                <h3 className={styles.beatSection}>
                  {sectionTitles[g.section_id] ?? "Pages"}
                  {r ? <span> manga pages {pdfRange(r[0], r[1])}</span> : null}
                </h3>
                <ol className={styles.beatList2}>
                  {g.pages.map((p) => (
                    <BeatRow key={p.page_number} bookId={bookId} editionId={edition.id} page={p} canRedraw={canRedraw} redrawing={redrawing === p.page_number} onRedraw={onRedraw} held={held} free={free} on={redrawOn} />
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
