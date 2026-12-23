"use client";

import { useEffect, useRef } from "react";

/**
 * The keys of the feed, on the whole window. As in the reader they rest while a dialog is open (the page behind it is inert), in a field, and when
 * something nearer to the key has used it (a menu calls preventDefault).
 */
export function useKeys(active: boolean, keys: Record<string, () => void>) {
  const now = useRef(keys);
  now.current = keys;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const run = now.current[e.key];
      if (!run || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector("[data-account-modal]")) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
}
