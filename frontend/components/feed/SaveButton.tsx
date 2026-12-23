"use client";

import { useEffect, useRef, useState } from "react";
import { useSignIn } from "@/components/account/SignInProvider";
import { BookIcon, BookmarkIcon, Button, Starburst } from "@/components/ui";
import { useReducedMotion } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { dropSave, leaveSave, takeSave } from "@/lib/pendingSave";
import { SAVE } from "@/lib/words";
import { joinSave, sendSave, type SaveEnd } from "./sendSave";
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
  const root = useRef<HTMLDivElement>(null);
  const [ended, setEnded] = useState<{ end: SaveEnd } | null>(null);
  // a dialog lies over the page (the first sign-in asks about the handle): it is told when that has gone
  const told = signIn.over ? null : ended;

  const guest = me.status === "ready" && !me.user;
  // the list can be from a time when somebody was signed in
  const shown = saved && !guest;

  const askToSignIn = (toSave: boolean) => signIn.open(root.current!.querySelector("button"), toSave ? { next, reason: "save", onLeave: (mark) => leaveSave(bookId, mark, Date.now()) } : { next });
  const hear = (has: boolean, end: SaveEnd) => {
    onChange(has);
    setEnded({ end });
    if (end === "refused") void me.refresh();
    // this page did not know that the session has ended: first it does, then it asks. Whoever took a manga off gets a plain sign-in, which saves nothing
    if (end === "signedOut") void me.refresh().then(() => root.current && askToSignIn(!has));
  };
  const put = (to: boolean) => {
    dropSave(); // this press is newer than what waited, when the server did not say on the way back who this is
    setEnded(null);
    onChange(to);
    void sendSave(bookId, to, hear);
  };
  const press = () => (guest ? askToSignIn(true) : put(!shown));

  // nobody has said yet who this is: the press waits for it
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!pressed || me.status === "loading") return;
    setPressed(false);
    press();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pressed, me.status]);

  // pressed on another page or card a moment ago, and still under way
  useEffect(() => {
    const wanted = joinSave(bookId, hear);
    if (wanted !== null) onChange(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  const signedIn = me.status === "ready" && !!me.user;
  useEffect(() => {
    if (signedIn && current && takeSave(Date.now()) === bookId && !saved && !mine) put(true);
    // once for each manga that comes to the screen: what waits is gone after the first
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, current, bookId]);

  useEffect(() => {
    if (!told) return;
    const timer = window.setTimeout(() => setEnded(null), PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [told]);

  if (mine) {
    return (
      <Button href={bookHref} prefetch={false} iconStart={<BookIcon size={20} />}>
        {SAVE.bookPage}
      </Button>
    );
  }
  return (
    <div ref={root}>
      <div className={styles.hold}>
        <Button
          fullWidth
          aria-pressed={shown}
          iconStart={<BookmarkIcon size={20} />}
          className={shown ? styles.saved : styles.save}
          onClick={() => (me.status === "loading" ? setPressed(true) : press())}
        >
          {/* both words, so the button keeps its size */}
          <span className={styles.words}>
            <span data-off={shown ? "" : undefined}>{SAVE.save}</span>
            <span data-off={shown ? undefined : ""}>{SAVE.saved}</span>
          </span>
        </Button>
        {told?.end === "saved" && !reduced ? (
          <span className={styles.burst}>
            <Starburst text={SAVE.burst} colour="sky" size={18} width={120} height={92} tilt={-8} pop />
          </span>
        ) : null}
      </div>
      <p role="status" className="sr-only">
        {told?.end === "saved" || told?.end === "removed" ? SAVE.told[told.end] : ""}
      </p>
      {told?.end === "refused" || told?.end === "unclear" ? (
        <p role="alert" className={styles.problem}>
          {SAVE.told[told.end]}
        </p>
      ) : null}
    </div>
  );
}
