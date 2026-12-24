/**
 * Typed client for the PanelSummary API (backend/app/api/library.py and
 * backend/app/api/editions.py). No keys, no provider settings: the browser
 * only uploads, asks for generation, and reads.
 */

import { dropSave } from "@/lib/pendingSave";
import { setDrawWith } from "@/lib/prefs";
import { forgetView } from "@/lib/view";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type BookStatus = "uploaded" | "parsing" | "parsed" | "failed";
export type JobStatus = "queued" | "running" | "succeeded" | "completed_with_failures" | "failed" | "cancelled";
export type EditionStatus =
  | "queued"
  | "understanding"
  | "planning"
  /** The plan is ready and waits for approval (D24). Not an active status: nothing runs. */
  | "awaiting_plan_review"
  | "drawing"
  | "complete"
  | "completed_with_failures"
  | "failed"
  | "cancelled";
export type PageStatus = "pending" | "drawing" | "accepted" | "failed";
export type Fidelity = "quote" | "paraphrase" | "dramatized" | "metaphor";
export type TextKind = "speech" | "thought" | "shout" | "whisper" | "narration" | "caption" | "sfx" | (string & {});

export interface EditionSummary {
  id: string;
  status: EditionStatus;
  page_total: number;
  pages_accepted: number;
  pages_failed?: number;
  /** Set when the model provider refused the work (D11). Only the code is on the shelf. */
  provider_stop?: { code: string } | null;
  /** May a stopped free manga go on now. null: nothing to say (the site owner, someone else's book, a manga that has nothing left to draw). */
  go_on?: GoOn | null;
  go_on_lanes?: Lane[] | null;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  status: BookStatus;
  error: string | null;
  page_count: number;
  word_count: number;
  section_count: number;
  parser: string;
  parse_job_id: string | null;
  created_at: string;
}

/** Who owns a book and what the person who asks may do with it (the server's `book_view`). */
export interface BookAccess {
  /** The handle of the owner, or null for a book from before accounts. */
  owner_handle: string | null;
  visibility: "public" | "private";
  /** The person who asks owns it. */
  mine: boolean;
  /** May change it: draw, retry, delete, Keep private, read the PDF and the estimate. */
  can_edit: boolean;
  /** May start a paid run on it. */
  can_make: boolean;
  /** May read the source PDF and the receipts. */
  can_see_source: boolean;
  /** It is on the shelf of the person who asks, who did not make it. */
  saved?: boolean;
  /** Its first page is not drawn, so nobody else sees it yet, whatever `visibility` says. True only for its maker and the site owner: nobody else gets such a book. */
  undrawn?: boolean;
  /** The site owner hid it (backend/app/hiding.py): `visibility` is "private" then, and its maker can't change that. Only its maker and the site owner are told. */
  hidden?: boolean;
  /** The edition that the feed and the preview pictures are of. Null while page 1 was never drawn. */
  feed_edition_id?: string | null;
  /** The title as others read it: when the PDF names none, `title` is the name of the file, which is for those who may edit the book. Told to them alone, and not by an older server. */
  title_for_others?: string;
  /** Not from the server: Keep private was pressed, and nobody has said yet whether it is this now. */
  turning?: "public" | "private";
}

export interface LibraryBook extends Book, BookAccess {
  latest_edition: EditionSummary | null;
}

export interface BookSection {
  id: string;
  title: string;
  page_start: number;
  page_end: number;
  word_count: number;
}

export interface BookDetail extends Book, BookAccess {
  /** The person who asks may remove the book. Told on the book's own answer, to those who may edit it. */
  can_remove?: boolean;
  /** It has a secret link. Told to its maker alone, never in a list. While the manga is public an older link still opens it. Which link it is, the share menu alone asks (askSecret). */
  hasLink?: boolean;
  sections: BookSection[];
  /** Words per PDF page, index = PDF page - 1. A page with no body text is 0. Empty before the PDF is parsed. */
  page_words?: number[];
}

export interface JobEvent {
  at: string;
  stage: string;
  message: string;
}

export interface Job {
  id: string;
  kind: "parse" | "generate";
  status: JobStatus;
  stage: string;
  done: number;
  total: number;
  message: string;
  error: string | null;
  /** True after Stop was pressed and before the job ended; survives a page reload. */
  cancel_requested?: boolean;
  events: JobEvent[];
  created_at: string;
  finished_at: string | null;
  /** True in the view a reader gets: no events, no message, no error. */
  reduced?: boolean;
}

export interface Totals {
  calls: number;
  failed_calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  model_ms: number;
}

/** Written by the generator when an edition finishes (empty before). */
export interface Coverage {
  claims_total?: number;
  conveyed?: string[];
  lost_to_failed_pages?: string[];
  omitted_by_plan?: { claim: string; reason: string }[];
  not_planned?: string[];
  core_not_conveyed?: string[];
  required_not_planned?: string[];
  sections_without_claims?: string[];
}

/** Whose pages a run draws: the site owner's, a member's free pages, or a person's own key. */
export type Lane = "owner" | "free" | "own_key";

