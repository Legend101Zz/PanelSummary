"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { signInUrl } from "@/lib/api";
import { SIGN_IN } from "@/lib/words";
import { CloseIcon, IconButton, Starburst } from "@/components/ui";
import { GoogleButton } from "./GoogleButton";
import styles from "./SignInDialog.module.css";

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
/** The controls Tab can reach in the dialog, in order. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
}

/** Keep the page still behind the dialog; a scroll bar that goes away leaves its width as padding. Returns the undo. */
function lockScroll(): () => void {
  const html = document.documentElement;
  const gap = window.innerWidth - html.clientWidth;
  const before = { overflow: html.style.overflow, pad: html.style.paddingRight };
  html.style.overflow = "hidden";
  if (gap > 0) html.style.paddingRight = `${gap}px`;
  return () => {
    html.style.overflow = before.overflow;
    html.style.paddingRight = before.pad;
  };
}

/** Make everything else in <body> inert (no Tab, no screen reader), except `layer`. Returns the undo. */
function inertTheRest(layer: HTMLElement): () => void {
  const done: HTMLElement[] = [];
  for (const el of Array.from(document.body.children)) {
    if (!(el instanceof HTMLElement) || el === layer || el.hasAttribute("inert")) continue;
    if (["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(el.tagName)) continue;
    el.setAttribute("inert", "");
    done.push(el);
  }
  return () => done.forEach((el) => el.removeAttribute("inert"));
}

export interface SignInDialogProps {
  /** The page to come back to after Google (a path on this site, without any `signin` piece). */
  next: string;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
}

/**
 * The sign-in dialog (frames B4SignIn and B4SignInPhone): a centred dialog from 821 px, a bottom sheet at 820 px and below (CSS only).
 * One modal: the page behind does not scroll and is inert, Esc and the scrim close it, Tab stays inside, and focus goes back
 * to the control that opened it.
 */
export function SignInDialog({ next, onClose, returnFocusTo = null }: SignInDialogProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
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
      if (returnFocusTo && returnFocusTo.isConnected) returnFocusTo.focus({ preventScroll: true });
    };
    // once, while the dialog is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Tab and Shift+Tab stay inside the dialog. */
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Tab") return;
    const list = focusables(e.currentTarget);
    if (list.length === 0) {
      e.preventDefault();
      return;
    }
    const at = list.indexOf(document.activeElement as HTMLElement);
    const last = list.length - 1;
    if (e.shiftKey ? at <= 0 : at < 0 || at === last) {
      e.preventDefault();
      list[e.shiftKey ? last : 0].focus();
    }
  }

  return (
    <div ref={layerRef}>
      <div className={styles.scrim} aria-hidden="true" onClick={onClose} />
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-label="Sign in" tabIndex={-1} onKeyDown={onKeyDown}>
        <span aria-hidden="true" className={styles.handle} />
        <IconButton label="Close" icon={<CloseIcon size={20} strokeWidth={2.4} />} className={styles.close} onClick={onClose} />
        <div className={styles.body}>
          <div className={styles.head}>
            <Starburst text={SIGN_IN.burst} colour="sky" size={26} width={96} height={70} tilt={-8} />
            <h2 className={styles.title}>{SIGN_IN.title}</h2>
          </div>
          <p className={styles.text}>{SIGN_IN.body}</p>
          <GoogleButton href={signInUrl(next)} />
          <p className={styles.small}>{SIGN_IN.smallPrint}</p>
        </div>
      </section>
    </div>
  );
}
