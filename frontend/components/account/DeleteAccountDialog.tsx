"use client";

import { useId, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { BinIcon, Button } from "@/components/ui";
import { confirmsDelete, deleteError, submitDelete } from "./deleteAccount";
import { Modal } from "./Modal";
import modal from "./Modal.module.css";
import styles from "./HandleDialog.module.css";

export interface DeleteAccountDialogProps {
  /** The signed-in person's handle: what they type to confirm. */
  handle: string;
  /** Ask the server who is signed in again (a 401 means nobody is any more). */
  refresh: () => Promise<void>;
  onClose: () => void;
  /** Where focus goes when the dialog closes: the button that opened it. */
  returnFocusTo?: HTMLElement | null;
}

/**
 * "Delete your account?": the sentence, a field to type the handle in, Cancel and the danger button, off until the handle matches.
 * The server deletes the account and the manga and clears the session; then the page is loaded again at `/` (nothing of the
 * person stays in memory). A refusal shows as a plain line here. It is never opened over another dialog (see anotherModalOpen).
 */
export function DeleteAccountDialog({ handle, refresh, onClose, returnFocusTo = null }: DeleteAccountDialogProps) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const ready = confirmsDelete(typed, handle);

  async function remove(e?: FormEvent) {
    e?.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await submitDelete(typed, handle); // what was typed: the server checks it too
      // a full page load: the session is gone, and nothing of the person stays in memory
      window.location.assign("/");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) void refresh(); // nobody is signed in any more: the chapter turns into the guest view
      setError(deleteError(err));
      setBusy(false);
    }
  }

  return (
    <Modal label={ACCOUNT.deleteTitle} onClose={busy ? () => undefined : onClose} returnFocusTo={returnFocusTo}>
      <h2 className={`${modal.title} ${styles.title}`}>{ACCOUNT.deleteTitle}</h2>
      <p className={modal.text}>{ACCOUNT.deleteBody}</p>
      <form className={styles.form} onSubmit={remove} noValidate>
        <div className={styles.field}>
          <label htmlFor={fieldId} className={styles.label}>
            {ACCOUNT.deleteField(handle)}
          </label>
          <input
            id={fieldId}
            className={`${styles.input} ${styles.plainInput}`}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setError(null);
            }}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            aria-describedby={error ? errorId : undefined}
          />
          {error ? (
            <p id={errorId} className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className={styles.buttons}>
          <Button variant="secondary" size="md" disabled={busy} onClick={onClose}>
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
