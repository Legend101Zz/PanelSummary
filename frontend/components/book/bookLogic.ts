// Pure logic of the book page (the control room). No React, no fetch: the page and its parts call these.
import { ApiError, isActive, type BookDetail, type BookParts, type BookRemaining, type BookSection, type GenerateBody, type EditionDetail, type EditionPageSummary, type EditionScope, type EditionStatus, type Preflight, type Timings } from "../../lib/api";
import { NEWER_PART_SHOWN, STOP_UNSURE, plural, type StopStage } from "../../lib/words";
import { classifyFailure, type PaidKind } from "./startCheck";

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** Drawing was tried before: a page was drawn or failed, or the server recorded when drawing began. */
export function drawingTried(e: Pick<EditionDetail, "pages" | "timings">): boolean {
  return e.pages.some((p) => p.status === "accepted" || p.status === "failed") || Boolean(e.timings?.drawing_started_at);
}

/**
 * What a queued run on an edition with a plan is: "again" (a retry or a resume, drawing was tried before),
 * "first" (the first draw, just after the owner approved the plan) or null (not that case).
 */
export function queuedDrawKind(e: Pick<EditionDetail, "status" | "has_plan" | "pages" | "timings">): "again" | "first" | null {
  if (e.status !== "queued" || !e.has_plan) return null;
  return drawingTried(e) ? "again" : "first";
}

/**
 * Seconds a run has been going: the time of earlier jobs (a pause before a resume does not count) plus the current job. A free manga may
 * have waited in line, and that is no drawing: its time counts from the server's own mark of the first start, and after that it is not known.
 */
export function runningSeconds(edition: Pick<EditionDetail, "created_at" | "active_seconds" | "job" | "lane" | "timings">, now: number): number | null {
  const base = edition.active_seconds ?? 0;
  if (edition.lane === "free") {
    const began = base > 0 ? null : ms(edition.timings?.generate_started_at);
    return began === null ? null : Math.max(0, (now - began) / 1000);
  }
  const jobStart = ms(edition.job?.created_at) ?? ms(edition.created_at);
  if (jobStart === null) return null;
  return Math.max(0, base + (now - jobStart) / 1000);
}

/** "Took ...": active_seconds when the server recorded it, else finished_at - created_at (v0.1 editions; a free manga may have waited in between). */
export function tookSeconds(edition: Pick<EditionDetail, "created_at" | "finished_at" | "active_seconds" | "job" | "lane">): number | null {
  if (edition.active_seconds) return edition.active_seconds;
  if (edition.lane === "free") return null;
  const end = ms(edition.finished_at) ?? ms(edition.job?.finished_at);
  const start = ms(edition.created_at);
  return end !== null && start !== null ? Math.max(0, (end - start) / 1000) : null;
}

