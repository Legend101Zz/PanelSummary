import { ApiError, type BookDetail } from "@/lib/api";

/** Whether the person may open the source PDF of this book: asked, yes, or no (then the page is the 404 screen). */
export type SourceAccess = "checking" | "yes" | "no";

/**
 * From the answer for the book: `can_see_source` says it. A book that is not there (404, which a private book also answers
 * to anyone else) is a no. Any other failure leaves the question to the PDF itself: the viewer asks the server, which refuses
 * a person who may not, and its own error notice shows.
 */
export function sourceAccess(book: Pick<BookDetail, "can_see_source"> | null, error: unknown): SourceAccess {
  if (book) return book.can_see_source === true ? "yes" : "no";
  return error instanceof ApiError && error.status === 404 ? "no" : "yes";
}
