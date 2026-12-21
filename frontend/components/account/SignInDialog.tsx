"use client";

import { signInUrl } from "@/lib/api";
import { SIGN_IN } from "@/lib/words";
import { Starburst } from "@/components/ui";
import { GoogleButton } from "./GoogleButton";
import { Modal } from "./Modal";
import styles from "./Modal.module.css";

export interface SignInDialogProps {
  /** The page to come back to after Google (a path on this site, without any `signin` piece). */
  next: string;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the control that opened it. */
  returnFocusTo?: HTMLElement | null;
  /** The dialog is leaving: it plays its exit and takes no input. */
  closing?: boolean;
}

/** The sign-in dialog (frames B4SignIn and B4SignInPhone): the shared Modal with the title, one line, the Google button and the small print. */
export function SignInDialog({ next, onClose, returnFocusTo = null, closing = false }: SignInDialogProps) {
  return (
    <Modal label="Sign in" onClose={onClose} returnFocusTo={returnFocusTo} closing={closing}>
      <div className={styles.head}>
        <Starburst text={SIGN_IN.burst} colour="sky" size={26} width={96} height={70} tilt={-8} />
        <h2 className={styles.title}>{SIGN_IN.title}</h2>
      </div>
      <p className={styles.text}>{SIGN_IN.body}</p>
      <GoogleButton href={signInUrl(next)} />
      <p className={styles.small}>{SIGN_IN.smallPrint}</p>
    </Modal>
  );
}
