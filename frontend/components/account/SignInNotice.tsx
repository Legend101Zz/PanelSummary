"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { SIGN_IN } from "@/lib/words";
import { CloseIcon, IconButton, Notice } from "@/components/ui";
import { signinResult, withoutSigninParam } from "./signin";
import styles from "./SignInNotice.module.css";

export type SignInResult = "closed" | "failed";

/** The notice itself (no browser parts): a sky note for `closed`, a warning note for `failed`. */
export function SignInNoticeBox({ result, onClose }: { result: SignInResult; onClose: () => void }) {
  return (
    <div className={styles.box}>
      <Notice tone={result === "failed" ? "needs" : "info"} title={result === "failed" ? SIGN_IN.failed : SIGN_IN.closed} className={styles.notice} />
      <IconButton label="Close" icon={<CloseIcon size={20} strokeWidth={2.4} />} onClick={onClose} />
    </div>
  );
}

/**
 * After a sign-in that did not finish the server brings the person back with ?signin=closed or ?signin=failed.
 * Say it once, then take the piece out of the address (history.replaceState keeps the router's own state), so a reload
 * or a shared link does not say it again. The notice goes away on its own when the person moves to another page.
 * The address is read in an effect, not with useSearchParams: that would make every page below the layout client-rendered.
 */
export function SignInNotice() {
  const pathname = usePathname();
  const [shown, setShown] = useState<{ result: SignInResult; at: string | null } | null>(null);

  useEffect(() => {
    const result = signinResult(window.location.search);
    if (!result) return;
    setShown({ result, at: pathname });
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", withoutSigninParam(here));
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visible = shown && shown.at === pathname ? shown.result : null;
  // The status line is always there, so a screen reader hears the text when it appears.
  return (
    <div role="status" className={styles.slot}>
      {visible ? <SignInNoticeBox result={visible} onClose={() => setShown(null)} /> : null}
    </div>
  );
}
