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

/** Coming back to a tab asks at most once in this time. */
export const COME_BACK_MS = 5000;

/** The rule of `useComeBack`, without React or the page: `task` runs when the tab is shown, and then not again for COME_BACK_MS. */
export function createComeBack(task: () => Promise<unknown> | unknown, at: { now: () => number; visible: () => boolean }): () => void {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    if (!at.visible() || at.now() - last < COME_BACK_MS) return;
    last = at.now();
    void Promise.resolve(task()).catch(() => undefined); // the caller shows its own error state
  };
}

/** Run `task` when the person comes back to this tab or window while `active`: what the page knows may have changed in another one. */
export function useComeBack(task: () => Promise<unknown> | unknown, active: boolean) {
  const taskRef = useRef(task);
  taskRef.current = task;
  useEffect(() => {
    if (!active) return;
    const back = createComeBack(() => taskRef.current(), { now: Date.now, visible: () => document.visibilityState === "visible" });
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [active]);
}

/**
 * Answers to one question that is asked again and again, and that can overtake each other. Call it when the question goes out; what it gives is called when
 * the answer is here, and is false when the answer to a later question was taken already: an old answer never takes the place of a newer one.
 */
export function createInOrder(): () => () => boolean {
  let asked = 0;
  let taken = 0;
  return () => {
    const mine = ++asked;
    return () => {
      if (mine < taken) return false;
      taken = mine;
      return true;
    };
  };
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
