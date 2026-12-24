import { API_URL, type BookAccess } from "@/lib/api";
import { sharedHref } from "@/lib/shareAddress";

/**
 * The title that may go out: the one that others read. `title` can be the name of the file, which the server tells to those who may edit the manga alone.
 * null: they may, and an older server does not say what others read. Then no title goes out.
 */
export const titleForOthers = (book: { title: string } & Pick<BookAccess, "mine" | "title_for_others"> & Partial<Pick<BookAccess, "can_edit">>): string | null =>
  book.title_for_others || (book.can_edit || book.mine ? null : book.title);

/** What stands behind the "?" of an address; what is empty is left out. */
const asked = (what: Record<string, string>) =>
  Object.entries(what)
    .filter(([, value]) => value)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");

/**
 * The places a link can be sent to. They are addresses and nothing else: no script, button or picture of theirs is loaded, and they learn of a link only
 * when somebody opens one. The title can be a stranger's: each part is encoded, and it is one line, for a mail has its head in lines.
 */
export function shareTargets(url: string, title: string | null): { whatsapp: string; x: string; telegram: string; email: string } {
  const text = title?.replace(/\s+/g, " ").trim() ?? "";
  return {
    whatsapp: `https://wa.me/?${asked({ text: text ? `${text}\n${url}` : url })}`,
    x: `https://x.com/intent/post?${asked({ text, url })}`,
    telegram: `https://t.me/share/url?${asked({ url, text })}`,
    email: `mailto:?${asked({ subject: text, body: url })}`,
  };
}

/** The picture beside a link in a chat, the same that lib/shareTags.ts names: of a public manga or one page of it, and of what a secret link opens. */
export const mangaCard = (bookId: string, page: number): string => `${API_URL}/cards${sharedHref(bookId, page)}.png`;
export const linkCard = (card: string): string => `${API_URL}/cards/s/${card}.png`;
