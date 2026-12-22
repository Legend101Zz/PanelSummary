"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import { layoutRect, sampler } from "@/components/ui/PaidButton";
import { isHeldKey, PAID_GUARD_MS, type Watched } from "@/components/ui/paidGuard";
import { createReaderPress, type ReaderPress } from "./readerPress";

// The server render (and the static tests) have no layout: the button is measured on the client only.
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * The reader's Retry failed pages and Resume drawing: the reader's own plain button (its classes, its look), behind the book page's
 * press guard (readerPress.ts). Its clock is the book page's one sampler (PaidButton.tsx): it starts when the button appears and again
 * when it moves or changes size (a scroll is not a move). The PageState keys it by page, so a page turn is a new button with a new clock.
 * A refused press sends nothing and shows `again` ("Press again to ...", lib/words.ts PAID_AGAIN) as a paragraph right under the button,
 * in the sheet's own text (the sheet's status region says it; a new refusal while it shows says it again). `data-paid` says "wait" until
 * the button has been still for 400 ms, then "ready" (tools wait for it), as on the book page. An off button takes no press.
 */
export function ReaderPaidButton({
  again,
  className,
  disabled = false,
  describedBy,
  onPress,
  children,
}: {
  again: string;
  className: string;
  disabled?: boolean;
  describedBy?: string;
  onPress: () => void;
  children: ReactNode;
}) {
  const elRef = useRef<HTMLButtonElement>(null);
  const pressRef = useRef<ReaderPress | null>(null);
  const watchRef = useRef<Watched | null>(null);
  const readyRef = useRef(false);
  const readyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [line, setLine] = useState(false);
  /** How often a new refusal had the line said again while it showed: the key of the line, so it is put in (and said) again. */
  const [said, setSaid] = useState(0);

  /** The clock changed: data-paid is "wait" until the button has been still for 400 ms. Not on the page: the line goes. */
  const onSettle = (at: number | null) => {
    clearTimeout(readyTimer.current);
    readyTimer.current = undefined;
    if (readyRef.current) {
      readyRef.current = false;
      setReady(false);
    }
    if (at === null) {
      pressRef.current?.away();
      return;
    }
    const flip = () => {
      const left = at + PAID_GUARD_MS - performance.now();
      if (left > 0) {
        readyTimer.current = setTimeout(flip, Math.ceil(left));
        return;
      }
      readyTimer.current = undefined;
      readyRef.current = true;
      setReady(true);
    };
    flip();
  };
  const settleRef = useRef(onSettle);
  settleRef.current = onSettle;

  // Watched from the moment it is on the page (the clock starts now) until it unmounts; its guard, line and timers are its own.
  useClientLayoutEffect(() => {
    pressRef.current = createReaderPress({
      later: (run, ms) => setTimeout(run, ms),
      clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      line: (shown) => setLine(shown),
      sayAgain: () => setSaid((n) => n + 1),
    });
    const w: Watched = { rect: () => layoutRect(elRef.current), settle: (at) => settleRef.current(at) };
    watchRef.current = w;
    const unwatch = sampler().watch(w);
    return () => {
      unwatch();
      watchRef.current = null;
      clearTimeout(readyTimer.current);
      pressRef.current?.dispose();
      pressRef.current = null;
    };
  }, []);

  /** The clock as of now: a move since the last frame counts from this moment (a press never beats the sampler). */
  const clockNow = (now: number) => (watchRef.current ? sampler().sample(watchRef.current, now) : null);
  const mark = () => {
    const now = performance.now();
    clockNow(now);
    pressRef.current?.mark(now);
  };

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    if (!disabled && e.isPrimary && e.button === 0) mark();
  };
  const cancel = () => pressRef.current?.unmark();
  const leave = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.buttons !== 0) pressRef.current?.unmark();
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    // a held key never presses again and again (a repeated Enter would click every time)
    if (isHeldKey(e)) {
      e.preventDefault();
      return;
    }
    if (!disabled && (e.key === "Enter" || e.key === " ")) mark();
  };
  const click = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const now = performance.now();
    const press = pressRef.current;
    if (!press || !press.click(now, clockNow(now))) {
      // nothing is sent: "Press again to ..." (the guard shows the line)
      e.preventDefault();
      return;
    }
    onPress();
  };

  return (
    <>
      <button
        ref={elRef}
        type="button"
        className={className}
        disabled={disabled}
        aria-describedby={describedBy}
        data-paid={ready ? "ready" : "wait"}
        onPointerDown={down}
        onPointerCancel={cancel}
        onPointerLeave={leave}
        onKeyDown={key}
        onClick={click}
      >
        {children}
      </button>
      {line ? <p key={said}>{again}</p> : null}
    </>
  );
}
