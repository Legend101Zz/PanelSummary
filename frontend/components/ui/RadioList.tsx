import { cx } from "./cx";
import styles from "./RadioList.module.css";

export interface RadioListProps<V extends string> {
  /** The name of the group, over the rows. */
  legend?: string;
  /** In place of a legend: the id of the words that name the group already. */
  labelledBy?: string;
  name: string;
  options: readonly { value: V; label: string }[];
  /** null: nothing is chosen yet. */
  value: V | null;
  onChange: (value: V) => void;
}

/** One choice out of a few: real radio inputs in a fieldset, so the arrow keys move between them. */
export function RadioList<V extends string>({ legend, labelledBy, name, options, value, onChange }: RadioListProps<V>) {
  return (
    <fieldset className={styles.root} aria-labelledby={labelledBy}>
      {legend ? <legend className={styles.legend}>{legend}</legend> : null}
      <div className={styles.radios}>
        {options.map((o) => (
          <label key={o.value} className={cx(styles.radio, value === o.value && styles.on)}>
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
