// What a dialog does with the page behind it, and the Tab key in it: for Modal and for the first-visit film (components/intro/Film.tsx).
import type { KeyboardEvent } from "react";

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
/** The controls Tab can reach in the dialog, in order. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
}

/** Keep the page still behind the dialog; a scroll bar that goes away leaves its width as padding. Returns the undo. */
export function lockScroll(): () => void {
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
export function inertTheRest(layer: HTMLElement): () => void {
  const done: HTMLElement[] = [];
  for (const el of Array.from(document.body.children)) {
    if (!(el instanceof HTMLElement) || el === layer || el.hasAttribute("inert")) continue;
    if (["SCRIPT", "STYLE", "LINK", "TEMPLATE"].includes(el.tagName)) continue;
    el.setAttribute("inert", "");
    done.push(el);
  }
  return () => done.forEach((el) => el.removeAttribute("inert"));
}

/** For `onKeyDown` of the dialog: Tab and Shift+Tab stay inside it. */
export function keepTabInside(e: KeyboardEvent<HTMLElement>): void {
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
