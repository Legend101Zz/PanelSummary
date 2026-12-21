"use client";

import { useEffect, useState } from "react";

/** Where a dialog is in its life: not there, there, or going (its exit is playing). */
export type Presence = "closed" | "open" | "closing";

/** How long a dialog takes to leave; the same as `--app-exit` in the tokens. */
export const EXIT_MS = 160;

/**
 * The next state when the wish to be open is `open`. Asking to open at any time, also while it is leaving, makes it open (the same
 * dialog stays and is live again). Only the timer ends a "closing": `closing` with `open` false stays `closing`.
 */
export function presenceAfter(prev: Presence, open: boolean): Presence {
  if (open) return "open";
  return prev === "open" ? "closing" : prev;
}

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Keeps a dialog mounted while it leaves. `mounted`: render it. `closing`: it is leaving, so it must take no click, key or submit.
 * Closing lasts `EXIT_MS`, then it is unmounted; with reduced motion it is unmounted at once (there is no exit to play).
 * The state follows `open` while rendering (no frame in which a dialog that was asked to go is still live), and a new `open`
 * during the exit takes the timer away, so the same dialog is live again.
 */
export function usePresence(open: boolean): { mounted: boolean; closing: boolean } {
  const [presence, setPresence] = useState<Presence>(open ? "open" : "closed");
  let now = presence;
  const next = presenceAfter(presence, open);
  if (next !== presence) {
    now = next === "closing" && reducedMotion() ? "closed" : next;
    setPresence(now);
  }
  useEffect(() => {
    if (presence !== "closing") return;
    const timer = setTimeout(() => setPresence("closed"), EXIT_MS);
    return () => clearTimeout(timer);
  }, [presence]);
  return { mounted: now !== "closed", closing: now === "closing" };
}
