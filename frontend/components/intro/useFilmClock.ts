import { useEffect, useState } from "react";

const hidden = () => document.visibilityState === "hidden";

/**
 * Which scene of the film is on, from 0. `durations` has the time of each scene but the last, which has no end. Only the time that the tab is in view
 * counts: the scene goes on where it was. `moving: false` (reduced motion): no scene goes on by itself, only by `next`, which starts the next one with its whole time.
 */
export function useFilmClock({ durations, moving }: { durations: readonly number[]; moving: boolean }): { scene: number; next: () => void; paused: boolean } {
  const [scene, setScene] = useState(0);
  const [paused, setPaused] = useState(hidden);
  const last = durations.length;
  const time = moving && scene < last ? durations[scene] : null;

  useEffect(() => {
    let left = time;
    let since = 0;
    let timer: number | undefined;
    const stop = () => {
      if (timer === undefined || left === null) return;
      window.clearTimeout(timer);
      timer = undefined;
      left -= performance.now() - since;
    };
    // In the listener itself, not in what React draws after it: a phone freezes the page as soon as this has run, and the time in its sleep would count.
    const follow = () => {
      stop();
      setPaused(hidden());
      if (left === null || hidden()) return;
      since = performance.now();
      timer = window.setTimeout(() => setScene(scene + 1), Math.max(0, left));
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", follow);
    };
  }, [scene, time]);

  return { scene, next: () => setScene((s) => Math.min(s + 1, last)), paused };
}
