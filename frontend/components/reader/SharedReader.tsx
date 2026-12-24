"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { pageAsked, partAsked } from "@/lib/shareAddress";
import { Reader, type SharedView } from "./Reader";

/**
 * The reader at /m/{book} and /m/{book}/{page}. `page` is what the web server made of the page that was asked for: page 1 when that one is not drawn. The
 * address follows the reader, but Next keeps the server's answer of the first visit, so on Back only the address knows the page.
 * What it names besides, the part of the manga, stays as it is. The reader asks whether it is one of this manga, as the web server did for the tags.
 */
export function SharedReader({ bookId, asked, page, book, signedIn }: { bookId: string; asked: number } & Pick<SharedView, "page" | "book" | "signedIn">) {
  const now = pageAsked(usePathname().split("/")[3]);
  const part = partAsked(useSearchParams().getAll("part"));
  return <Reader key={part} bookId={bookId} shared={{ page: now === asked ? page : now, part, book, signedIn }} />;
}
