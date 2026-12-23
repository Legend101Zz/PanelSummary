"use client";

import { useId, useState, type FormEvent } from "react";
import { leaveWithoutKey } from "@/lib/keyStayed";
import { useMe } from "@/lib/me";
import { ACCOUNT } from "@/lib/words";
import { BinIcon, Button, Notice } from "@/components/ui";
import { confirmsDelete, deleteError, submitDelete } from "./deleteAccount";
import { landAfterDelete } from "./deletedNotice";
import { Modal } from "./Modal";
import { isUnauthorized } from "./saveError";
import modal from "./Modal.module.css";
import styles from "./HandleDialog.module.css";

export interface DeleteAccountDialogProps {
  /** The signed-in person's handle: what they type to confirm. */
  handle: string;
  /** Ask the server who is signed in again. After a 401 nobody is any more: asked when the dialog closes, because the answer takes the dialog away. */
  refresh: () => Promise<void>;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the button that opened it. */
  returnFocusTo?: HTMLElement | null;
  /** The dialog is leaving: it plays its exit and does nothing more. */
  closing?: boolean;
}

/** The field to type the handle in. While the server is asked it is read-only, not off: a field that is off lets go of the focus. */
export function DeleteAccountField({ id, value, busy, errorId, onChange }: { id: string; value: string; busy: boolean; errorId?: string; onChange: (typed: string) => void }) {
  return (
    <input
      id={id}
      className={`${styles.input} ${styles.plainInput}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoComplete="off"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      readOnly={busy}
      aria-describedby={errorId}
    />
  );
}

/**
 * "Delete your account?": what goes and what stays, a field to type the handle in, Cancel and the danger button, off until the handle matches.
 * The server deletes the account and clears the session (what it keeps: app/deletion.py); then the page is loaded again at `/` (nothing of the
 * person stays in memory). The person's own model key leaves this browser before that. A refusal shows as a plain line here. It is never opened over another dialog (see anotherModalOpen).
 */
export function DeleteAccountDialog({ handle, refresh, onClose, returnFocusTo = null, closing = false }: DeleteAccountDialogProps) {
  const me = useMe();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // a 401: nobody is signed in any more. The page behind is told when the dialog closes, so what it says can be read first
  const [signedOut, setSignedOut] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const saidId = useId();
  const [goes, stays, code] = ACCOUNT.deleteBody;
  const ready = confirmsDelete(typed, handle);

  async function remove(e?: FormEvent) {
    e?.preventDefault();
    if (busy || closing || !ready) return;
    setBusy(true);
    setError(null);
    try {
      // the person's own model key goes out of this browser first. What was typed goes along: the server checks it too
      await leaveWithoutKey(me, () => submitDelete(typed, handle));
      landAfterDelete();
    } catch (err) {
      setSignedOut(isUnauthorized(err));
      setError(deleteError(err));
      setBusy(false);
    }
  }

  function close() {
    onClose();
    if (signedOut) void refresh(); // the chapter turns into the guest's view
  }

  return (
    // signed out: the button that opened the dialog is about to go, so focus goes to the page
    <Modal label={ACCOUNT.deleteTitle} describedBy={saidId} busy={busy} onClose={close} returnFocusTo={signedOut ? null : returnFocusTo} closing={closing}>
      <h2 className={`${modal.title} ${styles.title}`}>{ACCOUNT.deleteTitle}</h2>
      <div id={saidId} className={styles.said}>
        <p>{goes}</p>
        <Notice tone="note" className={styles.stays}>
          {stays}
        </Notice>
        <p>{code}</p>
      </div>
      <form className={styles.form} onSubmit={remove} noValidate>
        <div className={styles.field}>
          <label htmlFor={fieldId} className={styles.label}>
            {ACCOUNT.deleteField(handle)}
          </label>
          <DeleteAccountField
            id={fieldId}
            value={typed}
            busy={busy}
            errorId={error ? errorId : undefined}
            onChange={(value) => {
              setTyped(value);
              setError(null);
            }}
          />
          {error ? (
            <p id={errorId} className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={styles.buttons}>
          <Button variant="secondary" size="md" disabled={busy} onClick={close}>
            {ACCOUNT.deleteCancel}
          </Button>
          <Button variant="danger" size="md" type="submit" iconStart={<BinIcon size={20} />} disabled={!ready || busy} loading={busy} accessibleName={busy ? `${ACCOUNT.deleteConfirm}: ${ACCOUNT.deleteBusy.toLowerCase()}` : undefined}>
            {busy ? ACCOUNT.deleteBusy : ACCOUNT.deleteConfirm}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
