import type { ReactNode, Ref } from "react";
import { Disclosure } from "./Disclosure";
import { ClockIcon, InfoIcon, ProblemIcon } from "./icons";
import { cx } from "./cx";
import styles from "./Notice.module.css";

/** needs: something needs the person (warning tint, warning icon). note: a calm fact (ink block). info: sky tint with an icon. wait: card with a clock. */
export type NoticeTone = "needs" | "note" | "info" | "wait";

export interface NoticeProps {
  tone: NoticeTone;
  /** The first line, bold: what happened. */
  title?: ReactNode;
  /** The next lines: what to do. */
  children?: ReactNode;
  /** Technical detail: shown behind a "Technical detail" disclosure. */
  detail?: ReactNode;
  /** An icon in place of the tone's own (24 px). */
  icon?: ReactNode;
  /** Inside a card: full width, square corners (set it where a notice sits at the top of a card). */
  inCard?: boolean;
  role?: "alert" | "status";
  className?: string;
  /** For aria-describedby: the button a note is about points at it. */
  id?: string;
  /** For a notice that takes the focus: the box is then focusable by the page, not by Tab. */
  boxRef?: Ref<HTMLDivElement>;
}

export function Notice({ tone, title, children, detail, icon: own, inCard = false, role, className, id, boxRef }: NoticeProps) {
  const icon = own ?? (tone === "needs" ? <ProblemIcon size={24} /> : tone === "info" ? <InfoIcon size={24} /> : tone === "wait" ? <ClockIcon size={24} /> : null);
  return (
    <div id={id} ref={boxRef} tabIndex={boxRef ? -1 : undefined} className={cx(styles.notice, styles[tone], inCard && styles.inCard, className)} role={role}>
      {icon ? <span className={styles.icon}>{icon}</span> : null}
      <div className={styles.body}>
        {title ? <p className={styles.title}>{title}</p> : null}
        {children ? <div className={styles.text}>{children}</div> : null}
        {detail ? (
          <div className={styles.detail}>
            <Disclosure label="Technical detail">{detail}</Disclosure>
          </div>
        ) : null}
      </div>
    </div>
  );
}
