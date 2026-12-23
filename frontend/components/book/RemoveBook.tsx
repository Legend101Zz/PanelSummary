"use client";

import { useEffect, useId, useRef, useState } from "react";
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

/** Nobody could say who is signed in, so the removal was not sent. */
export class NotSent extends Error {}

/** Who the page's book was given to: the person who was signed in as the page opened (`id`; null while that is not known), and the handle on the book. */
export interface Person {
  id: string | null;
  handle: string | null;
}

/** The signed-in person has the page's book: it names them, or (a book from before accounts) nobody. Anyone else is not who it was given to. */
export const whoHasIt = (handle: string | null, user: { id: string; handle: string } | null): Person => ({ id: user && (handle === null || handle === user.handle) ? user.id : null, handle });

/** What to say when the book did not come back as removed. */
export function removeError(e: unknown): string {
  if (e instanceof NotSent) return REMOVE_BOOK.failed;
  if (e instanceof NotYou) return REMOVE_BOOK.notYou;
  if (!(e instanceof ApiError) || mayHaveWorked(e)) return REMOVE_BOOK.unclear;
  if (e.status === 409 && !/^The server answered \d+$/.test(e.message)) return e.message;
  return REMOVE_BOOK.failed;
}

const ask = {
  list: (bookId: string) => listEditions(bookId),
  remove: removeBook,
  forget: forgetPosition,
  signedIn: async (): Promise<{ id: string; handle: string } | null> => (await getMe()).user,
};

/**
 * Remove the book and forget the reading place this browser kept for each of its editions. The editions are asked for first:
 * afterwards nobody can list them. They are added to `editions`, which the page keeps, so that a second press after a lost answer
 * still knows them.
 *
 * After a 401, a 403 or a 404 the server is asked who is signed in: a stranger is answered 404 too. The book counts as removed only
 * on a 404 while `person` (who was signed in as the page opened) is still signed in; otherwise NotYou. When that was not known it is asked
 * before anything is sent, and kept in `person`. Throws what the server answered otherwise.
 */
export async function submitRemove(
  bookId: string,
  editions: Set<string>,
  person: Person,
  {
    list,
    remove,
    forget,
    signedIn,
  }: { list: (bookId: string) => Promise<{ id: string }[]>; remove: (bookId: string) => Promise<void>; forget: (editionId: string) => void; signedIn: () => Promise<{ id: string; handle: string } | null> } = ask,
): Promise<void> {
  if (person.id === null) {
    const now = await signedIn().catch(() => {
      throw new NotSent();
    });
    person.id = whoHasIt(person.handle, now).id;
    if (person.id === null) throw new NotYou();
  }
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
    if (e.status !== 404 || now?.id !== person.id) throw new NotYou();
  }
  editions.forEach(forget);
}

export interface RemoveBookDialogProps {
  bookId: string;
  /** Who was signed in as the page opened: the page's one record, whichever dialog asks. */
  person: Person;
  /** The editions whose reading places go with the book: the page's, and each one a press listed. */
  editions: Set<string>;
  /** Ask the server who is signed in again. */
  refresh: () => Promise<void>;
  /** The dialog closes. `stranger`: it had said that this is another person now, so the page behind it is no longer theirs. */
  onClose: (stranger: boolean) => void;
  returnFocusTo?: HTMLElement | null;
  closing?: boolean;
  /** Pages of this book are being drawn with free pages as the dialog opens: they count, though nobody will see them. */
  pagesAtWork?: boolean;
}

/** "Remove this book?": what goes and what stays, Cancel and one press on "Remove it". Then the shelf, loaded again. */
export function RemoveBookDialog({ bookId, person, editions, refresh, onClose, returnFocusTo = null, closing = false, pagesAtWork = false }: RemoveBookDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stranger, setStranger] = useState(false);
  const saidId = useId();
  const [goes, stays] = REMOVE_BOOK.body;
  const close = () => onClose(stranger);

  async function remove() {
    if (busy || closing) return;
    setBusy(true);
    setError(null);
    try {
      await submitRemove(bookId, editions, person);
      // a full load, in place of this page: nothing of the book stays on screen, and Back does not return to it
      window.location.replace("/shelf");
    } catch (err) {
      setStranger(err instanceof NotYou);
      if (err instanceof NotYou) void refresh();
      setError(removeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal label={REMOVE_BOOK.title} describedBy={saidId} busy={busy} onClose={close} returnFocusTo={returnFocusTo} closing={closing}>
      <h2 className={`${modal.title} ${styles.title}`}>{REMOVE_BOOK.title}</h2>
      <div id={saidId} className={styles.said}>
        <p>{pagesAtWork ? `${goes} ${REMOVE_BOOK.pagesAtWork}` : goes}</p>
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
        <Button variant="secondary" size="md" disabled={busy} onClick={close}>
          {REMOVE_BOOK.cancel}
        </Button>
        <Button variant="danger" size="md" iconStart={<BinIcon size={20} />} loading={busy} accessibleName={busy ? `${REMOVE_BOOK.confirm}: ${REMOVE_BOOK.busy.toLowerCase()}` : undefined} onClick={remove}>
          {busy ? REMOVE_BOOK.busy : REMOVE_BOOK.confirm}
        </Button>
      </div>
    </Modal>
  );
}

export interface RemoveBookProps {
  book: { id: string; can_remove?: boolean; owner_handle?: string | null };
  editionId?: string;
  /** Pages of it are being drawn with the person's free pages. */
  pagesAtWork?: boolean;
  /** The dialog opens or closes: while it is open the page keeps what is behind it. */
  onOpen?: (open: boolean) => void;
  /** Load the book again: another person is signed in now, and the dialog that said so was closed. */
  reload?: () => void;
}

/**
 * The quiet "Remove this book…" at the end of a book's page, and its dialog. Shown only when the server says the book can be removed
 * (`can_remove`: the person who has the book, and never the installed sample).
 */
export function RemoveBook({ book, editionId, pagesAtWork = false, onOpen, reload }: RemoveBookProps) {
  const { user, refresh } = useMe();
  const handle = book.owner_handle ?? null;
  // Both live as long as the page, not as long as a dialog. Who the book was given to is recorded once: when another account signs in later,
  // every dialog still knows that this is another person. A dialog opened again still knows the editions an earlier press listed.
  const person = useRef(whoHasIt(handle, user));
  const editions = useRef(new Set<string>());
  useEffect(() => {
    if (person.current.id === null) person.current = whoHasIt(handle, user);
  }, [handle, user]);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  // each opening is a new dialog, with no old error
  const [opening, setOpening] = useState(0);
  // what it says is settled as it opens: a page that is done meanwhile changes no word under the person's eyes
  const [saysAtWork, setSaysAtWork] = useState(false);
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
          if (editionId) editions.current.add(editionId);
          setOpening((n) => n + 1);
          setSaysAtWork(pagesAtWork);
          setOpen(true);
          onOpen?.(true);
        }}
      >
        {REMOVE_BOOK.button}
      </Button>
      {mounted
        ? createPortal(
            <RemoveBookDialog
              key={opening}
              bookId={book.id}
              person={person.current}
              editions={editions.current}
              refresh={refresh}
              onClose={(stranger) => {
                setOpen(false);
                onOpen?.(false);
                if (stranger) reload?.();
              }}
              returnFocusTo={opener}
              closing={closing}
              pagesAtWork={saysAtWork}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
