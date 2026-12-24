import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import NotFound from "@/app/not-found";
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
  return shareTags("link", typeof found === "string" ? null : found.book, 1, siteOrigin(await headers()));
}

/**
 * The manga that a secret link opens. One that was turned off, one that never was and one that can be none get the same answer: the page that is not here.
 * It is drawn as a page, not with notFound(): Next leaves the drawing of that to the browser, and nothing came of it.
 */
export default async function LinkedManga({ params }: Props) {
  const { link } = await params;
  const found = isLink(link) ? await linkedManga(link) : "gone";
  if (found === "gone") return <NotFound />;
  const book = found === "lost" ? null : found.book;
  return <LinkReader link={link} bookId={book?.id ?? null} book={book && { title: book.title, maker: book.maker }} signedIn={hasSession(await cookies())} />;
}