/** What a paid request says about who pays: the lane, and for a key of the person's own the model (lib/ownKey/pairs.ts). Never a key. */
export interface WhoPays {
  lane: Lane;
  pair?: string;
}

/** The run that is drawn, or waits to be, on this person's own key. */
export interface OwnKeyRun {
  edition_id: string;
  book_id: string;
}

/** Why a run on the person's own key stopped. */
export type OwnKeyStop =
  | "OWN_KEY_AWAY"
  | "OWN_KEY_WRONG"
  | "OWN_KEY_NO_CREDIT"
  | "OWN_KEY_LIMIT"
  | "OWN_KEY_UNAVAILABLE"
  | "OWN_KEY_CLOSED"
  | "OWN_KEY_BAD_ANSWER";

/** Why a run stopped in the middle. PROVIDER_*: MiniMax refused the work (the site owner's view only). FREE_*: a member's free run. */
export type StopCode = "PROVIDER_LIMIT" | "PROVIDER_UNAVAILABLE" | "PROVIDER_AUTH" | "FREE_PAGES_OUT" | "FREE_DAY_CAP" | "FREE_NOT_WORKING" | OwnKeyStop;

/** Why the server does not start a free manga, or does not let one go on (a 409 with this code, and the estimate's forecast of it). */
export type FreeCode = "FREE_PAGES_OUT" | "FREE_RUN_TODAY" | "FREE_AGAIN_TODAY" | "FREE_DAY_BUDGET" | "ONE_RUN" | "OWN_KEY_TODAY" | "OWN_KEY_NOT_OPEN" | "OWN_KEY_NEEDED";

/** A member's free pages (GET /auth/me). Null for a guest and for the site owner. Given also while making is closed: look at `making`. */
export interface FreeState {
  /** The pages of an account, for good. */
  limit: number;
  used: number;
  left: number;
  /** How many more times a free manga may go on today (Resume, Retry, Draw this page again). */
  goes_on_left: number;
  /** The end of the day of the free pages (00:00 UTC), ISO. */
  resets_at: string;
}

/** Whether a free manga of this book may start now (the estimate). A forecast: the press asks the server again. Null for who has no free pages. */
export interface FreeStart {
  /** The pages it would use: no more than the pages left, and no more than the book would get. */
  pages: number;
  can_start: boolean;
  code: FreeCode | null;
  message: string | null;
  resets_at: string | null;
}

/**
 * What the server would answer to a press on Resume or on "Draw this page again" of a free manga that is not at work. This, not the estimate,
 * decides whether those buttons are there: the estimate only speaks of a new manga. `can_start` false without a code: making is closed.
 */
export type GoOn = Pick<FreeStart, "can_start" | "code" | "message" | "resets_at">;

/** Set when the run stopped in the middle: the model provider refused the work (D11), or a free run may not go on. */
export interface ProviderStop {
  code: StopCode | (string & {});
  /** When a free run may go on again, ISO (FREE_DAY_CAP). */
  resets_at?: string | null;
  /** The provider's error type, for example "rate_limit_error". */
  type?: string | null;
  http_status?: number | null;
  /** The provider's own message. No key, no headers. */
  message?: string | null;
  /** "own_key": the words are about the person's own key. */
  lane?: Lane | null;
  stage?: "understanding" | "plan" | "drawing" | string;
  /** The page that met the refusal, when it happened while drawing. */
  page?: number | null;
  at?: string;
}

/** What part of the book an edition draws. null = the whole book. */
export type EditionScope = { section_ids: string[] } | { pdf_page_from: number; pdf_page_to: number };

/** Milestones as ISO strings. A key is absent until it happened. Older editions have no page_1_at: use first_page_at. */
export interface Timings {
  generate_started_at?: string;
  drawing_started_at?: string;
  /** The first accepted page of ANY number (pages are drawn in parallel). */
  first_page_at?: string;
  /** Page 1 accepted. */
  page_1_at?: string;
}

export interface Edition {
  id: string;
  book_id: string;
  status: EditionStatus;
  page_total: number;
  pages_accepted: number;
  pages_failed: number;
  coverage: Coverage;
  totals: Totals;
  policy: Record<string, unknown>;
  error: string | null;
  /** Whose pages the newest run of this edition draws. Null for a reader; absent from an older server. */
  lane?: Lane | null;
  /** The model of a manga on the person's own key, the requests made with that key, and what they cost at least. Null and 0 for a reader. */
  pair?: string | null;
  own_key_calls?: number;
  own_key_cost_usd?: number;
  /** Where a failed run stopped, for those who may edit the book: null when it did not fail. Absent from an older server. */
  failed_stage?: "understanding" | "plan" | "drawing" | null;
  /** Present (not null) when the run stopped in the middle: MiniMax refused the work, or a free run may not go on. */
  provider_stop?: ProviderStop | null;
  job_id: string | null;
  created_at: string;
  finished_at: string | null;
  timings?: Timings;
  /** null or absent = the whole book. */
  scope?: EditionScope | null;
  /** D38: the part this edition continues (null = a first part), its first page number in the book as a series, and the understanding versions it used and made. The reader still numbers each edition from 1. */
  continues_edition_id?: string | null;
  first_page_number?: number;
  understanding_version?: number | null;
  understanding_version_produced?: number | null;
  /** Seconds the jobs of this edition ran (a pause before a resume does not count). null when not recorded. */
  active_seconds?: number | null;
  /** Cost range to draw the planned pages. Set only while status is awaiting_plan_review. */
  draw_estimate_usd?: Range | null;
  /** The same on a key of the person's own, at the price of its model. Absent from an older server. */
  own_draw_estimate_usd?: Range | null;
  /** True in the view a reader gets: no policy, no spend, no stop reason, no error, no timings. */
  reduced?: boolean;
}

