import { useId } from "react";
import type { ReactNode } from "react";
import styles from "./ChoiceCard.module.css";

export interface ChoiceCardProps {
  /** The cards of one choice have the same name, and stand in one fieldset with a legend. */
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  icon?: ReactNode;
  title: string;
  /** What the choice means, under the title. */
  children: ReactNode;
}

/** One of a few big choices (design B `.rcard`): a real radio input, so the arrow keys work. The whole card is the target. */
export function ChoiceCard({ name, value, checked, onChange, icon, title, children }: ChoiceCardProps) {
  const id = useId();
  return (
    <label className={styles.card}>
      <span className={styles.head}>
        <input className={styles.dot} type="radio" name={name} value={value} checked={checked} onChange={onChange} aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`} />
        {icon}
        <span id={`${id}-title`}>{title}</span>
      </span>
      <span id={`${id}-text`}>{children}</span>
    </label>
  );
}
