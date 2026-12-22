"use client";

import { useId, useRef, useState } from "react";
import { setVisibility } from "@/lib/api";
import { isSiteOwner, useMe } from "@/lib/me";
import { ACCOUNT, KEEP_PRIVATE } from "@/lib/words";
import { isUnauthorized, saveError } from "@/components/account/saveError";
import { LockIcon, Switch, cx } from "@/components/ui";
import styles from "./KeepPrivate.module.css";

export interface KeepPrivateProps {
  book: { id: string; visibility: "public" | "private"; mine: boolean };
  /** The server answered: the book is now this. The page follows (the shelf draws a padlock, the page keeps the switch there). */
  onChanged?: (visibility: "public" | "private") => void;
  className?: string;
}

/**
 * The one line under the switch. It says what the state means; when a save was refused, the refusal takes the same line's place, so the
 * page keeps its height. Only the refusal is an alert.
 */
export function keepPrivateLine(on: boolean, error: string | null, onLine: string = KEEP_PRIVATE.on): { text: string; alert: boolean } {
  if (error) return { text: error, alert: true };
  return { text: on ? onLine : KEEP_PRIVATE.off, alert: false };
}

/**
 * The line's place. In the same grid cell as the line, three invisible copies: the private hint, the public hint and the fixed refusal.
 * The cell is as tall as the tallest of them at this width, so switching and a failed save never move the page, whatever the width. A
 * longer refusal from the server may grow the cell; it is never cut. The copies are hidden, aria-hidden, hold nothing to press and are
 * marked as a reserve (as the estimate box's copy is).
 */
function LineReserve({ onLine }: { onLine: string }) {
  return (
    <>
      <span className={cx(styles.line, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        <LockIcon size={18} className={styles.lock} />
        {onLine}
      </span>
      <span className={cx(styles.line, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        {KEEP_PRIVATE.off}
      </span>
      <span className={cx(styles.line, styles.alert, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        {ACCOUNT.saveFailed}
      </span>
    </>
  );
}

/** What the block draws for one state: the switch, and the line (with its reserve) that the switch is described by. No state of its own. */
export function KeepPrivateBody({ lineId, visibility, error, onLine = KEEP_PRIVATE.on, className, onChoose }: { lineId: string; visibility: "public" | "private"; error: string | null; onLine?: string; className?: string; onChoose: (next: "public" | "private") => void }) {
  const on = visibility === "private";
  const line = keepPrivateLine(on, error, onLine);
  return (
    <div className={cx(styles.keep, className)} data-keep-private={visibility}>
      <Switch label={KEEP_PRIVATE.label} checked={on} aria-describedby={lineId} onChange={(e) => onChoose(e.target.checked ? "private" : "public")} />
      <div className={styles.slot}>
        {/* the key makes the refusal a new element, so a screen reader hears it as it arrives */}
        <p id={lineId} key={line.alert ? "alert" : "hint"} className={cx(styles.line, line.alert && styles.alert)} role={line.alert ? "alert" : undefined}>
          {on && !line.alert ? <LockIcon size={18} className={styles.lock} /> : null}
          {line.text}
        </p>
        <LineReserve onLine={onLine} />
      </div>
    </div>
  );
}

/**
 * The Keep private switch of a book: off means anyone with the link can read it, on means only its owner sees it (and the
 * site owner). The switch answers at once and sends the choice; a refusal puts it back and says so in one plain line, in the place of the hint. It is
 * shown to those who may edit the book, its owner and the site owner: the pages decide that (bookView), the server decides it again.
 */
export function KeepPrivate({ book, onChanged, className }: KeepPrivateProps) {
  const lineId = useId();
  const me = useMe();
  const [asked, setAsked] = useState<"public" | "private" | null>(null); // null: what the book says
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const visibility = asked ?? book.visibility;

  async function change(next: "public" | "private") {
    const mine = ++latest.current;
    setAsked(next);
    setError(null);
    try {
      const fresh = await setVisibility(book.id, next);
      if (mine !== latest.current) return;
      setAsked(null);
      onChanged?.(fresh.visibility ?? next);
    } catch (e) {
      if (mine !== latest.current) return;
      setAsked(null); // back to what the book says
      if (isUnauthorized(e)) void me.refresh(); // nobody is signed in any more: the page turns into the reader's view
      setError(saveError(e));
    }
  }

  // a book that is not theirs is shown to the site owner alone; on their own, they alone may be told that nobody else sees it
  const onLine = !book.mine ? KEEP_PRIVATE.onMembersBook : isSiteOwner(me) ? KEEP_PRIVATE.onSiteOwner : KEEP_PRIVATE.on;

  return <KeepPrivateBody lineId={lineId} visibility={visibility} error={error} onLine={onLine} className={className} onChoose={(next) => void change(next)} />;
}
