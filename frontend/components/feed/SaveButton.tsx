"use client";

import { useEffect, useState } from "react";
import { useSignIn } from "@/components/account/SignInProvider";
import { BookIcon, BookmarkIcon, Button, Starburst } from "@/components/ui";
import { useReducedMotion } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { leaveSave, takeSave } from "@/lib/pendingSave";
import { SAVE } from "@/lib/words";
import { sendSave, type SaveEnd } from "./sendSave";
import styles from "./SaveButton.module.css";

/** How long the words of a save that did not work stand over the page. */
const PROBLEM_MS = 6000;

export interface SaveButtonProps {
  bookId: string;
  saved: boolean;
  /** Their own manga is on their shelf already: the book page stands in this place. */
  mine: boolean;
  bookHref: string;
  /** The page to come back to from a sign-in. Without it, the address. */
  next?: string;
  /** false: a card that only waits beside the one on the screen. A save that waited for a sign-in is not its to do. */
  current?: boolean;
  /** What to show from now on: at once with the press, and again when the server has the last word. The parent keeps it. */
  onChange: (saved: boolean) => void;
}

/**
 * Keeps a manga on the person's shelf, or takes it off. A guest signs in first; the button of that manga then does the save, once.
 * Where the burst opens is for the place to say (SaveButton.module.css), because a card cuts off what stands outside it. The words of a problem open above
 * the row of buttons, so that row must be `position: relative`.
 */
export function SaveButton({ bookId, saved, mine, bookHref, next, current = true, onChange }: SaveButtonProps) {
  const me = useMe();
  const signIn = useSignIn();
  const reduced = useReducedMotion();
  const [told, setTold] = useState<{ end: SaveEnd } | null>(null);

  const put = (to: boolean) => {
    setTold(null);
    onChange(to);
    void sendSave(bookId, to, (has, end) => {
      onChange(has);
      setTold({ end });
      // the session may have ended: then the next press asks to sign in
      if (end === "refused") void me.refresh();
    });
  };

  const signedIn = me.status === "ready" && !!me.user;
  useEffect(() => {
    if (signedIn && current && takeSave(Date.now()) === bookId && !saved && !mine) put(true);
    // once for each manga that comes to the screen: what waits is gone after the first
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, current, bookId]);

  useEffect(() => {
    if (!told) return;
    const timer = window.setTimeout(() => setTold(null), PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [told]);

  if (mine) {
    return (
      <Button href={bookHref} prefetch={false} iconStart={<BookIcon size={20} />}>
        {SAVE.bookPage}
      </Button>
    );
  }
  const guest = me.status === "ready" && !me.user;
  const problem = told?.end === "refused" || told?.end === "unclear";
  return (
    <div>
      <div className={styles.hold}>
        <Button
          fullWidth
          aria-pressed={saved}
          iconStart={<BookmarkIcon size={20} />}
          className={saved ? styles.saved : styles.save}
          onClick={(e) => {
            if (guest) signIn.open(e.currentTarget, { next, reason: "save", onLeave: () => leaveSave(bookId, Date.now()) });
            else put(!saved);
          }}
        >
          {/* both words, so the button keeps its size */}
          <span className={styles.words}>
            <span data-off={saved ? "" : undefined}>{SAVE.save}</span>
            <span data-off={saved ? undefined : ""}>{SAVE.saved}</span>
          </span>
        </Button>
        {told?.end === "saved" && !reduced ? (
          <span className={styles.burst}>
            <Starburst text={SAVE.burst} colour="sky" size={18} width={120} height={92} tilt={-8} pop />
          </span>
        ) : null}
      </div>
      <p role="status" className="sr-only">
        {told && !problem ? SAVE.told[told.end] : ""}
      </p>
      {told && problem ? (
        <p role="alert" className={styles.problem}>
          {SAVE.told[told.end]}
        </p>
      ) : null}
    </div>
  );
}
