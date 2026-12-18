import type { ReactNode } from "react";
import { cx } from "./cx";
import motifs from "./motifs.module.css";
import styles from "./PageFrame.module.css";

export type PageFrameState = "drawn" | "drawing" | "waiting" | "failed" | "blank";

export interface PageFrameProps {
  /**
   * drawn: the art (children) on the page paper with a 2 px ink edge.
   * drawing: screen tone on sky soft in a 3 px ink frame, with speed lines.
   * waiting: an empty slot with a dashed soft edge.
   * failed: a torn, hatched card with "?!".
   * blank: a cover with no art: the blank sheet with a dashed pencil edge, no text, no tone.
   */
  state: PageFrameState;
  /** drawn: the page art (an <svg> or <img> that fills the frame). Never restyle it. */
  children?: ReactNode;
  /** cover (shelf, 160 px and up) or thumbnail (Pages grid, 96 px and up). The shape is the same; the name is for the contract. */
  variant?: "cover" | "thumbnail";
  /** A text name for the frame, for example "Page 7, drawing". Without it the frame is hidden from assistive technology: the caption beside it says the state. */
  label?: string;
  className?: string;
}

/** A design B page slot. The frame is as wide as its container: set the width on the container. Always 2:3. */
export function PageFrame({ state, children, variant = "thumbnail", label, className }: PageFrameProps) {
  return (
    <span
      className={cx(styles.frame, styles[state], state === "drawing" && motifs.tone, state === "failed" && motifs.hatch, className)}
      data-variant={variant}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {state === "drawn" ? <span className={styles.art}>{children}</span> : null}
      {state === "drawing" ? <span className={cx(motifs.burst, styles.burst)} /> : null}
      {state === "failed" ? <span className={styles.huh}>?!</span> : null}
    </span>
  );
}
