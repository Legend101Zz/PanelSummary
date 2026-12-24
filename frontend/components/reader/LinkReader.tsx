"use client";

import { useEffect, useState } from "react";
import { withLink } from "@/lib/api";
import type { ReaderEndKind } from "@/lib/words";
import { Reader, TO_FEED, isGone, readerEndScreen, sharedEnd, type SharedView } from "./Reader";
import { WholeWays } from "./WholeWays";

/** The reader of the manga that a secret link opens. `bookId` is null where the web server got no answer: then the browser asks whose link it is. */
export function LinkReader({ link, bookId, book, signedIn }: { link: string; bookId: string | null } & Pick<SharedView, "book" | "signedIn">) {
  const [id, setId] = useState(bookId);
  const [end, setEnd] = useState<ReaderEndKind | null>(null);
  useEffect(() => {
    if (id) return;
    withLink(link)
      .whose()
      .then(
        (of) => setId(of.book_id),
        (e) => setEnd(isGone(e) ? "missing" : "load"),
      );
  }, [id, link]);
  return (
    <>
      <WholeWays />
      {end ? readerEndScreen(sharedEnd(end), TO_FEED) : id ? <Reader bookId={id} shared={{ page: 1, link, book, signedIn }} /> : null}
    </>
  );
}
