"use client";

import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, getMe, listEditions, removeBook } from "@/lib/api";
import { useMe } from "@/lib/me";
import { forgetPosition } from "@/lib/position";
import { REMOVE_BOOK } from "@/lib/words";
import { anotherModalOpen, mayHaveWorked } from "@/components/account/deleteAccount";
import { Modal } from "@/components/account/Modal";
import modal from "@/components/account/Modal.module.css";
import { usePresence } from "@/components/account/presence";
import { BinIcon, Button, Notice } from "@/components/ui";
import styles from "./RemoveBook.module.css";

/** A 401, a 403 or a 404 that does not mean "removed": the session ended, or another account signed in (another tab). */
export class NotYou extends Error {}

/** What to say when the book did not come back as removed. */
export function removeError(e: unknown): string {
  if (e instanceof NotYou) return REMOVE_BOOK.notYou;
  if (!(e instanceof ApiError) || mayHaveWorked(e)) return REMOVE_BOOK.unclear;
  if (e.status === 409 && !/^The server answered \d+$/.test(e.message)) return e.message;
  return REMOVE_BOOK.failed;
}

const ask = {
  list: (bookId: string) => listEditions(bookId),
  remove: removeBook,
  forget: forgetPosition,
  signedIn: async () => (await getMe()).user?.id ?? null,
};

/**
 * Remove the book and forget the reading place this browser kept for each of its editions. The editions are asked for first:
 * afterwards nobody can list them. They are added to `editions`, which the page keeps, so that a second press after a lost answer
 * still knows them.
 *
 * After a 401, a 403 or a 404 the server is asked who is signed in: a stranger is answered 404 too. The book counts as removed only
 * on a 404 while `opener` (who opened the dialog) is still signed in; otherwise NotYou. Throws what the server answered otherwise.
 */
export async function submitRemove(
  bookId: string,
  editions: Set<string>,
  opener: string | null,
  {
    list,
    remove,
    forget,
    signedIn,
  }: { list: (bookId: string) => Promise<{ id: string }[]>; remove: (bookId: string) => Promise<void>; forget: (editionId: string) => void; signedIn: () => Promise<string | null> } = ask,
): Promise<void> {
  await list(bookId).then(
    (listed) => listed.forEach((e) => editions.add(e.id)),
    () => undefined,
  );
  try {
    await remove(bookId);
  } catch (e) {
    if (!(e instanceof ApiError && [401, 403, 404].includes(e.status))) throw e;
    const now = await signedIn().catch(() => {
      throw new ApiError("Who is signed in is not known.", 0);
    });
    if (e.status !== 404 || opener === null || now !== opener) throw new NotYou();
  }
  editions.forEach(forget);
}

export interface RemoveBookDialogProps {
  bookId: string;
  /** Who was signed in when the dialog was opened. */
  userId: string | null;
  /** The editions whose reading places go with the book: the page's, and each one a press listed. */
  editions: Set<string>;
  /** Ask the server who is signed in again. */
  refresh: () => Promise<void>;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
}

/** "Remove this book?": what goes and what stays, Cancel and one press on "Remove it". Then the shelf, loaded again. */
export function RemoveBookDialog({ bookId, userId, editions, refresh, onClose, returnFocusTo = null, closing = false }: RemoveBookDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saidId = useId();
  const [goes, stays] = REMOVE_BOOK.body;

  async function remove() {
    if (busy || closing) return;
    setBusy(true);
    setError(null);
    try {
      await submitRemove(bookId, editions, userId);
      // a full load, in place of this page: nothing of the book stays on screen, and Back does not return to it
      window.location.replace("/");
    } catch (err) {
      if (err instanceof NotYou) void refresh();
      setError(removeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal label={REMOVE_BOOK.title} describedBy={saidId} busy={busy} onClose={onClose} returnFocusTo={returnFocusTo} closing={closing}>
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
  const { user, refresh } = useMe();
  const [userId, setUserId] = useState<string | null>(null);
  // lives as long as the page: a dialog opened again still knows what an earlier press listed
  const editions = useRef(new Set<string>());
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  // each opening is a new dialog, with no old error
  const [opening, setOpening] = useState(0);
  const { mounted, closing } = usePresence(open);
  // an open dialog stays, whatever the page behind it learns meanwhile: it has something to say
  if (!book.can_remove && !mounted) return null;
  return (
    <div className={styles.row}>
      <Button
        variant="quiet"
        size="md"
        iconStart={<BinIcon size={20} />}
        onClick={(e) => {
          if (anotherModalOpen(document)) return;
          setOpener(e.currentTarget);
          setUserId(user?.id ?? null);
          if (editionId) editions.current.add(editionId);
          setOpening((n) => n + 1);
          setOpen(true);
        }}
      >
        {REMOVE_BOOK.button}
      </Button>
      {mounted
        ? createPortal(<RemoveBookDialog key={opening} bookId={book.id} userId={userId} editions={editions.current} refresh={refresh} onClose={() => setOpen(false)} returnFocusTo={opener} closing={closing} />, document.body)
        : null}
    </div>
  );
}
