import { useEffect, useRef, type ReactNode } from "react";
import type { EditionDetail, FreeState, Range, RunQueue } from "@/lib/api";
import {
  CHANGE_IN_SETTINGS,
  DRAW_WITH,
  FREE_COSTS_NOTHING,
  FREE_DAY_ENDED,
  FREE_NOT_WORKING,
  FREE_SHORT,
  FREE_SHORT_PART,
  MAKING_CLOSED,
  NEW_MANGA_PUBLIC,
  OUT_OF_INK,
  SEE_MY_SHELF,
  SENT_TO_AI,
  freeBlockWords,
  freeFirstPage,
  freePagesLeft,
  freeUses,
  pagesStay,
  pagesWait,
  plural,
  queueKept,
  queueLine,
  ranOutAfter,
  withOwnKey,
} from "@/lib/words";
import { ClockIcon, Notice, PagesIcon, PauseIcon, PencilIcon, ProblemIcon, Starburst, TextLink, TickMeter, TicketIcon, cx } from "@/components/ui";
import { blockEnds, blockRow, type FreeBlock } from "./freeLogic";
import { RunNote } from "./RunNote";
import styles from "./FreePages.module.css";

/** What the parts of the page know of a member's free pages. The site owner's page has none of it (null). */
export interface FreeView {
  /** The numbers of the account, asked again after each run; null while they are not known: then no sentence has a number. */
  state: FreeState | null;
  /** Why the paid button of this state is not on the page; null: it is. */
  block: FreeBlock | null;
  now: number;
  /** The reason is the answer to a press of the person just now: it is read out. */
  said: boolean;
  /** The person may use a key of their own here (mayUseOwnKey). */
  ownKey?: boolean;
}

/** The words of a reason, with the numbers and the time the page knows. */
export const wordsOf = (b: FreeBlock, v: Pick<FreeView, "state" | "now" | "ownKey">, drawn = 0) =>
  freeBlockWords(b, { left: v.state?.left, limit: v.state?.limit, when: blockEnds(b, v.now), drawn, ownKey: v.ownKey });

// ---- before drawing: the estimate, who pays, what is sent -------------------------------------------------------------------

export interface FreeEstimateProps {
  tab: string;
  /** The free pages it uses at most; null: not known, and row 1 is left out. */
  pages: number | null;
  left: number | null;
  /** The pages the book (or the chosen part) would get with no limit. */
  wants?: Range | null;
  /** The whole book, or a part of it. */
  whole?: boolean;
  /** "2 to 6 min". */
  firstPage?: string | null;
  ownKey?: boolean;
}

/** The estimate of a member: how many free pages, when page 1 comes, and that it costs nothing. No price: there is none. */
export function FreeEstimate({ tab, pages, left, wants = null, whole = true, firstPage = null, ownKey = false }: FreeEstimateProps) {
  const short = pages !== null && wants !== null && Math.round(wants.high) > pages;
  return (
    <section aria-label={tab} className={styles.estimate} data-free-estimate="">
      <span className={styles.tab} aria-hidden="true">
        {tab}
      </span>
      <ul className={styles.rows}>
        {pages !== null ? (
          <li>
            <TicketIcon size={22} />
            <span>
              <b>{freeUses(pages, left)}</b>
              {short ? ` ${whole ? FREE_SHORT : FREE_SHORT_PART}` : null}
            </span>
          </li>
        ) : null}
        {short && ownKey && wants ? (
          <li>
            <PagesIcon size={22} />
            <span>{withOwnKey(wants)}</span>
          </li>
        ) : null}
        {firstPage ? (
          <li>
            <ClockIcon size={22} />
            <span>{freeFirstPage(firstPage)}</span>
          </li>
        ) : null}
      </ul>
      <p className={styles.foot}>{FREE_COSTS_NOTHING}</p>
    </section>
  );
}

