import type { ReactNode } from "react";
import { ProblemIcon } from "./icons";
import styles from "./OfflineBanner.module.css";

/** The plain line. A screen that knows the person runs the site passes the operator's line instead (lib/words offlineSentence). */
export const OFFLINE_TEXT = "Can't reach PanelSummary. Try again in a minute.";

/** A full-width warning band (warning tint, ink rule, warning icon) at the top of any screen when the server does not answer. */
export function OfflineBanner({ children = OFFLINE_TEXT }: { children?: ReactNode }) {
  return (
    <div className={styles.banner} role="alert">
      <ProblemIcon size={22} />
      <span>{children}</span>
    </div>
  );
}
