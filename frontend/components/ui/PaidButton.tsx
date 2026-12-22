"use client";

import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import { Button, type ButtonProps } from "./Button";
import { cx } from "./cx";
import { createPaidGate, createSampler, isHeldKey, layoutBox, linePlace, PAID_GUARD_MS, type Gate, type Sampler, type SamplerCost, type Watched } from "./paidGuard";
import styles from "./PaidButton.module.css";

// The server render (and the static tests) have no layout: the button is measured on the client only.
const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

// ---- the one shared sampler (paidGuard.ts createSampler) ----------------------------------------------------------------

let shared: Sampler | null = null;

/** The page's one sampler, made when the first paid button mounts (the reader's paid buttons use it too: ReaderPaidButton.tsx). */
export function sampler(): Sampler {
  if (shared) return shared;
  shared = createSampler({
    now: () => performance.now(),
    frame: (run) => requestAnimationFrame(run),
    cancel: (id) => cancelAnimationFrame(id),
    visible: () => document.visibilityState === "visible",
    scroll: () => ({ x: window.scrollX, y: window.scrollY }),
    onVisibility: (run) => {
      document.addEventListener("visibilitychange", run);
      return () => document.removeEventListener("visibilitychange", run);
    },
  });
  // the look scripts read what a frame of the loop costs (a dev server only; a production build drops this)
  if (process.env.NODE_ENV === "development") {
    const s = shared;
    (window as unknown as { __paidGuardCost?: () => SamplerCost }).__paidGuardCost = () => s.cost();
  }
  return shared;
}

/**
 * The button's box in the viewport now, or null when it is not on the page (not connected, or display: none). While it is
 * held, the kit's pressed look moves it by its shadow (Button.module.css: translate 4 px, 3 px small), and it takes 70 ms
 * (--app-press) to move back when the press ends, after :active has gone: that is the press, not a move. `layoutBox` takes
 * out that, held or not, and nothing else: any other transform of the button itself counts as a move.
 */
export function layoutRect(el: HTMLElement | null): { left: number; top: number; width: number; height: number } | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  const { left, top, width, height } = layoutBox(r, getComputedStyle(el).transform);
  return { left, top, width, height };
}

/** The kit Button renders the <button> itself, or (an off button with a reason) a wrapper holding it: just before the region. */
function buttonBefore(region: HTMLElement | null): HTMLButtonElement | null {
  const prev = region?.previousElementSibling ?? null;
  const el = prev instanceof HTMLButtonElement ? prev : (prev?.querySelector(":scope > button") ?? null);
  return el instanceof HTMLButtonElement && el.hasAttribute("data-paid") ? el : null;
}

// ---- where the line shows ---------------------------------------------------------------------------------------------

type LineTo = (line: string | null) => void;
const LineSlot = createContext<LineTo | null>(null);

/**
 * A place that shows the line of the paid button inside it, instead of under the button: a bar of fixed height (the phone
 * bottom bar shows it in its status line), or a row with a note beside the button (the note's place). `children` gets the
 * line (null: none) and draws it where it belongs; the button's own status region still says it to assistive technology.
 * One paid button per slot.
 */
export function PaidLineSlot({ children }: { children: (line: string | null) => ReactNode }) {
  const [line, setLine] = useState<string | null>(null);
  const live = useRef(false);
  // a slot that is going away takes no update (a button inside it clears its line as it goes)
  useClientLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const show = useCallback<LineTo>((l) => {
    if (live.current) setLine(l);
  }, []);
  return <LineSlot.Provider value={show}>{children(line)}</LineSlot.Provider>;
}

/** The line as a slot shows it: 16 px, secondary ink. Hidden from assistive technology: the button's status region says it. */
export function PaidLineText({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className={styles.text}>
      {children}
    </span>
  );
}

/**
 * The line over its content, which keeps its box (hidden while the line shows, still read by assistive technology): for a
 * bar of fixed height whose status is more than one line of text (the phone bar's live total above Generate manga).
 */
