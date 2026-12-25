"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { withLink } from "@/lib/api";
import { partAsked } from "@/lib/shareAddress";
import type { ReaderEndKind } from "@/lib/words";
import { Reader, isGone, sharedEndScreen, type SharedView } from "./Reader";

/** The reader of the manga that a secret link opens. `bookId` is null where the web server got no answer: then the browser asks whose link it is. */
export function LinkReader({ link, bookId, book, signedIn }: { link: string; bookId: string | null } & Pick<SharedView, "book" | "signedIn">) {
  const part = partAsked(useSearchParams().getAll("part"));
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
  if (end) return sharedEndScreen(end);
  return id ? <Reader key={part} bookId={id} shared={{ page: 1, link, part, book, signedIn }} /> : null;
}
