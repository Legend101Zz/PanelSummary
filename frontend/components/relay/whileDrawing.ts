import { useEffect, useRef } from "react";

/** Keeps the screen on while `on` and the tab is seen: a phone that goes to sleep stops the drawing. The browser takes it back when the tab is hidden. */
export function useScreenOn(on: boolean) {
  useEffect(() => {
    if (!on || !navigator.wakeLock) return;
    let kept: WakeLockSentinel | null = null;
    let left = false;
    const ask = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const got = await navigator.wakeLock.request("screen");
        void kept?.release().catch(() => undefined);
        kept = got;
        if (left) void got.release().catch(() => undefined);
      } catch {} // a low battery, or the person does not allow it: the manga draws all the same
    };
    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", ask);
      void kept?.release().catch(() => undefined);
    };
  }, [on]);
}

/** Chrome takes a press on a mail address for leaving the page, and the page stays. So soon after the press it asks. */
const MAIL_MS = 1000;

/**
 * The browser's own question before the tab closes or loads another page, while `draws()`. Not for a mail address: the drawing goes on beside the mail
 * program.
 */
export function useLeaveQuestion(on: boolean, draws: () => boolean) {
  useEffect(() => {
    if (!on) return;
    let mailAt = -Infinity;
    const press = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      mailAt = link?.protocol === "mailto:" ? performance.now() : -Infinity;
    };
    const ask = (e: BeforeUnloadEvent) => {
      const isMail = performance.now() - mailAt < MAIL_MS;
      mailAt = -Infinity; // one press, one question: the next one is a real leaving
      if (isMail || !draws()) return;
      e.preventDefault();
      e.returnValue = ""; // older browsers ask only for this
    };
    window.addEventListener("click", press, true);
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("click", press, true);
      window.removeEventListener("beforeunload", ask);
    };
  }, [on, draws]);
}

const LOOK_EVERY_MS = 30_000;
/** A hidden tab may look only once a minute. A longer gap means that the computer slept. */
const SLEPT_MS = 3 * 60_000;

/** Calls `wake` after the computer slept, or the browser had stopped this tab. */
export function useWakeUp(on: boolean, wake: () => void) {
  const latest = useRef(wake);
  latest.current = wake;
  useEffect(() => {
    if (!on) return;
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now - last > SLEPT_MS) latest.current();
      last = now;
    }, LOOK_EVERY_MS);
    const resumed = () => latest.current();
    document.addEventListener("resume", resumed);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("resume", resumed);
    };
  }, [on]);
}
