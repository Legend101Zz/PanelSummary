"use client";

import { useEffect, useId, useRef, useState, type Ref } from "react";
import { ApiError } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { isSiteOwner, useMe } from "@/lib/me";
import { ACCOUNT, KEEP_PRIVATE } from "@/lib/words";
import { NotSaved, isUnauthorized, saveError, saveVisibility } from "@/components/account/saveError";
import { LockIcon, Switch, cx } from "@/components/ui";
import styles from "./KeepPrivate.module.css";

export interface KeepPrivateProps {
  /** `undrawn`: its first page is not drawn, so a public one is seen by nobody else yet. `hasLink`: its secret link is on (the maker alone is told); undefined: nobody has said. */
  book: { id: string; visibility: "public" | "private"; mine: boolean; undrawn?: boolean; hasLink?: boolean };
  /** The server answered: the book is now this. The page follows (the shelf draws a padlock, the page keeps the switch there). */
  onChanged?: (visibility: "public" | "private") => void;
  /** The switch was pressed and is on its way to this; undefined: it has been answered, whatever the answer was. */
  onTurning?: (to: "public" | "private" | undefined) => void;
  /** The server says there is no such book any more (404): the page finds out for itself. */
  onGone?: () => void;
  className?: string;
}

/**
 * The one line under the switch. It says what the state means; when a save was refused, or nobody can tell whether it was saved, that is
 * said in the same line's place. Only that is an alert.
 */
export function keepPrivateLine(on: boolean, error: string | null, onLine: string = KEEP_PRIVATE.on, offLine: string = KEEP_PRIVATE.off): { text: string; alert: boolean } {
  if (error) return { text: error, alert: true };
  return { text: on ? onLine : offLine, alert: false };
}

/**
 * The line's place. In the same grid cell as the line, three invisible copies: the private hint, the public hint and the fixed refusal. The
 * cell is as tall as the tallest of them at this width, so switching and a failed save never move the page, whatever the width. No room is
 * held for "We could not tell whether this was saved...": it is a line longer on a phone, and every private book would show that line empty
 * for a sentence that almost nobody sees. When it comes, after the person's own press, the page may grow by one line. A longer refusal from
 * the server may grow the cell too; nothing is ever cut. The copies are hidden, aria-hidden, hold nothing to press and are marked as a
 * reserve (as the estimate box's copy is).
 */
