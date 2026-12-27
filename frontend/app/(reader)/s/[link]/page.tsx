import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { LinkReader } from "@/components/reader/LinkReader";
import { linkedManga, siteOrigin } from "@/lib/serverApi";
import { hasSession } from "@/lib/sessionCookie";
import { isLink, partAsked } from "@/lib/shareAddress";
import { shareTags } from "@/lib/shareTags";

/** The headers that go with this address are in middleware.ts. */
type Props = { params: Promise<{ link: string }>; searchParams: Promise<{ part?: string | string[] }> };

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { link } = await params;
  const found = isLink(link) ? await linkedManga(link, partAsked((await searchParams).part)) : "gone";
  if (found === "gone") notFound(); // here too: once the tags are sent, so is the status
  return found === "lost" ? shareTags("link", null, 1, null) : shareTags("link", found.book, 1, siteOrigin(await headers()), found.part);
}

/** The manga that a secret link opens. One that was turned off, one that never was and one that can be none get the same answer: the 404 page. */
export default async function LinkedManga({ params, searchParams }: Props) {
  const { link } = await params;
  const found = isLink(link) ? await linkedManga(link, partAsked((await searchParams).part)) : "gone";
  if (found === "gone") notFound();
  const book = found === "lost" ? null : found.book;
  return <LinkReader link={link} bookId={book?.id ?? null} book={book && { title: book.title, maker: book.maker }} signedIn={hasSession(await cookies())} />;
}
