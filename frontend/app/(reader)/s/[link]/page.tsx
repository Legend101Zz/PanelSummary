import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { LinkReader } from "@/components/reader/LinkReader";
import { linkedManga, siteOrigin } from "@/lib/serverApi";
import { hasSession } from "@/lib/sessionCookie";
import { isLink } from "@/lib/shareAddress";
import { shareTags } from "@/lib/shareTags";

/** The headers that go with this address are in middleware.ts. */
type Props = { params: Promise<{ link: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { link } = await params;
  const found = isLink(link) ? await linkedManga(link) : "gone";
  if (found === "gone") notFound(); // here too: once the tags are sent, so is the status
  return shareTags("link", found === "lost" ? null : found.book, 1, siteOrigin(await headers()));
}

/** The manga that a secret link opens. One that was turned off, one that never was and one that can be none get the same answer: the 404 page. */
export default async function LinkedManga({ params }: Props) {
  const { link } = await params;
  const found = isLink(link) ? await linkedManga(link) : "gone";
  if (found === "gone") notFound();
  const book = found === "lost" ? null : found.book;
  return <LinkReader link={link} bookId={book?.id ?? null} book={book && { title: book.title, maker: book.maker }} signedIn={hasSession(await cookies())} />;
}
