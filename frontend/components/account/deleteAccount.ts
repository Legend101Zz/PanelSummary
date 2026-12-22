import { ApiError, deleteAccount } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { cleanHandle } from "./handle";

/** Whether what was typed confirms the deletion: the person's own handle, with or without the @, in any case. The server checks it again. */
export function confirmsDelete(typed: string, handle: string): boolean {
  return handle !== "" && cleanHandle(typed) === handle;
}

/** The marker every account dialog carries (Modal): the dialogs have no stack, so a second one is never opened over the first. */
export const MODAL_SELECTOR = "[data-account-modal]";
export const anotherModalOpen = (doc: Pick<Document, "querySelector">): boolean => doc.querySelector(MODAL_SELECTOR) !== null;

/**
 * What to say when the deletion did not come back as done: the server's own sentence for a refusal it explains (409 the owner account, 422 the
 * handle); with no answer at all (status 0) or an error of 500 or more that we cannot tell, since the deletion may have been done; one plain
 * sentence for anything else.
 */
export function deleteError(e: unknown): string {
  if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) return ACCOUNT.deleteUnclear;
  if (e instanceof ApiError && (e.status === 409 || e.status === 422) && !/^The server answered \d+$/.test(e.message)) return e.message;
  return ACCOUNT.deleteFailed;
}

/** Ask the server to delete, sending what the person typed (it checks the handle again). Nothing is sent unless it confirms. */
export async function submitDelete(typed: string, handle: string, send: (typed: string) => Promise<void> = deleteAccount): Promise<void> {
  if (!confirmsDelete(typed, handle)) return;
  await send(typed);
}
