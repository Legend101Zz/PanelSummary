import type { ElementType, ReactNode } from "react";
import { cx } from "./cx";
import styles from "./Card.module.css";

export interface CardProps {
  children: ReactNode;
  as?: ElementType;
  /** Always the narrow padding (16 x 18 px). Cards go narrow by themselves below 768 px. */
  narrow?: boolean;
  className?: string;
}

/** A card holds one task: a design B panel. Card ground, 3 px ink line, 6 px hard shadow, square corners, 22 x 26 px padding (16 px narrow). */
export function Card({ children, as: Tag = "div", narrow = false, className }: CardProps) {
  return <Tag className={cx(styles.card, narrow && styles.narrow, className)}>{children}</Tag>;
}