export interface EditionPageSummary {
  page_number: number;
  section_id: string;
  status: PageStatus;
  attempts: number;
  beat: string;
  /** Failure reason, only for failed pages. */
  error: string | null;
}

export interface EditionBook {
  title: string | null;
  author: string | null;
  logline: string | null;
  kind: string | null;
  sections: { id: string; title: string }[];
  cast: { id: string; name: string; role: string }[];
  /** Claim text for the coverage lists and the plan review. Present when coverage is set or the plan waits. */
  claims?: { id: string; text: string; importance: string | null; section_id: string | null }[];
}

/** A run that waits, also one whose runner died: the books ahead of it, or `closed` when making is closed (the run keeps its place). */
export interface RunQueue {
  ahead: number;
  closed: boolean;
}

export interface EditionDetail extends Edition {
  job: Job | null;
  /** Set while the run waits for its turn, and for a run that was cut when making closed. */
  queue?: RunQueue | null;
  /** Null for a run at work, for the site owner and for a reader; absent from an older server. */
  go_on?: GoOn | null;
  /** The lanes in which the person may go on with it, first the one that `go_on` speaks of. The buttons follow this and never `lane`. Null while it is at work. */
  go_on_lanes?: Lane[] | null;
  pages: EditionPageSummary[];
  book?: EditionBook;
  has_plan: boolean;
  /** What the plan leaves out, while status is awaiting_plan_review (else null). Claim ids; text is in book.claims. */
  plan_omitted?: { claim: string; reason: string }[] | null;
}

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SourceRef {
  unit: string;
  page: number;
}

export interface PagePanel {
  id: string;
  polygon: Point[];
  bbox: Box;
  /** Reading order, 0-based. */
  order: number;
}

export interface PageText {
  panel: string;
  index: number;
  kind: TextKind;
  speaker?: string;
  text: string;
  fidelity: Fidelity;
  source?: SourceRef;
  bbox: Box;
  font_px: number;
  lines: string[];
}

export interface ClaimDetail {
  id: string;
  text: string;
  kind: string | null;
  importance: string | null;
  source: SourceRef[];
}

export interface EditionPage {
  page_number: number;
  section_id: string;
  status: PageStatus;
  beat: string;
  /** The complete accepted page (viewBox 0 0 1000 1500); null until accepted. */
  svg: string | null;
  svg_hash: string | null;
  renderer_version: string | null;
  panels: PagePanel[];
  texts: PageText[];
  claims: string[];
  claim_details: ClaimDetail[];
  /** Cast id -> display name. */
  speakers: Record<string, string>;
  sources: { panel: string; source: SourceRef[] }[];
  error: { code?: string; message?: string } | null;
}

export interface PdfInfo {
  book_id: string;
  title: string;
  total_pages: number;
}

export interface UploadResult {
  book: Book;
  job_id: string | null;
  cached: boolean;
}

