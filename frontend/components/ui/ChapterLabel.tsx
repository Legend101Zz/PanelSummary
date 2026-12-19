import type { ReactNode } from "react";
import { cx } from "./cx";
import styles from "./ChapterLabel.module.css";

export interface ChapterLabelProps {
  /** The chapter number, set in Anton beside the title ("01"). A dialog may put a sign here ("↗"). */
  number?: string;
  /** The title, set in Dela Gothic One. */
  children: ReactNode;
  /** Font size in px: 24 style sheet, 22 desktop app (default), 20 desktop dialog, 18 phone, 16 phone loading. */
  size?: 16 | 18 | 20 | 22 | 24;
  /** The heading level (default h2), or "p": a label that is not a heading (a screen whose h1 comes after it). */
  as?: "h2" | "h3" | "p";
  /** An id on the heading, for aria-labelledby. */
  id?: string;
  className?: string;
}

/** The section heading of every screen: "01 Made by you" on a slanted ink plate with a sky slash. */
export function ChapterLabel({ number, children, size = 22, as: Heading = "h2", id, className }: ChapterLabelProps) {
  return (
    <div className={cx(styles.label, className)} style={{ fontSize: size }}>
      <div className={styles.plate}>
        {number ? <span className={styles.num}>{number}</span> : null}
        <Heading id={id} className={styles.title}>
          {children}
        </Heading>
      </div>
      <div aria-hidden="true" className={styles.slash} />
    </div>
  );
}