export function PaidLineCover({ line, children }: { line: string | null; children: ReactNode }) {
  return (
    <div className={styles.cover} data-line={line ? "" : undefined}>
      {children}
      {line ? (
        <span aria-hidden="true" className={cx(styles.text, styles.coverLine)}>
          {line}
        </span>
      ) : null}
    </div>
  );
}

// ---- the button -----------------------------------------------------------------------------------------------------------

/** A paid button is always a <button>: the kit Button's `href` (a link that looks like a button) is not one of its props. */
export interface PaidButtonProps extends Omit<ButtonProps, "href"> {
  /** Never: with an href the kit renders a link, which has no click for the guard to judge. `never` (not only the Omit)
   *  also refuses an href that comes in a spread of ButtonProps. */
  href?: never;
  /** The line a refused press shows, "Press again to ..." (lib/words.ts, PAID_AGAIN). */
  again: string;
}

/**
 * A button whose press starts a paid model run: the kit Button, unchanged in look and props, behind the press guard
 * (paidGuard.ts). A press is taken only when it began on this button (its own primary pointerdown, or its own fresh Enter
 * or Space; a held key's repeats are swallowed) at least 400 ms after the button last moved on the screen and on the page,
 * appeared or changed size (a scroll is not a move). Otherwise nothing is sent and the line `again` shows: under the
 * button, or in a PaidLineSlot around it. The line goes when a press is taken, when the button goes away, or 6 s after the
 * refusal (a new refusal while it shows, after the button moved, shows it 6 s from then and says it again); the refusal is
 * remembered until a press is taken (or the button unmounts), so the next press 400 ms after it, on a settled button, is
 * taken, even after the line has gone (some screen readers press with a bare click). A bare click is taken that way only if
 * the button has not moved since the refusal; if it has, that click is refused and is the refusal remembered now, so the
 * next bare click 400 ms later is taken.
 * `data-paid` on the <button> says "wait" until the button has been still for 400 ms, then "ready" (tools wait for it).
 * The server render and the first client render are the same: "wait", no line. An off button (disabled or loading) has no
 * click handler at all (the kit Button drops it), so the guard is never asked and the button does nothing, as before.
 */
