"use client";

import type { ReactNode } from "react";
import type { BookDetail, EditionDetail, Preflight } from "@/lib/api";
import { isActive } from "@/lib/api";
import { useOperatorHints } from "@/lib/operator";
import {
  BAR_PROVIDER_STOP,
  DRAWING_AGAIN,
  DRAWING_STARTING,
  failedStageLine,
  listNumbers,
  PAID_AGAIN,
  plainReason,
  stoppedLine,
  stoppedNote,
  plural,
  providerStopLines,
  scopeLabel,
  stageLine,
} from "@/lib/words";
import {
  BookIcon,
  Button,
  Disclosure,
  Notice,
  PageFrame,
  PaidButton,
  PauseIcon,
  ProblemIcon,
  ResultLine,
  OUTSIDE_COST,
  RetryIcon,
  Sfx,
  Starburst,
  StepList,
  StopIcon,
  TextLink,
  ToneStrip,
  Tooltip,
  formatDuration,
  formatUsd,
  segmentsFromPages,
} from "@/components/ui";
import { failedStage, firstPageSeconds, pageCounts, queuedDrawKind, runningSeconds, tookSeconds } from "./bookLogic";
import type { BookPageState } from "./pageState";
import type { PhoneBarKind } from "./phoneBar";
import { START_NOTE_ID, type StartNote } from "./startCheck";
import { RunNote } from "./RunNote";
import styles from "./Book.module.css";

export type Pending = "generate" | "cancel" | "resume" | "retry" | "approve" | "redraw" | null;

export const WAIT_FOR_PAGE_1 = "Page 1 comes first. This page updates itself.";

/** The states the run panel draws: every state with an edition, except the plan review. */
export type RunState = Extract<BookPageState, "drawing" | "ready1" | "stopped" | "partial" | "finished" | "run-failed">;

