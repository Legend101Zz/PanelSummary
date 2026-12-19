import { ApiError } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";

/** What to say when saving did not work: the server's own sentence for a value it refused (422), one plain sentence for anything else. */
export function saveError(e: unknown): string {
  if (e instanceof ApiError && e.status === 422 && !/^The server answered \d+$/.test(e.message)) return e.message;
  return ACCOUNT.saveFailed;
}
