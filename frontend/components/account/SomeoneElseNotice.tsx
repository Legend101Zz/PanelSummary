"use client";

import { useRelay } from "@/components/relay/RelayProvider";
import { Button, Notice, cx } from "@/components/ui";
import { SOMEONE_ELSE } from "@/lib/words";
import type { NoticePlacement } from "./SignInNotice";
import { useUnderTopBar } from "./underTopBar";
import styles from "./SignInNotice.module.css";

/**
 * Another person signed in, in another tab: this one was loaded for the one before, and neither's own key is used in it any more. A press loads the
 * page again. It does not do that by itself: whether they are typing here, or adding a PDF, is known only to the parts that do it.
 */
export function SomeoneElseNotice({ placement = "content" }: { placement?: NoticePlacement }) {
  const { someoneElse } = useRelay();
  const top = useUnderTopBar(placement === "reader" && someoneElse);
  return (
    <div role="status" className={placement === "reader" ? styles.reader : cx(styles.content, styles.stays)} style={placement === "reader" ? { top } : undefined}>
      {someoneElse ? (
        <div className={styles.box}>
          <Notice tone="needs" title={SOMEONE_ELSE.title} className={styles.notice}>
            <Button variant="secondary" size="sm" className={styles.again} onClick={() => window.location.reload()}>
              {SOMEONE_ELSE.press}
            </Button>
          </Notice>
        </div>
      ) : null}
    </div>
  );
}