/** The longest estimate a member can get, invisible: it holds the box's height while the real one loads and when a sentence is left out. Its numbers are of nothing. */
export function FreeEstimateGhost({ className, ownKey = false }: { className?: string; ownKey?: boolean }) {
  return (
    <div className={className} aria-hidden="true" data-reserve="estimate">
      <FreeEstimate tab="" pages={10} left={null} wants={{ low: 10, high: 20 }} firstPage="0 to 00 min" ownKey={ownKey} />
    </div>
  );
}

/** "Draw with Free pages, 6 of 10 left". The link to the choice is there only when there is a choice (own keys). */
export function WhoPays({ state, ownKey = false }: { state: FreeState | null; ownKey?: boolean }) {
  return (
    <p className={styles.who}>
      <span className={styles.kick}>{DRAW_WITH}</span> <b>{freePagesLeft(state)}</b>
      {ownKey ? (
        <>
          {" "}
          <TextLink href="/settings#model" className={styles.change}>
            {CHANGE_IN_SETTINGS}
          </TextLink>
        </>
      ) : null}
    </p>
  );
}

/**
 * What a member is told before Generate: what is sent to the AI service, and that a new manga is public. For a private book the second
 * sentence is not true: its place stays, so the Keep private switch under the button moves nothing.
 */
export function BeforeGenerate({ isPublic }: { isPublic: boolean }) {
  return (
    <div className={styles.told}>
      <p>{SENT_TO_AI}</p>
      {isPublic ? (
        <p>{NEW_MANGA_PUBLIC}</p>
      ) : (
        <p className={styles.hidden} aria-hidden="true" data-reserve="public-line">
          {NEW_MANGA_PUBLIC}
        </p>
      )}
    </div>
  );
}

// ---- the reason in a button's place ------------------------------------------------------------------------------------------------

const REASON: Record<FreeBlock["code"], { tone: "needs" | "wait"; icon: ReactNode }> = {
  FREE_PAGES_OUT: { tone: "needs", icon: <TicketIcon size={24} /> },
  FREE_DAY_BUDGET: { tone: "needs", icon: <ClockIcon size={24} /> },
  FREE_RUN_TODAY: { tone: "wait", icon: <ClockIcon size={24} /> },
  FREE_AGAIN_TODAY: { tone: "wait", icon: <ClockIcon size={24} /> },
  ONE_RUN: { tone: "wait", icon: <PencilIcon size={24} /> },
  OWN_KEY_TODAY: { tone: "wait", icon: <ClockIcon size={24} /> },
  OWN_KEY_NOT_OPEN: { tone: "wait", icon: <PauseIcon size={24} /> },
  OWN_KEY_NEEDED: { tone: "wait", icon: <PauseIcon size={24} /> },
  CLOSED: { tone: "wait", icon: <PauseIcon size={24} /> },
};
/** A code that this page does not know. */
const OTHER_REASON: (typeof REASON)[FreeBlock["code"]] = { tone: "wait", icon: <PauseIcon size={24} /> };

/**
 * The box that takes the place of a button the person pressed (`said`) takes its focus too: the button is gone, so the focus fell to the page.
 * A focus that is somewhere else stays there. The page moves only for somebody who sees the focus (the keyboard), and only when the box is off the screen.
 */
export function useTakesFocus<T extends HTMLElement = HTMLDivElement>(said: boolean) {
  const box = useRef<T>(null);
  useEffect(() => {
    const el = box.current;
    if (!said || !el || (document.activeElement && document.activeElement !== document.body)) return;
    el.focus({ preventScroll: true });
    if (el.matches(":focus-visible")) el.scrollIntoView({ block: "nearest" });
  }, [said]);
  return box;
}

