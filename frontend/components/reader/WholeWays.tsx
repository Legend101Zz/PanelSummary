"use client";

import { useEffect } from "react";
import { underLink } from "@/lib/shareAddress";

/**
 * On a page that a secret link opened, every way out is a page that the browser loads anew. Next's router would fetch it instead, and tell the server with
 * the request which page it comes from: the link, in two headers that a log can keep. (Nor may anything be fetched ahead: lib/fetchAhead.ts.) It stands in
 * the root layout: when the reader breaks, the crash page takes its place, and that one has links too. Draws nothing.
 */
export function WholeWays() {
  useEffect(() => {
    const leave = (e: MouseEvent) => {
      const here = window.location;
      const a = (e.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      if (!a || !underLink(here.pathname)) return;
      // the browser's own: another tab or window, a file, another site, a step within the page
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      if (a.origin !== here.origin || (a.hash && a.pathname === here.pathname && a.search === here.search)) return;
      e.preventDefault(); // Next's Link leaves such a press alone
      here.assign(a.href);
    };
    window.addEventListener("click", leave, true); // before React hears it
    return () => window.removeEventListener("click", leave, true);
  }, []);
  return null;
}
