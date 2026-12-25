"use client";

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "@/components/account/Modal";
import modal from "@/components/account/Modal.module.css";
import { Button, RadioList, Starburst } from "@/components/ui";
import { ApiError, NOTE_MAX, reportBook, withLink, type ReportReason } from "@/lib/api";
import { FEED, REPORT } from "@/lib/words";
import { reportError } from "./reportError";
import styles from "./ReportDialog.module.css";

const REASONS = (Object.keys(REPORT.reasons) as ReportReason[]).map((value) => ({ value, label: REPORT.reasons[value] }));
/** From here on the field says how many letters are left. */
const FEW = 50;

export interface ReportDialogProps {
  bookId: string;
  /** The secret link that this person reads it with: without it the server would say that there is no such manga. */
  link?: string;
  /** The dialog closes. `gone`: it had said that the manga is not there any more. */
  onClose: (gone: boolean) => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
}

/** "Report this manga": a reason, a few words, and one request for each press. What the person wrote stays until it has arrived. */
export function ReportDialog({ bookId, link, onClose, returnFocusTo = null, closing = false }: ReportDialogProps) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const underWay = useRef(false);
  /** How it ended, and how high the form was that it stands in place of: a second tap on the button does not land beside a smaller dialog, and close it. */
  const [ended, setEnded] = useState<{ how: "sent" | "gone"; room: number } | null>(null);
  const left = NOTE_MAX - note.length;

  useLayoutEffect(() => outcome.current?.focus(), [ended]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (underWay.current || closing) return;
    if (!reason) {
      setProblem(REPORT.choose);
      form.current?.querySelector("input")?.focus();
      return;
    }
    underWay.current = true;
    setBusy(true);
    setProblem("");
    const end = (how: "sent" | "gone") => setEnded({ how, room: form.current?.offsetHeight ?? 0 });
    try {
      await (link ? withLink(link).reportBook : reportBook)(bookId, reason, note.trim());
      end("sent");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) end("gone");
      else setProblem(reportError(error));
    } finally {
      underWay.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal label={REPORT.title} busy={busy} onClose={() => onClose(ended?.how === "gone")} returnFocusTo={returnFocusTo} closing={closing}>
      <h2 id={`${id}title`} className={`${modal.title} ${styles.title}`}>
        {REPORT.title}
      </h2>
      {ended ? (
        <div className={styles.ended} style={{ minHeight: ended.room }}>
          {ended.how === "sent" ? <Starburst text={REPORT.burst} colour="sky" size={26} width={150} height={112} pop /> : null}
          <p ref={outcome} tabIndex={-1} className={styles.outcome}>
            {ended.how === "sent" ? REPORT.sent : FEED.gone}
          </p>
        </div>
      ) : (
        <form ref={form} className={styles.form} onSubmit={send}>
          <RadioList
            labelledBy={`${id}title`}
            name={`${id}reason`}
            options={REASONS}
            value={reason}
            onChange={(chosen) => {
              setReason(chosen);
              setProblem("");
            }}
          />
          <div className={styles.field}>
            <div className={styles.labels}>
              <label htmlFor={`${id}note`} className={styles.label}>
                {REPORT.note}
              </label>
              <span className={styles.left} data-off={left > FEW ? "" : undefined}>
                {REPORT.left(left)}
              </span>
            </div>
            <textarea id={`${id}note`} className={styles.note} rows={3} maxLength={NOTE_MAX} readOnly={busy} value={note} onChange={(e) => setNote(e.target.value)} />
            {/* not with every letter */}
            <p role="status" className="sr-only">
              {left <= FEW && left % 10 === 0 ? REPORT.left(left) : ""}
            </p>
          </div>
          <p className={modal.small}>{REPORT.smallPrint}</p>
          <div className={styles.foot}>
            {/* the room of the longest sentence is kept, so nothing moves when one comes */}
            <div className={styles.says}>
              <span aria-hidden="true" className={styles.reserve}>
                {REPORT.unclear}
              </span>
              {problem ? <p role="alert">{problem}</p> : null}
            </div>
            <Button type="submit" variant="primary" loading={busy} accessibleName={busy ? `${REPORT.send}: ${REPORT.sending.toLowerCase()}` : undefined}>
              {busy ? REPORT.sending : REPORT.send}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
