"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Back to a step that a plain link within a page has made (the contents of Settings, "Skip to content"). The browser gives such a step no state, and
 * Next does nothing on the way back to a step without its state: the address changes and the page of before stays. So the new step gets the state of
 * the step it was made from, for it is the same page. The browser's own jump and focus stay as they are, and nobody is asked anything (a
 * router.replace would do it too, but once the page has been open for some minutes that asks the web server first). Draws nothing.
 */
export function BackKeeper() {
  const page = usePathname();
  useEffect(() => {
    const { pathname } = window.location;
    let state: unknown = window.history.state;
    // as it is at the press: a page can have written something into it since
    const keep = () => void (state = window.history.state ?? state);
    const onStep = () => {
      if (window.history.state === null && state && window.location.pathname === pathname) window.history.replaceState(state, "");
    };
    document.addEventListener("click", keep, true);
    window.addEventListener("popstate", onStep);
    return () => {
      document.removeEventListener("click", keep, true);
      window.removeEventListener("popstate", onStep);
    };
  }, [page]);
  return null;
}
