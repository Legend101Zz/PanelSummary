"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { CloseIcon, IconButton, cx } from "@/components/ui";
import { inertTheRest, keepTabInside, lockScroll } from "./modalBehind";
import styles from "./Modal.module.css";

/**
 * Where focus goes when a dialog is left with no opener to go back to: the page's <main> (made focusable without joining the Tab order,
 * with no ring: nobody pressed it). Done before the dialog is hidden from a screen reader, so a hidden element never holds focus.
 * A page that does not take the focus (hidden, inert) never blurs: then the tabindex and the outline are undone at once.
 */
export function focusThePage(): void {
  const page = document.getElementById("main") ?? document.querySelector<HTMLElement>("main");
  if (!page) return;
  const own = page.hasAttribute("tabindex");
  const outline = page.style.outline;
  const undo = () => {
    if (!own) page.removeAttribute("tabindex");
    page.style.outline = outline;
  };
  if (!own) page.setAttribute("tabindex", "-1");
  page.style.outline = "none";
  page.addEventListener("blur", undo, { once: true });
  page.focus({ preventScroll: true });
  if (document.activeElement !== page) {
    page.removeEventListener("blur", undo);
    undo();
  }
}

export interface ModalProps {
  /** The dialog's name for a screen reader. */
  label: string;
  /** The id of the text a screen reader reads with the name. */
  describedBy?: string;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
  /**
   * The dialog is leaving (its exit is playing). The page is live again, scrolling and focus are back where they were, and the dialog
   * takes no click, key or submit, and a screen reader skips it. Turning it false again makes the same dialog the live one.
   */
  closing?: boolean;
  /** Something is being taken away and cannot be stopped: Escape and the scrim do nothing and the Close button is off (it keeps its focus, as Button does). */
  busy?: boolean;
  /** 600 px on a desktop, with no room around the children: they bring a head of their own, as high as the Close button in it, and the part that scrolls under it. */
  wide?: boolean;
  children: ReactNode;
}

/**
 * The modal of the accounts dialogs (frames B4SignIn and B4SignInPhone): a centred dialog from 821 px, a bottom sheet at 820 px and below (CSS only).
 * One modal: the page behind does not scroll and is inert, Esc and the scrim close it, Tab stays inside, and focus goes back
 * to the control that opened it. When `closing` turns true all of that is undone at once and the dialog plays its exit (Modal.module.css);
 * when it turns false again, it is all done again. What stands in it is the children; `Modal.module.css` has the classes for a title, a text and a small line.
 */
export function Modal({ label, describedBy, onClose, returnFocusTo = null, closing = false, busy = false, wide = false, children }: ModalProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = busy ? () => undefined : onClose;
  const returnRef = useRef(returnFocusTo);
  returnRef.current = returnFocusTo;

  // While the dialog is live: from the moment it is leaving (or gone) the cleanup gives the page back. A layout effect, so it lands in the
  // commit that marks the dialog as leaving, whatever closed it (a key, a click, a route change, a request that came back).
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer || closing) return;
    const unlock = lockScroll();
    const live = inertTheRest(layer);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      unlock();
      live();
      const back = returnRef.current;
      if (back && back.isConnected) back.focus({ preventScroll: true });
      else if (dialogRef.current?.contains(document.activeElement)) focusThePage();
    };
  }, [closing]);

  /** A dialog that is leaving takes no close (the scrim and the Close button cannot be reached either), and none while it is busy. */
  const close = () => {
    if (!closing && !busy) onClose();
  };

  return (
    <div ref={layerRef}>
      <div className={styles.scrim} aria-hidden="true" data-closing={closing ? "" : undefined} onClick={close} />
      <section
        ref={dialogRef}
        className={cx(styles.dialog, wide && styles.wide)}
        role="dialog"
        aria-modal={closing ? undefined : true}
        data-account-modal=""
        data-closing={closing ? "" : undefined}
        aria-hidden={closing ? true : undefined}
        inert={closing}
        aria-label={label}
        aria-describedby={describedBy}
        tabIndex={-1}
        onKeyDown={closing ? undefined : keepTabInside}
      >
        <span aria-hidden="true" className={styles.handle} />
        <IconButton label="Close" icon={<CloseIcon size={20} strokeWidth={2.4} />} className={styles.close} aria-disabled={busy || undefined} onClick={close} />
        <div className={styles.body}>{children}</div>
      </section>
    </div>
  );
}
