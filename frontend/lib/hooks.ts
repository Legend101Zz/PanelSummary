"use client";

import { useEffect, useRef, useState } from "react";

export type PollClock = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  visible: () => boolean;
};

/**
 * The scheduler of `usePoll`, without React or the page: one chain of runs, `ms` after the end of the one before. A hidden
 * tab runs nothing. `onVisible` runs at once when the chain is waiting for its time, and does nothing while a run is out.
 */
export function createPoll(task: () => Promise<unknown> | unknown, ms: number, clock: PollClock) {
  let stopped = false;
  let running = false;
  let timer: unknown;
  const tick = async () => {
    if (stopped || running) return;
    running = true;
    if (clock.visible()) {
      try {
        await task();
      } catch {
        // the caller shows its own error state; keep polling
      }
    }
    running = false;
    if (!stopped) timer = clock.setTimeout(tick, ms);
  };
  return {
    start() {
      timer = clock.setTimeout(tick, ms);
    },
    stop() {
      stopped = true;
      clock.clearTimeout(timer);
    },
    onVisible() {
      if (stopped || running || !clock.visible()) return;
      clock.clearTimeout(timer);
      void tick();
    },
  };
}

/**
 * Run `task` every `ms` while `active`. Waits for each run to finish before scheduling the next, pauses while the tab is
 * hidden, and never overlaps runs (createPoll).
 */
export function usePoll(task: () => Promise<unknown> | unknown, ms: number, active: boolean) {
  const taskRef = useRef(task);
  taskRef.current = task;

  useEffect(() => {
    if (!active) return;
    const poll = createPoll(() => taskRef.current(), ms, {
      setTimeout: (fn, after) => window.setTimeout(fn, after),
      clearTimeout: (handle) => window.clearTimeout(handle as number | undefined),
      visible: () => document.visibilityState === "visible",
    });
    poll.start();
    document.addEventListener("visibilitychange", poll.onVisible);
    return () => {
      poll.stop();
      document.removeEventListener("visibilitychange", poll.onVisible);
    };
  }, [ms, active]);
}

/** matchMedia as state; `initial` is used for the first (server) render. */
export function useMedia(query: string, initial = false): boolean {
  const [matches, setMatches] = useState(initial);
  useEffect(() => {
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const on = () => setMatches(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

export const useReducedMotion = () => useMedia("(prefers-reduced-motion: reduce)");

/** Becomes true once the element has come near the viewport. */
export function useNearViewport<T extends Element>(margin = "300px") {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [margin, near]);
  return [ref, near] as const;
}

/** Date.now() as state, refreshed every `ms` while `active`. */
export function useNow(ms: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, active]);
  return now;
}
