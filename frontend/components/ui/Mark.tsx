import { cx } from "./cx";
import styles from "./Mark.module.css";

export interface MarkProps {
  /** Width and height in px: 32 desktop rail, 26 phone header, 64 and 72 large. Works down to 16. */
  size?: number;
  className?: string;
}

/**
 * The mark: a page cut into three panels by one slanted gutter; the first panel is orange.
 * It follows the theme (ink tile, card panels). Decorative: the link around it carries the name.
 */
export function Mark({ size = 32, className }: MarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false" className={cx(styles.mark, className)}>
      <rect x="0" y="0" width="40" height="40" rx="6" className={styles.ink} />
      <polygon points="5,5 21.5,5 18,19 5,19" className={styles.first} />
      <polygon points="24.5,5 35,5 35,19 21,19" className={styles.panel} />
      <polygon points="5,22 35,22 35,35 5,35" className={styles.panel} />
      <path d="M9 26.5h12M9 30.5h18" className={styles.rule} />
    </svg>
  );
}

export interface WordmarkProps {
  /** Font size in px: 15 beside the 32 px mark (default), 12 in the phone header, 40 beside the 64 and 72 px marks. */
  size?: 12 | 15 | 40;
  className?: string;
}

/** The wordmark: PANEL knocked out of a tilted ink block, SUMMARY in Dela Gothic One. Read as "PanelSummary". */
export function Wordmark({ size = 15, className }: WordmarkProps) {
  return (
    <span className={cx(styles.wordmark, styles[`s${size}`], className)}>
      <span aria-hidden="true" className={styles.knock}>
        PANEL
      </span>
      <span aria-hidden="true">SUMMARY</span>
      <span className="sr-only">PanelSummary</span>
    </span>
  );
}