/** Why there is no paid button here: one box in its place. */
export function FreeReason({ block, view, drawn = 0 }: { block: FreeBlock; view: FreeView; drawn?: number }) {
  const w = wordsOf(block, view, drawn);
  const { tone, icon } = REASON[block.code] ?? OTHER_REASON;
  const box = useTakesFocus(view.said);
  return (
    <Notice boxRef={box} tone={tone} icon={icon} title={w.title} role={view.said ? "alert" : undefined} className={styles.reason}>
      {w.more.length > 0 ? <p>{w.more.join(" ")}</p> : null}
      {w.soft.length > 0 ? <p className={styles.softer}>{w.soft.join(" ")}</p> : null}
      {block.code === "ONE_RUN" ? (
        <TextLink href="/shelf" className={styles.link}>
          {SEE_MY_SHELF}
        </TextLink>
      ) : null}
    </Notice>
  );
}

/**
 * OUT OF INK!: nothing is left to draw with, the person's own pages or the day's shared ones. The burst is decoration: the page's live line
 * says it in words. Nothing here can be pressed, so nothing is orange; the way on is a plain link, or the pages that are drawn.
 */
export function OutOfInk({ block, view, narrow, drawn = 0, ownKey }: { block: FreeBlock; view: FreeView; narrow: boolean; drawn?: number; ownKey?: boolean }) {
  const w = wordsOf(block, { ...view, ownKey: ownKey ?? view.ownKey }, drawn);
  const box = useTakesFocus(view.said);
  return (
    <div ref={box} tabIndex={-1} className={styles.ink} role={view.said ? "alert" : undefined} data-ink={block.code}>
      <Starburst text={OUT_OF_INK} colour="sky" size={narrow ? 38 : 48} width={narrow ? 300 : 380} height={narrow ? 180 : 230} tilt={-6} />
      <p className={styles.inkText}>
        <b>{w.title}</b>
        {w.more.length > 0 ? ` ${w.more.join(" ")}` : null}
      </p>
      {w.soft.length > 0 ? <p className={styles.softer}>{w.soft.join(" ")}</p> : null}
      {drawn > 0 ? <p className={styles.softer}>{pagesStay(drawn, true)}</p> : null}
      {block.code === "FREE_PAGES_OUT" && view.state ? <TickMeter left={view.state.left} limit={view.state.limit} /> : null}
      {drawn > 0 ? null : (
        <TextLink href="/shelf" className={styles.link}>
          {SEE_MY_SHELF}
        </TextLink>
      )}
    </div>
  );
}

// ---- the line -----------------------------------------------------------------------------------------------------------------------------

/** The words of a manga that waits (`mine`: for the person who made it, else for the site owner). Its line changes as the books ahead are drawn: the longest ones stand invisibly in the same place, so nothing under it moves. `staysOpen`: it is drawn from an open tab, so nobody is told that they can close it. */
export function InLine({ queue, stopping = false, mine = true, staysOpen = false }: { queue: RunQueue; stopping?: boolean; mine?: boolean; staysOpen?: boolean }) {
  return (
    <div className={styles.line}>
      <div className={styles.lineSlot}>
        <h2 className={styles.lineHead}>{stopping ? "Stopping" : queueLine(queue, mine)}</h2>
        {[MAKING_CLOSED, queueLine({ ahead: 88, closed: false }, mine)].map((t) => (
          <span key={t} className={cx(styles.lineHead, styles.hidden)} aria-hidden="true" data-reserve="queue-line">
            {t}
          </span>
        ))}
      </div>
      {staysOpen ? null : (
        <p className={cx(styles.lineKept, stopping && styles.hidden)} aria-hidden={stopping || undefined}>
          {queueKept(mine)}
        </p>
      )}
    </div>
  );
}

// ---- a free run that stopped in the middle ---------------------------------------------------------------------------------------------

type StoppedEdition = Pick<EditionDetail, "status" | "provider_stop" | "pages">;
type FreeStop = { kind: "ran-out"; page: number } | { kind: "ink"; block: FreeBlock } | { kind: "day-ended" } | { kind: "not-working" };

