import { ApiError, deleteAccount } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { cleanHandle } from "./handle";

/** Whether what was typed confirms the deletion: the person's own handle, with or without the @, in any case. The server checks it again. */
export function confirmsDelete(typed: string, handle: string): boolean {
  return handle !== "" && cleanHandle(typed) === handle;
}

/** The marker every account dialog carries (Modal): the dialogs have no stack, so a second one is never opened over the first. */
export const MODAL_SELECTOR = "[data-account-modal]";
/** A dialog that is leaving has handed the page back already: it is not in the way of another. */
export const anotherModalOpen = (doc: Pick<Document, "querySelector">): boolean => doc.querySelector(`${MODAL_SELECTOR}:not([data-closing])`) !== null;

/**
 * Whether a request that takes something away may have done it although it did not answer "done": no answer (status 0), 500 or more, 401
 * (the session went, perhaps after a first press that worked) and an error that is no ApiError (only a 2xx answer with an unreadable body
 * throws one). Anything else is a refusal: nothing changed.
 */
export const mayHaveWorked = (e: unknown): boolean => !(e instanceof ApiError) || e.status === 0 || e.status === 401 || e.status >= 500;

/**
 * What to say when the deletion did not come back as done. "Did not work" only where nothing can have been deleted: the server refused (below
 * 500, not 401), with its own sentence where it explains itself (409 the owner account, 422 the handle). Anything else may follow a deletion,
 * so it says we cannot tell (mayHaveWorked); a 401 says how to find out, which needs another sign-in.
 */
export function deleteError(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) return ACCOUNT.deleteSignedOut;
  if (!(e instanceof ApiError) || mayHaveWorked(e)) return ACCOUNT.deleteUnclear;
  if ((e.status === 409 || e.status === 422) && !/^The server answered \d+$/.test(e.message)) return e.message;
  return ACCOUNT.deleteFailed;
}

/** Ask the server to delete, sending what the person typed (it checks the handle again). Nothing is sent unless it confirms. */
export async function submitDelete(typed: string, handle: string, send: (typed: string) => Promise<void> = deleteAccount): Promise<void> {
  if (!confirmsDelete(typed, handle)) return;
  await send(typed);
}
