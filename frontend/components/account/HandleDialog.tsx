"use client";

import { useId, useState, type FormEvent } from "react";
import type { MeUser } from "@/lib/api";
import { ApiError, updateMe } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { Button } from "@/components/ui";
import { cleanHandle, handleProblem } from "./handle";
import { Modal } from "./Modal";
import { isUnauthorized, saveError, saveMe } from "./saveError";
import modal from "./Modal.module.css";
import styles from "./HandleDialog.module.css";

export interface HandleDialogProps {
  user: MeUser;
  /** Ask the server who is signed in again; once `welcomed` is true the provider takes the dialog away. */
  refresh: () => Promise<void>;
  /** Close, Esc and the scrim: the page does not show the dialog again until it is loaded again. */
  onDismiss: () => void;
  /** The dialog is leaving: it plays its exit and does nothing more (no save, no second dismiss). */
  closing?: boolean;
}

/**
 * The first sign-in: "This is your handle". Shown once, while `welcomed` is false. Save checks the handle with the server's rules first
 * (no request for one that cannot be taken), then sends it; the Keep it button sends `welcomed: true` and shows the error line if that fails.
 * Close, Esc and the scrim always close the dialog for this page view, whatever the request does: they send `welcomed: true` in the
 * background and do not wait for it (a Close that does not close would leave the page inert). It has no frame of its own: it is the
 * sign-in dialog's look with a field.
 */
export function HandleDialog({ user, refresh, onDismiss, closing = false }: HandleDialogProps) {
  const [value, setValue] = useState(user.handle);
  // `invalid`: the handle itself was refused (the check here, or a 422 on Save). Any other failure is a line only.
  const [error, setError] = useState<{ text: string; invalid: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();

  async function run(patch: { handle: string } | { welcomed: true }) {
    if (busy || closing) return;
    setBusy(true);
    setError(null);
    try {
      await saveMe(patch);
      await refresh();
    } catch (e) {
      if (isUnauthorized(e)) void refresh(); // nobody is signed in any more: the provider takes the dialog away
      setError({ text: saveError(e), invalid: "handle" in patch && e instanceof ApiError && e.status === 422 });
    } finally {
      setBusy(false);
    }
  }

  function save(e?: FormEvent) {
    e?.preventDefault();
    if (busy || closing) return;
    const handle = cleanHandle(value);
    const problem = handleProblem(handle);
    if (problem) {
      setError({ text: problem, invalid: true });
      return;
    }
    void run({ handle });
  }
  const keep = () => void run({ welcomed: true });
  /** Close, Esc, scrim: gone now. `welcomed: true` goes out on the side (not while a request of the dialog is running); nothing waits for it. */
  function dismiss() {
    if (closing) return;
    onDismiss();
    if (!busy) void updateMe({ welcomed: true }).then(refresh, () => {});
  }

  return (
    <Modal label={ACCOUNT.dialogTitle} onClose={dismiss} closing={closing}>
      <h2 className={`${modal.title} ${styles.title}`}>{ACCOUNT.dialogTitle}</h2>
      <p className={modal.text}>{ACCOUNT.dialogBody}</p>
      <form className={styles.form} onSubmit={save} noValidate>
        <div className={styles.field}>
          <label htmlFor={fieldId} className={styles.label}>
            {ACCOUNT.dialogField}
          </label>
          <div className={styles.inputWrap}>
            <span aria-hidden="true" className={styles.at}>
              @
            </span>
            <input
              id={fieldId}
              className={styles.input}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={error?.invalid ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          {error ? (
            <p id={errorId} className={styles.error} role="alert">
              {error.text}
            </p>
          ) : null}
        </div>
        <div className={styles.buttons}>
          <Button variant="secondary" size="md" disabled={busy} onClick={keep}>
            {ACCOUNT.keepIt}
          </Button>
          <Button variant="primary" size="md" type="submit" disabled={busy}>
            {ACCOUNT.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
