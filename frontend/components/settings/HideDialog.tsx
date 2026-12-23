"use client";

import { useId, useState } from "react";
import { Modal } from "@/components/account/Modal";
import modal from "@/components/account/Modal.module.css";
import { Button, LockIcon } from "@/components/ui";
import { REPORTS } from "@/lib/words";
import styles from "./reports.module.css";

export interface HideDialogProps {
  /** The manga's title. */
  title: string;
  /** Nobody but the site owner will see it: it is their own, or nobody's. */
  alone: boolean;
  /** Hide it. Why that did not work, or "" when it did: then the dialog is closed from outside. */
  onHide: () => Promise<string>;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
}

/** "Hide this manga?": what hiding does, Cancel and one press. */
export function HideDialog({ title, alone, onHide, onClose, returnFocusTo = null, closing = false }: HideDialogProps) {
  const saidId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function hide() {
    if (busy || closing) return;
    setBusy(true);
    setProblem("");
    setProblem(await onHide());
    setBusy(false);
  }
  return (
    <Modal label={REPORTS.ask.title} describedBy={saidId} busy={busy} onClose={onClose} returnFocusTo={returnFocusTo} closing={closing}>
      <h2 className={`${modal.title} ${styles.askTitle}`}>{REPORTS.ask.title}</h2>
      <div id={saidId} className={styles.asked}>
        <p>
          <b>{title}</b>
        </p>
        <p>{REPORTS.ask.body(alone)}</p>
      </div>
      <div className={styles.askFoot}>
        {/* the room of the longest sentence is kept, so the buttons stay where they are */}
        <div className={styles.says}>
          <span aria-hidden="true" className={styles.reserve}>
            {REPORTS.unclear}
          </span>
          {problem ? <p role="alert">{problem}</p> : null}
        </div>
        <div className={styles.askButtons}>
          <Button disabled={busy} onClick={onClose}>
            {REPORTS.ask.cancel}
          </Button>
          <Button variant="danger" iconStart={<LockIcon size={20} />} loading={busy} onClick={hide}>
            {REPORTS.hide}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
