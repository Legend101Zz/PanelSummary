"use client";

import { isSiteOwner, useMe } from "@/lib/me";
import { HIDDEN } from "@/lib/words";
import { LockIcon, Notice, cx } from "@/components/ui";
import styles from "./HiddenNote.module.css";

export interface HiddenNoteProps {
  book: { mine: boolean };
  /** One line with no box, for the picked-up volume. */
  line?: boolean;
  className?: string;
}

/** In the place of Keep private on a manga that the site owner hid (`hidden`): only they can show it again, so there is no switch. */
export function HiddenNote({ book, line = false, className }: HiddenNoteProps) {
  const me = useMe();
  const words = !isSiteOwner(me) ? HIDDEN.maker : book.mine ? HIDDEN.siteOwnersOwn : HIDDEN.siteOwner;
  if (!line) {
    return (
      <Notice tone="info" icon={<LockIcon size={24} />} title={words.title} className={cx(styles.box, className)}>
        {words.line}
      </Notice>
    );
  }
  return (
    <p className={cx(styles.line, className)}>
      <LockIcon size={18} />
      <span>
        <b>{words.title}</b> {words.line}
      </span>
    </p>
  );
}
