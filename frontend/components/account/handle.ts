// The rules for a handle, the same as the server's (backend/app/accounts.py). Pure. A test reads the Python file and fails if the words or
// the sentences drift apart. The server has the last word: it also refuses a handle someone else has.
import { ACCOUNT } from "@/lib/words";

/** Words nobody may take (RESERVED_HANDLES on the server). */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "owner", "admin", "panelsummary", "me", "you", "settings", "feed", "upload", "books",
  "api", "auth", "welcome", "dev", "about", "help", "support",
  "null", "undefined", "signin", "signout", "signup", "login", "logout", "account", "privacy", "staff",
  "team", "official", "mod", "moderator", "system", "root", "panel_summary", "guest", "anonymous",
  "public", "private", "share", "saved", "make", "shelf", "read", "new",
]);

/** The server's pattern, as text (`_HANDLE`); a test compares it with accounts.py. */
export const HANDLE_PATTERN = "[a-z0-9_]{3,20}";
const HANDLE = new RegExp(`^${HANDLE_PATTERN}$`);

// Python's str.strip() with no argument removes the characters str.isspace() is true for. JS trim() differs (it also removes the byte
// order mark, and leaves \x1c-\x1f and \x85), so the set is written out.
const PY_SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");

/** What the server does before it looks at a handle: strip, drop one leading @, lowercase (normalize_handle). */
export function cleanHandle(raw: string): string {
  const handle = raw.replace(STRIP, "");
  return (handle.startsWith("@") ? handle.slice(1) : handle).toLowerCase();
}

/** Whether the first-sign-in handle dialog is due: the server answered, the person is not welcomed, and it was not closed on this page view. */
export function shouldAskHandle(status: "loading" | "ready" | "offline", user: { welcomed: boolean } | null, dismissed: boolean): boolean {
  return status === "ready" && user !== null && !user.welcomed && !dismissed;
}

/** The sentence for a handle that cannot be taken, or null when it can (handle_problem). Give it a cleaned handle. */
export function handleProblem(handle: string): string | null {
  if (!HANDLE.test(handle)) return ACCOUNT.handleLength;
  if (RESERVED_HANDLES.has(handle)) return ACCOUNT.handleUnavailable;
  return null;
}

/**
 * What a handle field shows when the server's handle changes underneath it (the first-sign-in dialog saved one, another tab did) or
 * when the 30-day wait begins. Returns the text the field must now hold, or null to leave it alone.
 * - While the wait is on, the field is off, so it never keeps unsaved text: it shows the server's handle.
 * - Otherwise the field follows the server only when it still holds the handle it got last time (`known`); typing of the person's own is kept.
 */
export function handleFieldFollows(a: { typed: string; known: string; server: string; locked: boolean }): string | null {
  if (a.locked) return a.typed === a.server ? null : a.server;
  if (a.server === a.known) return null;
  return cleanHandle(a.typed) === a.known ? a.server : null;
}

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "2027-01-18" (a UTC calendar date, as the server sends it) as "18 January 2027". Null for anything that is not a date. */
export function formatHandleDate(iso: string | null | undefined): string | null {
  const m = typeof iso === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null;
  return DATE.format(at);
}
