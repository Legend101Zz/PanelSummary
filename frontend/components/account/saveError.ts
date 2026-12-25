import { ApiError, getBook, getMe, setVisibility, updateMe, type BookDetail, type LibraryBook, type Me, type MeUser } from "@/lib/api";
import { ACCOUNT } from "@/lib/words";
import { mayHaveWorked } from "./deleteAccount";

/** A save that the server refused because nobody is signed in any more (signed out in another tab, session expired). */
export const isUnauthorized = (e: unknown): boolean => e instanceof ApiError && e.status === 401;

/** The answer was lost, and the server, asked again, has something else than what was sent (`now`): nothing is saved so far. A slow save can still come. */
export class NotSaved<T = unknown> extends Error {
  constructor(readonly now: T) {
    super("not saved");
  }
}

/** Whether a save may have worked although it was not answered as done. Not a 401: nobody was signed in, so nothing was saved. */
const maybeSaved = (e: unknown): boolean => mayHaveWorked(e) && !isUnauthorized(e);

/**
 * What to say when a save did not come back as done: the server's own sentence for a value it refused (422); "did not work" where nothing can
 * have been saved; and that we could not tell where it may have been or still may be: also when the second look (`saveOrRead`) found the old
 * value, because a server that is slow can save after that look.
 */
export function saveError(e: unknown): string {
  if (e instanceof ApiError && e.status === 422 && !/^The server answered \d+$/.test(e.message)) return e.message;
  return maybeSaved(e) ? ACCOUNT.saveUnclear : ACCOUNT.saveFailed;
}

/**
 * Save, and when nobody can say whether that worked (no answer, a late one, an error of 500 or more, an answer that could not be read) read
 * what the server has. It has what was sent (`kept`): that is the answer. It has something else: NotSaved, with what it has. The second look
 * fails too: the first error, or a 401 or 404 of the second look, which says more (signed out, gone).
 */
export async function saveOrRead<T>(send: () => Promise<T>, read: () => Promise<T>, kept: (now: T) => boolean): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (!maybeSaved(e)) throw e;
    let now: T;
    try {
      now = await read();
    } catch (again) {
      throw again instanceof ApiError && (again.status === 401 || again.status === 404) ? again : e;
    }
    if (!kept(now)) throw new NotSaved(now);
    return now;
  }
}

type Patch = Parameters<typeof updateMe>[0];

/** Save a part of the profile. The server keeps each value as it is sent (a name and a handle are cleaned before they are sent). */
export const saveMe = (patch: Patch, send: (patch: Patch) => Promise<MeUser> = updateMe, read: () => Promise<Me> = getMe): Promise<MeUser> =>
  saveOrRead(
    () => send(patch),
    async () => {
      const { user } = await read();
      if (!user) throw new ApiError("Nobody is signed in any more.", 401);
      return user;
    },
    (now) => (Object.keys(patch) as (keyof Patch)[]).every((field) => now[field] === patch[field]),
  );

type Visibility = "public" | "private";

/** Make a book public or private: what it is now. */
export const saveVisibility = (
  bookId: string,
  next: Visibility,
  send: (bookId: string, next: Visibility) => Promise<LibraryBook> = setVisibility,
  read: (bookId: string) => Promise<BookDetail> = getBook,
): Promise<Visibility> =>
  saveOrRead(
    async () => (await send(bookId, next)).visibility ?? next,
    async () => (await read(bookId)).visibility,
    (now) => now === next,
  );
