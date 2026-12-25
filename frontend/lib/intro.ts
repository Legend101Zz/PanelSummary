// The first-visit film (components/intro/Film.tsx): over which address it plays, for whom, and the one note that this browser keeps of it.
// This is on every visit to the feed, so it stays small: the film itself is a file of its own.
import type { MeState } from "./me";
import { withoutMark } from "./pendingSave";

export const INTRO_KEY = "ps-intro";
const SEEN = "seen";
/** Never kept: written and taken away again, to see whether this browser keeps anything. */
const TRY_KEY = "ps-intro-try";

/** Whether this browser has shown the film. A browser that does not let us look counts as one that has: it would play at every visit. */
export function introSeen(): boolean {
  try {
    return window.localStorage.getItem(INTRO_KEY) === SEEN;
  } catch {
    return true;
  }
}

/** Keep the note. False when the browser did not keep it: then the film does not play. */
export function keepIntroSeen(): boolean {
  try {
    window.localStorage.setItem(INTRO_KEY, SEEN);
    return window.localStorage.getItem(INTRO_KEY) === SEEN;
  } catch {
    return false;
  }
}

/** Whether this browser can keep the note, before anything of the film is shown or loaded. */
export function canKeepIntro(): boolean {
  try {
    window.localStorage.setItem(TRY_KEY, SEEN);
    const kept = window.localStorage.getItem(TRY_KEY) === SEEN;
    window.localStorage.removeItem(TRY_KEY);
    return kept;
  } catch {
    return false;
  }
}

/** Whether the server sent the person here after a sign-in, one that did not finish or one that began with Save. */
function afterSignIn(loaded: string): boolean {
  const address = loaded.split("#", 1)[0];
  return withoutMark(address) !== address || new URLSearchParams(address.split("?")[1]).has("signin");
}

/** What other sites hang on a link to us, to know who came from them. A visitor with one of these came to look at the site, as with none. */
const FROM_ELSEWHERE = /^(utm_\w+|fbclid|gclid|igshid|igsh|ttclid|twclid|ref)$/;

/**
 * Whether the film can play over the feed, by all that is known before the server has said who this is: with nothing of ours in the address, for a browser
 * without the note, when nobody has used the page yet. `loaded` is the address that the document was loaded with: SignInNotice and dropSave take their piece
 * out of the address, and then it looks like any other visit.
 */
export function playsHere({ search, loaded, seen, used }: { search: string; loaded: string; seen: boolean; used: boolean }): boolean {
  return !seen && !used && [...new URLSearchParams(search).keys()].every((name) => FROM_ELSEWHERE.test(name)) && !afterSignIn(loaded);
}

/**
 * Whether the film is for this person at all: "Watch the intro" in Settings. Its last scene says "Add a PDF", so it is not while the site does not let them
 * make a manga: `make` is where they begin one (makeHref, components/shell/nav.ts), or null. null while the server has not said; no when it does not answer.
 */
export const introOffered = (me: Pick<MeState, "status">, make: string | null): boolean | null => (me.status === "loading" ? null : me.status === "ready" && make !== null);

/** And whether it comes by itself, over the feed: only to a visitor. */
export const playsFor = (me: Pick<MeState, "status" | "user">, make: string | null): boolean | null => introOffered(me, make) && !me.user;
