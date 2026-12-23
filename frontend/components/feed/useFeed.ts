"use client";

import { useCallback, useRef, useState } from "react";
import { getFeed, type FeedItem } from "@/lib/api";
import { append } from "./feedLogic";

/** An answer can hold nothing new and still have more after it. Then the next one is asked for by itself, this many times, before we say that it did not work. */
export const ASKS_FOR_ONE_NEED = 5;

type FeedAsk = Parameters<typeof getFeed>[0];
interface Feed {
  items: FeedItem[];
  /** What to ask for next; null when there is nothing after this. */
  next: FeedAsk | null;
  /** There are manga above the first one. */
  hasNewer: boolean;
  state: "asking" | "failed" | "rest";
}

/** The list behind the feed. `open` starts it anew (at a book, or at the top), `more` asks for what comes after it, `retry` asks again after a failure. */
export function useFeed() {
  const [feed, show] = useState<Feed>({ items: [], next: {}, hasNewer: false, state: "asking" });
  // the newest state, also between two draws; an answer that belongs to an older one is dropped
  const now = useRef(feed);
  const set = useCallback((next: Feed) => {
    now.current = next;
    show(next);
  }, []);

  const ask = useCallback(
    async (from: Feed) => {
      let at: Feed = { ...from, state: "asking" };
      set(at);
      for (let n = 0; n < ASKS_FOR_ONE_NEED && at.next; n++) {
        const asked = at;
        const answer = await getFeed(asked.next!).catch(() => null);
        if (now.current !== asked) return;
        if (!answer) break;
        const items = append(at.items, answer.items);
        const found = items.length > at.items.length;
        at = {
          items,
          next: answer.next_cursor === null ? null : { cursor: answer.next_cursor },
          hasNewer: asked.next!.cursor === undefined ? answer.has_newer : at.hasNewer,
          state: found || answer.next_cursor === null ? "rest" : "asking",
        };
        set(at);
        if (at.state === "rest") return;
      }
      set({ ...at, state: "failed" });
    },
    [set],
  );

  const open = useCallback((start: string | null) => void ask({ items: [], next: start ? { start } : {}, hasNewer: false, state: "asking" }), [ask]);
  const more = useCallback(() => {
    if (now.current.state === "rest" && now.current.next) void ask(now.current);
  }, [ask]);
  const retry = useCallback(() => {
    if (now.current.state === "failed") void ask(now.current);
  }, [ask]);

  return { items: feed.items, cursor: feed.next?.cursor ?? null, hasNewer: feed.hasNewer, state: feed.state, open, more, retry };
}
