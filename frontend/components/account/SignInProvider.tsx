"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SignInDialog } from "./SignInDialog";
import { currentNext } from "./signin";

export interface SignInControl {
  /** Open the sign-in dialog (the sheet on a phone). Without a provider it does nothing. */
  open: () => void;
}

const SignInContext = createContext<SignInControl>({ open: () => {} });

/**
 * Holds the one sign-in dialog of the page. `open()` works out the page to come back to from the address at that moment
 * (no router hook: the root layout must stay static) and remembers the control that opened it, so focus can go back there.
 */
export function SignInProvider({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState<{ next: string; opener: HTMLElement | null } | null>(null);
  const openRef = useRef(false);

  const open = useCallback(() => {
    if (openRef.current) return;
    openRef.current = true;
    const active = document.activeElement;
    setShown({ next: currentNext(window.location.pathname, window.location.search), opener: active instanceof HTMLElement && active !== document.body ? active : null });
  }, []);
  const close = useCallback(() => {
    openRef.current = false;
    setShown(null);
  }, []);

  const value = useMemo<SignInControl>(() => ({ open }), [open]);
  return (
    <SignInContext.Provider value={value}>
      {children}
      {shown ? createPortal(<SignInDialog next={shown.next} onClose={close} returnFocusTo={shown.opener} />, document.body) : null}
    </SignInContext.Provider>
  );
}

export const useSignIn = (): SignInControl => useContext(SignInContext);
