/** The session cookie: its name on https, and on this machine (backend/app/sessions.py). */
const NAMES = ["__Host-ps_session", "ps_session"];

/** The browser has a session, or had one: only the API knows whether it still counts, and whose it is. */
export const hasSession = (cookies: { get(name: string): { value: string } | undefined }): boolean => NAMES.some((name) => !!cookies.get(name)?.value);
