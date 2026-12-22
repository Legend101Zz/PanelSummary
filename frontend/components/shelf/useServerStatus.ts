"use client";

import { useCallback, useEffect, useState } from "react";
import { getStatus, type ServerStatus } from "@/lib/api";
import { usePoll } from "@/lib/hooks";

/** How long until a status that could not be read is asked for again. */
const ASK_AGAIN_MS = 15_000;

/** GET /status once, again on refresh, and every 15 s while it could not be reached (not in a hidden tab). `status` is undefined while it loads and null when the server cannot be reached. */
export function useServerStatus() {
  const [status, setStatus] = useState<ServerStatus | null | undefined>(undefined);
  const refresh = useCallback(async () => {
    setStatus(await getStatus());
  }, []);
  useEffect(() => {
    let live = true;
    getStatus().then((s) => {
      if (live) setStatus(s);
    });
    return () => {
      live = false;
    };
  }, []);
  usePoll(refresh, ASK_AGAIN_MS, status === null);
  return { status, refresh };
}
