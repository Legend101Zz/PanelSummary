"use client";

import { useId, useState, type FormEvent } from "react";
import type { MeUser } from "@/lib/api";
import { updateMe } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { Button } from "@/components/ui";
import { cleanHandle, handleProblem } from "./handle";
import { Modal } from "./Modal";
import { saveError } from "./saveError";
import modal from "./Modal.module.css";
import styles from "./HandleDialog.module.css";

export interface HandleDialogProps {
  user: MeUser;
  /** Ask the server who is signed in again; once `welcomed` is true the provider takes the dialog away. */
  refresh: () => Promise<void>;
}

/**
 * The first sign-in: "This is your handle". Shown once, while `welcomed` is false. Save checks the handle with the server's rules first
 * (no request for one that cannot be taken), then sends it; Keep it sends `welcomed: true`. Close, Esc and the scrim count as Keep it,
 * so it really shows once. It has no frame of its own: it is the sign-in dialog's look with a field.
 */
export function HandleDialog({ user, refresh }: HandleDialogProps) {
  const [value, setValue] = useState(user.handle);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();

  async function run(patch: { handle: string } | { welcomed: true }) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateMe(patch);
      await refresh();
    } catch (e) {
      setError(saveError(e));
    } finally {
      setBusy(false);
    }
  }

  function save(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    const handle = cleanHandle(value);
    const problem = handleProblem(handle);
    if (problem) {
      setError(problem);
      return;
    }
    void run({ handle });
  }
  const keep = () => void run({ welcomed: true });

  return (
    <Modal label={ACCOUNT.dialogTitle} onClose={keep}>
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
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          {error ? (
            <p id={errorId} className={styles.error} role="alert">
              {error}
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
