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
 * the block shows on the screen (its old place plus that), not from where it had been put. `screen` (the window's height):
 * a block that moves farther than a screen does not slide, it is simply at its new place.
 */
export function flipPlan(memory: FlipMemory | null, next: FlipMemory, opts: { reduced: boolean; offset: number; screen?: number }): string | null {
  if (!memory || Object.is(memory.key, next.key) || opts.reduced) return null;
  const from = memory.top + opts.offset;
  if (opts.screen !== undefined && Math.abs(from - next.top) > opts.screen) return null;
  return flipFrom(from, next.top);
}

// The server render (and the static tests) have no layout.
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** What can move a block without the hook's own component rendering: the block, what is before it and what is before its parents. */
function whatMovesIt(el: Element): Element[] {
  const out: Element[] = [];
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    out.push(n);
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) out.push(s);
  }
  out.push(document.body);
  return out;
}

/**
 * Slide a block to its new place when `key` changes (the scope): in a layout effect, before the browser paints, the block is
 * moved back to where it was by `transform` and eased to none in FLIP_MS. Only `transform` moves; the layout itself has
 * already changed. A click or a press goes to where the block shows (a transform moves the target with it), so a paid button
 * in a block that slides is protected by its press guard (a button that moves is refused until it has been still), not by
 * this hook. It plays only after the first draw and only when `key` changed: never when something merely arrived. Reduced
 * motion: no slide. A block that would move farther than a screen is put at its new place at once. A slide still running
 * when the key changes again starts the next one from where the block shows now, and nothing is left with a transform.
 * The place is measured in the document (the page's scroll taken out). It is refreshed whenever the layout above the block
 * changes without a render of this component (a ResizeObserver on the block, what comes before it and the body: a disclosure
 * that opens, a line that shows), when the page scrolls or resizes (a sticky block's place moves with the scroll), and when
 * a slide ends. It is not refreshed while a slide runs.
 */
export function useFlip(ref: RefObject<HTMLElement | null>, key: unknown): void {
  const memory = useRef<FlipMemory | null>(null);
  const running = useRef<Animation | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const watched = useRef<Element[]>([]);

  const refresh = () => {
    const el = ref.current;
    if (!el || !memory.current || running.current) return;
    memory.current = { key: memory.current.key, top: el.getBoundingClientRect().top + window.scrollY };
  };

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
    const from = flipPlan(memory.current, { key, top }, { reduced, offset, screen: window.innerHeight });
    if (memory.current && !Object.is(memory.current.key, key)) {
      slide?.cancel(); // the choice changed: whatever slide was running is over, the next one (if any) starts from where the block shows
      running.current = null;
    }
    if (from && typeof el.animate === "function") {
      const a = el.animate([{ transform: from }, { transform: "none" }], { duration: FLIP_MS, easing: FLIP_EASING });
      const done = () => {
        if (running.current !== a) return;
        running.current = null;
        refresh();
      };
      a.onfinish = done;
      a.oncancel = done;
      running.current = a;
    }
    memory.current = { key, top };
    if (typeof ResizeObserver === "function") {
      const targets = whatMovesIt(el);
      const same = targets.length === watched.current.length && targets.every((t, i) => t === watched.current[i]);
      if (!same) {
        const ro = (observer.current ??= new ResizeObserver(() => refresh()));
        ro.disconnect();
        for (const t of targets) ro.observe(t);
        watched.current = targets;
      }
    }
  });

  useEffect(() => {
    let frame = 0;
    const on = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          refresh();
        });
    };
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      if (frame) cancelAnimationFrame(frame);
      observer.current?.disconnect();
      observer.current = null;
      watched.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref]);
}
