"use client";

import { useEffect, useRef, useState } from "react";
import { takeKeyStayed } from "@/lib/keyStayed";
import { PAIRS } from "@/lib/ownKey/pairs";
import { KEY_STAYED } from "@/lib/words";
import { CloseIcon, IconButton, Notice, cx } from "@/components/ui";
import styles from "./SignInNotice.module.css";

const PROVIDERS = [...new Set(Object.values(PAIRS).map((p) => p.provider))].join(" or ");

/** After a sign-out or a deleted account whose key could not be removed from this browser: said once, on the page that comes after, until it is closed. */
export function KeyStayedNotice() {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeKeyStayed()) setShown(true);
  }, []);
  useEffect(() => {
    if (!shown) return;
    // It is at the top, and after a reload the browser goes back to where the person was: before this runs, or a moment after it. So this brings
    // itself on the screen, and the browser stays where it is while this is open.
    window.history.scrollRestoration = "manual";
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: "center" });
    return () => {
      window.history.scrollRestoration = "auto";
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div className={cx(styles.content, styles.keyStayed)} data-key-stayed="">
      <div className={styles.box}>
        <Notice boxRef={box} tone="needs" role="alert" title={KEY_STAYED.title} className={styles.notice}>
          {KEY_STAYED.next(PROVIDERS)}
        </Notice>
        <IconButton label="Close" icon={<CloseIcon size={20} strokeWidth={2.4} />} onClick={() => setShown(false)} />
      </div>
    </div>
  );
}
