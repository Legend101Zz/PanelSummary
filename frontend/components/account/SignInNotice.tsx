"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { ACCOUNT, SIGN_IN } from "@/lib/words";
import { CloseIcon, IconButton, Notice } from "@/components/ui";
import { landedAfterDelete, withoutDeletedMark } from "./deletedNotice";
import { noticeAfterMove, signinResult, withoutSigninParam, type ShownNotice } from "./signin";
import styles from "./SignInNotice.module.css";

export type SignInResult = NonNullable<ShownNotice>["result"];

const SAYS: Record<SignInResult, string> = { closed: SIGN_IN.closed, failed: SIGN_IN.failed, deleted: ACCOUNT.deleted };

/** The notice itself (no browser parts): a warning note for `failed`, a sky note for the others. */
export function SignInNoticeBox({ result, onClose }: { result: SignInResult; onClose: () => void }) {
  return (
    <div className={styles.box}>
      <Notice tone={result === "failed" ? "needs" : "info"} title={SAYS[result]} className={styles.notice} />
      <IconButton label="Close" icon={<CloseIcon size={20} strokeWidth={2.4} />} onClick={onClose} />
    </div>
  );
}

/** Space between the top bar and the notice, and the top used until the bar has been measured. */
const GAP = 12;
const FALLBACK_TOP = 68 + GAP;

export type NoticePlacement = "content" | "reader";

/**
 * After a sign-in that did not finish the server brings the person back with ?signin=closed or ?signin=failed; after an account was deleted
 * the shelf is opened with a mark on its history entry (deletedNotice.ts).
 * Say it once, then take the piece out of the address (or the mark off the entry), so a reload or a shared link does not say it again. The notice is gone
 * for good when the person moves to another path (it does not come back on Back).
 * The address is read in an effect, not with useSearchParams: that would make every page below the layout client-rendered.
 * Placement: "content" sits at the top of the app frame's content area (in the flow, never over the rail); "reader" is
 * fixed just below the reader's top bar (the reader is one fixed screen, so there is no flow to sit in).
 */
export function SignInNotice({ placement = "content" }: { placement?: NoticePlacement }) {
  const pathname = usePathname();
  const [shown, setShown] = useState<ShownNotice>(null);

  useEffect(() => {
    const deleted = landedAfterDelete(window.history.state);
    const result = deleted ? "deleted" : signinResult(window.location.search);
    if (!result) return;
    setShown({ result, at: pathname });
    // Deferred on purpose. On a full page load this effect runs BEFORE Next's own: a child's effect runs before its parent's, and
    // Next installs its history.replaceState patch (and writes its marker and tree into the first entry) in an effect of AppRouter.
    // Called now, replaceState(null, ...) would hit the native function, wipe that entry, and the first Back after a client move
    // would change the address but leave the page. After the timer the patched function keeps the marker and syncs the router's URL.
    // Cleared on unmount; the dev double run (StrictMode) reads the address again, which still has the piece, and schedules once more.
    const timer = window.setTimeout(() => {
      if (deleted) {
        // the state holds Next's marker and tree already: they stay, only our mark goes
        window.history.replaceState(withoutDeletedMark(window.history.state), "");
        return;
      }
      const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      // null state: Next's documented form (it copies its marker and tree into the entry and syncs its router's URL)
      window.history.replaceState(null, "", withoutSigninParam(here));
    }, 0);
    return () => window.clearTimeout(timer);
    // once, when the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The person moved to another path: forget the notice for good.
  useEffect(() => {
    setShown((s) => noticeAfterMove(s, pathname));
  }, [pathname]);

  const visible = noticeAfterMove(shown, pathname)?.result ?? null;

  // "reader": just under the top bar, wherever it ends (the reader's bar is 68 px, or two rows on a phone; the PDF viewer's is 56 px).
  // Measured when the notice appears, again when the window changes size and once more shortly after (the bar may still be loading).
  const [top, setTop] = useState(FALLBACK_TOP);
  useEffect(() => {
    if (placement !== "reader" || !visible) return;
    const measure = () => {
      const bar = document.querySelector("header");
      if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom) + GAP);
    };
    measure();
    const later = [window.setTimeout(measure, 300), window.setTimeout(measure, 1500)];
    window.addEventListener("resize", measure);
    return () => {
      later.forEach((t) => window.clearTimeout(t));
      window.removeEventListener("resize", measure);
    };
  }, [placement, visible]);
  // The status line is always there, so a screen reader hears the text when it appears.
  return (
    <div role="status" className={placement === "reader" ? styles.reader : styles.content} style={placement === "reader" ? ({ top } as CSSProperties) : undefined}>
      {visible ? <SignInNoticeBox result={visible} onClose={() => setShown(null)} /> : null}
    </div>
  );
}
