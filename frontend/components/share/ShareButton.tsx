"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { anotherModalOpen } from "@/components/account/deleteAccount";
import { focusThePage } from "@/components/account/Modal";
import { usePresence } from "@/components/account/presence";
import { Button, ShareIcon, cx, type ButtonProps } from "@/components/ui";
import type { BookAccess } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { SHARE } from "@/lib/words";
import { loadMenu, loadedMenu } from "./menuFile";
import type { ShareSubject } from "./ShareMenu";
import styles from "./ShareButton.module.css";

/** How long the words stand that say that the menu did not come. */
const PROBLEM_MS = 6000;

/**
 * Whether this person can share a manga: a public one everybody, a private one its maker alone. Not one whose first page was never drawn or that the site owner
 * hid: no link opens those. A manga that is read with a secret link has none either; the reader knows that.
 */
export const canShare = (book: Pick<BookAccess, "visibility" | "mine" | "undrawn" | "hidden" | "turning"> | null | undefined): boolean =>
  FEATURES.share && !!book && !book.undrawn && !book.hidden && ((book.turning ?? book.visibility) === "public" || book.mine);

/**
 * The menu for a button: what to do on a press, what loads the menu ahead, and the menu itself. The part and the page of a manga that it shares are those
 * of the press; the manga is as the page around the button has it now.
 */
export function useShare(book: ShareSubject, part: string | null, page?: number, onChange?: () => void) {
  const [state, setState] = useState<"rest" | "loading" | "failed">("rest");
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<{ nth: number; book: ShareSubject; part: string | null; page?: number; from: HTMLElement } | null>(null);
  const { mounted, closing } = usePresence(open);

  useEffect(() => {
    if (state !== "failed") return;
    const timer = window.setTimeout(() => setState("rest"), PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const press = (e: MouseEvent<HTMLElement>) => {
    const from = e.currentTarget;
    const show = () => {
      setState("rest");
      // the person has gone on while it was loaded: to another card, or into another dialog
      if (!from.isConnected || from.closest("[inert]") || anotherModalOpen(document)) return;
      setShown((s) => ({ nth: (s?.nth ?? 0) + 1, book, part, page, from }));
      setOpen(true);
    };
    if (loadedMenu()) return show();
    setState("loading");
    loadMenu().then(show, () => setState("failed"));
  };
  const ahead = () => void loadMenu().catch(() => undefined);
  const Menu = loadedMenu();

  return {
    state,
    press,
    ahead: { onPointerEnter: ahead, onFocus: ahead },
    menu: mounted && shown && Menu ? createPortal(<Menu key={shown.nth} book={book.id === shown.book.id ? book : shown.book} part={shown.part} page={shown.page} onChange={onChange} onClose={() => setOpen(false)} returnFocusTo={shown.from} closing={closing} />, document.body) : null,
  };
}

export interface ShareButtonProps extends Pick<ButtonProps, "size" | "fullWidth"> {
  book: ShareSubject;
  /** The part of the manga (the edition) that the link opens: the one on the screen, once its first page is drawn (partToShare). null: not known, or none. */
  part: string | null;
  /** The page of it that is on the screen, where one is. */
  page?: number;
  /** The menu found or made something that the page around it does not know: read the book again. */
  onChange?: () => void;
  className?: string;
}

/** Opens the share menu. Where there is no room for the word, the place around it takes it away (`--share-word: none`); the name stays. */
export function ShareButton({ book, part, page, onChange, size, fullWidth, className }: ShareButtonProps): ReactNode {
  const { state, press, ahead, menu } = useShare(book, part, page, onChange);
  // The menu can say that the manga is not here any more. It is closed, the button has the focus again, and then the page turns into one without it.
  const root = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const own = root.current;
    return () => {
      if (own?.contains(document.activeElement)) window.setTimeout(() => document.activeElement === document.body && focusThePage());
    };
  }, []);
  return (
    <>
      <span ref={root} className={cx(styles.root, fullWidth && styles.full, className)}>
        <Button size={size} fullWidth={fullWidth} accessibleName={SHARE.share} aria-haspopup="dialog" iconStart={<ShareIcon size={20} />} loading={state === "loading"} onClick={press} {...ahead}>
          <span className={styles.word}>{SHARE.share}</span>
        </Button>
        {state === "failed" ? (
          <span role="alert" className={styles.problem}>
            {SHARE.notLoaded}
          </span>
        ) : null}
      </span>
      {menu}
    </>
  );
}
