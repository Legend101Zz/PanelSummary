"use client";

import { useCallback, useState } from "react";
import { savesOut } from "./sendSave";

/**
 * What Save changed since the server was asked, by book: newer than that answer. `keep` is for the button's onChange. `anew` goes with every new
 * question: a save that is still under way then can be missing in the answer, so what it wants and how it ends count here too.
 */
export function useSaves() {
  const [saves, setSaves] = useState<Record<string, boolean>>({});
  const keep = useCallback((bookId: string, saved: boolean) => setSaves((s) => ({ ...s, [bookId]: saved })), []);
  const anew = useCallback(() => setSaves(savesOut(keep)), [keep]);
  return { saves, keep, anew };
}
