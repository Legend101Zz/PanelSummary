import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getEdition, isActive, listBooks, type LibraryBook } from "@/lib/api";
import { SHELF_LOAD_ERROR } from "@/lib/words";
import { savesOut } from "@/components/feed/sendSave";
import { liveBook, type ShelfBook } from "./spine";
import type { LoadError } from "./views";

/** The list with what each running edition says of itself now (liveBook): asked once per load, and a question that fails changes nothing. */
export async function withLiveEditions(list: LibraryBook[], member: boolean): Promise<ShelfBook[]> {
  const live = await Promise.all(list.map((b) => (b.latest_edition && isActive(b.latest_edition.status) ? getEdition(b.latest_edition.id).catch(() => null) : null)));
  return list.map((b, i) => liveBook(b, live[i], member));
}

/** Something on it changes by itself: a PDF that is read, or pages that are drawn. */
export const isBusy = (books: readonly ShelfBook[] | null): boolean => !!books?.some((b) => b.status === "uploaded" || b.status === "parsing" || isActive(b.latest_edition?.status));

/**
 * One row's list, asked for by itself, so neither row waits for the other. `who`: the one it is asked for, null while nothing is to be asked. A list
 * belongs to the one it was asked for: when this tab hears that somebody else is here, it is gone at once. `signedOut`: the server's answer says that
 * this person is not signed in here any more (they signed out in another tab): ask who this is. When somebody else has signed in there, no answer says
 * so: until this tab is loaded again, it shows that person's own lists under the first one's name.
 */
export function useList(scope: "mine" | "public" | "saved", who: string | null, member = false, signedOut?: () => Promise<void>) {
  const [answer, setAnswer] = useState<{ who: string; books: ShelfBook[] | null; error: LoadError | null } | null>(null);
  // only the last question's answer counts: one from before a volume was taken off would bring it back, and one of the person before would hide this one's
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!who) return;
    const mine = ++turn.current;
    let books: ShelfBook[] | null = null;
    let error: LoadError | null = null;
    try {
      const list = await listBooks(scope);
      // a guest who asks for their own gets everybody's: the saved list says 401 there
      if (signedOut && scope === "mine" && list.some((b) => !b.mine)) throw new ApiError("Sign in first.", 401);
      books = await withLiveEditions(list, member);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await signedOut?.();
      error = { message: SHELF_LOAD_ERROR, offline: e instanceof ApiError && e.status === 0 };
    }
    if (mine !== turn.current) return;
    // what is on the shelf already stays when a later question fails
    setAnswer((was) => ({ who, books: books ?? (was?.who === who ? was.books : null), error }));
  }, [scope, who, member, signedOut]);
  useEffect(() => {
    void load();
    // Save was pressed on the page before, and the server has not answered yet: this list can be from before it
    if (scope === "saved" && who) savesOut(() => void load());
  }, [load, scope, who]);
  /** It is off the shelf: at once, and as the server has it. */
  const drop = useCallback(
    (bookId: string) => {
      setAnswer((was) => (was?.books ? { ...was, books: was.books.filter((b) => b.id !== bookId) } : was));
      void load();
    },
    [load],
  );
  const now = answer?.who === who ? answer : null;
  return { books: now?.books ?? null, error: now?.error ?? null, load, drop };
}
