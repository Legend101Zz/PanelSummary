"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { SIGN_IN } from "@/lib/words";
import { CloseIcon, IconButton, Notice } from "@/components/ui";
import { noticeAfterMove, signinResult, withoutSigninParam, type ShownNotice } from "./signin";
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

/** Space between the top bar and the notice, and the top used until the bar has been measured. */
const GAP = 12;
const FALLBACK_TOP = 68 + GAP;

export type NoticePlacement = "content" | "reader";

/**
 * After a sign-in that did not finish the server brings the person back with ?signin=closed or ?signin=failed.
 * Say it once, then take the piece out of the address, so a reload or a shared link does not say it again. The notice is gone
 * for good when the person moves to another path (it does not come back on Back).
 * The address is read in an effect, not with useSearchParams: that would make every page below the layout client-rendered.
 * Placement: "content" sits at the top of the app frame's content area (in the flow, never over the rail); "reader" is
 * fixed just below the reader's top bar (the reader is one fixed screen, so there is no flow to sit in).
 */
export function SignInNotice({ placement = "content" }: { placement?: NoticePlacement }) {
  const pathname = usePathname();
  const [shown, setShown] = useState<ShownNotice>(null);

  useEffect(() => {
    const result = signinResult(window.location.search);
    if (!result) return;
    setShown({ result, at: pathname });
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    // null state: Next's documented form. Next copies its own marker and tree into the entry and syncs its router,
    // so its idea of the URL loses ?signin= too (a refresh or a reload does not bring it back).
    window.history.replaceState(null, "", withoutSigninParam(here));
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
