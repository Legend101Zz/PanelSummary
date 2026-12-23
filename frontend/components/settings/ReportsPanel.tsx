"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { closeReport, setHidden, type ReportedBook } from "@/lib/api";
import { FEED, REPORTS } from "@/lib/words";
import { anotherModalOpen, mayHaveWorked } from "@/components/account/deleteAccount";
import { usePresence } from "@/components/account/presence";
import { Button, CheckIcon, RetryIcon, Skeleton } from "@/components/ui";
import { HideDialog } from "./HideDialog";
import { ReportCard, type ReportPress } from "./ReportCard";
import styles from "./reports.module.css";

const SEND: Record<ReportPress, (bookId: string) => Promise<unknown>> = { hide: (id) => setHidden(id, true), show: (id) => setHidden(id, false), close: closeReport };
const isDone = (what: ReportPress, now: ReportedBook) => (what === "hide" ? now.hidden : what === "show" ? !now.hidden : !now.open);

export interface ReportsPanelProps {
  /** undefined: on its way; null: it could not be loaded. */
  reports: ReportedBook[] | null | undefined;
  /** Ask for the list again: what came, or null. */
  load: () => Promise<ReportedBook[] | null>;
  /** The site owner's own handle. */
  handle: string;
}

/** What people reported, for the site owner: the open ones, then those that need nothing more. After each press the list is asked for again, and has the last word. */
export function ReportsPanel({ reports, load, handle }: ReportsPanelProps) {
  const [work, setWork] = useState<{ id: string; what: ReportPress } | null>(null);
  const underWay = useRef(false);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  // the button that was pressed goes with its card, so what was done takes the focus. An object: the same words twice are said twice
  const [said, setSaid] = useState<{ text: string } | null>(null);
  const saidRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (said) saidRef.current?.focus({ preventScroll: true });
  }, [said]);

  const [ask, setAsk] = useState<{ report: ReportedBook; from: HTMLElement; open: boolean; nth: number } | null>(null);
  const { mounted, closing } = usePresence(ask?.open === true);
  const closeAsk = () => setAsk((a) => a && { ...a, open: false });

  /** Why it did not work; "" when it did, or when the manga is not there any more. */
  async function run({ book_id: id, title }: ReportedBook, what: ReportPress): Promise<string> {
    if (underWay.current) return "";
    underWay.current = true;
    setWork({ id, what });
    setProblem(null);
    setSaid(null);
    let error: unknown = null;
    await SEND[what](id).catch((e: unknown) => (error = e ?? new Error("no reason")));
    const list = await load();
    const now = list?.find((r) => r.book_id === id);
    underWay.current = false;
    setWork(null);
    if (!error || (now && isDone(what, now))) setSaid({ text: REPORTS.did[what](title) });
    else if (list && !now) setSaid({ text: FEED.gone });
    else return !list && mayHaveWorked(error) ? REPORTS.unclear : REPORTS.failed;
    return "";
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
              <CheckIcon size={18} strokeWidth={3} />
              <span>{said.text}</span>
            </>
          ) : null}
        </p>
      ) : null}
      {parts.length ? null : <p>{REPORTS.empty}</p>}
      {parts.map((part) => (
        <ul key={part[0].open ? "open" : "closed"} className={styles.reports}>
          {part.map((r) => (
            <ReportCard key={r.book_id} report={r} busy={work?.id === r.book_id ? work.what : null} problem={problem?.id === r.book_id ? problem.text : ""} onPress={(what, from) => void press(r, what, from)} />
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
              onClose={closeAsk}
              returnFocusTo={ask.from}
              closing={closing}
            />,
            document.body,
          )
        : null}
    </>
  );
}
