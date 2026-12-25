import type { BookAccess } from "@/lib/api";
import type { MeState } from "@/lib/me";

/**
 * Which view a person gets. Pure: the three functions below read who is asking (or the book's own access flags) and
 * nothing else, so every screen decides the same way. While we do not know who this is (`loading`, or `offline`: the
 * server did not answer) no making control shows and nothing is guessed.
 */
const unknown = (me: Pick<MeState, "status">): boolean => me.status !== "ready";

/** The shelf: the maker's own, a member's (what they saved, and what they made while making was open), or a guest's one stand of public manga. */
export type ShelfView = "loading" | "maker" | "member" | "guest";

export function shelfView(me: Pick<MeState, "status" | "user" | "canMake">): ShelfView {
  if (unknown(me)) return "loading";
  if (me.canMake) return "maker";
  return me.user ? "member" : "guest";
}

/**
 * The screen at `/upload`: the maker's, the sign-in dialog for a guest, or "soon": making is closed, or opens soon. A guest is asked to sign in only
 * where that would let them make manga: anyone may sign in, and the server says that making is open to them.
 */
export type MakeView = "loading" | "maker" | "sign-in" | "soon";

export function makeView(me: Pick<MeState, "status" | "user" | "canMake" | "signup" | "making">): MakeView {
  if (unknown(me)) return "loading";
  if (me.canMake) return "maker";
  if (!me.user && me.signup === "open" && me.making === "open") return "sign-in";
  return "soon";
}

/** The book page: the maker's, a reader's, or one who may edit but not make (the site owner on a member's book): a reader's page plus Keep private. */
export type BookViewKind = "maker" | "owner-no-make" | "visitor";

export function bookView(book: Pick<BookAccess, "can_make" | "can_edit">): BookViewKind {
  if (book.can_make) return "maker";
  if (book.can_edit) return "owner-no-make";
  return "visitor";
}

/** A load that failed: the sentence, and whether the server could not be reached at all (the offline band, with "Try again"). */
export interface LoadError {
  message: string;
  offline: boolean;
}