function LineReserve({ onLine, offLine, linked }: { onLine: string; offLine: string; linked?: readonly string[] }) {
  return (
    <>
      {linked?.map((text) => (
        <span key={text} className={cx(styles.line, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
          <LockIcon size={18} className={styles.lock} />
          {text}
        </span>
      ))}
      <span className={cx(styles.line, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        <LockIcon size={18} className={styles.lock} />
        {onLine}
      </span>
      <span className={cx(styles.line, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        {offLine}
      </span>
      <span className={cx(styles.line, styles.alert, styles.reserve)} aria-hidden="true" data-reserve="keep-private-line">
        {ACCOUNT.saveFailed}
      </span>
    </>
  );
}

export interface KeepPrivateBodyProps {
  lineId: string;
  visibility: "public" | "private";
  error: string | null;
  onLine?: string;
  /** What "off" means now. */
  offLine?: string;
  /** The "off" line that the place is held for: the longer one, for a book whose first page may be drawn while this is open. */
  offReserve?: string;
  /** The two lines of a manga with a secret link: it can be made and ended while this is open, so they have their place too. */
  linked?: readonly string[];
  /** No switch: the person looking can't change it back (the site owner on a member's private book). Only the line. */
  locked?: boolean;
  /** `locked` came while the page was open: the switch leaves its place empty, so nothing moves. */
  held?: boolean;
  lineRef?: Ref<HTMLParagraphElement>;
  className?: string;
  onChoose: (next: "public" | "private") => void;
}

/** What the block draws for one state: the switch, and the line (with its reserve) that the switch is described by. No state of its own. */
export function KeepPrivateBody({ lineId, visibility, error, onLine = KEEP_PRIVATE.on, offLine = KEEP_PRIVATE.off, offReserve = offLine, linked, locked = false, held = false, lineRef, className, onChoose }: KeepPrivateBodyProps) {
  const on = visibility === "private";
  const line = keepPrivateLine(on, error, onLine, offLine);
  return (
    <div className={cx(styles.keep, className)} data-keep-private={visibility}>
      {!locked ? (
        <Switch label={KEEP_PRIVATE.label} checked={on} aria-describedby={lineId} onChange={(e) => onChoose(e.target.checked ? "private" : "public")} />
      ) : held ? (
        <div className={styles.switchRoom} aria-hidden="true" data-reserve="keep-private-switch" />
      ) : null}
      <div className={styles.slot}>
        {/* the key makes the refusal a new element, so a screen reader hears it as it arrives */}
        <p id={lineId} key={line.alert ? "alert" : "hint"} ref={lineRef} tabIndex={locked ? -1 : undefined} className={cx(styles.line, line.alert && styles.alert)} role={line.alert ? "alert" : undefined}>
          {on && !line.alert ? <LockIcon size={18} className={styles.lock} /> : null}
          {line.text}
        </p>
        {locked && !held ? null : <LineReserve onLine={onLine} offLine={offReserve} linked={linked} />}
      </div>
    </div>
  );
}

/**
 * The Keep private switch of a book: off means anyone can find it and read it (once its first page is drawn), on means only its owner sees it (and the
 * site owner). The switch answers at once and sends the choice; a refusal puts it back and says so in one plain line, in the place of the hint.
 * When the answer is lost the book is read again, and the switch shows what it says (saveVisibility). It is
 * shown to those who may edit the book, its owner and the site owner: the pages decide that (bookView), the server decides it again.
 * On a member's book the site owner may only make it private: once it is, there is no switch.
 */
export function KeepPrivate({ book, onChanged, onTurning, onGone, className }: KeepPrivateProps) {
  const lineId = useId();
  const me = useMe();
  const [asked, setAsked] = useState<"public" | "private" | null>(null); // null: what the book says
  useEffect(() => setAsked((a) => (a === book.visibility ? null : a)), [book.visibility]); // the page has caught up with the answer, not only with an older one
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const visibility = asked ?? book.visibility;

  // a book that is not theirs is shown to the site owner alone
  const locked = !book.mine && book.visibility === "private";
  const line = useRef<HTMLParagraphElement>(null);
  // it was not locked when this block came: its place is held, and the focus of the switch that goes is handed to the line
  const [hadSwitch] = useState(!locked);
  const [cameUndrawn] = useState(!!book.undrawn); // its first page may be drawn while this is open: the longer line keeps its place
  const focused = useRef(false);
  useEffect(() => {
    if (locked && focused.current) line.current?.focus({ preventScroll: true });
    focused.current = false;
  }, [locked]);

  async function change(next: "public" | "private") {
    const mine = ++latest.current;
    setAsked(next);
    setError(null);
    onTurning?.(next);
    /** What the server says it is now, after a save that worked and one that did not. */
    const show = (now: "public" | "private") => {
      focused.current = document.activeElement?.getAttribute("aria-describedby") === lineId;
      setAsked(now); // the page may look at the book a while later
      onChanged?.(now);
    };
    try {
      const now = await saveVisibility(book.id, next);
      if (mine === latest.current) show(now);
    } catch (e) {
      if (mine !== latest.current) return;
      if (e instanceof NotSaved) show(e.now as "public" | "private");
      else setAsked(null); // back to what the book said last
      if (isUnauthorized(e)) void me.refresh(); // nobody is signed in any more: the page turns into the reader's view
      if (e instanceof ApiError && e.status === 404) onGone?.();
      setError(saveError(e));
    }
    if (mine === latest.current) onTurning?.(undefined);
  }

  // on their own book the site owner alone may be told that nobody else sees it
  const withLink = isSiteOwner(me) ? KEEP_PRIVATE.onSiteOwnerLink : KEEP_PRIVATE.onLink;
  // a link of a public manga ends with the press that makes it private
  const linked = FEATURES.share && book.visibility === "private" ? book.hasLink : false;
  const onLine = !book.mine ? KEEP_PRIVATE.onMembersBook : linked ? withLink : linked === undefined ? KEEP_PRIVATE.onUnknown : isSiteOwner(me) ? KEEP_PRIVATE.onSiteOwner : KEEP_PRIVATE.on;
  const drawnLine = !book.mine ? KEEP_PRIVATE.offMembersBook : book.hasLink ? KEEP_PRIVATE.offLink : KEEP_PRIVATE.off;
  const undrawnLine = book.mine ? KEEP_PRIVATE.offUndrawn : KEEP_PRIVATE.offUndrawnMembersBook;

  return (
    <KeepPrivateBody
      lineId={lineId}
      visibility={visibility}
      error={error}
      onLine={onLine}
      offLine={book.undrawn ? undrawnLine : drawnLine}
      offReserve={cameUndrawn || book.undrawn ? undrawnLine : drawnLine}
      linked={FEATURES.share && book.mine ? [withLink, KEEP_PRIVATE.offLink] : undefined}
      locked={locked}
      held={hadSwitch}
      lineRef={line}
      className={className}
      onChoose={(next) => void change(next)}
    />
  );
}
