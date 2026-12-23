// Sign a look-script browser in as one of the three fixture people, or out. Used by the look scripts (from task 8 on).
//
//   import { signInAs } from "./session.mjs";
//   await signInAs(context, "owner");   // Sample Owner (can draw manga)
//   await signInAs(context, "member");  // Sample Reader (can read)
//   await signInAs(context, "writer");  // Sample Writer (a second member; owns books in the seed's free- states only)
//   await signInAs(context, "guest");   // signed out: every cookie of the context is cleared
//
// The tokens come from .dev/fixture-sessions.json at the repository root, which the fixture seed writes
// ({"cookie": "ps_session", "owner": "<token>", "member": "<token>", "writer": "<token>"}; see frontend/scripts/seed-fixture.ts). They are
// never printed. The cookie belongs to the host "localhost": open the app at http://localhost:3100, not 127.0.0.1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../../.dev/fixture-sessions.json", import.meta.url));

function readSessions() {
  let raw;
  try {
    raw = readFileSync(FILE, "utf8");
  } catch {
    throw new Error("No fixture sessions found: run the fixture seed first (frontend/scripts/seed-fixture.ts) so it writes .dev/fixture-sessions.json.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("The fixture sessions file is not readable: run the fixture seed again (frontend/scripts/seed-fixture.ts).");
  }
}

/** @param context a Playwright browser context  @param who "owner" | "member" | "writer" | "guest" */
export async function signInAs(context, who) {
  if (who === "guest") {
    await context.clearCookies();
    return;
  }
  if (who !== "owner" && who !== "member" && who !== "writer") throw new Error(`signInAs: who must be "owner", "member", "writer" or "guest", not ${JSON.stringify(who)}`);
  const sessions = readSessions();
  const value = sessions[who];
  if (!value || !sessions.cookie) throw new Error(`The fixture sessions file has no ${who} session: run the fixture seed again (frontend/scripts/seed-fixture.ts).`);
  await context.addCookies([{ name: sessions.cookie, value, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax", secure: false }]);
}

/** The site owner's session as the headers of a request that a script sends itself, without a page. */
export function ownerHeaders() {
  const { cookie, owner } = readSessions();
  return { cookie: `${cookie}=${owner}` };
}

/**
 * The books of the stack, for a script that reads what is there before it does anything: the site owner's own list, and what a guest sees of the
 * others'. The public list alone leaves out a book with no page drawn yet. GET only; null when a list did not come.
 */
export async function fixtureBooks(api) {
  const found = new Map();
  for (const headers of [ownerHeaders(), {}]) {
    const r = await fetch(`${api}/books`, { headers: { accept: "application/json", ...headers } });
    const list = r.ok ? await r.json() : null;
    if (!Array.isArray(list)) return null;
    for (const b of list) if (!found.has(b?.id)) found.set(b?.id, b);
  }
  return [...found.values()];
}
