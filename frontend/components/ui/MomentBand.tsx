import type { ReactNode } from "react";
import { Starburst } from "./Sfx";
import { cx } from "./cx";
import styles from "./MomentBand.module.css";

export interface MomentBandProps {
  /** The line, for example "Page 1 is ready. Read it now while the rest is drawn." */
  children: ReactNode;
  /** Buttons. The Start reading button here is the one primary button of the view. */
  actions?: ReactNode;
  /** false: no pop, the burst is there at once (a moment that is already there on load). Default true. */
  animate?: boolean;
  className?: string;
}

/**
 * The page 1 moment (design B 2d): the sun-yellow "PAGE 1 IS READY!" starburst (the only use of sun yellow),
 * the buttons under it and the line. The burst pops once (240 ms) and is still; with reduced motion it only fades in.
 * The line is a polite live region; the burst is decoration.
 */
export function MomentBand({ children, actions, animate = true, className }: MomentBandProps) {
  return (
    <div className={cx(styles.band, className)}>
      <Starburst text={"PAGE 1\nIS READY!"} colour="sun" size={36} width={360} height={210} tilt={-5} pop={animate} className={styles.wide} />
      <Starburst text={"PAGE 1\nIS READY!"} colour="sun" size={30} width={300} height={170} tilt={-5} pop={animate} className={styles.narrow} />
      {actions ? <div className={styles.actions}>{actions}</div> : null}
      {/* Only the line is announced. The buttons are not part of the live region. */}
      <p className={styles.text} role="status" aria-live="polite">
        {children}
      </p>
    </div>
  );
}
