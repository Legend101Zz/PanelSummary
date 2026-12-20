import { CheckIcon } from "@/components/ui";
import styles from "./settings.module.css";

/** Confirms a saved choice with a check mark and words. A polite live region that is always in the page. */
export function Saved({ text }: { text: string }) {
  return (
    <p className={styles.saved} role="status">
      {text ? (
        <>
          <CheckIcon size={18} strokeWidth={3} />
          {text}
        </>
      ) : null}
    </p>
  );
}
