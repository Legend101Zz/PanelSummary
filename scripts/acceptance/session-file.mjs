// The signed-in session the acceptance scripts use. `python -m app.dev_session owner --out <file>` (run from backend/, with
// DEV_SESSIONS=1 and the API's own MONGODB_URL and DB_NAME) writes the file: {"role", "token", "handle", "cookie"}. The token is
// never printed. The scripts open the app on `localhost` (the same host the cookie belongs to), so the cookie goes to the web host.
import { readFileSync } from "node:fs";

/** Reads the file and checks it holds a cookie name and a token. Exits with one line when it does not. */
export function readSession(file) {
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    console.error(`The session file ${file} is missing or not readable: make it with "python -m app.dev_session owner --out <file>" (see docs/RUNNING.md).`);
    process.exit(2);
  }
  if (typeof data?.cookie !== "string" || typeof data?.token !== "string" || !data.cookie || !data.token) {
    console.error(`The session file ${file} has no cookie name or token: make it again with "python -m app.dev_session owner --out <file>".`);
    process.exit(2);
  }
  return { cookie: data.cookie, token: data.token };
}

/** Puts the session cookie into a Playwright browser context, for the web host. */
export async function signContextIn(context, session, webUrl) {
  await context.addCookies([{ name: session.cookie, value: session.token, url: webUrl, httpOnly: true, sameSite: "Lax", secure: webUrl.startsWith("https:") }]);
}

/**
 * fetch() for the script's own calls to the API: the session cookie on every call, and, on a write, the Origin header of the web
 * site (the API refuses a write that does not come from its own site).
 */
export function apiFetcher(session, apiUrl, webUrl) {
  const origin = new URL(webUrl).origin;
  return (path, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const headers = { ...(init.headers ?? {}), Cookie: `${session.cookie}=${session.token}` };
    if (method !== "GET" && method !== "HEAD") headers.Origin = origin;
    return fetch(`${apiUrl}${path}`, { ...init, method, headers });
  };
}