/** Seconds from the start of the run to page 1. page_1_at, with a fallback to first_page_at (then the page is not page 1: `exact` is false). */
export function firstPageSeconds(edition: { created_at: string; timings?: Timings }): { seconds: number; exact: boolean } | null {
  const t = edition.timings ?? {};
  const at = ms(t.page_1_at);
  const fallback = ms(t.first_page_at);
  const start = ms(t.generate_started_at) ?? ms(edition.created_at);
  if (start === null) return null;
  const end = at ?? fallback;
  if (end === null) return null;
  return { seconds: Math.max(0, (end - start) / 1000), exact: at !== null };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface PageCounts {
  drawn: number;
  failed: number;
  drawing: number;
  waiting: number;
  total: number;
}

export function pageCounts(pages: readonly EditionPageSummary[], total: number): PageCounts {
  const c = { drawn: 0, failed: 0, drawing: 0, waiting: 0, total: Math.max(total, pages.length) };
  for (const p of pages) {
    if (p.status === "accepted") c.drawn += 1;
    else if (p.status === "failed") c.failed += 1;
    else if (p.status === "drawing") c.drawing += 1;
    else c.waiting += 1;
  }
  c.waiting += Math.max(0, c.total - pages.length);
  return c;
}

/** The pages grouped by section, for the beats list. Keeps page order; a section is a run of pages. */
export function groupBySection(pages: readonly EditionPageSummary[]): { section_id: string; pages: EditionPageSummary[] }[] {
  const out: { section_id: string; pages: EditionPageSummary[] }[] = [];
  for (const p of pages) {
    const last = out[out.length - 1];
    if (last && last.section_id === p.section_id) last.pages.push(p);
    else out.push({ section_id: p.section_id, pages: [p] });
  }
  return out;
}

/** The manga page range of each section once the plan exists. Section id -> [first, last]. */
export function mangaRanges(pages: readonly EditionPageSummary[]): Map<string, [number, number]> {
  const m = new Map<string, [number, number]>();
  for (const p of pages) {
    const r = m.get(p.section_id);
    if (!r) m.set(p.section_id, [p.page_number, p.page_number]);
    else {
      r[0] = Math.min(r[0], p.page_number);
      r[1] = Math.max(r[1], p.page_number);
    }
  }
  return m;
}

/** "3–9" with an en dash; "3" when one page. */
export const pdfRange = (a: number, b: number) => (a === b ? `${a}` : `${a}–${b}`);

// ---------------------------------------------------------------------------
// Stop stage of a failed run
// ---------------------------------------------------------------------------

/** Which stage a failed run stopped in. The server's field says it, or the provider stop; an old answer without the field has it in its error text; else what exists. */
export function failedStage(e: Pick<EditionDetail, "error" | "has_plan" | "page_total" | "provider_stop" | "pages" | "failed_stage">): StopStage {
  const stage = e.failed_stage ?? e.provider_stop?.stage;
  if (stage === "understanding") return "reading";
  if (stage === "plan") return "planning";
  if (stage === "drawing") return "drawing";
  // a crash as the job runner records it starts with the exception name: "RuntimeError: plan failed after 2 attempts: ..."
  const text = e.failed_stage === undefined ? (e.error ?? "").replace(/^\w+(Error|Exception):\s*/, "") : "";
  if (/^understanding/i.test(text)) return "reading";
  if (/^plan/i.test(text)) return "planning";
  if (/^draw|page \d+/i.test(text)) return "drawing";
  if (e.has_plan || e.page_total > 0 || e.pages.length > 0) return "drawing";
  return "reading";
}

// ---------------------------------------------------------------------------
// Choose sections (6A, #40)
// ---------------------------------------------------------------------------

export type ScopeMode = "whole" | "sections" | "range";

export interface Choice {
  mode: ScopeMode;
  sectionIds: string[];
  from: string;
  to: string;
}

export const WHOLE_BOOK: Choice = { mode: "whole", sectionIds: [], from: "", to: "" };

export interface RangeCheck {
  ok: boolean;
  from: number | null;
  to: number | null;
  /** Written hint when not ok. */
  hint: string | null;
}

const asPage = (s: string): number | null => {
  const n = Number(s);
  return s.trim() !== "" && Number.isInteger(n) ? n : null;
};

/** A page range must have both ends, whole numbers, first <= last, and sit inside the PDF. */
export function checkRange(from: string, to: string, pdfPages: number): RangeCheck {
  const a = asPage(from);
  const b = asPage(to);
  if (a === null || b === null) return { ok: false, from: a, to: b, hint: "Write the first and the last PDF page." };
  if (a < 1 || b > pdfPages) return { ok: false, from: a, to: b, hint: `The range must be inside the PDF: pages 1 to ${pdfPages}.` };
  if (a > b) return { ok: false, from: a, to: b, hint: "The first page comes after the last page." };
  return { ok: true, from: a, to: b, hint: null };
}

/** The scope a choice stands for. null = the whole book. undefined = the choice is not complete (Generate off). */
export function scopeOf(choice: Choice, pdfPages: number): EditionScope | null | undefined {
  if (choice.mode === "whole") return null;
  if (choice.mode === "sections") return choice.sectionIds.length ? { section_ids: choice.sectionIds } : undefined;
  const r = checkRange(choice.from, choice.to, pdfPages);
  return r.ok ? { pdf_page_from: r.from as number, pdf_page_to: r.to as number } : undefined;
}

export interface Usage {
  words: number;
  pages: number;
  /** True when the words of a page range are an estimate (a unit that crosses pages is spread evenly). */
  estimated: boolean;
}

/** How much of the limit a choice uses, from the book data (no request). Sections: their words and the PDF pages they cover. */
export function usageOf(book: Pick<BookDetail, "sections" | "page_words" | "page_count" | "word_count">, scope: EditionScope | null | undefined): Usage {
  if (!scope) return { words: book.word_count, pages: book.page_count, estimated: false };
  if ("section_ids" in scope) {
    const chosen = book.sections.filter((s) => scope.section_ids.includes(s.id));
    const pages = new Set<number>();
    for (const s of chosen) for (let p = s.page_start; p <= s.page_end; p++) pages.add(p);
    return { words: chosen.reduce((n, s) => n + s.word_count, 0), pages: pages.size, estimated: false };
  }
  const pw = book.page_words ?? [];
  let words = 0;
  for (let p = scope.pdf_page_from; p <= scope.pdf_page_to; p++) words += pw[p - 1] ?? 0;
  return { words: Math.round(words), pages: scope.pdf_page_to - scope.pdf_page_from + 1, estimated: true };
}

export interface LimitState {
  inside: boolean;
  overWords: number;
  overPages: number;
}

export function limitState(u: Usage, limits: { max_pdf_pages: number; max_source_words: number }): LimitState {
  const overWords = Math.max(0, u.words - limits.max_source_words);
  const overPages = Math.max(0, u.pages - limits.max_pdf_pages);
  return { inside: overWords === 0 && overPages === 0, overWords, overPages };
}

/** The sentence under the estimate: "Draws 1 of 5 sections: The Happy Prince." */
export function drawsLine(book: Pick<BookDetail, "sections" | "page_count">, scope: EditionScope | null | undefined): string {
  if (!scope) return book.sections.length > 0 ? `Draws the whole book: ${plural(book.sections.length, "section")}.` : "Draws the whole book.";
  if ("section_ids" in scope) {
    const chosen = book.sections.filter((s) => scope.section_ids.includes(s.id));
    return `Draws ${chosen.length} of ${plural(book.sections.length, "section")}: ${chosen.map((s) => s.title).join(", ")}.`;
  }
  return `Draws PDF pages ${pdfRange(scope.pdf_page_from, scope.pdf_page_to)}.`;
}

/** Toggle one section. Sections stay in book order. */
export function toggleSection(ids: readonly string[], id: string, sections: readonly BookSection[]): string[] {
  const set = new Set(ids);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  return sections.filter((s) => set.has(s.id)).map((s) => s.id);
}

/** Reasons Generate is off for a book, for the line beside it. null = not off. */
export function generateOffReason(args: { bookStatus: string; blocked: boolean; choiceIncomplete: boolean; overLimit: boolean }): string | null {
  if (args.bookStatus === "failed") return "Off because the PDF could not be read.";
  if (args.bookStatus !== "parsed") return "Available when the PDF is read.";
  if (args.overLimit) return "Off because this choice is over the limit.";
  if (args.blocked) return "Off because the book is over the limit.";
  if (args.choiceIncomplete) return "Choose what to draw first.";
  return null;
}

// ---------------------------------------------------------------------------
// Action errors
// ---------------------------------------------------------------------------

export type ActionKind = "generate" | "cancel" | "resume" | "retry" | "approve" | "redraw";

/** The person signed out, or may not do this (any more): trying again or another choice does not help, and the server's reason says all. */
const NOT_ALLOWED = [401, 403];

/** The text of an action error: what failed, the server reason, then the next step. Shape is the same for every action. */
export function actionErrorText(kind: ActionKind, reason: string, status: number | null, page?: number): string {
  const what =
    kind === "generate"
      ? "Generate did not start."
      : kind === "cancel"
        ? "Drawing could not be stopped."
        : kind === "approve"
          ? "Drawing could not be started."
          : kind === "redraw"
            ? `Page ${page ?? ""} could not be drawn again.`.replace("Page  ", "The page ")
            : "Drawing could not be resumed.";
  const next =
    status === 0
      ? " Check that the server is running, then try again."
      : NOT_ALLOWED.includes(status ?? 0)
        ? ""
        : kind === "generate" && (status === 422 || status === 400 || status === 409)
          ? " Nothing was started and nothing was spent. Choose a different book, or change the book and try again."
          : " Try again in a moment.";
  // No connection: the next step already says what is wrong, so the raw reason is not repeated.
  const why = status !== 0 && reason.trim() ? ` ${reason.trim().replace(/\.?$/, ".")}` : "";
  return `${what}${why}${next}`.replace(/\s+/g, " ");
}

/**
 * What a refusal with a code says, also with one that this page does not know: the server's sentence and nothing after it. It says why and what to do, and
 * "Try again in a moment." or "Choose a different book" may be false. `error`: what the request threw. null: no code, or no sentence.
 */
export function codedSentence(reason: string, error: unknown): string | null {
  const said = reason.trim();
  return error instanceof ApiError && error.code && said ? said.replace(/([^.!?])$/, "$1.") : null;
}

/** What a refused Resume or Retry says on the shelf and in the reader. `error`: what the request threw. */
export const resumeRefusedText = (r: { reason: string; status: number }, error: unknown): string => codedSentence(r.reason, error) ?? actionErrorText("resume", r.reason, r.status);

// ---------------------------------------------------------------------------
// Continue with the next section (D38, D39)
// ---------------------------------------------------------------------------

/** The sections the Continue control starts with: the first one that remains, or the chosen ones kept in book order. */
export function continueSelection(chosen: readonly string[] | null, remaining: readonly BookRemaining[]): string[] {
  if (chosen === null) return remaining.length > 0 ? [remaining[0].id] : [];
  const set = new Set(chosen);
  return remaining.filter((s) => set.has(s.id)).map((s) => s.id);
}

/** The body of the Continue call: the finished edition, the chosen sections and the plan review preference. */
export function continueBody(continueFrom: string, sectionIds: readonly string[], review?: boolean | null): GenerateBody {
  const body: GenerateBody = { continue_from: continueFrom, section_ids: [...sectionIds] };
  if (review !== undefined && review !== null) body.review_plan = review;
  return body;
}

/**
 * What a refused Continue says. A 409 is about the page, not the choice (it is behind: the book has a newer part), so it is the server's
 * sentence, or, once the page shows that part, that it does. Nor is a 401 or 403 about the choice. Any other refusal is: the reason, then what to do.
 */
export function continueRefusalText(status: number, reason: string, newerShown: boolean): string {
  if (newerShown) return NEWER_PART_SHOWN;
  const said = reason.trim() ? reason.trim().replace(/\.?$/, ".") : "";
  return (status === 409 || NOT_ALLOWED.includes(status)) && said ? said : `${said} Nothing was started and nothing was spent. Choose other sections and try again.`.trim();
}

/** Whether the parts list is worth showing: two parts or more. One part is the edition the page already shows. */
export const showParts = (parts: readonly unknown[] | undefined): boolean => (parts?.length ?? 0) >= 2;

/**
 * The manga page range of each section for the Contents list, in the numbers of the series (D39).
 * With two parts or more, every section that a part drew shows that part's range, so it matches the parts list
 * ("Part 1 · pages 1–9", "Part 2 · pages 10–19"). In the part that is shown, a section keeps its own range, moved to the series numbers.
 * With one part (or no parts data) nothing changes: the ranges are those of the edition, as in the reader.
 */
export function seriesRanges(parts: BookParts | null | undefined, edition: Pick<EditionDetail, "id" | "pages"> | null): Map<string, [number, number]> {
  const own = edition ? mangaRanges(edition.pages) : new Map<string, [number, number]>();
  if (!parts || !showParts(parts.parts)) return own;
  const out = new Map<string, [number, number]>();
  for (const p of parts.parts) {
    if (p.last_page_number === null) continue;
    for (const id of p.section_ids) out.set(id, [p.first_page_number, p.last_page_number]);
    if (edition && p.edition_id === edition.id) {
      for (const [id, r] of own) out.set(id, [r[0] + p.first_page_number - 1, r[1] + p.first_page_number - 1]);
    }
  }
  return out;
}

/** The estimate of the chosen scope, kept with the scope it was asked for. */
export interface ScopedEstimate {
  key: string;
  estimate: Preflight | null;
}

/**
 * The estimate the page shows: the whole book's for the whole book, none for a choice not made yet, and for a choice only the
 * estimate that was asked for THAT choice (its key). An answer for an earlier choice is undefined (still loading), so the old
 * estimate leaves in the same render as the choice changes, and a late answer for an old choice is never shown.
 */
export function estimateFor(scope: EditionScope | null | undefined, scopeKey: string, whole: Preflight | null | undefined, scoped: ScopedEstimate | null): Preflight | null | undefined {
  if (scope === null) return whole;
  if (scope === undefined) return undefined;
  return scoped?.key === scopeKey ? scoped.estimate : undefined;
}

/** The estimate a finished run is compared with, kept with the edition it was asked for. */
export interface EditionEstimate {
  editionId: string;
  estimate: Preflight | null;
}

/** The estimate for the edition on the page: undefined until its own has answered (another part's is never used), null when there is none. */
export function resultEstimate(held: EditionEstimate | null, editionId: string | undefined): Preflight | null | undefined {
  return held && held.editionId === editionId ? held.estimate : undefined;
}

// ---------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------

/**
 * Ask the server to stop a run, then reload the edition. Only a Stop the server did not accept is a failure: `accepted` gets the server's
 * answer, which the page shows at once (stopAnswer, afterStop), so a reload that fails takes nothing away and says nothing.
 */
export async function stopRun(d: { cancel: () => Promise<unknown>; reload: () => Promise<unknown>; accepted: (answer: unknown) => void }): Promise<{ kind: "stopped" } | { kind: "failed"; error: unknown }> {
  let answer: unknown;
  try {
    answer = await d.cancel();
  } catch (error) {
    return { kind: "failed", error };
  }
  d.accepted(answer);
  try {
    await d.reload();
  } catch {
    /* the page already shows the server's answer to Stop */
  }
  return { kind: "stopped" };
}

/** Where the server's answer to an accepted Stop says the edition stands: stopped, or still running (it stops after the pages in progress). null: the answer does not say it. */
export type StopAnswer = { id: string; status: EditionStatus; job_id: string | null };

export function stopAnswer(answer: unknown, editionId: string): StopAnswer | null {
  const a = answer as { id?: unknown; status?: EditionStatus; job_id?: unknown } | null | undefined;
  if (a?.id !== editionId || !a.status || !(a.status === "cancelled" || isActive(a.status))) return null;
  return { id: editionId, status: a.status, job_id: typeof a.job_id === "string" ? a.job_id : null };
}

/**
 * The edition the page shows after an accepted Stop. Nothing polls a plan that waits for review, so there the page takes the state from the
 * answer. A run that is active stays as it is: the page says that it is stopping, and its poll brings the end with the pages drawn until then
 * (the answer has no pages, and an ended edition is not polled, so its page count would stay behind).
 */
export function afterStop(held: EditionDetail | null, told: StopAnswer | null): EditionDetail | null {
  if (!held || !told || held.id !== told.id || held.status !== "awaiting_plan_review") return held;
  const job_id = told.job_id ?? held.job_id;
  return { ...held, status: told.status, job_id, job: job_id === held.job_id ? held.job : null };
}

/**
 * Whether a read of a run that is going leaves the page's own "stopping" standing (a Stop the server took). From then on the reads decide:
 * a run nobody asked to stop is not stopping. (Stop can meet Approve half way and stop nothing; another tab can start the run again.)
 */
export const stopStillAsked = (read: Pick<EditionDetail, "job">): boolean => read.job?.cancel_requested !== false;

/** What a Stop that failed says: that it could not be stopped only when the server said no. Without a clear answer the server may have taken it. */
export function stopErrorText(error: unknown): string {
  const f = classifyFailure(error);
  return f.kind === "refused" ? actionErrorText("cancel", f.reason, f.status) : STOP_UNSURE;
}

/** The error of a Stop that failed, kept with the edition it was for. */
export type StopError = { editionId: string; text: string };

type StoppableEdition = Pick<EditionDetail, "id" | "status"> & { job?: { cancel_requested?: boolean } | null };

/** There is nothing left to stop: the run has ended, or the server shows that it was asked to stop (a Stop that got no answer did arrive). */
export function stopSettled(e: Omit<StoppableEdition, "id">): boolean {
  if (e.status === "complete" || e.status === "completed_with_failures" || e.status === "failed" || e.status === "cancelled") return true;
  return isActive(e.status) && !!e.job?.cancel_requested;
}

/** What the page shows of it: while there is something left to stop in that edition (a run, or a plan that waits for review). */
export function stopErrorFor(error: StopError | null, edition: StoppableEdition | null): string | null {
  return error && edition && edition.id === error.editionId && !stopSettled(edition) ? error.text : null;
}

/**
 * The error after something happened. It belongs to the run it was about, so it ends, for good, with a paid press that goes out (the next run
 * is another one, often in the same edition) and with an edition on the page that no longer shows it. A check is not in this list: while
 * it holds the page no paid press goes out, and the run it finds is one the person tried to stop. That run has a new job, so the error is
 * not tied to the job.
 */
export function stopErrorAfter(error: StopError | null, event: { press: PaidKind } | { edition: StoppableEdition | null }): StopError | null {
  if ("press" in event) return null;
  return event.edition && stopErrorFor(error, event.edition) === null ? null : error;
}
