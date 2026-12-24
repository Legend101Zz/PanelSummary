import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { SharedReader } from "@/components/reader/SharedReader";
import { publicManga, siteOrigin } from "@/lib/serverApi";
import { hasSession } from "@/lib/sessionCookie";
import { isBookId, pageAsked, partAsked } from "@/lib/shareAddress";
import { shareTags } from "@/lib/shareTags";

/** /m/{book}, and /m/{book}/{page} beside it. */
type Props = { params: Promise<{ book: string; page?: string }>; searchParams: Promise<{ part?: string | string[] }> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { book, page } = await params;
  if (!isBookId(book)) notFound(); // here too: once the tags are sent, so is the status
  const found = await publicManga(book, pageAsked(page), partAsked((await searchParams).part));
  if (found === "lost") return {}; // that says nothing about the manga: no search robot may drop a public one for it
  return found === "gone" ? shareTags("manga", null, 1, null) : shareTags("manga", found.book, found.page, siteOrigin(await headers()), found.part);
}

/**
 * A public manga that somebody shared. A private one looks here like one that does not exist: the web server asks as a stranger. The reader then asks
 * with the session of whoever looks, so the one who made it can read it here too: that is why it is no 404.
 */
export default async function SharedManga({ params, searchParams }: Props) {
  const { book, page } = await params;
  if (!isBookId(book)) notFound();
  const asked = pageAsked(page);
  const found = await publicManga(book, asked, partAsked((await searchParams).part));
  const known = typeof found === "string" ? null : found;
  return (
    <SharedReader bookId={book} asked={asked} page={known?.page ?? asked} book={known && { title: known.book.title, maker: known.book.maker }} signedIn={hasSession(await cookies())} />
  );
}
