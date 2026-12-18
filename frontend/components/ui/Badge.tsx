import type { ReactNode } from "react";
import { cx } from "./cx";
import styles from "./Badge.module.css";

/** plain (card), sky (drawing now), sun (stopped), warn (couldn't read, heavy outline), ink (finished). */
export type BadgeTone = "plain" | "sky" | "sun" | "warn" | "ink";

export interface BadgeProps {
  tone?: BadgeTone;
  /** An icon from icons.tsx, drawn at 16 px before the word. Every state has its own icon. */
  icon?: ReactNode;
  /** The status word. */
  children: ReactNode;
  /** box (default), pill ("Private") or dashed ("Not drawn yet", no fill). */
  shape?: "box" | "pill" | "dashed";
  className?: string;
}

/** A status word with its icon and its own shape. 30 px tall, 14 px bold, 2 px line, 4 px corners. */
export function Badge({ tone = "plain", icon, children, shape = "box", className }: BadgeProps) {
  return (
    <span className={cx(styles.badge, styles[tone], shape !== "box" && styles[shape], className)}>
      {icon}
      {children}
    </span>
  );
}
