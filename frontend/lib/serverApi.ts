/**
 * What the web server itself asks the API, for the preview tags of a shared page. Only for code that runs on the server. It asks as a stranger: nothing of
 * the visitor goes along, so a private manga gets the same tags as one that does not exist, also when its own maker opens the page.
 */
import { cache } from "react";
import { API_URL, editionShown, isDrawn, isPartOf, type BookDetail, type Edition, type EditionDetail, type LinkedBook } from "./api";

/** The page waits for its tags. This is the most, for all the questions together. */
export const SERVER_LIMIT_MS = 2000;

/** What the tags and the strip say. */
export interface SharedBook {
  id: string;
  title: string;
  author: string | null;
  maker: string | null;
  /** Of a secret link: the address of its picture. */
  card?: string;
}
/** The page and the part that the address names, as far as they are there. */
interface Place {
  page: number;
  part: string | null;
}
/** `gone`: a stranger is told that it is not there. `lost`: nobody can say, so the reader has to ask by itself. */
export type Shared = (Place & { book: SharedBook }) | "gone" | "lost";

class Gone extends Error {}

type Read = <T>(path: string) => Promise<T>;

async function asStranger(work: (read: Read) => Promise<Shared>, headers: Record<string, string> = {}): Promise<Shared> {
  // on the live site the public address is a path of the page's own, which only a browser can ask
  const api = process.env.API_INTERNAL_URL || API_URL;
  if (!/^https?:\/\//.test(api)) return "lost";
  const signal = AbortSignal.timeout(SERVER_LIMIT_MS);
  try {
    return await work(async (path) => {
      const answer = await fetch(api.replace(/\/+$/, "") + path, { cache: "no-store", credentials: "omit", redirect: "error", headers, signal });
      if (answer.status === 404) throw new Gone();
      if (!answer.ok) throw new Error(`The API answered ${answer.status}`);
      return answer.json();
    });
  } catch (e) {
    return e instanceof Gone ? "gone" : "lost";
  }
}

async function told(id: string, book: Promise<BookDetail>): Promise<SharedBook> {
  const { title, author, owner_handle } = await book;
  if (typeof title !== "string") throw new Error("The API answered without a book");
  return { id, title, author, maker: owner_handle };
}

async function drawnPage(read: Read, id: string, page: number, book: Promise<BookDetail>): Promise<number> {
  if (page === 1) return 1;
  const [editions, { feed_edition_id }] = await Promise.all([read<Edition[]>(`/books/${id}/editions`), book]);
  const edition = editionShown(editions, feed_edition_id);
  return edition && isDrawn((await read<EditionDetail>(`/editions/${edition.id}`)).pages, page) ? page : 1;
}

/** A part that is none of this very manga, that this visitor may not read or that has no first page is as if none had been named. */
async function placeOf(read: Read, id: string, asked: Place, book: Promise<BookDetail>): Promise<Place> {
  const { page, part } = asked;
  const edition = part ? await read<EditionDetail>(`/editions/${part}`).catch((e) => (e instanceof Gone ? null : Promise.reject(e))) : null;
  if (edition && isPartOf(edition, id)) return { page: isDrawn(edition.pages, page) ? page : 1, part };
  return { page: await drawnPage(read, id, page, book), part: null };
}

async function shared(read: Read, id: string, asked: Place): Promise<Place & { book: SharedBook }> {
  const answer = read<BookDetail>(`/books/${id}`);
  const [book, place] = await Promise.all([told(id, answer), placeOf(read, id, asked, answer)]);
  return { book, ...place };
}

// kept for one request: the tags and the page itself ask the same

export const publicManga = cache((id: string, page: number, part: string | null = null): Promise<Shared> => asStranger((read) => shared(read, id, { page, part })));

export const linkedManga = cache(
  (link: string, part: string | null = null): Promise<Shared> =>
    asStranger(
      async (read) => {
        const { book_id, card } = await read<LinkedBook>("/links/me");
        const { book, ...place } = await shared(read, book_id, { page: 1, part });
        return { book: { ...book, card }, ...place };
      },
      { "X-Share-Link": link },
    ),
);

/** Our own address, which the tags need in full: the setting, else the host of the request when it is a plain name. A stranger can write anything there. */
export function siteOrigin(request: Pick<Headers, "get">): string | null {
  const set = originOf(process.env.WEB_ORIGIN ?? "");
  if (set) return set;
  const host = request.get("host") ?? "";
  if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) return null;
  return originOf(`${request.get("x-forwarded-proto")?.split(",")[0].trim() === "https" ? "https" : "http"}://${host}`);
}

function originOf(address: string): string | null {
  try {
    const { protocol, origin } = new URL(address);
    return /^https?:$/.test(protocol) ? origin : null;
  } catch {
    return null;
  }
}
