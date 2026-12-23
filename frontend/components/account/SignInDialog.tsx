"use client";

import { signInUrl } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { makingKnown, useMe } from "@/lib/me";
import { PRIVACY_LINK, SIGN_IN, signInWords } from "@/lib/words";
import { Starburst, TextLink } from "@/components/ui";
import { GoogleButton } from "./GoogleButton";
import { Modal } from "./Modal";
import styles from "./Modal.module.css";

export interface SignInDialogProps {
  /** The page to come back to after Google (a path on this site, without any `signin` piece). */
  next: string;
  /** What the person pressed, when it was Save: the words name it. */
  reason?: "save";
  /** The person goes on to Google. */
  onLeave?: () => void;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
  /** The dialog is leaving: it plays its exit and takes no input. */
  closing?: boolean;
}

/** The sign-in dialog (frames B4SignIn and B4SignInPhone): the shared Modal with the title, one line, the Google button, the small print and the way to the Privacy page. */
export function SignInDialog({ next, reason, onLeave, onClose, returnFocusTo = null, closing = false }: SignInDialogProps) {
  const words = signInWords(makingKnown(useMe()), FEATURES, reason);
  return (
    <Modal label="Sign in" onClose={onClose} returnFocusTo={returnFocusTo} closing={closing}>
      <div className={styles.head}>
        <Starburst text={SIGN_IN.burst} colour="sky" size={26} width={96} height={70} tilt={-8} />
        <h2 className={styles.title}>{words.title}</h2>
      </div>
      <p className={styles.text}>
        {words.body}
        {words.free ? (
          <>
            {" "}
            <b>{words.free}</b>
          </>
        ) : null}
      </p>
      <GoogleButton href={signInUrl(next)} onClick={onLeave} />
      <div className={styles.smallPrint}>
        <p className={styles.small}>{SIGN_IN.smallPrint}</p>
        {/* a move to another page closes the dialog (SignInProvider); on the Privacy page itself the link closes it */}
        <TextLink href="/privacy" kind="secondary" onClick={/^\/privacy(?:\?|$)/.test(next) ? onClose : undefined}>
          {PRIVACY_LINK}
        </TextLink>
      </div>
    </Modal>
  );
}
