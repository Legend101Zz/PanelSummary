import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import styles from "./Switch.module.css";

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children" | "role"> {
  label: ReactNode;
}

/**
 * An on or off setting. A real checkbox input with role="switch"; the whole row is the target.
 * On: sky track, the ink knob on the right. Off: card track, the knob on the left.
 * The word On or Off always sits next to the switch (it follows the input, so it works for a
 * controlled and an uncontrolled switch; the input itself tells assistive technology).
 */
export function Switch({ label, className, ...rest }: SwitchProps) {
  return (
    <label className={cx(styles.root, className)}>
      <input {...rest} type="checkbox" role="switch" className={styles.input} />
      <span className={styles.track} aria-hidden="true">
        <span className={styles.knob} />
      </span>
      <span className={styles.text}>
        <span>{label}</span>
        <span className={styles.state} aria-hidden="true">
          <span className={styles.on}>On</span>
          <span className={styles.off}>Off</span>
        </span>
      </span>
    </label>
  );
}