/**
 * How a stopped free run shows. null: this run did not stop for a reason of the free pages. OUT OF INK! only while the server still says so
 * (`view.block`): the site may give more pages, and the day ends; then the stop is told as what happened.
 */
export function freeStop(e: StoppedEdition, view: Pick<FreeView, "block"> | null | undefined): FreeStop | null {
  const stop = e.status === "failed" ? e.provider_stop : null;
  if (!stop?.code.startsWith("FREE_")) return null;
  const now = view?.block ?? null;
  if (stop.code === "FREE_PAGES_OUT") {
    const page = Math.max(0, ...e.pages.filter((p) => p.status === "accepted").map((p) => p.page_number));
    return page === 0 && now?.code === "FREE_PAGES_OUT" ? { kind: "ink", block: now } : { kind: "ran-out", page };
  }
  if (stop.code === "FREE_DAY_CAP") return now?.code === "FREE_DAY_BUDGET" || now?.code === "FREE_PAGES_OUT" ? { kind: "ink", block: now } : { kind: "day-ended" };
  return { kind: "not-working" };
}

/** The stop in one sentence: the phone bar's line, and (without its full stop) the page's live line. */
export function freeStopTitle(e: StoppedEdition, view: FreeView | null | undefined): string | null {
  const s = freeStop(e, view);
  if (!s) return null;
  if (s.kind === "ran-out") return ranOutAfter(s.page);
  if (s.kind === "ink") return blockRow(s.block, view?.state?.limit, view?.now);
  return s.kind === "day-ended" ? FREE_DAY_ENDED : FREE_NOT_WORKING.title;
}

/** What stands under the title of a stop: the pages that stay and wait. For `ink` the words are the reason's own (wordsOf). */
export function freeStopRest(stop: FreeStop, edition: Pick<EditionDetail, "pages" | "page_total">): string {
  const count = (s: string) => edition.pages.filter((p) => p.status === s).length;
  const drawn = count("accepted");
  const failed = count("failed");
  if (stop.kind === "ran-out") {
    const waiting = Math.max(edition.page_total, edition.pages.length) - drawn - failed;
    return [pagesStay(drawn, true), failed > 0 ? `${plural(failed, "page")} could not be drawn.` : "", pagesWait(waiting)].filter(Boolean).join(" ");
  }
  if (stop.kind === "not-working") return [pagesStay(drawn), FREE_NOT_WORKING.next].filter(Boolean).join(" ");
  return pagesStay(drawn, true);
}

/** The note says already why the manga cannot go on: no second box says it again. */
export const stopSaysWhy = (s: FreeStop | null, block: FreeBlock | null): boolean =>
  !!s && !!block && ((s.kind === "ran-out" && block.code === "FREE_PAGES_OUT") || (s.kind === "ink" && s.block.code === block.code));

/** The note of a stopped free run: what ran out, what stays and what waits. */
export function FreeStopNote({ stop, edition, view, narrow }: { stop: FreeStop; edition: StoppedEdition & Pick<EditionDetail, "page_total">; view: FreeView; narrow: boolean }) {
  if (stop.kind === "ink") return <OutOfInk block={stop.block} view={view} narrow={narrow} drawn={edition.pages.filter((p) => p.status === "accepted").length} />;
  const rest = freeStopRest(stop, edition);
  if (stop.kind === "ran-out") {
    return (
      <>
        <RunNote icon={<TicketIcon />} title={ranOutAfter(stop.page)} inline>
          {rest}
        </RunNote>
        {view.state ? <TickMeter left={view.state.left} limit={view.state.limit} /> : null}
      </>
    );
  }
  if (stop.kind === "day-ended") {
    return (
      <RunNote icon={<PauseIcon />} title={FREE_DAY_ENDED} inline>
        {rest}
      </RunNote>
    );
  }
  return (
    <RunNote icon={<ProblemIcon />} title={FREE_NOT_WORKING.title} inline>
      {rest}
    </RunNote>
  );
}
