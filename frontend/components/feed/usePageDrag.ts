"use client";

import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { FLIP_EASING } from "@/components/book/flip";
import { dragTurns } from "./feedLogic";

/** A page turn, and a page that goes back to its place. */
export const TURN_MS = 220;
/** With reduced motion there is a short fade in the place of every movement. */
export const FADE_MS = 120;
/** So far a finger may wander before the drag has a direction. */
const SLOP = 10;

/**
 * A page that follows a sideways drag. Up and down stays the browser's own (`touch-action: pan-y` on the surface): when it takes the finger for that
 * it cancels the pointer, and a drag that began sideways never scrolls the list. `can(by)`: whether there is a page on that side.
 */
export function usePageDrag(sheet: RefObject<HTMLElement | null>, reduced: boolean, can: (by: -1 | 1) => boolean, turn: (by: -1 | 1) => void) {
  const drag = useRef<{ id: number; x: number; y: number; on: boolean; dx: number } | null>(null);

  /** Not a second finger, which may come and go. */
  const mine = (e: ReactPointerEvent) => drag.current?.id === e.pointerId;
  const end = (width: number | null) => {
    const d = drag.current;
    drag.current = null;
    const el = sheet.current;
    if (!d?.on || !el) return;
    const from = el.style.transform;
    el.style.transform = "";
    const by = width === null ? 0 : dragTurns(d.dx, width);
    if (by && can(by)) turn(by);
    else if (!reduced) el.animate([{ transform: from }, { transform: "none" }], { duration: TURN_MS, easing: FLIP_EASING });
  };

  return {
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (e.isPrimary && e.button === 0) drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, dx: 0 };
    },
    onPointerMove(e: ReactPointerEvent<HTMLElement>) {
      const d = drag.current;
      if (!d || d.id !== e.pointerId || !sheet.current) return;
      if (!e.buttons) return end(null); // let go outside, where nobody told us
      d.dx = e.clientX - d.x;
      if (!d.on) {
        if (Math.abs(d.dx) < SLOP || Math.abs(d.dx) <= Math.abs(e.clientY - d.y)) return;
        d.on = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      // no page on that side: it gives a little and comes back
      sheet.current.style.transform = `translateX(${can(d.dx < 0 ? 1 : -1) ? d.dx : d.dx / 4}px)`;
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => mine(e) && end(e.currentTarget.clientWidth),
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => mine(e) && end(null),
  };
}
