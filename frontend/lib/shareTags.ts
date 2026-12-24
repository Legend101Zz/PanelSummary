import type { Metadata } from "next";
import { API_URL } from "./api";
import type { SharedBook } from "./serverApi";
import { sharedHref } from "./shareAddress";
import { SHARED } from "./words";

/** Every page has the site's own title and description (app/layout.tsx). This is all that is added for a manga that a stranger may not see. */
const PLAIN: Metadata = { robots: { index: false } };

/**
 * What a chat shows of a shared page. The title and the maker's name were written by strangers: they go to Next as values, which writes them into the
 * page, and never into HTML of ours. `origin`: the full address of this site (siteOrigin); the tags are no use without one.
 */
export function shareTags(kind: "manga" | "link", book: SharedBook | null, page: number, origin: string | null): Metadata {
  const picture = !book ? null : kind === "manga" ? `${sharedHref(book.id, page)}.png` : book.card ? `/s/${book.card}.png` : null;
  if (!book || !picture || !origin) return book && kind === "manga" ? {} : PLAIN;
  const title = page > 1 ? `${book.title}, page ${page}` : book.title;
  const description = SHARED.tagLine(book.author, book.maker);
  const images = [{ url: `${API_URL.startsWith("/") ? origin : ""}${API_URL}/cards${picture}`, width: 1200, height: 630, type: "image/png", alt: title }];
  return {
    // not the title alone: the layout's template takes "$&" in it for a command
    title: { absolute: `${title} | PanelSummary` },
    description,
    openGraph: { type: "website", siteName: "PanelSummary", title, description, images, ...(kind === "manga" ? { url: origin + sharedHref(book.id, page) } : {}) },
    twitter: { card: "summary_large_image", title, description, images },
    ...(kind === "link" ? PLAIN : {}),
  };
}
