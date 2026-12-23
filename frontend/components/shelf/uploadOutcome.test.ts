import { describe, expect, it, vi } from "vitest";
import { ApiError, type BookDetail } from "@/lib/api";
import { missingJob, uploadFailure } from "./uploadOutcome";

const FILE = new File(["%PDF"], "a-test.pdf", { type: "application/pdf" });
const failure = (e: unknown) => uploadFailure(FILE, e, { maxMb: 60, hints: false });

describe("uploadFailure: what an upload that did not come back as done means", () => {
  it("a lost answer: the offline line, and the PDF may have been added", () => {
    expect(failure(new ApiError("Can't reach PanelSummary.", 0))).toMatchObject({ kind: "error", offline: true, retry: true, about: "unsure" });
  });
  it("a 5xx with nothing to say, or an answer that could not be read: the PDF may have been added", () => {
    for (const status of [500, 502, 504]) expect(failure(new ApiError(`The server answered ${status}`, status))).toMatchObject({ message: `The server answered ${status}.`, next: "Try again in a moment.", offline: false, retry: true, about: "unsure" });
    expect(failure(new TypeError("Cannot read properties of null"))).toMatchObject({ message: "", next: "Try again in a moment.", retry: true, about: "unsure" });
  });
  it("a 5xx in the server's own words is a refusal (no room for new books): nothing was added, and nothing says it may have been", () => {
    const e = failure(new ApiError("PanelSummary has no room for new books right now. Try again later.", 503));
    expect(e).toMatchObject({ message: "PanelSummary has no room for new books right now. Try again later.", retry: true });
    expect(e.about).toBeUndefined();
  });
  it("a 401: nobody is signed in", () => {
    expect(failure(new ApiError("Sign in first.", 401))).toMatchObject({ message: "Sign in first.", retry: false, about: "signed-out" });
  });
  // The server's two 429 sentences, letter for letter: STILL_OPEN and _none_left() in backend/app/uploads.py. The screen tells them apart by
  // the word "tomorrow" (uploadFailure in uploadOutcome.ts). Whoever changes one of them there changes it here, and looks at that word.
  const STILL_OPEN = "Your other PDF is still being added. Try again when that is done.";
  const DAY_IS_FULL = "You can add 5 books a day. Try again tomorrow.";
  it("a 429 that passes by itself (their other PDF is still being added) can be tried again with the same file; the day's limit cannot", () => {
    const open = failure(new ApiError(STILL_OPEN, 429));
    expect(open).toMatchObject({ file: FILE, message: STILL_OPEN, retry: true });
    const day = failure(new ApiError(DAY_IS_FULL, 429));
    expect(day).toMatchObject({ message: DAY_IS_FULL, retry: false });
    // both were refused before the PDF was read: nothing says that it may be there
    for (const e of [open, day]) expect(e.about).toBeUndefined();
  });
  it("the server's other refusals keep their words", () => {
    expect(failure(new ApiError("There was an error parsing the body", 400))).toMatchObject({ message: "There was an error parsing the body", retry: false, failed: null });
    expect(failure(new ApiError("too large", 413))).toMatchObject({ failed: { limit: "size" } });
    expect(failure(new ApiError("The PDF has no extractable text.", 422))).toMatchObject({ failed: { limit: "scan" } });
    for (const status of [413, 422, 429]) expect(failure(new ApiError("no", status)).about).toBeUndefined();
  });
});

describe("missingJob: the server has no such job any more (404) while the book is read", () => {
  const GONE = async () => Promise.reject(new ApiError("Book not found", 404));
  const who = (id: string | null) => vi.fn(async () => (id ? { id } : null));

  it("the book is still there: nothing is said, the page goes on with it", async () => {
    const book = { id: "b1", status: "parsed" } as BookDetail;
    const signedIn = who("u1");
    await expect(missingJob("b1", "u1", { book: async () => book, signedIn })).resolves.toBe(book);
    expect(signedIn).not.toHaveBeenCalled();
  });
  it("the book is gone and the same person is signed in: it was removed", async () => {
    await expect(missingJob("b1", "u1", { book: GONE, signedIn: who("u1") })).resolves.toBe("gone");
  });
  it("signed out, or another account: the server answers a stranger 404 too, so nothing is said about the book", async () => {
    for (const now of [null, "u2"]) await expect(missingJob("b1", "u1", { book: GONE, signedIn: who(now) })).resolves.toBe("stranger");
  });
  it("no clear answer to either question: the caller asks again", async () => {
    const lost = async () => Promise.reject(new ApiError("Can't reach PanelSummary.", 0));
    await expect(missingJob("b1", "u1", { book: lost, signedIn: who("u1") })).rejects.toMatchObject({ status: 0 });
    await expect(missingJob("b1", "u1", { book: GONE, signedIn: lost })).rejects.toMatchObject({ status: 0 });
  });
});
