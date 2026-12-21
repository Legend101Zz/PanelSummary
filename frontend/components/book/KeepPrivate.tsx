"use client";

import { useId, useRef, useState } from "react";
import { setVisibility } from "@/lib/api";
import { useMe } from "@/lib/me";
import { KEEP_PRIVATE } from "@/lib/words";
import { isUnauthorized, saveError } from "@/components/account/saveError";
import { LockIcon, Switch, cx } from "@/components/ui";
import styles from "./KeepPrivate.module.css";

export interface KeepPrivateProps {
  book: { id: string; visibility: "public" | "private" };
  /** The server answered: the book is now this. The page follows (the shelf draws a padlock, the page keeps the switch there). */
  onChanged?: (visibility: "public" | "private") => void;
  className?: string;
}

/**
 * The one line under the switch. It says what the state means; when a save was refused, the refusal takes the same line's place, so the
 * page keeps its height. Only the refusal is an alert.
 */
export function keepPrivateLine(on: boolean, error: string | null): { text: string; alert: boolean } {
  if (error) return { text: error, alert: true };
  return { text: on ? KEEP_PRIVATE.on : KEEP_PRIVATE.off, alert: false };
}

/**
 * The Keep private switch of a book: off means anyone with the link can read it, on means only its owner sees it (and the
 * site owner). The switch answers at once and sends the choice; a refusal puts it back and says so in one plain line, in the place of the hint. Only the
 * book's owner is shown it: the pages decide that (bookView), the server decides it again.
 */
export function KeepPrivate({ book, onChanged, className }: KeepPrivateProps) {
  const lineId = useId();
  const me = useMe();
  const [asked, setAsked] = useState<"public" | "private" | null>(null); // null: what the book says
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const visibility = asked ?? book.visibility;
  const on = visibility === "private";
  const line = keepPrivateLine(on, error);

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

  return (
    <div className={cx(styles.keep, className)} data-keep-private={visibility}>
      <Switch label={KEEP_PRIVATE.label} checked={on} aria-describedby={lineId} onChange={(e) => void change(e.target.checked ? "private" : "public")} />
      {/* the key makes the refusal a new element, so a screen reader hears it as it arrives */}
      <p id={lineId} key={line.alert ? "alert" : "hint"} className={cx(styles.line, line.alert && styles.alert)} role={line.alert ? "alert" : undefined}>
        {on && !line.alert ? <LockIcon size={18} className={styles.lock} /> : null}
        {line.text}
      </p>
    </div>
  );
}
