"use client";

import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, listEditions, removeBook } from "@/lib/api";
import { useMe } from "@/lib/me";
import { forgetPosition } from "@/lib/position";
import { REMOVE_BOOK } from "@/lib/words";
import { anotherModalOpen, mayHaveWorked } from "@/components/account/deleteAccount";
import { Modal } from "@/components/account/Modal";
import modal from "@/components/account/Modal.module.css";
import { usePresence } from "@/components/account/presence";
import { BinIcon, Button, Notice } from "@/components/ui";
import styles from "./RemoveBook.module.css";

/** What to say when the book did not come back as removed (a 404 is not asked about: submitRemove counts it as removed). */
export function removeError(e: unknown): string {
  if (!(e instanceof ApiError) || mayHaveWorked(e)) return REMOVE_BOOK.unclear;
  if (e.status === 409 && !/^The server answered \d+$/.test(e.message)) return e.message;
  return REMOVE_BOOK.failed;
}

const ask = {
  list: (bookId: string) => listEditions(bookId),
  remove: removeBook,
  forget: forgetPosition,
};

/**
 * Remove the book and forget the reading place this browser kept for each of its editions. A book that is gone already counts as
 * removed. The editions are asked for first: afterwards nobody can list them. Throws what the server answered otherwise.
 */
export async function submitRemove(
  bookId: string,
  knownEditionIds: string[],
  { list, remove, forget }: { list: (bookId: string) => Promise<{ id: string }[]>; remove: (bookId: string) => Promise<void>; forget: (editionId: string) => void } = ask,
): Promise<void> {
  const listed = await list(bookId).then(
    (editions) => editions.map((e) => e.id),
    () => [],
  );
  try {
    await remove(bookId);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  new Set([...knownEditionIds, ...listed]).forEach(forget);
}

export interface RemoveBookDialogProps {
  bookId: string;
  /** The edition the page shows, if any. */
  editionId?: string;
  /** Ask the server who is signed in again (a 401 means nobody is any more). */
  refresh: () => Promise<void>;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
}

/** "Remove this book?": what goes and what stays, Cancel and one press on "Remove it". Then the shelf, loaded again. */
export function RemoveBookDialog({ bookId, editionId, refresh, onClose, returnFocusTo = null, closing = false }: RemoveBookDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saidId = useId();
  const [goes, stays] = REMOVE_BOOK.body;

  async function remove() {
    if (busy || closing) return;
    setBusy(true);
    setError(null);
    try {
      await submitRemove(bookId, editionId ? [editionId] : []);
      // a full load, in place of this page: nothing of the book stays on screen, and Back does not return to it
      window.location.replace("/");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) void refresh();
      setError(removeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal label={REMOVE_BOOK.title} describedBy={saidId} onClose={busy ? () => undefined : onClose} returnFocusTo={returnFocusTo} closing={closing}>
      <h2 className={`${modal.title} ${styles.title}`}>{REMOVE_BOOK.title}</h2>
      <div id={saidId} className={styles.said}>
        <p>{goes}</p>
        <Notice tone="note" className={styles.stays}>
          {stays}
        </Notice>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.buttons}>
        <Button variant="secondary" size="md" disabled={busy} onClick={onClose}>
          {REMOVE_BOOK.cancel}
        </Button>
        <Button variant="danger" size="md" iconStart={<BinIcon size={20} />} loading={busy} accessibleName={busy ? `${REMOVE_BOOK.confirm}: ${REMOVE_BOOK.busy.toLowerCase()}` : undefined} onClick={remove}>
          {busy ? REMOVE_BOOK.busy : REMOVE_BOOK.confirm}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * The quiet "Remove this book…" at the end of a book's page, and its dialog. Shown only when the server says the book can be removed
 * (`can_remove`: the person who has the book, and never the installed sample).
 */
export function RemoveBook({ book, editionId }: { book: { id: string; can_remove?: boolean }; editionId?: string }) {
  const { refresh } = useMe();
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  // each opening is a new dialog, with no old error
  const [opening, setOpening] = useState(0);
  const { mounted, closing } = usePresence(open);
  if (!book.can_remove) return null;
  return (
    <div className={styles.row}>
      <Button
        variant="quiet"
        size="md"
        iconStart={<BinIcon size={20} />}
        onClick={(e) => {
          if (anotherModalOpen(document)) return;
          setOpener(e.currentTarget);
          setOpening((n) => n + 1);
          setOpen(true);
        }}
      >
        {REMOVE_BOOK.button}
      </Button>
      {mounted
        ? createPortal(<RemoveBookDialog key={opening} bookId={book.id} editionId={editionId} refresh={refresh} onClose={() => setOpen(false)} returnFocusTo={opener} closing={closing} />, document.body)
        : null}
    </div>
  );
}
