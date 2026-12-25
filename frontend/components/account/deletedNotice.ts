// The page that opens after an account was deleted says so, once.
// What tells it is a mark on the browser's own history entry: not a piece of the address (a link could claim it to anybody), and nothing
// kept in the browser's storage.

const MARK = "accountDeleted";

/** Whether this history entry's state carries the mark. */
export const landedAfterDelete = (state: unknown): boolean => typeof state === "object" && state !== null && (state as Record<string, unknown>)[MARK] === true;

/** The entry's state without the mark; the rest of it (Next's own part) stays. */
export function withoutDeletedMark(state: unknown): unknown {
  const { [MARK]: _said, ...rest } = state as Record<string, unknown>;
  return rest;
}

/**
 * After the deletion: the shelf, as a full page load, so nothing of the person stays in memory. This page's entry becomes the shelf's and
 * carries the mark (a reload keeps the state of its entry), so Back does not return to the settings of an account that is gone.
 */
export function landAfterDelete(win: Pick<Window, "history" | "location"> = window): void {
  win.history.replaceState({ ...(win.history.state as object | null), [MARK]: true }, "", "/shelf");
  win.location.reload();
}
