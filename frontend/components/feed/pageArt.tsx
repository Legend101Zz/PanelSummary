"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, loadPage, loadedPage, type FeedItem } from "@/lib/api";
import { SvgPage } from "@/components/SvgPage";
import { PageFrame } from "@/components/ui";

/**
 * The drawing of one page: undefined while it loads, null when it did not load (or is being drawn again). A page that was loaded before is there
 * in the same draw, with no loading view in between; one that was received stays, also when the cache has thrown it out since. `onGone`: the
 * server says there is no such manga (any more).
 */
export function usePageArt(editionId: string, page: number, onGone?: () => void) {
  const key = `${editionId}:${page}`;
  const [got, setGot] = useState<{ key: string; svg: string | null } | null>(null);
  const [tries, setTries] = useState(0);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    let live = true;
    loadPage(editionId, page).then(
      (p) => live && setGot({ key, svg: p.svg }),
      (e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) gone.current?.();
        else setGot({ key, svg: null });
      },
    );
    return () => {
      live = false;
    };
  }, [editionId, page, key, tries]);
  const answer = got?.key === key ? got.svg : undefined;
  const svg = answer ?? loadedPage(editionId, page)?.svg ?? answer;
  const retry = () => {
    setGot(null);
    setTries((n) => n + 1);
  };
  return { svg, retry };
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
