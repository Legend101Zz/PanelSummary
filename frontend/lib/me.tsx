"use client";

import { createContext, createElement, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getMe, type FreeState, type MeUser, type OwnKeyRun } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { keepIntroSeen } from "@/lib/intro";
import { rememberView } from "@/lib/view";

/** What the browser knows about who is signed in. `offline`: the server did not answer; then nobody is shown as signed in. */
export type MeData = {
  status: "loading" | "ready" | "offline";
  user: MeUser | null;
  signup: "owner" | "open";
  google: boolean;
  /** The person may draw new manga. It does not say that they run the site: that is `isSiteOwner`. */
  canMake: boolean;
  /** Who may make manga on this site. "owner" while the server does not say. */
  making: "owner" | "open";
  /** The person may delete their own account here: a signed-in member, never the owner account. */
  canDelete: boolean;
  /** The free pages of a member as they were when this was asked (a run uses them up: the book page asks again). Not set for anyone else. */
  free?: FreeState;
  /** What the server says about a model key of their own. Ask `mayUseOwnKey`. */
  ownKey?: boolean;
  /** Their run on a key of their own, at work when this was asked. */
  ownKeyRun?: OwnKeyRun | null;
};
export type MeState = MeData & { refresh: () => Promise<void> };

const LOADING: MeData = { status: "loading", user: null, signup: "owner", google: false, canMake: false, making: "owner", canDelete: false };

/** Ask the server once. Never throws: a failed load is `offline` with no user. */
export async function loadMe(): Promise<MeData> {
  try {
    const me = await getMe();
    return { status: "ready", user: me.user, signup: me.signup, google: me.google, canMake: me.can_make, making: me.making ?? "owner", canDelete: me.can_delete === true, free: me.free ?? undefined, ownKey: me.own_key, ownKeyRun: me.own_key_run };
  } catch {
    return { ...LOADING, status: "offline" };
  }
}

/** Who is signed in now, seen from the person a page was loaded for: another tab can have signed them out, and somebody else in. "unknown": the server did not say. */
export async function whoIsHere(person: string): Promise<"same" | "other" | "nobody" | "unknown"> {
  try {
    const { user } = await getMe();
    return !user ? "nobody" : user.id === person ? "same" : "other";
  } catch {
    return "unknown";
  }
}

/** Whether the person a page was loaded for is still the one who is signed in. */
export async function stillHere(person: string): Promise<"yes" | "no" | "unknown"> {
  const who = await whoIsHere(person);
  return who === "same" ? "yes" : who === "unknown" ? who : "no";
}

/** Whether the provider asks the server when it mounts: not when a value was handed in (tests), which is used as it is. */
export const loadsOnMount = (value: MeState | undefined): boolean => !value;

/** Loads on request and reports each answer. When two loads overlap, only the newest one reports. */
export function meLoader(report: (state: MeData) => void) {
  let latest = 0;
  return {
    async refresh(): Promise<void> {
      const mine = ++latest;
      const state = await loadMe();
      if (mine === latest) report(state);
    },
  };
}

/** Wraps the setter for the provider: a ready answer is remembered (it sizes empty space on the next visit), then handed on. Somebody who is signed in knows the
 * site: this browser keeps the note of the first-visit film, so that it does not start when they sign out. */
export function reportMe(set: (s: MeData) => void): (s: MeData) => void {
  return (s) => {
    rememberView(s);
    if (s.status === "ready" && s.user) keepIntroSeen();
    set(s);
  };
}

/** Run `run` the first time only for this flag. A ref keeps its value across React StrictMode's dev remount, so an effect that uses this loads once per provider. */
export function startOnce(flag: { current: boolean }, run: () => void): void {
  if (flag.current) return;
  flag.current = true;
  run();
}

const MeContext = createContext<MeState>({ ...LOADING, refresh: async () => {} });

/** Loads who is signed in once, when the page opens. `value` is for tests: it is used as it is and nothing is loaded. */
export function MeProvider({ children, value }: { children?: ReactNode; value?: MeState }) {
  const [data, setData] = useState<MeData>(LOADING);
  const loader = useRef<ReturnType<typeof meLoader> | null>(null);
  loader.current ??= meLoader(reportMe(setData));
  const refresh = useMemo(() => () => loader.current!.refresh(), []);

  const started = useRef(false);
  useEffect(() => {
    if (!loadsOnMount(value)) return;
    startOnce(started, () => void refresh());
  }, [value, refresh]);

  const state = useMemo<MeState>(() => value ?? { ...data, refresh }, [value, data, refresh]);
  return createElement(MeContext.Provider, { value: state }, children);
}

export const useMe = (): MeState => useContext(MeContext);

/** Whether this person runs the site: the server's status, the operator's notices and installing the sample are theirs alone. */
export const isSiteOwner = (me: Pick<MeData, "user">): boolean => me.user?.role === "owner";

/** A signed-in person who does not run the site. Whether they may make manga is `canMake`. */
export const isMember = (me: Pick<MeData, "status" | "user">): boolean => me.status === "ready" && !!me.user && !isSiteOwner(me);

/** Whether to offer this person a model key of their own. The site can have own keys switched off (OWN_KEY), so nothing speaks of one without the server's yes. */
export const mayUseOwnKey = (me: Pick<MeData, "status" | "ownKey">): boolean => FEATURES.ownKey && me.status === "ready" && me.ownKey === true;

/** Who may make manga here, as the server said it. null while nobody has: `making` is "owner" then, and that is not an answer. */
export const makingKnown = (me: Pick<MeData, "status" | "making">): "owner" | "open" | null => (me.status === "ready" ? me.making : null);

/** Whether this person may make manga. False until the server has answered: no word and no control comes from anything stored in the browser. */
export const useCanMake = (): boolean => {
  const me = useMe();
  return me.status === "ready" && me.canMake;
};

/** Whether somebody is signed in. False until the server has answered. A signed-in person has a shelf of their own: what they made and what they saved. */
export const useSignedIn = (): boolean => {
  const me = useMe();
  return me.status === "ready" && !!me.user;
};
export { MeContext };
