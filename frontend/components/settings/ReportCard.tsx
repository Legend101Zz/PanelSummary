"use client";

import Link from "next/link";
import type { ReportedBook } from "@/lib/api";
import { REPORTS, madeByLine, reasonCounts } from "@/lib/words";
import { Badge, Button, CheckIcon, Disclosure, EyeIcon, LockIcon } from "@/components/ui";
import styles from "./reports.module.css";

/** What the site owner can do with a report. */
export type ReportPress = "hide" | "show" | "close";

/** The notes that stand open; the older ones are folded away. */
const OPEN_NOTES = 3;
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

export interface ReportCardProps {
  report: ReportedBook;
  /** The press that is under way on this one. */
  busy: ReportPress | null;
  /** No press is taken now, on any card. */
  off: boolean;
  /** Why the last press did not work. */
  problem: string;
  onPress: (what: ReportPress, from: HTMLElement) => void;
}

/** A stranger's words: text and nothing else, no link and no markup. */
function Notes({ notes }: { notes: string[] }) {
  return (
    <ul className={styles.notes}>
      {notes.map((note, i) => (
        <li key={i} dir="auto">
          {note}
        </li>
      ))}
    </ul>
  );
}

/** Everything that was reported about one manga, and what can be done about it. One that is closed or hidden needs nothing more, and looks so. */
export function ReportCard({ report, busy, off, problem, onPress }: ReportCardProps) {
  const { open, hidden } = report;
  const notes = [...report.notes].reverse();
  const older = notes.slice(OPEN_NOTES);
  const about = [madeByLine(null, report.owner_handle), REPORTS.last(DAY.format(new Date(report.last_at)))].filter(Boolean).join(" · ");
  const press = (what: ReportPress) => ({ size: "sm", loading: busy === what, disabled: off, onClick: (e: { currentTarget: HTMLElement }) => onPress(what, e.currentTarget) }) as const;
  return (
    <li className={styles.report} data-rest={open ? undefined : ""}>
      <div className={styles.head}>
        <h3 className={styles.name}>
          <Link href={`/books/${report.book_id}`} prefetch={false} className={styles.link}>
            {report.title}
          </Link>
        </h3>
        {hidden ? <Badge icon={<LockIcon />}>{REPORTS.hidden}</Badge> : open ? null : (
          <Badge shape="dashed" icon={<CheckIcon />}>
            {REPORTS.closed}
          </Badge>
        )}
      </div>
      <p className={styles.about}>{about}</p>
      <ul className={styles.reasons}>
        {reasonCounts(report.reasons).map(({ label, count }) => (
          <li key={label}>
            <b>{count}</b> {label}
          </li>
        ))}
      </ul>
      {notes.length ? <Notes notes={notes.slice(0, OPEN_NOTES)} /> : null}
      {older.length ? (
        <Disclosure label={REPORTS.moreNotes(older.length)}>
          <Notes notes={older} />
        </Disclosure>
      ) : null}
      <div className={styles.actions}>
        {hidden ? (
          <Button {...press("show")} iconStart={<EyeIcon size={20} />}>
            {REPORTS.show}
          </Button>
        ) : (
          <Button {...press("hide")} variant="danger" iconStart={<LockIcon size={20} />}>
            {REPORTS.hide}
          </Button>
        )}
        {open ? (
          <Button {...press("close")} iconStart={<CheckIcon size={20} />}>
            {REPORTS.nothingWrong}
          </Button>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className={styles.problem}>
          {problem}
        </p>
      ) : null}
    </li>
  );
}
