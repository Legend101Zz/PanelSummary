"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { closeReport, setHidden, type ReportedBook } from "@/lib/api";
import { useComeBack } from "@/lib/hooks";
import { FEED, REPORTS } from "@/lib/words";
import { anotherModalOpen, mayHaveWorked } from "@/components/account/deleteAccount";
import { usePresence } from "@/components/account/presence";
import { Button, CheckIcon, InfoIcon, RetryIcon, Skeleton } from "@/components/ui";
import { HideDialog } from "./HideDialog";
import { ReportCard, type ReportPress } from "./ReportCard";
import styles from "./reports.module.css";

const SEND: Record<ReportPress, (report: ReportedBook) => Promise<unknown>> = {
  hide: (r) => setHidden(r.book_id, true),
  show: (r) => setHidden(r.book_id, false),
  close: (r) => closeReport(r.book_id, r.last_at),
};
/** What a press that worked changes. */
const DONE: Record<ReportPress, Partial<ReportedBook>> = { hide: { hidden: true, open: false }, show: { hidden: false }, close: { open: false } };
const isDone = (what: ReportPress, now: ReportedBook) => (what === "hide" ? now.hidden : what === "show" ? !now.hidden : !now.open);
/** Which cards stand where, and what they tell. */
const looks = (reports: ReportedBook[] | null | undefined) => JSON.stringify(reports?.map((r) => [r.book_id, r.last_at, r.open, r.hidden]));

/** After the list has changed, or the dialog has closed, no press counts for so long: the second tap of a double one would meet the card that is under the finger then. */
export const HOLD_MS = 600;

export interface ReportsPanelProps {
  /** undefined: on its way; null: it could not be loaded. */
  reports: ReportedBook[] | null | undefined;
  /** Ask for the list again: what came, or null. */
  load: () => Promise<ReportedBook[] | null>;
  /** Change one here, when the list that would show it did not come. */
  change: (bookId: string, now: Partial<ReportedBook>) => void;
  /** The site owner's own handle. */
  handle: string;
}

/** What people reported, for the site owner: the open ones, then those that need nothing more. After each press the list is asked for again, and has the last word. */
export function ReportsPanel({ reports, load, change, handle }: ReportsPanelProps) {
  /** The press that is under way; "held": none, and none is taken. The ref is for a second press before the next draw. */
  const [work, setWork] = useState<{ id: string; what: ReportPress } | "held" | null>(null);
  const underWay = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const free = () => {
    underWay.current = false;
    setWork(null);
  };
  const hold = () => {
    window.clearTimeout(timer.current);
    underWay.current = true;
    setWork("held");
    timer.current = window.setTimeout(free, HOLD_MS);
  };
  useComeBack(async () => {
    if (underWay.current) return;
    const list = await load();
    if (list && !underWay.current && looks(list) !== looks(reports)) hold();
  }, true);

  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  // the button that was pressed goes with its card, so what was done takes the focus, and comes into view. An object: the same words twice are said twice
  const [said, setSaid] = useState<{ text: string; done: boolean } | null>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (said) saidRef.current?.focus();
  }, [said]);

  const [ask, setAsk] = useState<{ report: ReportedBook; from: HTMLElement; open: boolean; nth: number } | null>(null);
  const { mounted, closing } = usePresence(ask?.open === true);
  const closeAsk = () => setAsk((a) => a && { ...a, open: false });

  /** Why it did not work; "" when there is nothing to try again: it worked, the manga is not there any more, or a newer report has to be read first. */
  async function run(report: ReportedBook, what: ReportPress): Promise<string> {
    const { book_id: id, title } = report;
    window.clearTimeout(timer.current);
    underWay.current = true;
    setWork({ id, what });
    setProblem(null);
    setSaid(null);
    let error: unknown = null;
    await SEND[what](report).catch((e: unknown) => (error = e ?? new Error("no reason")));
    const list = await load();
    const now = list?.find((r) => r.book_id === id);
    let text = "";
    if (what === "close" && now?.open && now.last_at !== report.last_at) setSaid({ text: REPORTS.newer, done: false });
    else if (!error || (now && isDone(what, now))) setSaid({ text: REPORTS.did[what](title), done: true });
    else if (list && !now) setSaid({ text: FEED.gone, done: false });
    else text = !list && mayHaveWorked(error) ? REPORTS.unclear : REPORTS.failed;
    if (!error && !list) change(id, DONE[what]);
    // the dialog stays where it is when it did not work, and takes the next press at once
    if (text && what === "hide") free();
    else hold();
    return text;
  }
  const press = async (report: ReportedBook, what: ReportPress, from: HTMLElement) => {
    if (underWay.current) return;
    if (what === "hide") {
      if (!anotherModalOpen(document)) setAsk((a) => ({ report, from, open: true, nth: (a?.nth ?? 0) + 1 }));
      return;
    }
    const text = await run(report, what);
    if (text) setProblem({ id: report.book_id, text });
  };

  const [again, setAgain] = useState(false);
  if (reports === undefined) return <Skeleton shape="block" className={styles.wait} />;
  if (reports === null) {
    const retry = async () => {
      setAgain(true);
      await load();
      setAgain(false);
    };
    return (
      <>
        <p role="status">{REPORTS.loadFailed}</p>
        <div>
          <Button size="sm" iconStart={<RetryIcon size={20} />} loading={again} onClick={() => void retry()}>
            {FEED.retry}
          </Button>
        </div>
      </>
    );
  }
  const parts = [reports.filter((r) => r.open), reports.filter((r) => !r.open)].filter((part) => part.length);
  return (
    <>
      {/* its line is there from the start, so nothing moves when it speaks */}
      {parts.length || said ? (
        <p ref={saidRef} tabIndex={-1} className={styles.said} data-said="">
          {said ? (
            <>
              {said.done ? <CheckIcon size={18} strokeWidth={3} /> : <InfoIcon size={18} />}
              <span>{said.text}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {parts.length ? null : <p>{REPORTS.empty}</p>}
      {parts.map((part) => (
        <ul key={part[0].open ? "open" : "closed"} className={styles.reports}>
          {part.map((r) => (
            <ReportCard
              key={r.book_id}
              report={r}
              busy={work && work !== "held" && work.id === r.book_id ? work.what : null}
              off={work !== null}
              problem={problem?.id === r.book_id ? problem.text : ""}
              onPress={(what, from) => void press(r, what, from)}
            />
          ))}
        </ul>
      ))}
      {ask && mounted
        ? createPortal(
            <HideDialog
              key={ask.nth}
              title={ask.report.title}
              alone={ask.report.owner_handle === null || ask.report.owner_handle === handle}
              onHide={async () => {
                const text = await run(ask.report, "hide");
                if (!text) closeAsk();
                return text;
              }}
              onClose={() => {
                closeAsk();
                hold(); // the second press of a double one lands on the page behind
              }}
              returnFocusTo={ask.from}
              closing={closing}
            />,
            document.body,
          )
        : null}
    </>
  );
}
