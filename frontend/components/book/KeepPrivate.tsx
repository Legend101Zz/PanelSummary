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
 * The Keep private switch of a book: off means anyone with the link can read it, on means only its owner sees it (and the
 * site owner). The switch answers at once and sends the choice; a refusal puts it back and says so in one plain line. Only the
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
      <p id={lineId} className={styles.line}>
        {on ? <LockIcon size={18} className={styles.lock} /> : null}
        {on ? KEEP_PRIVATE.on : KEEP_PRIVATE.off}
      </p>
      {error ? (
        <p className={styles.problem} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
