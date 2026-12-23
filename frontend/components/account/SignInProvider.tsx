"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MeUser } from "@/lib/api";
import { useMe } from "@/lib/me";
import { backToSave, dropSave, leftSave, newMark, withoutMark } from "@/lib/pendingSave";
import { HandleDialog } from "./HandleDialog";
import { shouldAskHandle } from "./handle";
import { SignInDialog } from "./SignInDialog";
import { usePresence } from "./presence";
import { MAX_NEXT_LENGTH, dialogClosesOnPath, nextForSignIn, signinResult } from "./signin";

/** Why a sign-in was asked for, when it was not for itself. */
export interface SignInFor {
  /** The page to come back to (a path on this site). Without it, the address as it is when the dialog opens. */
  next?: string;
  /** The person pressed Save: the dialog says so. */
  reason?: "save";
  /** The person goes on to Google: the last moment to leave something for the return, whose address has this mark. */
  onLeave?: (mark: string) => void;
}

export interface SignInControl {
  /**
   * Open the sign-in dialog (the sheet on a phone). Pass the control that was pressed (`e.currentTarget`): focus goes back to it
   * on close even where a click does not focus a button (Safari). Without one, the focused element is used. Without a provider it does nothing.
   */
  open: (opener?: HTMLElement | null, why?: SignInFor) => void;
  /** One of the account's dialogs lies over the page, which is inert: what is said there now, nobody sees or hears. */
  over: boolean;
}

export const SignInContext = createContext<SignInControl>({ open: () => {}, over: false });

/**
 * Holds the one sign-in dialog of the page. `open()` works out the page to come back to from the address at that moment
 * (no router hook: the root layout must stay static) and remembers the control that opened it, so focus can go back there.
 */
export function SignInProvider({ children }: { children?: ReactNode }) {
  // What the dialog shows is kept after it closes, so the dialog that is leaving still says what it said; `wanted` is whether it should be there.
  const [shown, setShown] = useState<(SignInFor & { next: string; mark: string; opener: HTMLElement | null }) | null>(null);
  const [wanted, setWanted] = useState(false);
  const signInPresence = usePresence(wanted);
  // The path the dialog was opened on (null: it is not open).
  const openedAt = useRef<string | null>(null);

  const open = useCallback((opener?: HTMLElement | null, why: SignInFor = {}) => {
    const here = window.location.pathname;
    if (openedAt.current === here) return;
    openedAt.current = here;
    const active = document.activeElement;
    // an event passed by mistake (onClick={signIn.open}) is not an element: fall back to the focused one
    const from = opener instanceof HTMLElement ? opener : active instanceof HTMLElement && active !== document.body ? active : null;
    const next = why.next ?? nextForSignIn(window.location.pathname, withoutMark(window.location.search));
    const mark = newMark();
    const marked = backToSave(next, mark);
    setShown({ ...why, mark, next: why.reason === "save" && marked.length <= MAX_NEXT_LENGTH ? marked : next, opener: from });
    setWanted(true);
  }, []);
  const close = useCallback(() => {
    dropSave();
    openedAt.current = null;
    setWanted(false);
  }, []);

  // The dialog belongs to the page it was opened on: a move to another path (Back, Forward, a link) closes it, so its cleanup
  // (inert, scroll lock, focus) runs and the next dialog gets the new address.
  // Only a dialog opened on another path closes: after a client move to a page that opens the dialog on mount, this effect runs
  // after the page's own effect in the same commit, and the dialog was opened on the new path.
  const pathname = usePathname();
  const cameTo = useRef(pathname);
  useEffect(() => {
    if (dialogClosesOnPath(openedAt.current, pathname)) close();
    if (cameTo.current !== pathname) dropSave();
    cameTo.current = pathname;
  }, [pathname, close]);

  // The first sign-in: a person the server has not welcomed yet is asked about their handle, once (Keep it, Save, Close and Esc all end it).
  const me = useMe();

  // A save that waits (lib/pendingSave.ts) is for the person whom this very sign-in sends back, on the page it sends them to. It ends when a page is
  // loaded that is not this return, when the server says that the sign-in did not work, when the person came Back by themselves (the page is loaded
  // again, or shown as it was left), when nobody is signed in, and above: when the dialog is closed or the person goes to another page.
  useEffect(() => {
    const [came] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (!leftSave(Date.now()) || signinResult(window.location.search) || came?.type === "back_forward") dropSave();
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) dropSave();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
  const nobody = me.status === "ready" && !me.user;
  useEffect(() => {
    if (nobody) dropSave();
  }, [nobody]);

  // Closing it (Close, Esc, the scrim) is final for this page view, whatever the request that follows does: it comes back on the next load.
  const [handleDismissed, setHandleDismissed] = useState(false);
  const askHandle = shouldAskHandle(me.status, me.user, handleDismissed) && typeof document !== "undefined";
  // The person is kept after the dialog is asked to go, for the length of its exit (it may be that nobody is signed in any more).
  const handleUser = useRef<MeUser | null>(null);
  if (askHandle && me.user) handleUser.current = me.user;
  const handlePresence = usePresence(askHandle && !!me.user);

  // One step behind the dialog that goes: by then the page is not inert any more, and a screen reader hears what changes in it.
  const dialog = askHandle || handlePresence.mounted || signInPresence.mounted;
  const [over, setOver] = useState(false);
  useEffect(() => setOver(dialog), [dialog]);

  const value = useMemo<SignInControl>(() => ({ open, over }), [open, over]);
  return (
    <SignInContext.Provider value={value}>
      {children}
      {shown && signInPresence.mounted
        ? createPortal(<SignInDialog next={shown.next} reason={shown.reason} onLeave={() => shown.onLeave?.(shown.mark)} onClose={close} returnFocusTo={shown.opener} closing={signInPresence.closing} />, document.body)
        : null}
      {handleUser.current && handlePresence.mounted
        ? createPortal(<HandleDialog user={handleUser.current} refresh={me.refresh} onDismiss={() => setHandleDismissed(true)} closing={handlePresence.closing} />, document.body)
        : null}
    </SignInContext.Provider>
  );
}

export const useSignIn = (): SignInControl => useContext(SignInContext);
