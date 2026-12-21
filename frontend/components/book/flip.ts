"use client";

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { translateOf } from "@/components/ui/paidGuard";

/** How long a block slides to its new place, and how it eases. Motion is limited to 600 ms; this is 200. */
export const FLIP_MS = 200;
export const FLIP_EASING = "cubic-bezier(.2,.7,.2,1)";

/**
 * The transform a block starts the slide from: it was at `prevTop` and now belongs at `nextTop`, so it starts that far
 * from its new place (`translateY(prev - next)`) and slides to none. null when it moved less than a pixel (nothing to
 * slide) or when a number is not a position.
 */
export function flipFrom(prevTop: number, nextTop: number): string | null {
  const d = prevTop - nextTop;
  if (!Number.isFinite(d) || Math.abs(d) < 1) return null;
  return `translateY(${Math.round(d * 100) / 100}px)`;
}

/** What the block remembers: the key it was last drawn under, and where its place in the layout was then. */
export interface FlipMemory {
  key: unknown;
  top: number;
}

/**
 * What to play now (null: nothing). Nothing on the first draw (no memory), nothing when the key is the same (a late arrival
 * moves a block without anyone having changed anything: the estimate, the parts), nothing under reduced motion. `offset` is
 * how far the block is from its place right now, when an earlier slide is still running: the new slide starts from where
 * the block shows on the screen (its old place plus that), not from where it had been put.
 */
export function flipPlan(memory: FlipMemory | null, next: FlipMemory, opts: { reduced: boolean; offset: number }): string | null {
  if (!memory || Object.is(memory.key, next.key) || opts.reduced) return null;
  return flipFrom(memory.top + opts.offset, next.top);
}

// The server render (and the static tests) have no layout.
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Slide a block to its new place when `key` changes (the scope): in a layout effect, before the browser paints, the block is
 * moved back to where it was by `transform` and eased to none in FLIP_MS. Only `transform` moves; the layout itself has
 * already changed, so a click lands on the block's real place. It plays only after the first draw and only when `key`
 * changed: never when something merely arrived. Reduced motion: no slide. A slide still running when the key changes again
 * starts the next one from where the block shows now, and nothing is left with a transform.
 * The place is measured in the document (the page's scroll taken out), and refreshed while the page scrolls or resizes
 * (a sticky block's place moves with the scroll without any render).
 */
export function useFlip(ref: RefObject<HTMLElement | null>, key: unknown): void {
  const memory = useRef<FlipMemory | null>(null);
  const running = useRef<Animation | null>(null);

  useClientLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      memory.current = null; // the block went away: when it comes back it is a first draw
      return;
    }
    const slide = running.current;
    const offset = slide ? translateOf(getComputedStyle(el).transform).y : 0;
    const top = el.getBoundingClientRect().top + window.scrollY - offset;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = flipPlan(memory.current, { key, top }, { reduced, offset });
    if (from || reduced) {
      slide?.cancel();
      running.current = null;
    }
    if (from && typeof el.animate === "function") {
      const a = el.animate([{ transform: from }, { transform: "none" }], { duration: FLIP_MS, easing: FLIP_EASING });
      const done = () => {
        if (running.current === a) running.current = null;
      };
      a.onfinish = done;
      a.oncancel = done;
      running.current = a;
    }
    memory.current = { key, top };
  });

  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const el = ref.current;
      if (!el || !memory.current || running.current) return;
      memory.current = { key: memory.current.key, top: el.getBoundingClientRect().top + window.scrollY };
    };
    const on = () => {
      if (!frame) frame = requestAnimationFrame(refresh);
    };
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref]);
}
