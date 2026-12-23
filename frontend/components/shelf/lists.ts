import { useCallback, useEffect, useRef, useState } from "react";
import { getEdition, isActive, listBooks, type LibraryBook } from "@/lib/api";
import { liveBook, type ShelfBook } from "./spine";

/** The list with what each running edition says of itself now (liveBook): asked once per load, and a question that fails changes nothing. */
export async function withLiveEditions(list: LibraryBook[], member: boolean): Promise<ShelfBook[]> {
  const live = await Promise.all(list.map((b) => (b.latest_edition && isActive(b.latest_edition.status) ? getEdition(b.latest_edition.id).catch(() => null) : null)));
  return list.map((b, i) => liveBook(b, live[i], member));
}

/** Something on it changes by itself: a PDF that is read, or pages that are drawn. */
export const isBusy = (books: readonly ShelfBook[] | null): boolean => !!books?.some((b) => b.status === "uploaded" || b.status === "parsing" || isActive(b.latest_edition?.status));

/**
 * What a person saved from the feed, a list of its own: asked beside the first row's, so neither waits for the other. `who` is the person's id, null
 * for nobody: then nothing is asked. A list belongs to the person it was asked for.
 */
export function useSaved(who: string | null) {
  const [answer, setAnswer] = useState<{ who: string; books: ShelfBook[] | null; failed: boolean } | null>(null);
  // only the last question's answer counts: one from before a volume was taken off would bring it back
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!who) return;
    const mine = ++turn.current;
    const books = await listBooks("saved").then((list) => withLiveEditions(list, false), () => null);
    if (mine !== turn.current) return;
    setAnswer((was) => (books ? { who, books, failed: false } : { who, books: was?.who === who ? was.books : null, failed: true }));
  }, [who]);
  useEffect(() => {
    void load();
  }, [load]);
  /** It is off the shelf: at once, and as the server has it. */
  const drop = useCallback(
    (bookId: string) => {
      setAnswer((was) => (was?.books ? { ...was, books: was.books.filter((b) => b.id !== bookId) } : was));
      void load();
    },
    [load],
  );
  const now = answer?.who === who ? answer : null;
  return { books: now?.books ?? null, failed: now?.failed ?? false, load, drop };
}
