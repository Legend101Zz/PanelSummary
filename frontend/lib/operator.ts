"use client";

import { isSiteOwner, useMe, type MeData } from "@/lib/me";

/** The two addresses a person who runs the site on their own computer opens it from. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

/**
 * Whether the screen may tell the person how to fix the SERVER (./start.sh, the MiniMax key, "check that the backend is
 * running"). Only the person who runs the site needs that, so it is for the owner role, or for an unanswered server when the
 * page is served from this computer (then nobody can be signed in to say who this is). Everyone else is told to try again.
 * Pure: the page address is passed in.
 */
export function showOperatorHints(me: Pick<MeData, "status" | "user">, hostname: string | null | undefined): boolean {
  if (isSiteOwner(me)) return true;
  return me.status === "offline" && !!hostname && LOCAL_HOSTS.has(hostname);
}

/** `showOperatorHints` for the page that is open. Never true on the server render or before we know who this is (offline aside). */
export function useOperatorHints(): boolean {
  const me = useMe();
  return showOperatorHints(me, typeof window === "undefined" ? null : window.location.hostname);
}
