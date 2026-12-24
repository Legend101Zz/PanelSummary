import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import NotFound from "@/app/not-found";
import { Reader } from "@/components/reader/Reader";
import { publicManga, siteOrigin } from "@/lib/serverApi";
import { hasSession } from "@/lib/sessionCookie";
import { isBookId, pageAsked } from "@/lib/shareAddress";
import { shareTags } from "@/lib/shareTags";

/** /m/{book}, and /m/{book}/{page} beside it. */
type Props = { params: Promise<{ book: string; page?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { book, page } = await params;
  const found = isBookId(book) ? await publicManga(book, pageAsked(page)) : "gone";
  return typeof found === "string" ? shareTags("manga", null, 1, null) : shareTags("manga", found.book, found.page, siteOrigin(await headers()));
}

/**
 * A public manga that somebody shared. A private one looks here like one that does not exist: the web server asks as a stranger. The reader then asks
 * with the session of whoever looks, so the one who made it can read it here too.
 */
export default async function SharedManga({ params }: Props) {
  const { book, page } = await params;
  if (!isBookId(book)) return <NotFound />;
  const asked = pageAsked(page);
  const found = await publicManga(book, asked);
  const known = typeof found === "string" ? null : found;
  return (
    <Reader bookId={book} shared={{ page: known?.page ?? asked, book: known && { title: known.book.title, maker: known.book.maker }, signedIn: hasSession(await cookies()) }} />
  );
}
