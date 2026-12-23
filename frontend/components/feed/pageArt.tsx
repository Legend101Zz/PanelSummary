"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, loadPage, loadedPage, type FeedItem } from "@/lib/api";
import { SvgPage } from "@/components/SvgPage";
import { PageFrame } from "@/components/ui";

/**
 * The drawing of one page: undefined while it loads, null when it did not load (or is being drawn again). A page that was loaded before is there
 * in the same draw, with no loading view in between. `onGone`: the server says there is no such manga (any more).
 */
export function usePageArt(editionId: string, page: number, onGone?: () => void) {
  const [failed, setFailed] = useState<number | null>(null);
  const [, arrived] = useState(0);
  const [tries, setTries] = useState(0);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    let live = true;
    setFailed(null);
    loadPage(editionId, page).then(
      (p) => {
        if (!live) return;
        if (p.svg) arrived((n) => n + 1);
        else setFailed(page);
      },
      (e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) gone.current?.();
        else setFailed(page);
      },
    );
    return () => {
      live = false;
    };
  }, [editionId, page, tries]);
  const svg = loadedPage(editionId, page)?.svg ?? (failed === page ? null : undefined);
  return { svg, retry: () => setTries((n) => n + 1) };
}

/** A page at a small size: a blank sheet until it is there. `label` names it; without one it is decoration. */
export function PageThumb({ item, page, label }: { item: FeedItem; page: number; label?: string }) {
  const { svg } = usePageArt(item.edition_id, page);
  return (
    <PageFrame state={svg ? "drawn" : "blank"} label={label}>
      {svg ? <SvgPage svg={svg} decorative /> : null}
    </PageFrame>
  );
}