export interface GenerateResult {
  edition: Edition;
  job: Job | null;
  already_running: boolean;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/** What a failed fetch says. It names no command: only the screens that know the person runs the site add one (lib/operator.ts). */
const OFFLINE_MESSAGE = "Can't reach PanelSummary. Try again in a minute.";

export class ApiError extends Error {
  /** The code of a refusal that has one (FreeCode). */
  readonly code?: string;
  /** When a refusal of the day ends, ISO. */
  readonly resetsAt?: string;
  constructor(
    message: string,
    readonly status: number,
    refusal: { code?: string; resetsAt?: string } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = refusal.code;
    this.resetsAt = refusal.resetsAt;
  }
}

/** FastAPI "detail" can be a string, a list of validation errors, or an object with reasons. */
export function detailText(detail: unknown): string | null {
  if (typeof detail === "string") return detail.trim() || null;
  if (Array.isArray(detail)) {
    const parts = detail.map((d) => detailText(d)).filter((x): x is string => !!x);
    return parts.length ? parts.join(" ") : null;
  }
  if (detail && typeof detail === "object") {
    const o = detail as Record<string, unknown>;
    const reasons = detailText(o.blocking_reasons) ?? detailText(o.reasons);
    const message = detailText(o.message) ?? detailText(o.msg) ?? detailText(o.error);
    const end = (t: string) => (/[.!?]$/.test(t) ? t : `${t}.`);
    return [message, reasons].filter((x): x is string => !!x).map(end).join(" ") || null;
  }
  return null;
}

const asText = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** The error of an answer that says no: its words, and the code and the time of a refusal that has them. */
async function readError(response: Response): Promise<ApiError> {
  let detail: unknown;
  try {
    detail = (await response.json())?.detail;
  } catch {
    // not JSON
  }
  const refusal = (detail && typeof detail === "object" ? detail : {}) as { code?: unknown; resets_at?: unknown };
  return new ApiError(detailText(detail) ?? `The server answered ${response.status}`, response.status, { code: asText(refusal.code), resetsAt: asText(refusal.resets_at) });
}

/** How long a request may take, the reading of its answer included. The upload has no limit (uploadPdf). */
export const READ_LIMIT_MS = 20_000;
export const WRITE_LIMIT_MS = 30_000;

async function request<T>(path: string, init?: RequestInit, limitMs = init?.method ? WRITE_LIMIT_MS : READ_LIMIT_MS): Promise<T> {
  // not AbortSignal.timeout: the test's fake timers do not drive it
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  try {
    let response: Response;
    try {
      response = await fetch(`${API_URL}${path}`, { cache: "no-store", ...init, credentials: "include", signal: controller.signal });
    } catch {
      throw new ApiError(OFFLINE_MESSAGE, 0);
    }
    if (!response.ok) throw await readError(response);
    try {
      return (await response.json()) as T;
    } catch (e) {
      if (controller.signal.aborted) throw new ApiError(OFFLINE_MESSAGE, 0);
      throw e;
    }
  } finally {
    clearTimeout(timer);
  }
}

const post = <T>(path: string, body?: unknown, limitMs?: number, headers?: Record<string, string>) =>
  request<T>(
    path,
    {
      method: "POST",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    },
    limitMs,
  );

// ---------------------------------------------------------------------------
// Who is signed in (server: backend/app/api/auth.py). The session is a cookie the browser keeps; every call
// above sends it (credentials: "include").
// ---------------------------------------------------------------------------

export interface MeUser {
  id: string;
  name: string;
  handle: string;
  email: string;
  role: "owner" | "member";
  default_visibility: "public" | "private";
  welcomed: boolean;
  /** The day the handle may be changed again (ISO), or null when it may be changed now. */
  handle_can_change_on: string | null;
}

export interface Me {
  /** Null for a guest, and for a cookie that no longer belongs to anyone. */
  user: MeUser | null;
  /** Who may sign in: only the owner, or anyone. */
  signup: "owner" | "open";
  /** Whether Google sign-in is set up on this server. */
  google: boolean;
  /** Whether this person may draw new manga. */
  can_make: boolean;
  /** Who may make manga: only the owner, or anyone signed in. An older server does not say. */
  making?: "owner" | "open";
  /** The free pages of a member; null for a guest and for the site owner. */
  free?: FreeState | null;
  /** Whether the person can start a manga on a model key of their own. An older server does not say. */
  own_key?: boolean;
  /** Set also while `own_key` is false because making is closed: a run at work goes on. */
  own_key_run?: OwnKeyRun | null;
  /** Whether the person may delete their own account here: not the owner account. */
  can_delete: boolean;
}

export const getMe = () => request<Me>("/auth/me");
/** Change the profile: only the fields given are sent. A refused field throws ApiError(422) with the reason. */
export const updateMe = (patch: { name?: string; handle?: string; default_visibility?: "public" | "private"; welcomed?: boolean }) =>
  post<MeUser>("/auth/me", patch);
/** Delete the signed-in person's account (processed books are kept with no owner). `handle` is typed to confirm. The server answers 409 for the owner account and 422 for a handle that does not match. */
export const deleteAccount = async (handle: string): Promise<void> => {
  dropSave();
  // longer than other writes: there can be many books to go through
  await post<{ ok: boolean }>("/auth/delete", { handle }, 120_000);
  forgetView();
  setDrawWith("ours");
};
export const signOut = async (): Promise<void> => {
  dropSave();
  await post<{ ok: boolean }>("/auth/signout");
  forgetView();
  setDrawWith("ours");
};
/** Where the browser goes to sign in with Google; `next` is the page to come back to (a path on this site). */
export const signInUrl = (next: string) => `${API_URL}/auth/google/start?next=${encodeURIComponent(next)}`;

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

/** "mine": the shelf of the person who asks (a guest gets the public list). "public": every public book. "saved": what they saved from the feed, the newest save first (401 for a guest). */
export const listBooks = (scope: "mine" | "public" | "saved" = "mine") => request<LibraryBook[]>(scope === "mine" ? "/books" : `/books?scope=${scope}`);
/** One public manga in the feed. No page art and nothing about the person but the handle. */
export interface FeedItem {
  book_id: string;
  edition_id: string;
  title: string;
  /** "" when the book names none. */
  author: string;
  owner_handle: string;
  /** The numbers of the pages that are drawn, in order. A page that could not be drawn is missing. Never empty. */
  pages: number[];
  /** More pages are being drawn now. */
  drawing: boolean;
  mine: boolean;
  saved: boolean;
  /** As in BookAccess: `title` can be the name of the file for its maker and for the site owner. */
  title_for_others?: string;
}
export interface FeedAnswer {
  items: FeedItem[];
  /** Where the next answer starts; null at the end. `items` can be empty while this is set. */
  next_cursor: string | null;
  /** There are manga above the first one of this answer: it was opened at `start`. */
  has_newer: boolean;
}
/** The feed, newest first: from the top, from the book `start` on, or from the place where another answer ended (`cursor`). */
export const getFeed = (opts: { cursor?: string; start?: string } = {}) => {
  const query = new URLSearchParams(opts).toString();
  return request<FeedAnswer>(query ? `/feed?${query}` : "/feed");
};
/** Keep a book private, or make it public again. Only its owner may. */
export const setVisibility = (bookId: string, visibility: "public" | "private") => post<LibraryBook>(`/books/${bookId}/visibility`, { visibility });
/**
 * Make the secret link of your own private manga, or turn it off; made again, it is the same as long as it is on. 409 when the manga is public, 404 when it is
 * not there for you (any more), also when nobody is signed in. `card`: the address of its picture.
 */
export const setLink = (bookId: string, on: boolean) => post<{ link: string | null; card: string | null }>(`/books/${bookId}/link`, { on });
/** Keep somebody else's public manga on your shelf, or take it off. 401 for a guest, 404 when it can't be read (any more), 409 for your own. Taking off always works. */
export const saveBook = (bookId: string, saved: boolean) => post<{ saved: boolean }>(`/books/${bookId}/save`, { saved });

// ---- reports (server: backend/app/api/reports.py). Everybody but the site owner is answered 404 where it says so.

export type ReportReason = "copyright" | "harmful" | "other";
/** The most letters a note may have (`NOTE_MAX` on the server). */
export const NOTE_MAX = 300;
/** The dialog does not close while a report is being sent, so this is no longer than a person waits. */
export const REPORT_LIMIT_MS = 12_000;
/** Tell the site owner about a manga, also as a guest. The report doesn't say who sent it. 404 when it can't be read (any more). */
export const reportBook = (bookId: string, reason: ReportReason, note: string, headers?: Record<string, string>) =>
  post<{ ok: boolean }>(`/books/${bookId}/report`, { reason, note }, REPORT_LIMIT_MS, headers);

/** Everything that was reported about one manga. */
export interface ReportedBook {
  book_id: string;
  title: string;
  owner_handle: string | null;
  hidden: boolean;
  /** How many reports gave each reason. */
  reasons: Partial<Record<ReportReason, number>>;
  /** What strangers wrote, the newest last. */
  notes: string[];
  first_at: string;
  last_at: string;
  /** Nobody has looked at it yet, or there is a new report since. */
  open: boolean;
}
/** Site owner only. The open ones first, and in both parts the newest first. */
export const getReports = () => request<ReportedBook[]>("/reports");
/** Site owner only: there is nothing wrong with the manga. `lastAt`: `last_at` of the report that was read. 409 when a newer one came since: it stays open. */
export const closeReport = (bookId: string, lastAt: string) => post<{ ok: boolean }>(`/reports/${bookId}/close`, { last_at: lastAt });
/** Site owner only: hide a manga from everybody but its maker, which closes its report, or show it again. */
export const setHidden = (bookId: string, hidden: boolean) => post<{ hidden: boolean }>(`/books/${bookId}/hidden`, { hidden });

/** Take a book off your shelf (a processed book is kept with no owner). 409 for the installed sample, 404 when it is gone already. */
export const removeBook = async (bookId: string): Promise<void> => {
  await post<{ ok: boolean }>(`/books/${bookId}/remove`);
};
type BookAnswer = Omit<BookDetail, "hasLink"> & { link?: string | null };
/** What a page may keep of a book: that there is a secret link, never the link. */
const forPage = ({ link, ...book }: BookAnswer): BookDetail => ({ ...book, hasLink: !!link });
export const getBook = (bookId: string) => request<BookAnswer>(`/books/${bookId}`).then(forPage);
/** The book with its secret link in it: for the share menu, which keeps it as long as it is open. */
export const askSecret = (bookId: string) => request<BookAnswer>(`/books/${bookId}`);
export const getPdfInfo = (bookId: string) => request<PdfInfo>(`/books/${bookId}/pdf/info`);
export const pdfPageUrl = (bookId: string, page: number, scale = 2) => `${API_URL}/books/${bookId}/pdf/page/${page}?scale=${scale}`;
/** Ask for a page picture again only to hear why there was none: a refusal throws ApiError with the server's sentence. The picture itself is not used. */
export const askPdfPage = (bookId: string, page: number) => request<unknown>(`/books/${bookId}/pdf/page/${page}?scale=2`);

/** Upload with byte progress (fetch cannot report upload progress). */
export function uploadPdf(file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}/upload`);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as UploadResult);
      else {
        const detail = (xhr.response as { detail?: unknown } | null)?.detail;
        reject(new ApiError((typeof detail === "string" && detail.trim()) || `The server answered ${xhr.status}`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError(OFFLINE_MESSAGE, 0));
    xhr.onabort = () => reject(new ApiError("Upload cancelled", 0));
    signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export const getJob = (jobId: string) => request<Job>(`/jobs/${jobId}`);

// ---------------------------------------------------------------------------
// Editions
// ---------------------------------------------------------------------------

/** What Generate will cost, before it starts. Shape: GET /books/{id}/preflight (backend track T3). */
export interface Range {
  low: number;
  high: number;
}
export interface Preflight {
  book_id: string;
  /** null = the whole book. */
  scope?: EditionScope | null;
  pdf_pages: number;
  source_words: number;
  sections: number;
  estimated_manga_pages: Range;
  estimated_cost_usd: Range & { basis?: string; basis_short?: string };
  estimated_minutes: { first_page: Range; total: Range };
  limits: { max_pdf_pages: number; max_source_words: number };
  within_limits: boolean;
  blocking_reasons: string[];
  /** Whether a NEW free manga may start (it says nothing about one that has begun: EditionDetail.go_on); null for who has no free pages (the site owner). Absent from an older server. */
  free?: FreeStart | null;
  /** What the same text costs on the person's own key; null for who cannot draw this book with one. */
  own_key?: OwnKeyStart | null;
}
export interface OwnKeyStart {
  pair: string;
  /** The model by its name: "MiniMax M3.1 Flash". */
  label: string;
  low_usd: number;
  high_usd: number;
  /** What the drawing takes of the person's internet connection, in MB. */
  data_mb: number;
}

/** Null when the backend has no such endpoint (404), or it fails: the panel is then hidden and Generate still works. `continueFrom`: the part that this one comes after. */
export async function getPreflight(bookId: string, scope?: EditionScope | null, continueFrom?: string): Promise<Preflight | null> {
  try {
    const of = !scope
      ? []
      : "section_ids" in scope
        ? [`section_ids=${scope.section_ids.map(encodeURIComponent).join(",")}`]
        : [`page_from=${scope.pdf_page_from}`, `page_to=${scope.pdf_page_to}`];
    const query = [...of, ...(continueFrom ? [`continue_from=${encodeURIComponent(continueFrom)}`] : [])].join("&");
    const p = await request<Preflight>(`/books/${bookId}/preflight${query ? `?${query}` : ""}`);
    if (!p || typeof p !== "object" || !p.estimated_manga_pages || !p.estimated_minutes || !p.estimated_cost_usd) return null;
    return p;
  } catch {
    return null;
  }
}

/** Optional body of Generate. No body = the whole book, no plan review. */
export interface GenerateBody extends Partial<WhoPays> {
  section_ids?: string[];
  pdf_page_from?: number;
  pdf_page_to?: number;
  review_plan?: boolean;
  /** D38: continue this finished edition with the scope above. 422 with a reason when the scope repeats a drawn scope. */
  continue_from?: string;
}

/** A bad scope or a scope over the limit throws ApiError(422) with the reasons as its message. */
export const generateEdition = (bookId: string, body?: GenerateBody) => post<GenerateResult>(`/books/${bookId}/editions`, body);
/** D38: continue a finished edition with the next part. Same call as Generate, with `continue_from` and a scope. 422 carries the reason. */
export const continueEdition = (bookId: string, body: GenerateBody) => post<GenerateResult>(`/books/${bookId}/editions`, body);
export const listEditions = (bookId: string) => request<Edition[]>(`/books/${bookId}/editions`);
export const getEdition = (editionId: string) => request<EditionDetail>(`/editions/${editionId}`);
export const getEditionPage = (editionId: string, page: number) => request<EditionPage>(`/editions/${editionId}/pages/${page}`);
export const cancelEdition = (editionId: string) => post<Edition>(`/editions/${editionId}/cancel`);
export type GoOnResult = { edition: Edition; job: Job | null };
/** Start drawing after a plan review. 409 when the edition is not waiting. */
export const approvePlan = (editionId: string, who?: WhoPays) => post<GoOnResult>(`/editions/${editionId}/approve-plan`, who);
/** Draw one page again (the other pages and the understanding are reused). */
export const redrawPage = (editionId: string, page: number, who?: WhoPays) => post<GoOnResult>(`/editions/${editionId}/pages/${page}/redraw`, who);
export const resumeEdition = (editionId: string, who?: WhoPays) => post<GoOnResult>(`/editions/${editionId}/resume`, who);

// ---------------------------------------------------------------------------
// Page cache: accepted pages never change, so each is fetched once per tab, as long as it is one of the last PAGES_KEPT that were
// asked for. A page is 140 to 290 KB, and the feed goes on: without a limit an hour of it would keep every page it passed.
// ---------------------------------------------------------------------------

export const PAGES_KEPT = 64;
const pageCache = new Map<string, { asked: Promise<EditionPage>; page?: EditionPage }>();
const pageKey = (editionId: string, page: number) => `${editionId}:${page}`;

export const loadPage = (editionId: string, page: number, { fresh = false } = {}): Promise<EditionPage> => keepPage(pageKey(editionId, page), () => getEditionPage(editionId, page), fresh);

function keepPage(key: string, ask: () => Promise<EditionPage>, fresh = false): Promise<EditionPage> {
  const cached = pageCache.get(key);
  pageCache.delete(key); // set again below: the last one asked for stands last
  if (cached && !fresh) {
    pageCache.set(key, cached);
    return cached.asked;
  }
  const kept: { asked: Promise<EditionPage>; page?: EditionPage } = {
    asked: ask().then((result) => {
      // only an accepted page is final; anything else is fetched again next time
      if (result.status !== "accepted") pageCache.delete(key);
      else kept.page = result;
      return result;
    }),
  };
  kept.asked.catch(() => pageCache.delete(key));
  pageCache.set(key, kept);
  if (pageCache.size > PAGES_KEPT) pageCache.delete(pageCache.keys().next().value!);
  return kept.asked;
}

/** A page that is here already, without asking: a screen can draw it at once, with no loading view in between. */
export const loadedPage = (editionId: string, page: number): EditionPage | null => pageCache.get(pageKey(editionId, page))?.page ?? null;

/** What a secret link is of (server: backend/app/links.py): the book, and the address of its preview picture. */
export interface LinkedBook {
  book_id: string;
  card: string;
}

/**
 * What a secret link opens. It goes with each request in a header: an address stands in logs and in the browser's history. The pages are kept apart
 * from those that were read without it, or with another one: a page is only for who may read it.
 */
export const withLink = (link: string) => {
  const headers = { "X-Share-Link": link };
  const read = <T>(path: string) => request<T>(path, { headers });
  return {
    /** 404 once the link was turned off. The reader asks with each page, and once more when no answer came: together no longer than for anything else. */
    whose: () => request<LinkedBook>("/links/me", { headers }, READ_LIMIT_MS / 2),
    getBook: (bookId: string) => read<BookAnswer>(`/books/${bookId}`).then(forPage),
    listEditions: (bookId: string) => read<Edition[]>(`/books/${bookId}/editions`),
    getEdition: (editionId: string) => read<EditionDetail>(`/editions/${editionId}`),
    loadPage: (editionId: string, page: number) => keepPage(`${link}:${pageKey(editionId, page)}`, () => read<EditionPage>(`/editions/${editionId}/pages/${page}`)),
    reportBook: (bookId: string, reason: ReportReason, note: string) => reportBook(bookId, reason, note, headers),
  };
};

export const ACTIVE_EDITION: readonly EditionStatus[] = ["queued", "understanding", "planning", "drawing"];
export const isActive = (status: EditionStatus | undefined | null) => !!status && ACTIVE_EDITION.includes(status);
/**
 * The edition of a shared page: the one in the feed (`feed_edition_id` of the book), which its preview picture is of too. Where that is not known, or is none
 * of these, the newest that has a drawn page. The newest of all can be one that is only being drawn.
 */
export const editionShown = <E extends Pick<Edition, "id" | "pages_accepted">>(editions: E[], inFeed?: string | null): E | undefined =>
  editions.find((e) => e.id === inFeed) ?? editions.find((e) => e.pages_accepted > 0) ?? editions[0];
export const isDrawn = (pages: Pick<EditionPageSummary, "page_number" | "status">[], page: number): boolean => pages.some((p) => p.page_number === page && p.status === "accepted");
/** Whether a link to this manga may name this edition (`?part=`): it is one of this very manga, and its first page is drawn. The picture has the same rule (`is_a_part`, backend/app/cards.py). */
export const isPartOf = ({ book_id, pages }: Pick<EditionDetail, "book_id" | "pages">, bookId: string): boolean => book_id === bookId && isDrawn(pages, 1);
/**
 * The part that a link names when somebody shares this one: this one when its first page is drawn, else the one that others see now, or none. With a part
 * that has no first page yet the link would open another one today, and this one later. A link that was sent stays what it was.
 */
export const partToShare = (edition: Pick<EditionDetail, "id" | "pages"> | null, book: Pick<BookAccess, "feed_edition_id"> | null): string | null =>
  edition && isDrawn(edition.pages, 1) ? edition.id : (book?.feed_edition_id ?? null);

// ---------------------------------------------------------------------------
// Server status (GET /status). Never holds a key, a token or a database URL.
// ---------------------------------------------------------------------------

export interface ServerStatus {
  api: "ok";
  /** True for everyone but the site owner: the answer holds the limits and the plan review default only. */
  reduced?: boolean;
  /** The next four are the site owner's: they are missing from the reduced answer. */
  version?: string;
  runner?: { running: boolean; last_seen: string | null };
  /**
   * key_set says that the drawing service has a MiniMax key. It cannot say that MiniMax accepts it.
   * replay is true when the worker is the replay worker: it uses no key, and key_set is then false.
   */
  worker?: { reachable: boolean; key_set: boolean; replay: boolean };
  /** The thinking level asked for each step. What was sent is on the receipts. */
  models?: { step: "understanding" | "plan" | "pages"; model: string; thinking: string }[];
  limits: { max_pdf_size_mb: number; max_pdf_pages: number; max_source_words: number; page_attempts: number; page_concurrency: number };
  plan_review_default: boolean;
}

/** Null when the server cannot be reached or has no /status (an older backend). */
export async function getStatus(): Promise<ServerStatus | null> {
  try {
    return await request<ServerStatus>("/status");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Samples (S2). A sample is a finished edition from a real run, stored in the repository.
// Installing it makes no model call and spends nothing.
// ---------------------------------------------------------------------------

// Declaration merging: the book and shelf views carry is_sample (true for the built-in sample books).
export interface Book {
  is_sample?: boolean;
}

export interface SampleInfo {
  id: string;
  title: string;
  installed: boolean;
  /** Set when installed. */
  book_id?: string;
  edition_id?: string;
}

export interface SampleInstall {
  book_id: string;
  edition_id: string;
}

export const listSamples = () => request<SampleInfo[]>("/samples");
/** Install a sample (safe to repeat). Then open `/books/${book_id}`. */
export const installSample = (id: string) => post<SampleInstall>(`/samples/${encodeURIComponent(id)}`);

/**
 * Read-only sample data for the first run and the landing (GET /samples/{id}/preview). It comes from the package:
 * nothing is installed and nothing is written, so opening a screen never puts a book on the shelf.
 */
export interface SamplePreview {
  id: string;
  title: string;
  author: string;
  pdf_pages: number;
  sections: number;
  page_total: number;
  pages_accepted: number;
  timings: {
    created_to_first_page_seconds: number | null;
    created_to_finished_seconds: number | null;
    /** From the start of the Generate job to the first drawn page (page 1 itself when first_is_page_1). */
    first_page_seconds: number | null;
    first_is_page_1: boolean;
    total_seconds: number | null;
  };
  /** Pages and minutes only: the preview is open to everyone, and money is the maker's to see. */
  estimate: { estimated_manga_pages: Range; estimated_minutes: { first_page: Range; total: Range } };
  /** The SVG of manga page 1. */
  cover_svg: string;
  /** The SVG of manga page 13, the large page of the landing (null when the package has no accepted page 13). */
  hero: { page: number; svg: string } | null;
  thumbs: { page: number; svg: string }[];
  proof: {
    page: number;
    panel: { id: string; order: number; bbox: { x: number; y: number; w: number; h: number } };
    texts: { panel: string; index: number; kind: TextKind; speaker?: string | null; text: string; fidelity: Fidelity }[];
    speakers: Record<string, string>;
    source_pdf_pages: number[];
  };
}
export const getSamplePreview = (id: string) => request<SamplePreview>(`/samples/${encodeURIComponent(id)}/preview`);
/** A PDF page of the sample as a PNG, read from the package (no install). */
export const samplePdfPageUrl = (id: string, page: number) => `${API_URL}/samples/${encodeURIComponent(id)}/pdf/page/${page}`;

/** D30: a thing of the book that no drawing item fits, as the edition view reports it. */
export interface StandIn {
  type: "cast" | "place" | "prop";
  name: string;
  wanted: string;
  used: string;
  fit: "near" | "none";
}

// Declaration merging: the edition view's `book` carries the stand-ins (empty for most books; absent in older editions).
export interface EditionBook {
  stand_ins?: StandIn[];
}

// ---------------------------------------------------------------------------
// Continue with the next section (D38, D39): the parts of a book as one series.
// ---------------------------------------------------------------------------

export interface BookPart {
  /** 1-based, in the order the parts were drawn. */
  part: number;
  edition_id: string;
  status: EditionStatus;
  scope: EditionScope | null;
  section_ids: string[];
  section_titles: string[];
  /** Numbers of the pages in the book as one series. The reader numbers each edition from 1. */
  first_page_number: number;
  /** null while the plan does not exist yet. */
  last_page_number: number | null;
  page_total: number;
  pages_accepted: number;
  pages_failed: number;
}

export interface BookRemaining {
  id: string;
  title: string;
  page_start: number;
  page_end: number;
  word_count: number;
}

export interface BookParts {
  book_id: string;
  parts: BookPart[];
  /** Sections after the last part that no part drew, in book order. */
  remaining: BookRemaining[];
  can_continue: boolean;
  /** The edition to continue (the newest part) when can_continue. */
  continue_from: string | null;
  /** The part before came from the person's own key, so the next one needs it too. */
  needs_own_key?: boolean;
}

/** Null when the backend has no such endpoint or it fails: the parts list and the Continue control are then hidden. */
export async function getBookParts(bookId: string): Promise<BookParts | null> {
  try {
    const p = await request<BookParts>(`/books/${bookId}/parts`);
    return p && Array.isArray(p.parts) && Array.isArray(p.remaining) ? p : null;
  } catch {
    return null;
  }
}
