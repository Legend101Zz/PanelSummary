import type { ReactNode } from "react";
import { Disclosure, cx } from "@/components/ui";
import styles from "./Book.module.css";

/**
 * The run note (book-page.md section 4): one plain box for anything the run needs you to know. An icon and a bold first
 * sentence carry the meaning; the tint only helps. `inline` keeps the rest in the same paragraph (Stopped, Finished with
 * pages missing); otherwise it starts on its own line (the failed states). `detail` is the raw text, behind "Technical detail".
 */
export function RunNote({
  icon,
  title,
  children,
  detail,
  role,
  inline = false,
  className,
}: {
  icon: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  detail?: string | null;
  role?: "status" | "alert";
  inline?: boolean;
  className?: string;
}) {
  return (
    <div className={cx(styles.runNote, className)} role={role}>
      <span className={styles.runNoteIcon} aria-hidden="true">
        {icon}
      </span>
      <div className={styles.runNoteBody}>
        {inline ? (
          <p>
            <b>{title}</b>
            {children ? <> {children}</> : null}
          </p>
        ) : (
          <>
            <p>
              <b>{title}</b>
            </p>
            {children ? <div>{children}</div> : null}
          </>
        )}
        {detail ? (
          <Disclosure label="Technical detail">
            <p className={styles.mono}>{detail}</p>
          </Disclosure>
        ) : null}
      </div>
    </div>
  );
}
