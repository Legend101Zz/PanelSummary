"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { MeUser } from "@/lib/api";
import { useMe } from "@/lib/me";
import { HandleDialog } from "./HandleDialog";
import { shouldAskHandle } from "./handle";
import { SignInDialog } from "./SignInDialog";
import { usePresence } from "./presence";
import { dialogClosesOnPath, nextForSignIn } from "./signin";

export interface SignInControl {
  /**
   * Open the sign-in dialog (the sheet on a phone). Pass the control that was pressed (`e.currentTarget`): focus goes back to it
   * on close even where a click does not focus a button (Safari). Without one, the focused element is used. Without a provider it does nothing.
   */
  open: (opener?: HTMLElement | null) => void;
}

const SignInContext = createContext<SignInControl>({ open: () => {} });

/**
 * Holds the one sign-in dialog of the page. `open()` works out the page to come back to from the address at that moment
 * (no router hook: the root layout must stay static) and remembers the control that opened it, so focus can go back there.
 */
export function SignInProvider({ children }: { children?: ReactNode }) {
  // What the dialog shows is kept after it closes, so the dialog that is leaving still says what it said; `wanted` is whether it should be there.
  const [shown, setShown] = useState<{ next: string; opener: HTMLElement | null } | null>(null);
  const [wanted, setWanted] = useState(false);
  const signInPresence = usePresence(wanted);
  // The path the dialog was opened on (null: it is not open).
  const openedAt = useRef<string | null>(null);

  const open = useCallback((opener?: HTMLElement | null) => {
    const here = window.location.pathname;
    if (openedAt.current === here) return;
    openedAt.current = here;
    const active = document.activeElement;
    // an event passed by mistake (onClick={signIn.open}) is not an element: fall back to the focused one
    const from = opener instanceof HTMLElement ? opener : active instanceof HTMLElement && active !== document.body ? active : null;
    setShown({ next: nextForSignIn(window.location.pathname, window.location.search), opener: from });
    setWanted(true);
  }, []);
  const close = useCallback(() => {
    openedAt.current = null;
    setWanted(false);
  }, []);

  // The dialog belongs to the page it was opened on: a move to another path (Back, Forward, a link) closes it, so its cleanup
  // (inert, scroll lock, focus) runs and the next dialog gets the new address.
  // Only a dialog opened on another path closes: after a client move to a page that opens the dialog on mount, this effect runs
  // after the page's own effect in the same commit, and the dialog was opened on the new path.
  const pathname = usePathname();
  useEffect(() => {
    if (dialogClosesOnPath(openedAt.current, pathname)) close();
  }, [pathname, close]);

  // The first sign-in: a person the server has not welcomed yet is asked about their handle, once (Keep it, Save, Close and Esc all end it).
  const me = useMe();
  // Closing it (Close, Esc, the scrim) is final for this page view, whatever the request that follows does: it comes back on the next load.
  const [handleDismissed, setHandleDismissed] = useState(false);
  const askHandle = shouldAskHandle(me.status, me.user, handleDismissed) && typeof document !== "undefined";
  // The person is kept after the dialog is asked to go, for the length of its exit (it may be that nobody is signed in any more).
  const handleUser = useRef<MeUser | null>(null);
  if (askHandle && me.user) handleUser.current = me.user;
  const handlePresence = usePresence(askHandle && !!me.user);

  const value = useMemo<SignInControl>(() => ({ open }), [open]);
  return (
    <SignInContext.Provider value={value}>
      {children}
      {shown && signInPresence.mounted
        ? createPortal(<SignInDialog next={shown.next} onClose={close} returnFocusTo={shown.opener} closing={signInPresence.closing} />, document.body)
        : null}
      {handleUser.current && handlePresence.mounted
        ? createPortal(<HandleDialog user={handleUser.current} refresh={me.refresh} onDismiss={() => setHandleDismissed(true)} closing={handlePresence.closing} />, document.body)
        : null}
    </SignInContext.Provider>
  );
}

export const useSignIn = (): SignInControl => useContext(SignInContext);
