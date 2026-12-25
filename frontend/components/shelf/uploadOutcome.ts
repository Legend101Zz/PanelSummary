import { ApiError, getBook, getMe, type BookDetail } from "@/lib/api";
import { TRY_AGAIN_NEXT, offlineSentence, serverAnsweredText, splitNextStep, tooLargeNext, tooLargeText, withNextStep, type FailedLimit, type UploadAbout } from "@/lib/words";
import type { UploadPhase } from "./useUploadFlow";

export type UploadError = Extract<UploadPhase, { kind: "error" }>;

/** One error phase from a text. The next step is split off so the screen can show it on its own line. */
export function errorPhase(file: File | undefined, text: string, extra: { offline?: boolean; failed?: FailedLimit | null; retry?: boolean; next?: string; about?: UploadAbout; notThisPdf?: boolean } = {}): UploadError {
  const parts = splitNextStep(text);
  return { kind: "error", file, message: parts.title, next: extra.next ?? parts.next, offline: extra.offline ?? false, failed: extra.failed ?? null, retry: extra.retry ?? false, about: extra.about, notThisPdf: extra.notThisPdf };
}

const mb = (bytes: number) => Math.ceil(bytes / 1048576);
/** A file over the limit: found here before anything is sent, or by the server. */
export const tooLarge = (file: File, maxMb: number): UploadError => errorPhase(file, tooLargeText(file.name, file.size, maxMb), { next: tooLargeNext(maxMb), failed: { limit: "size", fileMb: mb(file.size) } });

/**
 * What an upload that did not come back as done means. After a lost answer, a 5xx with nothing to say and an answer that could not be read the
 * PDF may have been added. A 5xx in the server's own words is a refusal (it has no room for new books): nothing was added.
 */
export function uploadFailure(file: File, e: unknown, { maxMb, hints }: { maxMb: number; hints: boolean }): UploadError {
  if (!(e instanceof ApiError)) return errorPhase(file, "", { next: TRY_AGAIN_NEXT, retry: true, about: "unsure" });
  if (e.status === 0) return errorPhase(file, offlineSentence(hints), { offline: true, retry: true, about: "unsure" });
  if (e.status === 401) return errorPhase(file, e.message, { about: "signed-out" });
  if (e.status === 413) return tooLarge(file, maxMb);
  if (e.status >= 500) {
    return /^The server answered \d+$/.test(e.message)
      ? errorPhase(file, serverAnsweredText(e.status), { next: TRY_AGAIN_NEXT, retry: true, about: "unsure" })
      : errorPhase(file, e.message, { retry: true, notThisPdf: true });
  }
  // A 429 is the day's limit, or their other PDF that is still being added. Only the first says "tomorrow" (backend/app/uploads.py); the answer has nothing else to
  // tell them apart. The second passes by itself: the same file can be sent again.
  if (e.status === 429) return errorPhase(file, e.message, { retry: !/\btomorrow\b/i.test(e.message), notThisPdf: true });
  // making was closed (or never open) for this person: no other PDF would be taken either
  if (e.status === 403) return errorPhase(file, e.message, { notThisPdf: true });
  const text = withNextStep(e.message);
  return errorPhase(file, text, { failed: /selectable text/i.test(text) ? { limit: "scan" } : null });
}

const ask = { book: (id: string): Promise<BookDetail> => getBook(id), signedIn: async (): Promise<{ id: string } | null> => (await getMe()).user };

/**
 * The server has no such job any more (404) while the PDF is read. The book itself is asked: it is there, or it is gone, which counts as
 * removed only while `by` (who added it) is still signed in, because a stranger is answered 404 too. Throws when nobody could say: ask again.
 */
export async function missingJob(bookId: string, by: string | null, { book, signedIn }: { book: (id: string) => Promise<BookDetail>; signedIn: () => Promise<{ id: string } | null> } = ask): Promise<BookDetail | "gone" | "stranger"> {
  try {
    return await book(bookId);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    return (await signedIn())?.id === by ? "gone" : "stranger";
  }
}