export function PaidButton({ again, onClick, onPointerDown, onPointerCancel, onPointerLeave, onKeyDown, ...props }: PaidButtonProps) {
  const off = !!props.disabled || !!props.loading;
  const slot = useContext(LineSlot);
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const againRef = useRef(again);
  againRef.current = again;
  const regionRef = useRef<HTMLSpanElement>(null);
  const elRef = useRef<HTMLButtonElement | null>(null);
  const watchRef = useRef<Watched | null>(null);
  /** Where and when the current press began on the button; one click uses it. Per button: a new button starts with none. */
  const markRef = useRef<{ el: EventTarget; at: number } | null>(null);
  /** The button's gate (paidGuard.ts createPaidGate): its line and its remembered refusal. Made when it mounts. */
  const gateRef = useRef<Gate | null>(null);
  /** The line is up (here or in the slot). */
  const shownRef = useRef(false);
  const readyRef = useRef(false);
  /** The one timer that flips data-paid. */
  const readyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ready, setReady] = useState(false);
  /** The line shows here: under the button, or after its row ("end"); null: not shown here. */
  const [line, setLine] = useState<"under" | "end" | null>(null);
  /** How often a new refusal had the line said again while it showed: the key of the words in the status region. */
  const [said, setSaid] = useState(0);

  /** The gate shows or hides the line: here (placed from the container's layout), and in the slot around it if any. */
  const showLine = (show: boolean) => {
    if (show === shownRef.current) return;
    shownRef.current = show;
    if (!show) {
      setLine(null);
      slotRef.current?.(null);
      return;
    }
    const box = regionRef.current?.parentElement;
    const cs = box ? getComputedStyle(box) : null;
    setLine(cs ? linePlace(cs.display, cs.flexDirection) : "under");
    slotRef.current?.(againRef.current);
  };
  const showRef = useRef(showLine);
  showRef.current = showLine;

  /** The clock changed (paidGuard.ts createSampler): data-paid is "wait" until the button has been still for 400 ms. */
  const onSettle = (at: number | null) => {
    clearTimeout(readyTimer.current);
    readyTimer.current = undefined;
    if (readyRef.current) {
      readyRef.current = false;
      setReady(false);
    }
    // not on the page: the line goes (the refusal is remembered)
    if (at === null) {
      gateRef.current?.away();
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

  // Watched from the moment it is on the page (the clock starts now), until it unmounts. Its marks, its line and its timers
  // are its own: none outlives it, and a button that mounts in its place starts with none.
  useClientLayoutEffect(() => {
    gateRef.current = createPaidGate({
      later: (run, ms) => setTimeout(run, ms),
      clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      line: (show) => showRef.current(show),
      sayAgain: () => setSaid((n) => n + 1),
    });
    elRef.current = buttonBefore(regionRef.current);
    const w: Watched = { rect: () => layoutRect(elRef.current), settle: (at) => settleRef.current(at) };
    watchRef.current = w;
    const unwatch = sampler().watch(w);
    return () => {
      unwatch();
      watchRef.current = null;
      clearTimeout(readyTimer.current);
      gateRef.current?.dispose();
      gateRef.current = null;
      markRef.current = null;
      // its line goes with it, where a slot shows it (this button's own state is not touched any more)
      if (shownRef.current) slotRef.current?.(null);
      shownRef.current = false;
    };
  }, []);
  // After every render: the kit Button may have put a new <button> in place (a reason beside it wraps it). Follow it.
  useClientLayoutEffect(() => {
    elRef.current = buttonBefore(regionRef.current);
  });

  /** The clock as of now: a move since the last frame counts from this moment (a press never beats the sampler). */
  const clockNow = (now: number) => (watchRef.current ? sampler().sample(watchRef.current, now) : null);
  const mark = (el: EventTarget) => {
    const now = performance.now();
    clockNow(now);
    markRef.current = { el, at: now };
  };

  // A press begins on the button itself: its own primary pointerdown, or its own fresh Enter or Space. Not on an off button.
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(e);
    if (!off && e.isPrimary && e.button === 0) mark(e.currentTarget);
  };
  // A press that will not end in a click on the button drops its mark: the pointer was cancelled (a scroll took it), or it
  // left the button while held. A touch leaves right after it lifts, before its click: no button is held then, the mark stays.
  const cancel = (e: PointerEvent<HTMLButtonElement>) => {
    onPointerCancel?.(e);
    markRef.current = null;
  };
  const leave = (e: PointerEvent<HTMLButtonElement>) => {
    onPointerLeave?.(e);
    if (e.buttons !== 0) markRef.current = null;
  };
  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(e);
    // a held key never presses again and again (a repeated Enter would click every time)
    if (isHeldKey(e)) {
      e.preventDefault();
      return;
    }
    if (!off && (e.key === "Enter" || e.key === " ")) mark(e.currentTarget);
  };

  const click = (e: MouseEvent<HTMLButtonElement>) => {
    const now = performance.now();
    const settledAt = clockNow(now);
    // one click uses the press that began it
    const m = markRef.current;
    markRef.current = null;
    const startedAt = m && m.el === e.currentTarget ? m.at : null;
    const gate = gateRef.current;
    if (!gate || !gate.press(now, settledAt, startedAt)) {
      // nothing is sent: "Press again to ..." (the gate shows the line)
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };

  return (
    <>
      <Button
        {...props}
        data-paid={ready ? "ready" : "wait"}
        onPointerDown={down}
        onPointerCancel={cancel}
        onPointerLeave={leave}
        onKeyDown={key}
        onClick={click}
      />
      {/* The line's live region: always here (a live region must be in place before it speaks), empty and taking no room
          until a press is refused. In a slot it stays out of sight; the slot shows the words. A new refusal while the line
          shows (gate.sayAgain) gives the words a new key: React puts them in as new text, and a polite region says new
          text, the same words again included. The words on the screen do not change. */}
      <span ref={regionRef} role="status" className={cx(styles.line, (line === null || slot !== null) && styles.hidden, line === "end" && slot === null && styles.end)}>
        {line !== null ? <Fragment key={said}>{again}</Fragment> : ""}
      </span>
    </>
  );
}
