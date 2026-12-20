import type { BookAccess, LibraryBook } from "@/lib/api";
import type { MeState } from "@/lib/me";

/**
 * Which view a person gets. Pure: the three functions below read who is asking (or the book's own access flags) and
 * nothing else, so every screen decides the same way. While we do not know who this is (`loading`, or `offline`: the
 * server did not answer) no making control shows and nothing is guessed.
 */
const unknown = (me: Pick<MeState, "status">): boolean => me.status !== "ready";

/** The shelf at `/`: the maker's own, the one stand of public manga (a guest, or a member with no books yet), or a member's own books. */
export type ShelfView = "loading" | "maker" | "member-empty" | "member" | "guest";

export function shelfView(me: Pick<MeState, "status" | "user" | "canMake">, books: readonly LibraryBook[]): ShelfView {
  if (unknown(me)) return "loading";
  if (me.canMake) return "maker";
  if (!me.user) return "guest";
  return books.length === 0 ? "member-empty" : "member";
}

/** The screen at `/upload`: the maker's, the sign-in dialog for a guest where anyone may sign in, or "opens soon". */
export type MakeView = "loading" | "maker" | "sign-in" | "soon";

export function makeView(me: Pick<MeState, "status" | "user" | "canMake" | "signup">): MakeView {
  if (unknown(me)) return "loading";
  if (me.canMake) return "maker";
  if (!me.user && me.signup === "open") return "sign-in";
  return "soon";
}

/** The book page: the maker's, a reader's, or an owner who may edit but not make (cannot happen in this step: it is a reader's page plus Keep private). */
export type BookViewKind = "maker" | "owner-no-make" | "visitor";

export function bookView(book: Pick<BookAccess, "can_make" | "can_edit">): BookViewKind {
  if (book.can_make) return "maker";
  if (book.can_edit) return "owner-no-make";
  return "visitor";
}
