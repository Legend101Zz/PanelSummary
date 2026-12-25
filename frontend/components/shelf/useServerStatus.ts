"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getStatus, type ServerStatus } from "@/lib/api";
import { usePoll } from "@/lib/hooks";

/** How long until a status that could not be read is asked for again. */
const ASK_AGAIN_MS = 15_000;

/** GET /status once, again on refresh, and every 15 s while it could not be reached (not in a hidden tab). `status` is undefined while it loads and null when the server cannot be reached. When requests overlap, only the newest one reports (as `meLoader` does). */
export function useServerStatus() {
  const [status, setStatus] = useState<ServerStatus | null | undefined>(undefined);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    const answer = await getStatus();
    if (mine === latest.current) setStatus(answer);
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      latest.current++; // the page has gone: nothing still out reports
    };
  }, [refresh]);
  usePoll(refresh, ASK_AGAIN_MS, status === null);
  return { status, refresh };
}