const WORDS = ["zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];
const concurrencyLine = (n: number | null | undefined) => (n && n > 1 ? `${WORDS[n] ?? n} pages are drawn at the same time.` : null);

export interface RunPanelProps {
  bookId: string;
  book: BookDetail;
  edition: EditionDetail;
  state: RunState;
  now: number;
  stopping: boolean;
  pending: Pending;
  readHref: string;
  /** "Start reading", or "Continue from page N" when this browser has a saved place. */
  readLabel: string;
  /** The saved page of this browser (2 or later), or null: then each state names its own read button. */
  lastRead: number | null;
  /** "Your place is saved in this browser only." shown with "Continue from page N". */
  readHint: string | null;
  canRead: boolean;
  /** A phone: while the run is active, the read and stop buttons sit in the bottom bar (RunBar), not here. */
  narrow: boolean;
  /** The estimate before the run, for the result. */
  resultPreflight: Preflight | null;
  /** The estimate that the summary compares the result with has been asked for and has not answered yet: its place is held. */
  resultPending?: boolean;
  actionError: string | null;
  /** A Stop the server did not take: always shown, also while a check holds the page, next to the check's note. */
  stopError?: string | null;
  /** The page is finding out whether a drawing started (startCheck.ts): Resume and Retry are off, and the words of the check show where an action's error shows. */
  held?: boolean;
  note?: StartNote | null;
  pageConcurrency: number | null;
  onStop: () => void;
  onResume: () => void;
  onRetry: () => void;
  /** The maker's Keep private row. In finished it comes right after the read button, before the run summary (B3BookFinishedPhone, B4ShareBook). */
  keepPrivate?: ReactNode;
}

/** The pages drawn, as a picture (the tick strip) and in words. */
function Strip({ edition, total }: { edition: EditionDetail; total: number }) {
  const counts = pageCounts(edition.pages, total);
  return (
    <div className={styles.stripRow}>
      <ToneStrip className={styles.strip} segments={segmentsFromPages(edition.pages, total)} indeterminate={total === 0} legend={false} />
      {total > 0 ? (
        <span className={styles.stripCount}>
          {counts.drawn} of {total} drawn
        </span>
      ) : null}
    </div>
  );
}

/** "the model took too long" from "The model took too long", keeping a name ("MiniMax ...", "PDF ...") as it is. */
function lowerFirst(s: string): string {
  return /^(MiniMax|PanelSummary|PDF|OCR|I)\b/.test(s) || /^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * The page's one polite live region, in words (fix round 1): it exists from the first paint and only its text changes,
 * so "Page 1 is ready." is announced when page 1 arrives. A failure is left to its alert note (one announcement per change);
 * the run panel and the phone bar hold no polite region of their own.
 */
export function runLiveLine(state: RunState | "review", e: EditionDetail, stopping: boolean): string {
  const total = e.page_total || e.pages.length;
  if (state === "review") return stageLine("awaiting_plan_review", e.pages, total);
  if (state === "drawing") return headlineOf(e, total, stopping);
  if (state === "ready1") return stopping ? headlineOf(e, total, stopping) : "Page 1 is ready.";
  if (state === "stopped") {
    if (e.status === "failed" && e.provider_stop) return providerStopLines(e.provider_stop).title;
    if (e.status === "failed") return "";
    return stoppedLine(pageCounts(e.pages, total).drawn, total);
  }
  if (state === "partial" || state === "finished") return stageLine(e.status, e.pages, total);
  return "";
}

/** The headline of a run: what is happening now. */
function headlineOf(e: EditionDetail, total: number, stopping: boolean): string {
  const cov = e.coverage ?? {};
  const keyPointsLeft = (cov.core_not_conveyed?.length ?? 0) || (cov.required_not_planned?.length ?? 0);
  const drawKind = isActive(e.status) ? queuedDrawKind(e) : null;
  if (stopping) return "Stopping after the pages in progress";
  if (drawKind === "again") return DRAWING_AGAIN;
  if (drawKind === "first") return DRAWING_STARTING;
  return stageLine(e.status, e.pages, total, { keyPointsLeftOut: keyPointsLeft });
}

/**
 * The body of a run state (book-page.md section 6): 2c drawing now, 2d page 1 is ready, 2e stopped, 2f finished with pages
 * missing, finished, and the run that failed before a page was drawn. It holds the page's run buttons; the page holds the
 * actions they call. Orange is used once per state, for its main action.
 */
export function RunPanel(p: RunPanelProps) {
  const { edition: e, state } = p;
  // where the key lives is for the person who runs the site
  const hints = useOperatorHints();
  const active = isActive(e.status);
  const total = e.page_total || e.pages.length;
  const counts = pageCounts(e.pages, total);
  const drawn = counts.drawn;
  const page1Ready = e.pages.some((x) => x.page_number === 1 && x.status === "accepted");
  const reviewOn = e.policy?.review_plan === true;
  const cont = p.lastRead !== null && p.lastRead > 1 ? p.readLabel : null;
  const scope = scopeLabel(e.scope, p.book.sections.length);

  // --- buttons --------------------------------------------------------------
  const read = (variant: "primary" | "secondary", label: string, opts: { cta?: boolean; full?: boolean } = {}) => (
    <Button
      key="read"
      variant={variant}
      size="lg"
      href={p.readHref}
      iconStart={<BookIcon size={22} />}
      className={opts.cta ? `${styles.cta} ${styles.momentBtn}` : undefined}
      fullWidth={opts.full}
    >
      {label}
    </Button>
  );
  const stopOff = p.stopping || p.pending === "cancel";
  const stopBtn = (
    <Button key="stop" variant="secondary" size="sm" className={styles.keepSize} iconStart={<StopIcon size={18} />} onClick={p.onStop} disabled={stopOff}>
      {stopOff ? "Stopping" : "Stop drawing"}
    </Button>
  );
  const resumeBtn = (label: string, again: string) => (
    <PaidButton key="resume" again={again} variant="primary" size="lg" iconStart={<RetryIcon size={22} />} onClick={p.onResume} loading={p.pending === "resume"} disabled={p.held}>
      {p.pending === "resume" ? "Resuming" : label}
    </PaidButton>
  );
  const retryBtn = (
    <PaidButton
      key="retry"
      again={PAID_AGAIN.retry}
      variant="secondary"
      size="lg"
      iconStart={<RetryIcon size={22} />}
      onClick={p.onRetry}
      loading={p.pending === "retry"}
      disabled={p.held}
      accessibleName={p.pending === "retry" ? "Retry failed pages: retrying" : undefined}
    >
      {p.pending === "retry" ? "Retrying" : "Retry failed pages"}
    </PaidButton>
  );
  // the server's refusal first; the words of a check only when there is none (a press clears the error before the check begins)
  const stopNotice = p.stopError ? (
    <Notice tone="needs" role="alert">
      {p.stopError}
    </Notice>
  ) : null;
  const actionNotice = (
    <>
      {stopNotice}
      {p.actionError ? (
        <Notice tone="needs" role="alert">
          {p.actionError}
        </Notice>
      ) : p.note ? (
        <Notice tone={p.note.tone} id={START_NOTE_ID}>
          {p.note.text}
        </Notice>
      ) : null}
    </>
  );
  const placeHint = p.readHint && p.canRead ? <p className={styles.soft}>{p.readHint}</p> : null;

  // --- 2c and 2d: the run is going --------------------------------------------
  if (state === "drawing" || state === "ready1") {
    const headline = headlineOf(e, total, p.stopping);
    const fwoosh = e.status === "drawing" && !p.stopping;
    const secs = runningSeconds(e, p.now);
    const notes: ReactNode[] = [];
    if (!e.has_plan && (e.status === "understanding" || e.status === "planning" || e.status === "queued")) {
      notes.push(<p key="n" className={styles.note}>Reading and planning a long book can take 10 minutes or more. This page updates itself, so you can leave it open.</p>);
    } else if (!page1Ready) {
      notes.push(<p key="n" className={styles.note}>{WAIT_FOR_PAGE_1}</p>);
    } else if (state === "drawing") {
      const same = e.status === "drawing" ? concurrencyLine(p.pageConcurrency) : null;
      notes.push(<p key="n" className={styles.note}>{same ? `This page updates itself, so you can leave it open. ${same}` : "This page updates itself, so you can leave it open."}</p>);
    }
    if (counts.failed > 0) {
      notes.push(<p key="f" className={styles.note}>{e.status === "drawing" ? "You can retry failed pages when the rest are drawn." : "Drawing is starting again, and these pages will be tried again."}</p>);
    }
    const time =
      secs !== null ? (
        <p className={styles.soft}>
          Running for {formatDuration(secs)}
          {queuedDrawKind(e) !== "first" && (e.active_seconds ?? 0) > 0 ? " in all" : ""}.
        </p>
      ) : null;
    const keeps = drawn > 0 ? <p className={styles.soft}>{drawn === 1 ? "Stopping keeps the page already drawn." : `Stopping keeps the ${drawn} pages already drawn.`}</p> : null;

    if (state === "ready1") {
      const rest = Math.max(0, total - drawn);
      return (
        <>
          <div className={styles.moment}>
            <Starburst
              text={"PAGE 1\nIS READY!"}
              colour="sun"
              size={p.narrow ? 30 : 36}
              width={p.narrow ? 300 : 360}
              height={p.narrow ? 170 : 210}
              tilt={-5}
              pop
              className={styles.momentStar}
            />
            {!p.narrow && p.canRead ? read("primary", cont ?? "Read it now", { cta: true }) : null}
            {rest > 0 ? <p className={styles.momentNote}>{rest === 1 ? "The other page keeps drawing while you read." : `The other ${rest} pages keep drawing while you read.`}</p> : null}
          </div>
          {actionNotice}
          <div className={styles.progress}>
            <div className={styles.progressHead}>
              <h2 className={styles.progressLine}>{headline}</h2>
              {fwoosh ? <Sfx text="FWOOSH" size={18} /> : null}
            </div>
            <Strip edition={e} total={total} />
            {!p.narrow ? stopBtn : null}
            {notes}
            {placeHint}
          </div>
        </>
      );
    }

    const stepLabels = reviewOn
      ? ["Reading the book", "Planning the pages", "Checking the plan", "Drawing the pages"]
      : ["Reading the book", "Planning the pages", "Drawing the pages"];
    const drawIdx = stepLabels.length - 1;
    let current = 0;
    if (e.status === "planning") current = 1;
    else if (e.status === "drawing") current = drawIdx;
    else if (e.status === "queued") current = e.has_plan ? drawIdx : 0;

    // a phone before page 1: Stop drawing comes first, directly under the hero, so it is in the first screen (also at
    // 390x664) and high above where Resume drawing / Try again appear after a stop. Never in the bar (RunBar).
    const phoneStop = p.narrow && !(page1Ready && p.canRead);
    return (
      <>
        {phoneStop ? <div className={styles.actions}>{stopBtn}</div> : null}
        <div className={styles.panel}>
          {scope ? <p className={styles.kick}>{scope}</p> : null}
          <div className={styles.statusHead}>
            <h2 className={styles.headline}>{headline}</h2>
            {fwoosh ? <Sfx text="FWOOSH" size={p.narrow ? 18 : 22} /> : null}
          </div>
          <StepList className={styles.steps} steps={stepLabels.map((label) => ({ label }))} current={current} />
          <Strip edition={e} total={total} />
          {time}
          {notes}
        </div>
        {actionNotice}
        {!p.narrow ? (
          <div className={styles.actions}>
            {page1Ready && p.canRead ? (
              read("primary", cont ?? "Read the drawn pages")
            ) : (
              <Tooltip text="Available when page 1 is drawn">
                <Button variant="primary" size="lg" disabled>
                  Page 1 not drawn yet
                </Button>
              </Tooltip>
            )}
            {stopBtn}
          </div>
        ) : null}
        {keeps}
        {placeHint}
      </>
    );
  }

  // --- 2e: stopped (by you, by MiniMax, or by an error after pages were drawn) ------------------------------
  if (state === "stopped") {
    const stop = e.status === "failed" ? e.provider_stop : null;
    let note: ReactNode;
    if (stop) {
      const lines = providerStopLines(stop, e.pages.filter((x) => x.status === "pending").length, hints);
      note = (
        // a phone leaves the title out (as the old page did) and the pages kept (the strip under the buttons says them),
        // so Resume drawing is in the first screen and above the place the run bar's buttons held
        <RunNote icon={<PauseIcon />} title={p.narrow ? undefined : `${lines.title}.`} detail={lines.detail} inline>
          {p.narrow ? lines.what : lines.plain} {lines.next}
        </RunNote>
      );
    } else if (e.status === "failed") {
      const stage = failedStage(e);
      const what = stage === "reading" ? "reading the book" : stage === "planning" ? "planning the pages" : "drawing the pages";
      const r = plainReason(e.error, `The model could not finish ${what}.`);
      note = (
        <RunNote role="alert" icon={<ProblemIcon />} title={`${failedStageLine(stage)}.`} detail={r.detail}>
          <p>
            {r.plain} {plural(drawn, "page")} of {total} {drawn === 1 ? "is" : "are"} drawn and kept. Press Resume drawing to try again.
          </p>
        </RunNote>
      );
    } else {
      note = (
        <RunNote icon={<PauseIcon />} title={`${stoppedLine(drawn, total)}.`} inline>
          {stoppedNote(drawn, total)}
        </RunNote>
      );
    }
    const readStopped = cont ?? (drawn === 1 ? "Read the drawn page" : `Read the ${drawn} drawn pages`);
    const took = tookSeconds(e);
    const progress = (
      <>
        {total > 0 ? <Strip edition={e} total={total} /> : null}
        {took !== null && took > 0 ? <p className={styles.soft}>Took {formatDuration(took)}.</p> : null}
      </>
    );
    // a phone keeps its one read button in the bottom bar, which stays after the run (RunBar); the paid one stays here
    const actions = (
      <div className={styles.actions}>
        {resumeBtn("Resume drawing", PAID_AGAIN.resume)}
        {p.canRead && !p.narrow ? read("secondary", readStopped) : null}
      </div>
    );
    // A phone puts the buttons right under the note and the strip under them (as the old page did), so Resume drawing is
    // in the first screen and high above the place the run bar's Read / Stop held a moment before (no paid button lands
    // where a tap meant for Stop goes when the run stops). After a provider stop the buttons come before the note: the
    // note is long, and the bar under it must never cover Resume drawing.
    const buttonsFirst = p.narrow && !!stop;
    return (
      <>
        {buttonsFirst ? actions : null}
        {note}
        {p.narrow ? (buttonsFirst ? null : actions) : progress}
        {p.narrow ? progress : actions}
        {actionNotice}
        {placeHint}
      </>
    );
  }

  // --- 2g: the run failed before a page was drawn -------------------------------------------------------------
  if (state === "run-failed") {
    const stage = failedStage(e);
    const what = stage === "reading" ? "reading the book" : stage === "planning" ? "planning the pages" : "drawing the pages";
    const generic = `The model could not finish ${what}.`;
    const r = plainReason(e.error, generic);
    const known = r.plain !== generic && !!e.error;
    // the frame: "The run failed while planning the pages: MiniMax didn't answer." (the first sentence of the reason;
    // any more of it goes under the title). An unknown reason: the stage only, the raw text behind Technical detail.
    const [first, ...more] = known ? r.plain.split(/(?<=[.!?])\s+/) : [""];
    const title = known ? `The run failed while ${what}: ${lowerFirst(first)}` : `The run failed while ${what}.`;
    return (
      <>
        <RunNote role="alert" icon={<ProblemIcon />} title={title} detail={r.detail}>
          <p>{more.length ? `${more.join(" ")} Then press Try again.` : "Press Try again. If it fails again, wait a few minutes."}</p>
        </RunNote>
        <div className={styles.actions}>{resumeBtn("Try again", PAID_AGAIN.tryAgain)}</div>
        <p className={styles.soft}>No pages were drawn.</p>
        {actionNotice}
      </>
    );
  }

  // --- 2f and finished ----------------------------------------------------------------------------------------
  const failedPages = e.pages.filter((x) => x.status === "failed");
  const missing = e.pages.filter((x) => x.status !== "accepted").map((x) => x.page_number);
  const cov = e.coverage ?? {};
  const keyPointsLeft = (cov.core_not_conveyed?.length ?? 0) || (cov.required_not_planned?.length ?? 0);

  let partialNote: ReactNode = null;
  if (state === "partial") {
    if (missing.length > 0) {
      // "16 of 18 pages are drawn. 2 pages could not be drawn." (the lowercase "could not be drawn" is a test hook)
      const drawnWords = `${drawn.toLocaleString()} of ${plural(total, "page")} ${drawn === 1 ? "is" : "are"} drawn.`;
      const title = failedPages.length > 0 ? `${drawnWords} ${plural(failedPages.length, "page")} could not be drawn.` : drawnWords;
      partialNote = (
        <RunNote icon={<ProblemIcon />} title={title} inline>
          {missing.length === 1 ? `Page ${missing[0]} is missing.` : `Pages ${listNumbers(missing)} are missing.`} The story still reads, with a gap.
        </RunNote>
      );
    } else {
      // every page is drawn, but the page checks left key points out
      partialNote = (
        <RunNote icon={<ProblemIcon />} title="Every page is drawn." inline>
          The page checks left {plural(keyPointsLeft || 1, "key point")} out. See About this adaptation below.
        </RunNote>
      );
    }
  }

  const failures =
    failedPages.length > 0 ? (
      <div className={styles.failures}>
        <Disclosure label={failedPages.length === 1 ? `Why page ${failedPages[0].page_number} is missing` : "Why these pages are missing"}>
          <ul>
            {failedPages.map((pg) => {
              const r = plainReason(pg.error);
              return (
                <li key={pg.page_number} className={styles.failureRow}>
                  <span className={styles.failureThumb}>
                    <PageFrame state="failed" />
                  </span>
                  <div>
                    <TextLink href={`/books/${p.bookId}/read?edition=${e.id}&page=${pg.page_number}`}>Open page {pg.page_number} in the reader</TextLink>
                    <p>{r.plain}</p>
                    {r.detail ? (
                      <Disclosure label="Technical detail">
                        <p className={styles.mono}>{r.detail}</p>
                      </Disclosure>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Disclosure>
      </div>
    ) : null;

  const footnote =
    p.pending === "retry" ? (
      <p className={styles.soft}>Drawing is starting again, and these pages will be tried again.</p>
    ) : state === "partial" ? (
      <p className={styles.soft}>
        {missing.length > 0 ? "Retry failed pages tries the missing pages again. The pages that are drawn stay as they are." : "Retry failed pages tries the run again. The pages that are drawn stay as they are."}
      </p>
    ) : null;

  return (
    <>
      {partialNote}
      {(p.canRead && !p.narrow) || state === "partial" ? (
        // a phone: the read button is in the bottom bar (the orange main action there); Retry failed pages stays here
        <div className={styles.actions}>
          {p.canRead && !p.narrow ? read("primary", p.readLabel) : null}
          {state === "partial" ? retryBtn : null}
        </div>
      ) : null}
      {footnote}
      {actionNotice}
      {placeHint}
      {/* after the line that belongs to "Continue from page N" (the place hint), before the run summary */}
      {state === "finished" ? p.keepPrivate : null}
      <Summary edition={e} total={total} preflight={p.resultPreflight} pending={!!p.resultPending} scope={scope} />
      {failures}
    </>
  );
}

/** The run summary (finished, B3 phone frame): what it took and cost, the pages drawn, and the estimate beside the result. */
function Summary({ edition: e, total, preflight, pending, scope }: { edition: EditionDetail; total: number; preflight: Preflight | null; pending: boolean; scope: string | null }) {
  const took = tookSeconds(e);
  const first = firstPageSeconds(e);
  const cost = e.totals.cost_usd;
  // the view a reader gets carries no spend: no cost line at all (a zero there is not "not recorded")
  const line = e.reduced ? (took !== null ? `Took ${formatDuration(took)}.` : "") : `${took !== null ? `Took ${formatDuration(took)}. ` : ""}${cost > 0 ? `About ${formatUsd(cost)}, an estimate, not a bill.` : "The cost was not recorded."}`;
  const firstText = first ? (first.exact ? `Page 1 was ready after ${formatDuration(first.seconds)}.` : `The first page was drawn after ${formatDuration(first.seconds)}.`) : null;
  const range = preflight?.estimated_minutes.total;
  const costRange = preflight?.estimated_cost_usd;
  const lowS = range ? range.low * 60 : null;
  const highS = range ? range.high * 60 : null;
  return (
    <div className={styles.panel}>
      {scope ? <p className={styles.kick}>{scope}</p> : null}
      {line ? <p className={styles.summaryLine}>{line}</p> : null}
      <Strip edition={e} total={total} />
      {firstText ? <p className={styles.soft}>{firstText}</p> : null}
      {took !== null && lowS !== null && highS !== null && costRange ? (
        <Disclosure label="The estimate and the result">
          <div className={styles.resultPair}>
            <ResultLine
              title={`Took ${formatDuration(took)}`}
              actual={took}
              low={lowS}
              high={highS}
              actualLabel={formatDuration(took)}
              lowLabel={formatDuration(lowS)}
              highLabel={formatDuration(highS)}
            />
            {cost > 0 ? (
              <ResultLine
                title={`About ${formatUsd(cost)}, not a bill`}
                actual={cost}
                low={costRange.low}
                high={costRange.high}
                actualLabel={formatUsd(cost)}
                lowLabel={formatUsd(costRange.low)}
                highLabel={formatUsd(costRange.high)}
                outsideWords={OUTSIDE_COST}
              />
            ) : null}
          </div>
          <p className={styles.soft}>The grey band is the estimate from before the run.</p>
        </Disclosure>
      ) : took !== null && pending ? (
        // the closed comparison is on its way (the estimate is asked for after the page is drawn): its row is held, so nothing below it moves
        <div className={styles.resultHold} aria-hidden="true" data-reserve="result" />
      ) : null}
    </div>
  );
}

/** The kinds of the phone bar that RunBar draws (phoneBar decides which). */
export type RunBarKind = Extract<PhoneBarKind, "before-page-1" | "run" | "read">;

/** The bar's one line after a run: how it ended. */
function barEndLine(state: RunState, e: EditionDetail, total: number, drawn: number): string {
  // the maker's view only: a reduced (reader's) edition carries no provider_stop, and the check here keeps it so
  if (e.status === "failed" && e.provider_stop && !e.reduced) return BAR_PROVIDER_STOP;
  if (e.status === "failed") return `${failedStageLine(failedStage(e))}.`;
  if (state === "stopped") return `${stoppedLine(drawn, total)}.`;
  return `${stageLine(e.status, e.pages, total)}.`;
}

/**
 * The phone's bottom bar while the run is going (carried note 3), and after it while there is something to read: the
 * buttons and one line of status, nothing taller.
 * The PAGE 1 IS READY! burst stays in the page body. Before page 1 the bar holds the line and the turned-off button only:
 * Stop drawing stays in the page body until page 1 is ready (2d), because the bar's place is where "Draw the pages"
 * appears when a plan is ready, and a tap meant for Stop must never land on a paid button.
 * The line is aria-hidden: the page's one live region (runLiveLine) says the same.
 */
export function RunBar({
  kind,
  edition: e,
  state,
  readHref,
  readLabel,
  stopping,
  pending,
  onStop,
}: {
  /** What the bar holds (phoneBar): a run before page 1, a run with page 1 to read, or a run that has ended with pages to read. */
  kind: RunBarKind;
  edition: EditionDetail;
  /** The page's state: after the run (stopped, partial, finished) the line says how it ended and the read button is orange in partial and finished. */
  state: RunState;
  readHref: string;
  readLabel: string;
  stopping: boolean;
  pending: Pending;
  onStop: () => void;
}) {
  const total = e.page_total || e.pages.length;
  const drawn = e.pages.filter((x) => x.status === "accepted").length;
  const stopOff = stopping || pending === "cancel";
  if (kind === "read") {
    // The run has ended. The bar stays (the page shows it while there is something to read), with the same line and the
    // same 44 px row, so its pixels stay the bar's and no body control takes the place of Read or Stop under a finger.
    // It holds ONE free button, the read button, across the whole row; never a paid one (Resume drawing, Try again and
    // Retry failed pages stay in the page body). Orange only where it is the state's main action (partial, finished).
    return (
      <>
        <p className={styles.barStatus} aria-hidden="true">
          {barEndLine(state, e, total, drawn)}
        </p>
        <div className={styles.barActions}>
          <Button variant={state === "partial" || state === "finished" ? "primary" : "secondary"} size="sm" href={readHref}>
            {readLabel}
          </Button>
        </div>
      </>
    );
  }
  const count = total > 0 ? ` ${drawn} of ${total} drawn.` : "";
  const line = stopping ? "Stopping after the pages in progress." : kind === "run" ? `Page 1 is ready.${count}` : `Page 1 comes first.${count}`;
  // the page's bar (Book.module.css .bar) holds these two: the line and the buttons
  return (
    <>
      <p className={styles.barStatus} aria-hidden="true">
        {line}
      </p>
      <div className={styles.barActions}>
        {kind === "run" ? (
          <>
            <Button variant="primary" size="sm" href={readHref}>
              {readLabel}
            </Button>
            <Button variant="secondary" size="sm" onClick={onStop} disabled={stopOff}>
              {stopOff ? "Stopping" : "Stop drawing"}
            </Button>
          </>
        ) : (
          <Button variant="primary" size="sm" disabled>
            Page 1 not drawn yet
          </Button>
        )}
      </div>
    </>
  );
}
