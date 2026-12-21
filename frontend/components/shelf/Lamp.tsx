"use client";

import { useRef } from "react";
import { flushSync } from "react-dom";
import { bulbCentre, switchTheme } from "@/lib/themeSwitch";
import type { SwitchMode } from "@/lib/themeSwitch";
import { useTheme } from "@/lib/useTheme";
import { lampLabel, lampNext } from "@/lib/words";
import { cx } from "@/components/ui";
import styles from "./Lamp.module.css";

/** How long the lamp swings on its cord after a click, in ms. It starts with the reveal and ends with it or a little after. */
export const SWING_MS = 600;

/** A damped swing about the top of the cord: each turn is smaller than the one before, and the lamp ends at rest. Only transform. */
export const SWING_KEYFRAMES: Keyframe[] = [
  { transform: "rotate(0deg)", easing: "ease-out" },
  { transform: "rotate(6deg)", easing: "ease-in-out" },
  { transform: "rotate(-4deg)", easing: "ease-in-out" },
  { transform: "rotate(2.5deg)", easing: "ease-in-out" },
  { transform: "rotate(-1deg)", easing: "ease-in-out" },
  { transform: "rotate(0deg)" },
];

/** The lamp swings only when the page animates the change. An instant switch, or a click that was ignored (null), leaves it still. */
export function shouldSwing(mode: SwitchMode | null): boolean {
  return mode === "reveal" || mode === "fade";
}

/**
 * A key held down repeats keydown, and on a button each repeat of Enter would click again: the page would flip between light and
 * dark as fast as the key repeats (with reduced motion there is no reveal to hold it back). Only the first press counts.
 */
export function lampKeyDown(e: { key: string; repeat: boolean; preventDefault: () => void }): void {
  if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
}

/**
 * The night lamp over the shelf, and the theme switch. Dark is night with the lamp lit; a click turns it off and daylight
 * spreads from the bulb. By day the lamp hangs unlit; a click lights it. Whether the bulb is lit comes from the theme tokens
 * (--app-lampdisp), so the first paint is right before React runs. The drawing is one 60 x 90 box; the bulb's centre is
 * where the reveal starts.
 */
export function NightLamp({ className }: { className?: string }) {
  const { resolved, setPref } = useTheme();
  const bulbRef = useRef<SVGEllipseElement>(null);
  const bodyRef = useRef<SVGSVGElement>(null);

  function onClick() {
    const bulb = bulbRef.current;
    if (!bulb) return;
    const next = lampNext(resolved);
    const mode = switchTheme({
      apply: () => flushSync(() => setPref(next)),
      origin: bulbCentre(bulb.getBoundingClientRect()),
      view: { width: window.innerWidth, height: window.innerHeight },
      doc: document,
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    });
    if (shouldSwing(mode) && typeof bodyRef.current?.animate === "function") {
      bodyRef.current.animate(SWING_KEYFRAMES, { duration: SWING_MS });
    }
  }

  return (
    <button type="button" data-lamp="" aria-label={lampLabel(resolved)} className={cx(styles.lamp, className)} onClick={onClick} onKeyDown={lampKeyDown}>
      <svg ref={bodyRef} aria-hidden="true" focusable="false" width="60" height="90" viewBox="0 0 60 90" className={styles.body}>
        <path d="M30 0 V22" className={styles.cord} />
        {/* the halo and the rays: drawn only while the lamp is lit (display from the theme token) */}
        <g className={styles.lit}>
          <circle cx="30" cy="58" r="24" className={styles.haloOuter} />
          <circle cx="30" cy="58" r="17" className={styles.haloInner} />
        </g>
        <ellipse ref={bulbRef} cx="30" cy="58" rx="10" ry="8" className={styles.bulbOff} />
        <ellipse cx="30" cy="58" rx="10" ry="8" className={cx(styles.bulbOn, styles.lit)} />
        <path d="M9 56 C9 36 19 25 30 25 C41 25 51 36 51 56 Z" className={styles.shade} />
        <path d="M16 47 C17 40 21 35 26 33" className={styles.shine} />
        <rect x="26" y="18" width="8" height="8" rx="2" className={styles.cap} />
        <path d="M12 72 L7 80 M30 74 V84 M48 72 L53 80" className={cx(styles.rays, styles.lit)} />
      </svg>
    </button>
  );
}
