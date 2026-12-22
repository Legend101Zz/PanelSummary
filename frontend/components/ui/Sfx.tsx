import type { CSSProperties } from "react";
import { cx } from "./cx";
import motifs from "./motifs.module.css";
import styles from "./Sfx.module.css";

export interface SfxProps {
  /** The sound word, for example "FWOOSH", "FLIP FLIP", "?!". A line break ("\n") is kept. */
  text: string;
  /** Font size in px: 16 to 22 in page slots and progress lines, 24 to 30 for FLIP FLIP, 38 to 48 for ?!. */
  size: number;
  /** Rotation in degrees. Default -8 (FWOOSH, ?!); FLIP FLIP leans -5, the style-sheet sample -6. */
  tilt?: number;
  className?: string;
}

/**
 * SFX lettering: Dela Gothic One, ink, skewed, with a hard sky shadow. It marks a moment or an empty
 * state and never sits on a manga page or on body text. Always hidden from assistive technology:
 * the words next to it say what happens.
 */
export function Sfx({ text, size, tilt = -8, className }: SfxProps) {
  return (
    <span aria-hidden="true" className={cx(styles.sfx, className)} style={{ fontSize: size, transform: `rotate(${tilt}deg) skewX(-8deg)` }}>
      {text}
    </span>
  );
}

export interface BurstProps {
  /** Width and height of the square in px (820 behind the book poster, 420 on a phone). */
  size: number;
  className?: string;
}

/**
 * Speed lines: a square of radial lines with a clear middle, centred on its positioned parent and
 * behind the parent's content. Give the parent `position: relative; isolation: isolate` (and
 * `overflow: hidden` inside a box). Hidden from assistive technology.
 */
export function Burst({ size, className }: BurstProps) {
  return <span aria-hidden="true" className={cx(motifs.burst, styles.burstAt, className)} style={{ width: size, height: size }} />;
}

export type StarburstColour = "sky" | "sun";

export interface StarburstProps {
  /** The lettering, for example "SAVED!" or "PAGE 1\nIS READY!" (the line break is kept). */
  text: string;
  /** sky for every moment, sun only for "PAGE 1 IS READY!". */
  colour: StarburstColour;
  /** Font size of the lettering in px (SAVED! 18, SNAP! 20, PAGE 1 IS READY! 36, DROP! 44, OUT OF INK! 48). */
  size: number;
  /** The box in px, to match a frame exactly (PAGE 1 IS READY! 360 x 210). Without it the star grows around the word. */
  width?: number;
  height?: number;
  /** Rotation in degrees. Default -8. */
  tilt?: number;
  /** Pop once (240 ms) when it appears. With reduced motion it only fades in. */
  pop?: boolean;
  className?: string;
}

/**
 * The jagged starburst: an ink edge, a sky or sun fill and fixed-ink lettering (the same in both themes).
 * Decoration: hidden from assistive technology. The caller adds a visually hidden status line
 * (role="status") that says the same thing in words, for example "Link copied.".
 */
export function Starburst({ text, colour, size, width, height, tilt = -8, pop = false, className }: StarburstProps) {
  const sized = width !== undefined || height !== undefined;
  const style = { fontSize: size, width, height, "--star-tilt": `${tilt}deg` } as CSSProperties;
  return (
    <span aria-hidden="true" className={cx(styles.star, styles[colour], sized && styles.sized, pop && styles.pop, className)} style={style}>
      <span className={styles.edge} />
      <span className={styles.fill} />
      <span className={styles.word}>{text}</span>
    </span>
  );
}
