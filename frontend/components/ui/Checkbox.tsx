import type { InputHTMLAttributes, ReactNode } from "react";
import { CheckIcon } from "./icons";
import { cx } from "./cx";
import styles from "./Checkbox.module.css";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children"> {
  /** The visible label. */
  label: ReactNode;
  /** A small value at the right, for example "2,323 words". */
  extra?: ReactNode;
}

/**
 * A real checkbox as a design B section row (components.md section 10): tap anywhere on the row.
 * A 28 px box with a 3 px ink outline; checked = ink box with a paper tick, a sky tint and bold text.
 * Rows sit in a list with a dotted rule under each.
 */
export function Checkbox({ label, extra, className, ...rest }: CheckboxProps) {
  return (
    <label className={cx(styles.root, className)}>
      <input {...rest} type="checkbox" className={styles.input} />
      <span className={styles.box} aria-hidden="true">
        <CheckIcon size={18} strokeWidth={3.2} />
      </span>
      <span className={styles.text}>{label}</span>
      {extra ? <span className={styles.extra}>{extra}</span> : null}
    </label>
  );
}
