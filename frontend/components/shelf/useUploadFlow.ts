"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getBook, getJob, uploadPdf, type Job } from "@/lib/api";
import { usePoll } from "@/lib/hooks";
import { useMe } from "@/lib/me";
import { useOperatorHints } from "@/lib/operator";
import { ALREADY_ON_SHELF, FALLBACK_LIMITS, noJobNext, notPdfText, readSummary, withNextStep, type FailedLimit, type UploadAbout } from "@/lib/words";
import { errorPhase, missingJob, tooLarge, uploadFailure } from "./uploadOutcome";

export type UploadPhase =
  | { kind: "idle" }
  | { kind: "uploading"; file: File; fraction: number }
  | { kind: "reading"; file: File; bookId: string; jobId: string; job?: Job; since: number; /** The id of the person who added it. */ by?: string | null }
  | { kind: "done"; file: File; bookId: string; summary: string; already: boolean }
  | { kind: "error"; file?: File; message: string; /** The next step, when the text has one. */ next: string | null; offline: boolean; /** The limit this file failed, for its chip. */ failed: FailedLimit | null; /** A server problem that may pass by itself: "Try again" shows beside "Choose a PDF". */ retry: boolean; /** Not a plain "not added". */ about?: UploadAbout; /** The refusal is about the day, the room or the person: another PDF would not help. */ notThisPdf?: boolean };

/** The PDF is there and could not be read. */
function unread(file: File, why: string | null): UploadPhase {
  const text = withNextStep(why || "The PDF could not be read.");
  return errorPhase(file, text, { failed: /selectable text/i.test(text) ? { limit: "scan" } : null });
}

/**
 * The upload of a PDF, in one place for the first run, Add a book and the landing.
 * Upload with byte progress (XHR, so it can be cancelled), then wait for the parse job, then open /books/{id}.
 */
export function useUploadFlow(maxMb: number = FALLBACK_LIMITS.max_pdf_size_mb) {
  const router = useRouter();
  const hints = useOperatorHints();
  const me = useMe();
  const by = me.user?.id ?? null;
  const [phase, setPhase] = useState<UploadPhase>({ kind: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const start = useCallback(
    async (file: File) => {
      if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
        setPhase(errorPhase(file, notPdfText(file.name)));
        return;
      }
      if (file.size > maxMb * 1024 * 1024) {
        setPhase(tooLarge(file, maxMb));
        return;
      }
      abortRef.current?.abort();
      const abort = new AbortController();
      abortRef.current = abort;
      setPhase({ kind: "uploading", file, fraction: 0 });
      try {
        const result = await uploadPdf(file, (fraction) => setPhase({ kind: "uploading", file, fraction }), abort.signal);
        if (result.book.status === "parsed") {
          setPhase({ kind: "done", file, bookId: result.book.id, summary: ALREADY_ON_SHELF, already: true });
          // no automatic move: the screen says it and offers "Open the book"
          return;
        }
        if (!result.job_id) {
          setPhase(errorPhase(file, "The server accepted the file but did not start reading it.", { next: noJobNext(hints), retry: true }));
          return;
        }
        setPhase({ kind: "reading", file, bookId: result.book.id, jobId: result.job_id, since: Date.now(), by });
      } catch (e) {
        if (abort.signal.aborted) return;
        setPhase(uploadFailure(file, e, { maxMb, hints }));
      }
    },
    [by, maxMb, hints],
  );

  /** Stops the upload. Only the upload can be cancelled: the book is already on the server once the bytes are there. */
  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setPhase({ kind: "idle" });
  }, []);

  const reset = useCallback(() => setPhase({ kind: "idle" }), []);

  /** Uploads the same file again ("Try again" after a server problem). */
  const again = useCallback(() => {
    if (phase.kind === "error" && phase.file) void start(phase.file);
    else setPhase({ kind: "idle" });
  }, [phase, start]);

  const poll = useCallback(async () => {
    if (phase.kind !== "reading") return;
    const opened = (summary: string) => {
      setPhase({ kind: "done", file: phase.file, bookId: phase.bookId, summary, already: false });
      router.push(`/books/${phase.bookId}`);
    };
    const job = await getJob(phase.jobId).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    if (job === null) {
      // no such job any more: the book was removed in another tab, or another person is signed in now
      const book = await missingJob(phase.bookId, phase.by ?? null);
      if (book === "gone" || book === "stranger") setPhase(errorPhase(phase.file, "", { about: book }));
      else if (book.status === "parsed") opened(readSummary(""));
      else if (book.status === "failed") setPhase(unread(phase.file, book.error));
    } else if (job.status === "succeeded") {
      opened(readSummary(job.message));
    } else if (job.status === "failed" || job.status === "cancelled" || job.status === "completed_with_failures") {
      const book = await getBook(phase.bookId).catch(() => null);
      setPhase(unread(phase.file, book?.error || job.error || job.message));
    } else {
      setPhase((p) => (p.kind === "reading" ? { ...p, job } : p));
    }
  }, [phase, router]);
  usePoll(poll, 1500, phase.kind === "reading");
  useEffect(() => {
    if (phase.kind === "reading" && !phase.job) poll().catch(() => undefined);
  }, [phase, poll]);

  return { phase, start, cancel, reset, again, busy: phase.kind === "uploading" || phase.kind === "reading" || phase.kind === "done" };
}

export type UploadFlow = ReturnType<typeof useUploadFlow>;
