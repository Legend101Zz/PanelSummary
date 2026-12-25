import type { NextRequest } from "next/server";
import { hasSession } from "@/lib/sessionCookie";

/**
 * `/` is no page of its own: a visitor starts in the feed, a signed-in person on their shelf. It goes by the cookie alone (no question to the API,
 * so no wait): a person whose session has ended lands on the shelf as a guest. Where it leads changes with every sign-in and sign-out, so
 * nobody may keep the answer (a redirect in next.config.ts can't say that: Next sends it without the address's headers).
 */
export function GET(request: NextRequest) {
  return new Response(null, { status: 307, headers: { Location: `${hasSession(request.cookies) ? "/shelf" : "/feed"}${request.nextUrl.search}`, "Cache-Control": "no-store" } });
}
