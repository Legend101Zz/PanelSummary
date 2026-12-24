import { API_URL } from "@/lib/api";
import { sharedHref } from "@/lib/shareAddress";

/**
 * The places a link can be sent to. They are addresses and nothing else: no script, button or picture of theirs is loaded, and they learn of a link only
 * when somebody opens one. The title can be a stranger's: each part is encoded, and it is one line, for a mail has its head in lines.
 */
export function shareTargets(url: string, title: string): { whatsapp: string; x: string; telegram: string; email: string } {
  const link = encodeURIComponent(url);
  const line = title.replace(/\s+/g, " ").trim();
  const text = encodeURIComponent(line);
  return {
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${line}\n${url}`)}`,
    x: `https://x.com/intent/post?text=${text}&url=${link}`,
    telegram: `https://t.me/share/url?url=${link}&text=${text}`,
    email: `mailto:?subject=${text}&body=${link}`,
  };
}

/** The picture beside a link in a chat, the same that lib/shareTags.ts names: of a public manga or one page of it, and of what a secret link opens. */
export const mangaCard = (bookId: string, page: number): string => `${API_URL}/cards${sharedHref(bookId, page)}.png`;
export const linkCard = (card: string): string => `${API_URL}/cards/s/${card}.png`;
