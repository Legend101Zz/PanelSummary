/** Plain-language wording for statuses, shared by the shelf, book page and reader. */
import type { Features } from "./features";
import type { ResolvedTheme } from "./theme";
import type { Book, EditionScope, EditionPageSummary, EditionStatus, Fidelity, FreeCode, FreeState, OwnKeyStop, Preflight, ProviderStop, Range, RunQueue, TextKind } from "./api";
import { PAIRS } from "./ownKey/pairs";

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function stageLine(status: EditionStatus, pages: EditionPageSummary[], total: number, opts?: { keyPointsLeftOut?: number }): string {
  switch (status) {
    case "queued":
      return "Waiting to start";
    case "understanding":
      return "Reading the book";
    case "planning":
      return "Planning the pages";
    case "awaiting_plan_review":
      return total > 0 ? `The plan is ready: ${plural(total, "page")}` : "The plan is ready";
    case "drawing": {
      const drawing = pages.filter((p) => p.status === "drawing").map((p) => p.page_number);
      const next = drawing[0] ?? pages.find((p) => p.status === "pending")?.page_number;
      if (drawing.length > 1) return `Drawing pages ${listNumbers(drawing)} of ${total}`;
      return next ? `Drawing page ${next} of ${total}` : `Finishing ${plural(total, "page")}`;
    }
    case "complete":
      return `All ${plural(total, "page")} are drawn`;
    case "completed_with_failures": {
      const missing = pages.filter((p) => p.status !== "accepted").length;
      if (missing > 0) return `Finished, but ${plural(missing, "page")} ${missing === 1 ? "is" : "are"} missing`;
      // G-O1: every page is drawn, but the checks left key points out.
      const left = opts?.keyPointsLeftOut ?? 0;
      return left > 0 ? `Drawn, ${plural(left, "key point")} left out` : "Drawn, with some key points left out";
    }
    case "cancelled":
      return "Drawing stopped";
    case "failed":
      return "Drawing stopped with an error";
  }
}

/** The headline of a queued run on an edition whose plan exists: a retry or a resume. */
export const DRAWING_AGAIN = "Drawing is starting again";

/** The headline of the FIRST draw, in the moment after a plan review is approved and before page 1 starts. */
export const DRAWING_STARTING = "Starting to draw";

/** C, stopped by the user: how far the drawing got, and what Resume does. */
export function stoppedLine(drawn: number, total: number): string {
  return drawn > 0 ? `Stopped at ${drawn.toLocaleString()} of ${plural(total, "page")}` : "Stopped before drawing";
}

export function stoppedNote(drawn: number, total: number, press = "Resume drawing"): string {
  const rest = Math.max(0, total - drawn);
  if (drawn > 0 && rest > 0) return `${drawn === 1 ? "The page already drawn stays" : "The pages already drawn stay"}. ${press} draws the other ${rest.toLocaleString()}.`;
  return `${press} starts the drawing again.`;
}

export function listNumbers(ns: number[]): string {
  if (ns.length <= 1) return ns.join("");
  return `${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`;
}

export function bookFacts(book: Book): string {
  const bits = [`PDF: ${plural(book.page_count, "page")}`];
  if (book.section_count) bits.push(plural(book.section_count, "section"));
  if (book.word_count) bits.push(plural(book.word_count, "word"));
  return bits.join(", ");
}

export const FIDELITY_LABEL: Record<Fidelity, string> = {
  quote: "Quoted",
  paraphrase: "Paraphrased",
  dramatized: "Dramatized",
  metaphor: "Illustrative metaphor",
};

export const FIDELITY_HINT: Record<Fidelity, string> = {
  quote: "The book's own words.",
  paraphrase: "The book's meaning, reworded.",
  dramatized: "Invented for the scene; the book implies it.",
  metaphor: "An image the adaptation added to explain an idea.",
};

export function voiceLabel(kind: TextKind, speaker: string | undefined, names: Record<string, string>): string {
  const name = speaker ? names[speaker] || "Someone" : undefined;
  switch (kind) {
    case "narration":
      return "Narration";
    case "caption":
      return "Caption";
    case "sfx":
      return "Sound";
    case "thought":
      return name ? `${name}, thinking` : "Thought";
    case "whisper":
      return name ? `${name}, whispering` : "Whisper";
    case "shout":
      return name ? `${name}, shouting` : "Shout";
    default:
      return name ?? "Speech";
  }
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)} million`;
  return n.toLocaleString();
}

// ---------------------------------------------------------------------------
// Time, failure reasons and the preflight, in plain words
// ---------------------------------------------------------------------------

/** "45 seconds", "7 min 05 s", "1 h 12 min". */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

export interface ProviderStopLines {
  title: string;
  /** What happened, with the pages kept. */
  plain: string;
  /** What happened, without the pages kept (a phone shows them in the strip under the buttons). */
  what: string;
  /** What to do next. */
  next: string;
  /** The provider's own words, for a person who wants them. */
  detail: string | null;
}

/**
 * The phone bar's one line after a provider stop (it fits one line at 360 px). The maker's view only: the server sends
 * no provider_stop to anyone who cannot edit the book, so a guest or member never gets a provider word.
 */
export const BAR_PROVIDER_STOP = "MiniMax stopped the drawing.";

/** The title of a free run that stopped because PanelSummary cannot draw now, whatever the reason on our side. */
const FREE_NOT_WORKING_TITLE = "PanelSummary can't draw right now";

/** What a person who runs the site is told when the key is refused. Anyone else is not asked to fix a key. */
export const PROVIDER_AUTH_OPERATOR_NEXT = "Check the MiniMax key on the PanelSummary server (MINIMAX_API_KEY) and your MiniMax plan. Then press Resume drawing.";
export const PROVIDER_AUTH_PLAIN_NEXT = "The drawing stopped on our side. Try again later.";

/**
 * Plain words for an edition that stopped because MiniMax refused the work (D11), or because a free run may not go on. `operator` is
 * for the person who runs the site (showOperatorHints): only that person is told where the key lives. A FREE_ code, also one this
 * page does not know yet, never names MiniMax: it is our own rule, and a member has no word with MiniMax.
 */
export function providerStopLines(stop: ProviderStop, pendingPages = 0, operator = false): ProviderStopLines {
  const kept = pendingPages > 0 ? ` The pages already drawn stay as they are, and ${plural(pendingPages, "page")} ${pendingPages === 1 ? "was" : "were"} not tried yet.` : " The pages already drawn stay as they are.";
  const detail = stop.message ? `${stop.type ? `${stop.type}: ` : ""}${stop.message}` : null;
  const lines = (title: string, what: string, next: string): ProviderStopLines => ({ title, plain: what + kept, what, next, detail });
  const free = (title: string, what: string, next: string): ProviderStopLines => ({ title, plain: what + kept, what, next, detail: null });
  switch (stop.code) {
    case "PROVIDER_LIMIT":
      return lines(
        "MiniMax stopped the drawing: usage limit reached",
        "MiniMax says the usage limit is reached (the plan limit or a short rate limit). Nothing more was sent, so nothing more was spent.",
        "Wait for the limit to reset, or add credits to the plan. Then press Resume drawing.",
      );
    case "PROVIDER_AUTH":
      return lines(
        "MiniMax did not accept the key or the plan",
        "MiniMax refused the request, so the drawing stopped. Nothing more was sent.",
        operator ? PROVIDER_AUTH_OPERATOR_NEXT : PROVIDER_AUTH_PLAIN_NEXT,
      );
    case "FREE_PAGES_OUT":
      return free("Your free pages ran out", "Your free pages ran out, so the drawing stopped.", "The pages that are drawn stay.");
    case "FREE_DAY_CAP":
      return free("Free pages were used up for the day", "Free pages were used up for the day, so the drawing stopped.", "The pages that are drawn stay. The page of the book says when free pages come back.");
    default:
      if (stop.code.startsWith("FREE_")) return free(FREE_NOT_WORKING_TITLE, "PanelSummary could not go on, so the drawing stopped.", "The pages that are drawn stay. Try again later.");
      return lines(
        "MiniMax was not answering",
        "MiniMax did not answer after several tries, so the drawing stopped. Nothing more was sent.",
        "Wait a few minutes. Then press Resume drawing.",
      );
  }
}

const FAILURE_REASONS: [RegExp, string][] = [
  // a reason names no button: each place that shows it names the button it shows
  [/usage limit|credits|token plan|insufficient_quota|\(2056\)/i, "The MiniMax plan has reached its usage limit. Wait for it to reset, or add credits."],
  [/token limit|cut off|max_tokens/i, "The model ran out of room before it finished this page."],
  [/max_submits|rejected on every|every submit/i, "Each version of this page that the model wrote failed the page checks."],
  [/did not fit|overflow|balloon|lettering/i, "The text did not fit on the page."],
  [/timed? ?out|timeout|deadline/i, "The model took too long to answer."],
  [/stopped answering|unreachable|connection (refused|reset|error)|ECONN|worker (stopped|unreachable|not)/i, "The drawing service stopped answering."],
  [/rate.?limit|\b429\b|quota|overloaded|\b529\b/i, "The model service was too busy or over its limit."],
  [/schema|invalid (json|output|response|page)|validation|not valid/i, "The model's answer did not follow the page format."],
  [/cancel/i, "Drawing was stopped before this page."],
];

/** A short reason a reader can act on. The raw text stays available as `detail`. */
export const UNKNOWN_PAGE_REASON = "This page could not be drawn. The technical detail says why.";

/** A failure reason in plain words. A raw text that is not known is never the plain reason: `unknown` (a generic sentence) is, and the raw text is the detail. */
export function plainReason(raw: string | null | undefined, unknown: string = UNKNOWN_PAGE_REASON): { plain: string; detail: string | null } {
  const text = (raw ?? "").trim();
  if (!text) return { plain: "No reason was recorded for this failure.", detail: null };
  // already a full sentence that a person can read: keep it (a crash as the job runner records it, "RuntimeError: ...", is not one)
  if (text.length > 25 && /^[A-Z].*[.!?]$/.test(text) && !/^\w+(Error|Exception):/.test(text)) return { plain: text, detail: null };
  for (const [re, plain] of FAILURE_REASONS) if (re.test(text)) return { plain, detail: text };
  return { plain: unknown, detail: text };
}

const roundRange = (r: Range, unit: string, one = unit) => {
  const lo = Math.round(r.low);
  const hi = Math.round(r.high);
  return lo === hi ? plural(lo, one, unit) : `${lo.toLocaleString()} to ${hi.toLocaleString()} ${unit}`;
};

export function minutesRange(r: Range): string {
  const lo = Math.max(1, Math.round(r.low));
  const hi = Math.max(lo, Math.round(r.high));
  return lo === hi ? `about ${lo} min` : `${lo} to ${hi} min`;
}

export const moneyRange = (r: Range) => {
  const f = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
  return r.low === r.high ? `about ${f(r.low)}` : `${f(r.low)} to ${f(r.high)}`;
};

export const pagesRange = (r: Range) => roundRange(r, "pages", "page");

/** Plain-words lines for the preflight panel. */
export function preflightLines(p: Preflight) {
  return {
    pages: pagesRange(p.estimated_manga_pages),
    firstPage: minutesRange(p.estimated_minutes.first_page),
    total: minutesRange(p.estimated_minutes.total),
    cost: moneyRange(p.estimated_cost_usd),
  };
}

/** The rows of the estimate panel, with their labels: the real panel and the invisible copy that holds its height both use this. */
export function estimateRows(lines: ReturnType<typeof preflightLines>, scoped: boolean) {
  return [
    { label: "Manga pages", value: lines.pages },
    { label: "Page 1 is ready in", value: lines.firstPage },
    { label: scoped ? "The chosen pages are ready in" : "The whole book is ready in", value: lines.total },
    { label: "Cost (estimate)", value: lines.cost },
  ];
}
/** The tab words of the estimate panel (the second while choosing). */
export const ESTIMATE_TAB = "Estimate";
export const ESTIMATE_TAB_CHOICE = "Estimate for your choice";
/**
 * The words of the invisible estimate that holds the chooser's box open: only their length matters (the longest the labels and values
 * of a real estimate come to), they are never shown or read, and they are not an estimate of anything.
 */
export const ESTIMATE_HOLD_LINES = { pages: "00 to 00 pages", firstPage: "0 to 0 min", total: "0 to 00 min", cost: "0.00 to 0.00" };
/** Under Generate on a book over the limit, before a choice: what still works, around its two links (to /upload and to the shelf). */
export const WHOLE_BLOCKED_SOFT = { lead: "You can still read the PDF here. ", add: "Add a shorter book", or: " or go back to ", shelf: "My shelf", end: "." };
/** What a loading view says to a screen reader (its one `<p role="status" className="sr-only">`) when it names nothing more. */
export const LOADING = "Loading";
export const ESTIMATE_HOLD_BASIS = "Estimate at MiniMax-M3 rates, not a bill.";

// ---------------------------------------------------------------------------
// U1 screens: shelf, first run, Add a book, landing, Settings, PDF viewer.
// Copy marked [suggested] in docs/design/SCREENS-AND-STATES.md is listed in docs/v0.2/U1-screens.md.
// ---------------------------------------------------------------------------

export interface LimitValues {
  max_pdf_size_mb: number;
  max_pdf_pages: number;
  max_source_words: number;
}

/** The D19 limits. The screens show the values of GET /status and use these when the server cannot say. */
export const FALLBACK_LIMITS: LimitValues = { max_pdf_size_mb: 60, max_pdf_pages: 75, max_source_words: 17500 };

/** The facts a PDF must meet, in the order of the design. */
export function limitItems(limits: LimitValues = FALLBACK_LIMITS): string[] {
  return [
    "Selectable text, not a scan",
    "In English",
    `Up to ${limits.max_pdf_size_mb} MB`,
    `Up to ${limits.max_pdf_pages} PDF pages`,
    `Up to ${limits.max_source_words.toLocaleString("en-US")} words`,
  ];
}

/** The same limits as one sentence (Add a book, Settings). */
export function limitsSentence(limits: LimitValues = FALLBACK_LIMITS): string {
  return `A PDF with selectable text, in English, up to ${limits.max_pdf_size_mb} MB, ${limits.max_pdf_pages} PDF pages and ${limits.max_source_words.toLocaleString("en-US")} words.`;
}

/** The line under "My shelf" (B3Shelf): what stands on it, in the order of its rows. Empty for a shelf with nothing on it. */
export function shelfIntro(made: number, saved: number): string {
  if (made + saved === 0) return "";
  const count = made === 0 ? `${plural(saved, "volume")} saved from the feed.` : `${plural(made, "volume")} made by you.${saved > 0 ? ` ${saved} saved from the feed.` : ""}`;
  return `${count} Pick one up to see what you can do with it.`;
}
/** The shelf's second row: the manga of others that a person saved. */
export const SAVED_ROW = {
  /** Its plate, and the badge and the last words of a volume picked up from it. */
  title: "Saved from the feed",
  empty: "Save a manga from the feed and it stands here.",
  failed: "Your saved manga could not be loaded.",
  remove: "Remove from my shelf",
  removing: "Removing",
} as const;
export const SHELF_LOAD_ERROR = "The shelf could not be loaded.";
/** The empty shelf (B2ShelfEmpty): the slot, the heading and the line; the phone keeps the first sentence. */
export const EMPTY_SHELF_HEADING = "Your first volume goes here";
export const EMPTY_SHELF_LINE = "Add a book and we draw it as a manga. It stands on this shelf when it’s done.";
export const EMPTY_SHELF_LINE_SHORT = "Add a book and we draw it as a manga.";

/** The server did not answer. Everyone but the person who runs the site gets the plain line. */
export const OFFLINE_SENTENCE = "Can't reach PanelSummary. Try again in a minute.";
export const OFFLINE_OPERATOR = "Can't reach the PanelSummary server. Check that it is running (./start.sh).";
export const offlineSentence = (operator: boolean): string => (operator ? OFFLINE_OPERATOR : OFFLINE_SENTENCE);

export function notPdfText(name: string): string {
  return `${name} is not a PDF. Choose a .pdf file.`;
}
export function tooLargeText(name: string, bytes: number, maxMb: number): string {
  return `${name} is ${Math.ceil(bytes / 1048576)} MB. The limit is ${maxMb} MB.`;
}

/** Adds the next step to a server error when the problem is a PDF with no text. */
export function withNextStep(message: string): string {
  // a damaged file: the parser's own error text is not for a reader
  if (/FileDataError|Failed to open stream|broken document|cannot open/i.test(message)) return "The PDF could not be read. The file may be damaged. Choose another PDF.";
  if (/^that file is not a pdf\.?$/i.test(message.trim())) return "The PDF could not be read. The file may be damaged. Choose another PDF.";
  if (/no extractable/i.test(message) && !/selectable text/i.test(message)) return `${message.replace(/\.*$/, ".")} Use a PDF with selectable text.`;
  return message;
}

/** "Parsed 22 pages into 4 sections and 10 source units" becomes "Read 22 PDF pages and found 4 sections." */
export function readSummary(jobMessage: string | null | undefined): string {
  const m = /(\d[\d,]*)\s+pages?\s+into\s+(\d[\d,]*)\s+sections?/i.exec(jobMessage ?? "");
  if (!m) return (jobMessage ?? "").trim() || "The PDF is read.";
  const pages = Number(m[1].replace(/,/g, ""));
  const sections = Number(m[2].replace(/,/g, ""));
  return `Read ${plural(pages, "PDF page")} and found ${plural(sections, "section")}.`;
}

export const UPLOAD_SLOW_TEXT = "Still waiting. The PDF is read by the PanelSummary job runner; check that it is running.";

export interface SampleRunFacts {
  pages: number;
  firstPageSeconds: number | null;
  /** True when the first value is page 1 itself (timings.page_1_at). Older runs only know the first page of any number. */
  firstIsPage1: boolean;
  totalSeconds: number | null;
  costUsd: number | null;
  /** The money range is null for the preview: it is open to everyone and carries none. */
  estimate: { pages: Range; firstPageMin: Range; totalMin: Range; costUsd: Range | null } | null;
}

/** Real numbers of the sample edition. Nothing here is typed in: every value comes from the edition and its preflight. */
export function sampleRunFacts(
  edition: { page_total: number; pages_accepted: number; created_at: string; finished_at: string | null; active_seconds?: number | null; totals?: { cost_usd: number }; timings?: { generate_started_at?: string; first_page_at?: string; page_1_at?: string } },
  preflight: Preflight | null,
): SampleRunFacts {
  const start = Date.parse(edition.timings?.generate_started_at ?? edition.created_at);
  const first = edition.timings?.page_1_at ?? edition.timings?.first_page_at;
  const firstMs = first ? Date.parse(first) - start : NaN;
  const totalFromDates = edition.finished_at ? (Date.parse(edition.finished_at) - Date.parse(edition.created_at)) / 1000 : NaN;
  const total = edition.active_seconds ?? (Number.isFinite(totalFromDates) ? totalFromDates : null);
  return {
    pages: edition.pages_accepted || edition.page_total,
    firstPageSeconds: Number.isFinite(firstMs) && firstMs >= 0 ? firstMs / 1000 : null,
    firstIsPage1: !!edition.timings?.page_1_at,
    totalSeconds: total,
    costUsd: edition.totals?.cost_usd ?? null,
    estimate: preflight
      ? { pages: preflight.estimated_manga_pages, firstPageMin: preflight.estimated_minutes.first_page, totalMin: preflight.estimated_minutes.total, costUsd: preflight.estimated_cost_usd }
      : null,
  };
}

const minRange = (r: Range) => `${Math.max(1, Math.round(r.low))} to ${Math.max(1, Math.round(r.high))} min`;

/** The landing's sample sentence: "{title}: 4 tales ..." The tale count is the section count of the book. */
export function sampleLandingSentence(title: string, sections: number, pdfPages: number, f: SampleRunFacts): string {
  const drawn = f.totalSeconds !== null ? `, drawn in ${formatElapsed(f.totalSeconds)}` : "";
  const est = f.estimate ? ` The estimate before the run was ${minRange(f.estimate.totalMin)}.` : "";
  return `${title}: ${plural(sections, "section")}, ${plural(pdfPages, "PDF page")}, ${plural(f.pages, "manga page")}${drawn}.${est}`;
}

// Settings and about (design section 8). Copy marked [suggested] in the design.
export const SETTINGS_LEDE = "Your reading settings, your privacy and your account.";
/** The line under the Settings title: a guest has no privacy settings, only the way to sign in. */
export const settingsLede = (signedIn: boolean): string => (signedIn ? SETTINGS_LEDE : "Your reading settings, and how to sign in.");
/** The first part of the About chapter. "What leaves your computer" is for the person who runs the site; it does not fit anyone else on a hosted site. */
export const aboutHeading = (siteOwner: boolean): string => (siteOwner ? "What leaves your computer" : "About PanelSummary");
export const SETTINGS_BROWSER_ONLY = "This choice is kept in this browser only.";
export const SETTINGS_READING_LEGEND = "In the reader, show";
export const SETTINGS_READING_WHOLE = "A whole page";
export const SETTINGS_READING_PANELS = "Panel by panel, scrolling";
export const SETTINGS_THEME_LEGEND = "Theme";
export const SETTINGS_THEME_NOTE = "Only the PDF viewer keeps its own dark room in every theme.";
/** The line that confirms a saved choice: a word and a check mark, never only a colour. */
export const settingSaved = (what: string): string => `Saved: ${what}.`;
export const SETTINGS_SET_NOTE = "\"Set\" is the most the check can say: it cannot see if MiniMax accepts the key. A refused key shows during a run as \"MiniMax refused the key\".";
export const SETTINGS_MODELS_NOTE =
  "The column shows what the server sends. The server asks for no thinking on the plan and the pages, but the Flash model cannot turn thinking off, so it is sent \"low\". A retry is sent \"medium\". The owner can set any step to MiniMax-M3 with an environment setting. The app does not change models by itself. Each page gets a PNG preview of itself to check.";
export const SETTINGS_LEAVES = "The book text and a preview of each page go to MiniMax to make the manga.";
export const SETTINGS_COST = "Costs are counted at MiniMax-M3's prices. MiniMax-M3.1 Flash costs half of that or less. They are not a bill.";
export const SETTINGS_DATA = "On the PanelSummary server.";
/** The version line of About. The version itself is APP_VERSION (lib/version.ts), the same text as the rail foot. */
export const settingsVersion = (version: string): string => `PanelSummary ${version}`;
export const SETTINGS_CREDITS =
  "The interface is set in Dela Gothic One, Anton and Zen Kaku Gothic New. The manga lettering uses Comic Neue for balloons and captions and Bangers for sound effects. All of these fonts are under the SIL Open Font License. The sample texts are from Project Gutenberg.";
export const REVIEW_PLAN_NOTE = "When this is on, PanelSummary shows the plan of the pages before it draws, and you press the button to start the drawing. It is off until you turn it on.";
export const NOT_AVAILABLE = "Not available in this version";
export const GITHUB_URL = "https://github.com/Legend101Zz/PanelSummary";

export const STEP_NAMES: Record<string, string> = { understanding: "Book understanding", plan: "Page plan", pages: "Page drawing" };

export function limitsSettingsLine(l: LimitValues & { page_attempts: number; page_concurrency: number }): string {
  return `A book can be up to ${l.max_pdf_size_mb} MB, ${l.max_pdf_pages} PDF pages and ${l.max_source_words.toLocaleString("en-US")} words. A page gets ${l.page_attempts} tries, and ${l.page_concurrency} pages are drawn at the same time.`;
}

/** The tab title of the PDF viewer (as in v0.1). */
export const pdfViewerTitle = (title: string | null | undefined, page: number) => (title ? `${title}, PDF page ${page}` : `PDF page ${page}`);

/** The stage an edition was in when it stopped with an error. */
export type StopStage = "reading" | "planning" | "drawing";

/** "Stopped with an error while reading the book". */
export function failedStageLine(stage: StopStage): string {
  const what = stage === "reading" ? "reading the book" : stage === "planning" ? "planning the pages" : "drawing the pages";
  return `Stopped with an error while ${what}`;
}

/** What a run draws, in words, for the run card: "Drawing 1 of 5 sections" or "PDF pages 3\u201340". null = the whole book. */
export function scopeLabel(scope: EditionScope | null | undefined, sectionCount: number): string | null {
  if (!scope) return null;
  if ("section_ids" in scope) return `Drawing ${scope.section_ids.length.toLocaleString()} of ${plural(sectionCount, "section")}`;
  return `PDF pages ${scope.pdf_page_from}\u2013${scope.pdf_page_to}`;
}

// ---------------------------------------------------------------------------
// U1 fix wave (Gate 1): Add a book errors, the limit chips, the Settings thinking column.
// ---------------------------------------------------------------------------

/** The next step after a too-large file. */
export const tooLargeNext = (maxMb: number) => `Choose a PDF of ${maxMb} MB or less.`;
/** The next step after a server error that may pass by itself. */
export const TRY_AGAIN_NEXT = "Try again in a moment.";
export const NO_JOB_NEXT = "Check that the PanelSummary job runner is running (./start.sh), then try again.";
/** The first run's "no key" block: the person who runs the site only (showOperatorHints). */
export const FIRST_RUN_KEY = {
  title: "PanelSummary has no MiniMax key.",
  body: "Put MINIMAX_API_KEY in backend/.env, or in the macOS Keychain item minimax_api_key. Then run ./stop.sh and ./start.sh.",
} as const;

/** The book page, when it could not be loaded or a run could not start for lack of an answer: the operator's hint, or the plain line. */
export const bookOfflineLine = (operator: boolean): string =>
  operator ? "Can’t reach the PanelSummary server. Check that it is running (./start.sh), then try again." : OFFLINE_SENTENCE;
export const bookLoadErrorLine = (operator: boolean): string =>
  operator ? "Check that the PanelSummary server is running (./start.sh), then try again." : "Try again in a minute.";

/** The next step when the server took the file but started no job: the operator's check, or the plain "try again" for anyone else. */
export const noJobNext = (operator: boolean): string => (operator ? NO_JOB_NEXT : TRY_AGAIN_NEXT);
export const ALREADY_ON_SHELF = "This book is already on your shelf.";

const NEXT_STEP = /^([\s\S]*?)\s*(Choose a PDF of \d[\d,]* MB or less\.|Use a PDF with selectable text\.|Choose another PDF\.|Choose a \.pdf file\.|Try again in a moment\.|Check that the PanelSummary job runner is running \(\.\/start\.sh\), then try again\.)$/;

/** Splits an error text into what happened and the next step, so the screen can set them on two lines. */
export function splitNextStep(text: string): { title: string; next: string | null } {
  const m = NEXT_STEP.exec(text.trim());
  if (!m || !m[1]) return { title: text.trim(), next: null };
  return { title: m[1].trim(), next: m[2] };
}

/** The server says "The server answered 502" for an error without a text. */
export const serverAnsweredText = (status: number) => `The server answered ${status}.`;

export type FailedLimit = { limit: "size"; fileMb: number } | { limit: "scan" };

/**
 * What the worker SENDS as the thinking level. The Flash model cannot turn thinking off, so "off" is sent as "low".
 * Any other model gets the level as it was asked.
 */
export function thinkingSent(model: string, asked: string): string {
  return asked === "off" && /flash/i.test(model) ? "low" : asked;
}

// ---------------------------------------------------------------------------
// v0.4 Add a book in the B look (design notes upload-reader-misc.md, section (a)).
// ---------------------------------------------------------------------------

export const ADD_BOOK_LEDE = "Give us a PDF and we draw it as a black-and-white manga.";

export type WorksIcon = "file" | "book" | "upload" | "pages";

/** "What works": the facts a PDF must meet, with the limits of the server. `soft` is the quiet second line. */
export function whatWorks(limits: LimitValues = FALLBACK_LIMITS): { icon: WorksIcon; bold: string; soft?: string }[] {
  return [
    { icon: "file", bold: "A PDF with text you can select", soft: "Not a scan or photos of pages." },
    { icon: "book", bold: "In English", soft: "Other languages come later." },
    { icon: "upload", bold: `Up to ${limits.max_pdf_size_mb} MB` },
    { icon: "pages", bold: `Up to ${limits.max_pdf_pages} PDF pages and ${limits.max_source_words.toLocaleString("en-US")} words`, soft: "A longer book is fine: you choose the sections to draw." },
  ];
}

/** "What happens next" (desktop only). A member pays nothing, so their estimate has no cost; with no free page left nothing is estimated or drawn. */
export function whatHappensNext(member: boolean, usedUp: boolean): { bold: string; soft: string }[] {
  const read = { bold: "We read your PDF", soft: "Takes a few seconds. The book page opens by itself." };
  if (usedUp) return [read];
  return [
    read,
    { bold: "You check the estimate", soft: member ? "Pages and time, before anything is drawn." : "Pages, time and cost, before anything is drawn." },
    { bold: "We draw it", soft: "You can read page 1 while the rest is drawn." },
  ];
}

/** Before a member chooses a PDF: what is sent and when, and what is kept. The Privacy page says the same at length; both must stay true. */
export const UPLOAD_TOLD = {
  sent: "Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.",
  kept: "If you remove a book after MiniMax has made reading notes from it, we keep it without your account on it. Nobody can open it on the site.",
} as const;
/** For a member with no free page left, in place of the promise to draw a PDF: the lede of /upload, the title of the zone on /welcome. `limit` is the server's number. */
export const usedUpLine = (limit: number): string => `You used your ${plural(limit, "free page")}, so a new book can't be drawn.`;

/** Settings, "Model and key": whose key draws. `own` only for a person who may add a key of their own (mayUseOwnKey). */
export const MODEL_KEY = {
  title: "Model and key",
  ours: "Free pages are drawn with our key.",
  own: "When they run out, add your own key to keep drawing.",
} as const;

/** Reading your PDF: the steps after "Uploaded". */
export const READING_STEP_NOW = "Finding the text…";
export const READING_STEP_WAITING = "Waiting to read the PDF";
export const READING_STEP_NEXT = "Counting sections and words";
export const READING_NOTE = "When it’s read, the book page opens by itself.";

/** "3.1 MB" for a file size; a file under 1 MB is shown in KB. */
export function fileSizeText(bytes: number): string {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${bytes <= 0 ? 0 : Math.max(1, Math.round(bytes / 1024))} KB`;
}
/** "3.1 MB · 1.9 MB sent" under the file name while a file goes up. */
export function uploadSentText(bytes: number, fraction: number): string {
  const sent = Math.min(1, Math.max(0, fraction)) * bytes;
  return `${fileSizeText(bytes)} · ${fileSizeText(sent)} sent`;
}

/**
 * What an upload error is about, when it is not simply that the PDF was not added. `unsure`: it may have been (a lost answer, a 5xx);
 * `signed-out`: nobody is signed in; `gone`: the book was removed while it was read; `stranger`: another person is signed in now, or nobody.
 */
export type UploadAbout = "unsure" | "signed-out" | "gone" | "stranger";
/** Added to every upload error after which the PDF may be there all the same. */
export const UPLOAD_MAY_BE_THERE = "Your PDF may have been added: look at your shelf.";

export type UploadProblemKind = "too-large" | "no-text" | "not-pdf" | "other" | UploadAbout;
export interface UploadProblem {
  kind: UploadProblemKind;
  /** The heading: what is wrong, in one line. */
  title: string;
  /** One sentence about this file. Null when the heading says it all. */
  what: string | null;
  /** What to do, one sentence. Null when the button says it already. */
  todo: string | null;
}

const WORD_FILES: Record<string, string> = { docx: "a Word file", doc: "a Word file", txt: "a text file", rtf: "a text file", epub: "an e-book file", png: "a picture", jpg: "a picture", jpeg: "a picture" };

const NOT_ADDED = "We couldn’t add this PDF";
/** A 404 or a refusal that a stranger gets: whether the book is there is not known to us, only that this is not the person it belongs to. */
const NOT_YOU = ["You are signed out, or signed in with another account.", "Sign in again and look at your shelf."] as const;

/**
 * The three errors of the upload screen (too large, no text, not a PDF) and the rest, as the frames word them.
 * `message` and `next` are what useUploadFlow sets on an error phase; `failed` says which limit the file broke.
 */
export function uploadProblem(p: { fileName?: string; message: string; next: string | null; failed: FailedLimit | null; about?: UploadAbout }): UploadProblem {
  const name = p.fileName?.trim() || null;
  if (p.about === "unsure") return { kind: "unsure", title: "We can’t tell if this PDF was added", what: `${p.message} ${UPLOAD_MAY_BE_THERE}`.trim(), todo: p.next };
  if (p.about === "signed-out") return { kind: "signed-out", title: NOT_ADDED, what: p.message, todo: null };
  if (p.about === "gone") return { kind: "gone", title: "This book was removed.", what: null, todo: null };
  if (p.about === "stranger") return { kind: "stranger", title: NOT_YOU[0], what: NOT_YOU[1], todo: null };
  if (p.failed?.limit === "size") {
    return { kind: "too-large", title: "This PDF is too large", what: p.message, todo: "Save a smaller copy, for example without the pictures, or split the book into parts. Then add it again." };
  }
  if (p.failed?.limit === "scan") {
    return {
      kind: "no-text",
      title: "We couldn’t find any text",
      what: `${name ?? "This PDF"} looks like photos of pages, so there is no text to read.`,
      todo: "Use a PDF where you can select the text, or run this one through a text recognition (OCR) tool first.",
    };
  }
  if (/ is not a PDF\.?$/.test(p.message)) {
    const ext = name?.split(".").pop()?.toLowerCase() ?? "";
    return { kind: "not-pdf", title: "This file is not a PDF", what: WORD_FILES[ext] && name ? `${name} is ${WORD_FILES[ext]}.` : p.message, todo: "Save it as a PDF, then add it again." };
  }
  return { kind: "other", title: NOT_ADDED, what: p.message, todo: p.next && p.next !== "Choose another PDF." ? p.next : null };
}

// ---------------------------------------------------------------------------
// Release prep: server status when the drawing service is the replay worker.
// ---------------------------------------------------------------------------

/** Shown on the first run and in Settings when GET /status says worker.replay. No key is used. */
export const REPLAY_WORKER_LINE = "Replay worker: no MiniMax key is used; pages come from a saved run.";

/** The drawing-service line of the first-run status: ok, and the text. */
export function workerStatusLine(worker: { reachable: boolean; key_set: boolean; replay?: boolean }): { ok: boolean; text: string } {
  if (!worker.reachable) return { ok: false, text: "Drawing service not reachable" };
  if (worker.replay) return { ok: true, text: REPLAY_WORKER_LINE };
  return worker.key_set ? { ok: true, text: "MiniMax key set" } : { ok: false, text: "MiniMax key not set" };
}

// ---------------------------------------------------------------------------
// Release prep: planner reasons are model text. They can name internal claim ids (k41).
// ---------------------------------------------------------------------------

/** Claim text by id: a Map or a plain object. */
export type ClaimTexts = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

const CLAIM_ID = "k\\d+";
// "claim k1", "claims k1 and k2", "(k1)", "k1": one run of ids, with an optional leading "claim"/"claims" and optional brackets.
const CLAIM_REF = new RegExp(`(\\(\\s*)?\\b(?:claims?\\s+)?(${CLAIM_ID}(?:\\s*(?:,|&|and)\\s*${CLAIM_ID})*)\\b(\\s*\\))?`, "gi");

const ANOTHER_POINT = "another key point";

function claimText(claims: ClaimTexts | undefined, id: string): string | undefined {
  if (!claims) return undefined;
  const key = id.toLowerCase(); // claim ids are lower case (k41); the model may write K41
  const t = claims instanceof Map ? claims.get(key) : (claims as Record<string, string>)[key];
  return typeof t === "string" && t.trim() ? t.trim() : undefined;
}

function shortClaim(t: string): string {
  const s = t.replace(/\s+/g, " ");
  return s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s;
}

/**
 * A planner reason for a reader: no internal claim ids and no machine prefix.
 * With a claim map, only ids the map knows are replaced by the claim text in quotes (about 60 characters);
 * an unknown id that is written as "claim k9" or "(k9)" becomes "another key point"; a bare unknown id stays.
 * With no map (or an empty one), every id of the form k<digits> becomes "another key point".
 */
export function readableReason(reason: string, claimsById?: ClaimTexts): string {
  const hasMap = claimsById instanceof Map ? claimsById.size > 0 : !!claimsById && Object.keys(claimsById).length > 0;
  let out = reason.trim();
  out = out.replace(CLAIM_REF, (whole, open: string | undefined, ids: string, close: string | undefined) => {
    const parts = ids.match(new RegExp(CLAIM_ID, "gi")) ?? [];
    const labelled = /^\(?\s*claims?\s/i.test(whole) || (!!open && !!close);
    const known = parts.map((id) => claimText(claimsById, id));
    if (hasMap && !labelled && known.every((k) => k === undefined)) return whole; // "k9 unit" with a map that does not know k9
    const seen = new Set<string>();
    const pieces: string[] = [];
    parts.forEach((id, i) => {
      const t = known[i];
      const piece = t ? `"${shortClaim(t)}"` : ANOTHER_POINT;
      if (!seen.has(piece)) {
        seen.add(piece);
        pieces.push(piece);
      }
    });
    return pieces.join(" and ");
  });
  out = out.replace(/^[a-z][a-z_-]*:\s+/i, "");
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

/* ------------------------------------------------------------------ stand-ins (D30) */

/** One thing of the book that no drawing item fits: the understanding reports it and the page shows it. */
export interface StandInRow {
  type: "cast" | "place" | "prop";
  name: string;
  wanted: string;
  used: string;
  fit: "near" | "none";
}

export const STAND_INS_TITLE = "Drawn as stand-ins";
export const STAND_INS_NOTE = "These things have no matching picture in the drawing set. They are drawn as a plain stand-in of the same kind, and the page says so.";

/** What a neutral drawing item looks like, in plain words. An item that is not here is shown by its own name. */
const USED_WORDS: Record<string, string> = {
  quad_small: "a small four-legged figure",
  quad_medium: "a medium four-legged figure",
  quad_large: "a large four-legged figure",
  long_low: "a long low figure",
  swimmer: "a swimming figure",
  bird_tall: "a tall bird figure",
  generic_room: "a plain room",
  generic_hall: "a plain hall",
  generic_passage: "a plain passage",
  generic_rough: "a rough stone place",
  generic_outdoor: "a plain open place",
  thing_long: "a long shape",
  thing_round: "a round shape",
  thing_block: "a block shape",
  thing_flat: "a flat shape",
  thing_heap: "a heap",
};

export function usedWords(used: string): string {
  const key = used.trim();
  if (USED_WORDS[key]) return USED_WORDS[key];
  const name = key.replace(/_/g, " ");
  return name ? `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}` : "a plain figure";
}

/** "a young elephant" and "(a large four-legged figure, labelled)": the second part as one string. */
export function standInDetail(row: StandInRow): string {
  const used = usedWords(row.used);
  if (row.fit === "near") return `drawn as ${used}`;
  return row.type === "place" ? used : `${used}, labelled`;
}

/**
 * The reading place is kept in this browser only (localStorage), so another browser or device says "Start reading".
 * One rule, said in words: the book page offers "Continue from page N" only when this browser has a saved place, and then adds this line.
 */
export const READING_PLACE_HINT = "Your place is saved in this browser only.";

/** The label of the read button, and the hint that goes with it. `lastRead` is the saved page of this browser (a drawn page 2 or later) or null. */
export function readButton(lastRead: number | null): { label: string; hint: string | null } {
  if (lastRead !== null && lastRead > 1) return { label: `Continue from page ${lastRead}`, hint: READING_PLACE_HINT };
  return { label: "Start reading", hint: null };
}

// ---------------------------------------------------------------------------
// M1: continue with the next section (D38, D39). None of these words is "Generate manga" (the test hook).
// ---------------------------------------------------------------------------

/** "Part 2 · pages 23–40": a part of the book in the series numbering. The reader numbers each edition from 1. */
export function partLabel(part: number, first: number, last: number | null): string {
  const pages = last === null ? `from page ${first}` : first === last ? `page ${first}` : `pages ${first}–${last}`;
  return `Part ${part} · ${pages}`;
}

export const PARTS_TITLE = "Parts of the book";
export const PARTS_NOTE = "Each part is read on its own, and its pages count from 1 in the reader. Here the pages continue from part to part.";
export const CONTINUE_TITLE = "Continue with the next section";
/** A typical estimate line of the next part, drawn invisibly while the real one loads, so the card has its height from the first frame. */
export const CONTINUE_ESTIMATE_HOLD = "This part: about 12 to 17 pages, $0.33 to $0.87, ready in 2 to 19 min. Estimates, not a bill.";
/** The estimate box while the chooser is open with no section picked: a word to do, never a number. */
export const ESTIMATE_PICK = "Pick a section";
export const CONTINUE_LEAD = "The next part keeps the same cast, the same looks and the same places as the parts before it.";
export const CONTINUE_CHOOSE = "Choose other sections";
export const CONTINUE_CHOOSE_DONE = "Use the next section";
export const CONTINUE_CHOOSE_LEGEND = "Sections after the last part";

/**
 * The line a paid button shows when it refuses a press (components/ui/PaidButton.tsx): the press began too soon after the
 * button appeared or moved, or did not begin on it. The next press is taken.
 */
export const PAID_AGAIN = {
  generate: "Press again to generate the manga.",
  draw: "Press again to draw the pages.",
  resume: "Press again to resume drawing.",
  keep: "Press again to keep drawing.",
  tryAgain: "Press again to try again.",
  retry: "Press again to retry the failed pages.",
  continueNext: "Press again to continue with the next section.",
  redraw: "Press again to draw this page again.",
} as const;

// ---------------------------------------------------------------------------
// Free pages (step 3b): a member's manga, drawn with PanelSummary's key. No word here speaks of money, of a bill or of our MiniMax account.
// Every number comes from the server; when it is not known the sentence has none. `when` is lib/localTime.ts, by the reader's clock.
// ---------------------------------------------------------------------------

/** The lettering of the burst (decoration), and the same for a screen reader. */
export const OUT_OF_INK = "OUT OF\nINK!";
export const OUT_OF_INK_SAID = "Out of ink.";
/** The plain way on when there is nothing to press. */
export const SEE_MY_SHELF = "See my shelf";

/** Row 1 of a member's estimate. `left`: the pages of the account that are left, null when not known. */
export const freeUses = (pages: number, left: number | null): string => (left === 1 ? "Uses your last free page." : `Uses up to ${pages.toLocaleString()} of your free pages.`);
/** The book (or the chosen part) would get more pages than the free ones. */
export const FREE_SHORT = "This is a short manga of the whole book.";
export const FREE_SHORT_PART = "This is a short manga of the part you chose.";
export const withOwnKey = (r: Range): string => `With your own key it gets about ${pagesRange(r)}.`;
/** The time counts from the start of the drawing: a free manga may wait in line first. */
export const freeFirstPage = (time: string): string => `Page 1 in ${time} once the drawing starts.`;
export const FREE_COSTS_NOTHING = "Free pages cost you nothing.";
/** Continue is off until the server has said whether a new manga may start. */
export const FREE_CHECKING = "Checking your free pages.";
/** What one more drawing of a page uses. */
export const FREE_REDRAW = "Uses 1 of your free pages.";
/** Beside Retry failed pages: what it uses, and how far the pages go (`left` null: not known). */
export const freeRetryNote = (missing: number, left: number | null): string =>
  `Each page it draws uses one of your free pages.${left !== null && left < missing ? ` You have ${plural(left, "free page")} left, so it can draw ${left.toLocaleString()} of the ${missing.toLocaleString()}.` : ""}`;

/** Before Generate, for a member. */
export const SENT_TO_AI = "The text of the book and pictures of its drawn pages go to MiniMax, an AI service.";
export const NEW_MANGA_PUBLIC = 'New manga are public: once the first page is drawn, anyone can find them on this site. "Keep private" changes that.';
export const DRAW_WITH = "Draw with";
export const freePagesLeft = (s: Pick<FreeState, "left" | "limit"> | null): string => (s ? `Free pages, ${s.left.toLocaleString()} of ${s.limit.toLocaleString()} left` : "Free pages");
export const CHANGE_IN_SETTINGS = "Change in Settings";

/** The line of a free manga that waits for its turn. */
export const MAKING_CLOSED = "Making new manga is closed right now.";
/** `mine`: the person reading made the manga. The site owner reads the same line on a member's book, where nothing is "yours". */
export const queueKept = (mine = true): string => (mine ? "You can close this page. Your place is kept." : "Its place is kept.");
export function queueLine(q: RunQueue, mine = true): string {
  if (q.closed) return MAKING_CLOSED;
  if (q.ahead <= 0) return mine ? "In line. Yours is next." : "In line. This one is next.";
  return `In line: ${plural(q.ahead, "book")} ahead of ${mine ? "yours" : "it"}.`;
}
/** A manga that waits, in two words: its spine on the shelf. */
export const IN_LINE = "In line";

/** What stays of a manga that cannot go on: nothing to say when no page is drawn. `counted` says how many. */
export function pagesStay(drawn: number, counted = false): string {
  if (drawn <= 0) return "";
  if (drawn === 1) return "The page drawn so far stays.";
  return counted ? `The ${drawn.toLocaleString()} pages drawn so far stay.` : "The pages drawn so far stay.";
}
/** The pages of a plan that nobody tried yet. */
export const pagesWait = (waiting: number): string => (waiting <= 0 ? "" : waiting === 1 ? "The other page waits." : `The other ${waiting.toLocaleString()} wait.`);
export const ranOutAfter = (page: number): string => (page > 0 ? `Your free pages ran out after page ${page.toLocaleString()}.` : "Your free pages ran out.");
export const FREE_NOT_WORKING = { title: `${FREE_NOT_WORKING_TITLE}.`, next: "Try again later." } as const;
/** The day whose budget stopped a run has ended: the run may go on. */
export const FREE_DAY_ENDED = "Free pages were used up for the day.";

export interface FreeWords {
  /** The bold first sentence. */
  title: string;
  /** The sentences after it. */
  more: string[];
  /** A second, softer paragraph. */
  soft: string[];
}

/**
 * Why a free manga cannot start or go on, in words. CLOSED: making was closed while the page was open. `when` is what backAt says ("today at 4:00 pm").
 * A code that this page does not know (a later server, and a tab from before it) has the server's own sentence.
 */
export function freeBlockWords(
  b: { code: FreeCode | "CLOSED"; message: string | null; times: number | null },
  o: { left?: number | null; limit?: number | null; when?: string | null; drawn?: number; ownKey?: boolean } = {},
): FreeWords {
  const stay = pagesStay(o.drawn ?? 0);
  const soon = !!o.when?.startsWith("today");
  const words = (title: string, more: (string | false | null | undefined)[] = [], soft: string[] = []): FreeWords => ({ title, more: more.filter((x): x is string => !!x), soft });
  switch (b.code) {
    case "FREE_PAGES_OUT":
      return words(o.limit ? `You used your ${plural(o.limit, "free page")}.` : "You used all your free pages.", [o.ownKey && "Add your own key to keep drawing."]);
    case "FREE_DAY_BUDGET":
      return words(
        // the day is the server's: for some readers it ends on their own today, and then the pages are not used up for today
        `Free pages are used up for ${soon ? "now" : "today"}.`,
        [o.when && `They come back ${o.when}.`],
        [`${o.left ? `You still have ${plural(o.left, "free page")}. ` : ""}We share a daily limit across everyone, and ${soon ? "it is used up for now" : "today's is gone"}.`],
      );
    case "FREE_RUN_TODAY":
      return words("You started a free manga today.", [o.when && `You can start the next one ${o.when}.`]);
    case "FREE_AGAIN_TODAY":
      // how many turns there were is only in the server's sentence
      return words(b.times ? `You continued a free manga ${b.times === 1 ? "once" : `${b.times} times`} today.` : "You can't continue a free manga again today.", [o.when && `You can continue ${o.when}.`, stay]);
    case "ONE_RUN":
      return words(b.message ?? "You already have a manga being drawn.");
    case "CLOSED":
      return words(MAKING_CLOSED);
    default:
      return words(b.message?.trim() || "This manga can't be drawn right now.");
  }
}

/** A stopped free manga and its Resume drawing: no more pages than are left (`left` null: not known). */
export function freeStoppedNote(drawn: number, total: number, left: number | null, canGoOn: boolean): string {
  const rest = Math.max(0, total - drawn);
  const stay = pagesStay(drawn);
  if (!canGoOn) return stay;
  if (drawn <= 0 || rest <= 0) return "Resume drawing starts the drawing again.";
  const others = rest === 1 ? "the other page" : `the other ${rest.toLocaleString()}`;
  if (left === null) return `${stay} Resume drawing goes on with ${others}.`;
  if (left < rest) return `${stay} You have ${plural(left, "free page")} left, so Resume drawing draws ${left.toLocaleString()} of ${others}.`;
  return stoppedNote(drawn, total);
}

/** A word of MiniMax or of our account with it. The server takes them out of a free run; this page would rather say less than show one. */
const OUR_ACCOUNT = /minimax|usage limit|credits|token plan|insufficient_quota|\(2056\)|\bapi.?key\b|quota/i;
const bare = (t: string) => t.trim().replace(/[.!]+$/, "").toLowerCase();
/** plainReason for a member, and for a manga on a key of one's own (its reasons are never about our account). There is no "Technical detail" when it would say nothing more than the sentence over it. */
export function memberReason(raw: string | null | undefined, unknown = "This page could not be drawn."): { plain: string; detail: string | null } {
  if (OUR_ACCOUNT.test(raw ?? "")) return { plain: unknown, detail: null };
  const r = plainReason(raw, unknown);
  return r.detail !== null && bare(r.detail) === bare(r.plain) ? { ...r, detail: null } : r;
}

/**
 * A paid request that was sent: what the page says while it finds out whether a drawing started. None of these says "did not start"
 * or "nothing was spent" unless the server refused the request (the words of a refusal stay as they were).
 */
export const START_LOADING = "The drawing has started. This page is still loading it.";
export const START_UNSURE = "We got no clear answer, so we cannot tell if the drawing started. Checking now.";
export const START_NONE = "We looked twice and found no new drawing. You can try again.";
/** The page found an edition of this book by itself and cannot load it yet: true for a finished manga too. */
export const START_FOUND = "This book has a manga. This page is still loading it.";
/** The same, short, for the status line of a phone's bottom bar. */
export const START_BAR_LOADING = "The drawing has started.";
export const START_BAR_FOUND = "This book has a manga.";
export const START_BAR_UNSURE = "Checking if a drawing started.";
export const START_BAR_NONE = "No new drawing found. You can try again.";
/** A Continue the server refused because another tab had already gone on: said only when the newest part is on the page. */
export const NEWER_PART_SHOWN = "This book already has a newer part. It is shown now.";
/** The server may have taken a Stop that got no clear answer, so this does not say that the drawing could not be stopped. It names Stop: the words of a check can be beside it. */
export const STOP_UNSURE = "Stop got no clear answer, so the drawing may not have stopped. You can press Stop again.";
/** The shelf's "Resume drawing" got no clear answer: the server may have taken it, so this does not say that it did not resume. */
export const RESUME_UNSURE = "We could not confirm that the drawing resumed. Open the book to see.";

/** The label of the Continue button: one section by its title, or a count. Never "Generate manga". */
export function continueLabel(titles: string[]): string {
  if (titles.length === 0) return "Choose a section to continue";
  return titles.length === 1 ? `Continue with “${titles[0]}”` : `Continue with ${titles.length} sections`;
}

/** The status of a part in one short phrase, for the parts list. A complete part has none. */
export function partStatusWord(status: string, failed: number): string | null {
  if (status === "complete") return null;
  if (status === "completed_with_failures") return failed > 0 ? `${plural(failed, "page")} not drawn` : "Some points are not covered";
  if (status === "failed") return "Stopped";
  if (status === "cancelled") return "Cancelled";
  if (status === "awaiting_plan_review") return "Waiting for your review";
  return "Drawing";
}

/**
 * The sentence under the 404 title: only what is true today. With accounts on, a manga can be made private or removed, and a
 * private one answers 404 to everyone else; without accounts nothing can be, so the old link or a typo is all there is.
 */
export function notFoundLine(f: Pick<Features, "accounts"> & Partial<Features>): string {
  return f.accounts ? "The link may be old, or the manga was made private or removed." : "The link may be old, or the address may be mistyped.";
}

/** The line at the top of the Sources drawer. Without the right to see the PDF, there is no "where it comes from in the PDF". */
export const sourcesIntro = (canSeeSource: boolean): string =>
  canSeeSource ? "Each line on this page, where it comes from in the PDF, and how close it stays to the book." : "Each line on this page, and how close it stays to the book.";

/** A manga the person may not see, or that is not there: the reader's page, the book page and the source viewer say the same. */
export const NOT_HERE = {
  title: "This manga is not here.",
  /** The source viewer, when the PDF file is gone but the person may see the source. */
  pdfGone: "The manga pages are still here.",
} as const;

/** The line under a not-here title: a signed-in person has a shelf of their own, everyone else has "the shelf". */
export const notHereHint = (signedIn: boolean): string => `Check the link, or go to ${signedIn ? "your" : "the"} shelf.`;

/** The word for the shelf in the rail, the tab bar and the back links. A signed-in person has "My shelf", with what they made and what they saved; before we know who this is, it is "Shelf". */
export const shelfLabel = (signedIn: boolean): string => (signedIn ? "My shelf" : "Shelf");
/** The button that goes to the shelf, on the 404, the Make screens and the reader's dead end. */
export const shelfButton = (signedIn: boolean): string => (signedIn ? "Go to my shelf" : "Go to the shelf");

/** The feed: what it says when there is nothing to show, and at the end. */
export const FEED = {
  /** Its name in the rail, on the tab bar and in the back link of a book that stands in it. */
  label: "Feed",
  /** The ways to it: from a screen that has nothing more to offer, and from the end of a manga that stands in it. */
  go: "Go to the feed",
  back: "Back to the feed",
  empty: "No manga here yet.",
  failed: "The feed could not be loaded.",
  nextFailed: "The next manga could not be loaded.",
  gone: "This manga is not here any more.",
  pageFailed: "This page could not be loaded.",
  end: "You’re caught up.",
  endLine: "That’s every new manga in the feed for now.",
  /** The second sentence of the end, where there is room for it (from 821 px up). */
  endMore: "New ones show up here as people make them.",
  make: "Make your own manga",
  readToday: "Read today",
  retry: "Try again",
  previous: "Previous manga",
  next: "Next manga",
} as const;

/** The Save button of the feed and of the reader's end. */
export const SAVE = {
  save: "Save",
  saved: "Saved",
  burst: "SAVED!",
  /** In its place on the person's own manga. */
  bookPage: "Book page",
  /** What is said when it is done; the first two only to a screen reader, which can't see the button change. */
  told: {
    saved: "Saved to your shelf.",
    removed: "Removed from your shelf.",
    refused: "Saving did not work. Try again.",
    /** The answer was lost, and the server could not be asked afterwards either. */
    unclear: "We could not tell if this worked. Try again.",
  },
} as const;

/** Telling the site owner about a manga: the menu on a card of the feed and in the reader's bar, and its dialog. What it says about the sender must stay true of backend/app/api/reports.py. */
export const REPORT = {
  menu: "More about this manga",
  item: "Report this manga",
  title: "Report this manga",
  reasons: { copyright: "It copies a book it should not", harmful: "It is harmful or hateful", other: "Something else" },
  note: "Say more, if you like",
  left: (n: number): string => `${plural(n, "letter")} left`,
  smallPrint: "The site owner reads this. It does not say who sent it.",
  send: "Send report",
  sending: "Sending",
  /** Send was pressed with nothing chosen. */
  choose: "First choose what is wrong.",
  /** Nothing was kept. */
  failed: "Sending did not work. Try again.",
  /** The answer was lost. */
  unclear: "We could not tell if this was sent. Try again.",
  burst: "SENT!",
  sent: "Thank you. The site owner will look at it.",
} as const;

/** The site owner's list of reports, in Settings. */
export const REPORTS = {
  title: "Reports",
  empty: "No reports.",
  loadFailed: "The reports could not be loaded.",
  open: (n: number): string => `${n} open`,
  /** The state of one that needs nothing more. */
  closed: "Closed",
  hidden: "Hidden",
  last: (date: string): string => `Last report on ${date}`,
  moreNotes: (n: number): string => plural(n, "older note"),
  hide: "Hide this manga",
  show: "Show it again",
  nothingWrong: "Nothing wrong",
  ask: {
    title: "Hide this manga?",
    /** `alone`: it is the site owner's own, or nobody's. */
    body: (alone: boolean): string => `Only ${alone ? "you" : "you and the person who made it"} can see it then. It leaves the feed, the public shelf and the shelf of everyone who saved it. You can show it again here.`,
    cancel: "Cancel",
  },
  /** After a press, with the title. */
  did: { hide: (title: string): string => `Hidden: ${title}`, show: (title: string): string => `Shown again: ${title}`, close: (title: string): string => `Closed: ${title}` },
  /** "Nothing wrong" closes only what was read. */
  newer: "A new report came in. Read it first.",
  failed: "That did not work. Try again.",
  /** The answer was lost, and so was the list that would tell. */
  unclear: "We could not tell if this worked. Try again.",
} as const;

/** How often each reason was given, the most first. One that this page has no words for counts as "Something else". */
export function reasonCounts(reasons: Partial<Record<string, number>>): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const [reason, n = 0] of Object.entries(reasons)) {
    const label = reason in REPORT.reasons ? REPORT.reasons[reason as keyof typeof REPORT.reasons] : REPORT.reasons.other;
    if (n > 0) counts.set(label, (counts.get(label) ?? 0) + n);
  }
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

/** Where the Keep private switch of a book was, when the site owner hid it (`hidden`): to its maker, and to the site owner on a member's book and on their own. */
export const HIDDEN = {
  maker: { title: "The site owner hid this manga.", line: "Only you and the site owner can see it." },
  siteOwner: { title: "You hid this manga.", line: "Only you and the person who made it can see it." },
  siteOwnersOwn: { title: "You hid this manga.", line: "Only you can see it." },
} as const;

/**
 * The reader's dead ends. `load`: the manga could not be loaded; `missing`: no such edition (or one that is another book's, or
 * private: a private one answers like a missing one); `empty`: the book has no edition. The maker's words say what to do next;
 * a visitor's say nothing of making, and a missing edition reads like every other not-here page. `canMake` comes from the book
 * (null when there is no such book); `signedIn` comes from the person and picks "your shelf" or "the shelf" in the hint of a
 * not-here page, so the hint and the button under it (`shelfButton`) agree.
 */
export type ReaderEndKind = "load" | "missing" | "empty";
export function readerEnd(kind: ReaderEndKind, canMake: boolean, hints: boolean, signedIn = false): { lines: string[] } {
  if (kind === "load") {
    const way = hints ? "Check that the PanelSummary server is running." : "Try again in a minute.";
    return { lines: [`The manga could not be loaded. ${way}`] };
  }
  if (kind === "missing") return { lines: canMake ? ["This edition does not exist."] : [NOT_HERE.title, notHereHint(signedIn)] };
  return { lines: [canMake ? "This book has no manga yet. Generate it from the book's page." : VISITOR.noManga] };
}

/** Sign-in: the dialog and sheet, the rail foot for a guest, and the notices after a sign-in that did not finish. */
export const SIGN_IN = {
  burst: "HI!",
  title: "Sign in to keep your shelf",
  body: "Sign in to keep your own shelf of manga.",
  /** The sign-in that began with Save. */
  saveTitle: "Sign in to save",
  saveBody: "Sign in to save manga to your shelf.",
  button: "Continue with Google",
  smallPrint: "We keep your Google name, email address, photo address and account id. We never post to your Google account.",
  railButton: "Sign in",
  /** The server refused: only the owner may sign in for now. */
  closed: "Sign-in for everyone opens soon.",
  /** The sign-in did not finish (Google or the server). */
  failed: "Sign-in did not work. Try again.",
} as const;

/** The line for a guest in the rail, over the Sign in button. Nobody is asked to sign in for making while it is closed. */
export const railGuest = (making: "owner" | "open"): string => `Read as a guest. Sign in to save manga${making === "open" ? " or make your own" : ""}.`;

/** The free pages a new account gets, for a guest: nobody has a number of their own before they sign in. The server's setting is `free_pages_per_account`
 * (backend/app/settings.py); a test keeps the two the same. A signed-in person's number is always the server's. */
export const GUEST_FREE_PAGES = 10;

/**
 * The title and the sentence of the sign-in dialog and of Settings, Account for a guest. `making` is what the server said (makingKnown), null while
 * nobody has: only a server that says "open" promises free pages and making. `f`: Save is named only when it is on. `reason`: what the person
 * pressed; "save" is named then, whatever the flags say. Share is not named: a guest shares a public manga too.
 */
export function signInWords(making: "owner" | "open" | null, f: Pick<Features, "feed">, reason?: "save"): { title: string; body: string; free: string | null } {
  if (making !== "open") return { title: reason ? SIGN_IN.saveTitle : SIGN_IN.title, body: reason ? SIGN_IN.saveBody : SIGN_IN.body, free: null };
  const saves = f.feed || !!reason;
  return {
    title: reason ? SIGN_IN.saveTitle : "Sign in to make your own manga",
    body: `Sign in to ${saves ? "save manga to your shelf and make your own" : "keep your own shelf and make your own manga"}.`,
    free: `You get ${plural(GUEST_FREE_PAGES, "free manga page")}.`,
  };
}

/** Beside the switches that make a manga public: where it shows, and what it shows of the person. */
const SHOWS_IN_FEED = "Public manga show in the feed with your handle.";

/** The handle dialog, the Account and Privacy chapters of Settings, and signing out. */
export const ACCOUNT = {
  /** The two sentences the server uses for a handle (backend/app/accounts.py); a test keeps them the same. */
  handleLength: "A handle has 3 to 20 characters: letters a to z, numbers and _.",
  handleUnavailable: "This handle is not available.",
  dialogTitle: "This is your handle",
  dialogBody: "People see it next to the manga you make. You can change it now. After that, once every 30 days.",
  dialogField: "Your handle",
  keepIt: "Keep it",
  save: "Save",
  /** Any failure that is not a sentence from the server. */
  saveFailed: "Saving did not work. Try again.",
  /** It may be saved: the answer was lost, late or an error of 500 or more, and what the server has could not be read afterwards either. */
  saveUnclear: "We could not tell whether this was saved. Load this page again to see.",
  signOutFailed: "Sign-out did not work. Try again.",
  privacyTitle: "Privacy",
  privacySwitch: "New manga are public",
  privacyHint: `${SHOWS_IN_FEED} Each manga also has its own Keep private switch.`,
  accountTitle: "Account",
  displayName: "Display name",
  handle: "Handle",
  saveHandle: "Save handle",
  saved: "Saved.",
  email: "Email",
  signInMethod: "Sign-in method",
  google: "Google",
  signOut: "Sign out",
  deleteButton: "Delete account…",
  /** In place of the button for the owner account. */
  ownerCantDelete: "The owner account can't be deleted here.",
  /** In place of the button for a member who holds the site's sample book (the server's 409 sentence). */
  sampleCantDelete: "This account holds the site's sample book, so it can't be deleted here.",
  deleteTitle: "Delete your account?",
  /** What goes and what stays, before the person presses. The second paragraph is set apart. Each sentence must stay true of app/deletion.py. */
  deleteBody: [
    "This deletes your account: your name, handle, email address, photo address and sign-ins. You can't undo this.",
    "When you press Generate for a book, MiniMax, the AI service, reads it and makes reading notes. Books with reading notes stay with us, private ones too: the PDF, its text, the notes, the plans and the drawn pages. We remove your account from them, and nobody can open them on the site, not even you. Your other books are deleted.",
    "If you used free pages, we also keep a code made from your Google id and how many pages you used. The code can't be turned back into the id.",
  ],
  deleteField: (handle: string): string => `Type @${handle} to confirm`,
  deleteCancel: "Cancel",
  deleteConfirm: "Delete my account",
  deleteBusy: "Deleting",
  /** A refusal below 500, other than 401, with no sentence of its own to show: nothing was deleted. */
  deleteFailed: "Deleting did not work. Try again.",
  /** The account may be deleted: no answer, an error of 500 or more or an answer that could not be read. The server deletes the books first, one by one. */
  deleteUnclear: "We could not tell whether your account was deleted. Load this page again: if you are still signed in, your account is still there. Some of your books may already be gone.",
  /** A 401: the session is gone, with the account (an earlier press that worked) or without it (signed out in another tab). */
  deleteSignedOut: "You are signed out, so we could not tell whether your account was deleted. Sign in again: if your books are still there, it was not deleted. If you are asked to choose a handle, it was deleted, and this is a new account.",
  /** Said once on the page that opens after the deletion. */
  deleted: "Your account was deleted.",
  ownerOnly: "For now only the owner of this site can sign in.",
  notSetUp: "Sign-in is not set up on this server.",
} as const;

/**
 * Taking one book off your shelf: the button on its page and the dialog. The second paragraph is set apart. Each sentence must stay true of
 * app/deletion.py (`let_go`).
 */
export const REMOVE_BOOK = {
  button: "Remove this book…",
  title: "Remove this book?",
  body: [
    "It leaves your shelf and the site. You can't undo this.",
    "If you pressed Generate for this book, MiniMax, the AI service that reads it, may have read it and made reading notes. If there are reading notes, we keep them with the PDF, its text, the plans and the drawn pages, without your account on them. Nobody can open them on the site, not even you.",
  ],
  /** After the first sentence, only while pages of the book are being drawn with free pages: their calls are on their way and are paid. */
  pagesAtWork: "The pages that are being drawn right now still count as free pages you used.",
  cancel: "Cancel",
  confirm: "Remove it",
  busy: "Removing",
  /** A refusal below 500, other than 401, 403 and 404, with no sentence of its own to show, or nothing was sent: nothing was removed. */
  failed: "Removing did not work. Try again.",
  /** The book may be gone: no answer (also to "who is signed in?"), an error of 500 or more or an answer that could not be read. */
  unclear: "We could not tell whether the book was removed. Load this page again to see.",
  /** A 401, a 403 or a 404, and the person who opened the dialog is not the one signed in now (or nobody is): nothing was removed. */
  notYou: NOT_YOU.join(" "),
} as const;

/** "You can change your handle again on 18 January 2027." The date comes written out. */
export const handleChangeAgain = (date: string): string => `You can change your handle again on ${date}.`;

/** The shelf, the Make screens and the book page for a person who cannot make manga: a guest, or a member while making opens soon. */
export const VISITOR = {
  /** The title of the one stand of public manga. */
  publicTitle: "Public manga",
  /** The stand has no book. */
  noManga: "No manga to read yet.",
  /** Under the stand for a signed-in member, and the title of the Make screen. */
  soon: "Making your own manga opens soon.",
  /** Under the "opens soon" title on /upload for a member who cannot make manga yet. */
  soonLine: "Until then, read the public manga in the feed.",
  /** Over the sign-in dialog on /upload for a guest. */
  signInToMake: "Sign in to make your own manga.",
  /** The volume's accessible name and tip for a private book. */
  privateWord: "Private.",
  /** What a picked-up volume says when it was not finished: only what can be read. */
  pagesToRead: (n: number): string => `${plural(n, "page")} to read.`,
  /** The reading line for a book that has no page to read yet. */
  nothingToRead: "No pages to read yet.",
} as const;

/** What a person who cannot make manga reads where the making would be. `making` is what the server said, null while nobody has: closed only when it says so. */
export const makeLater = (making: "owner" | "open" | null): { title: string; line: string } =>
  making === "owner" ? { title: MAKING_CLOSED, line: "Until it opens, read the public manga." } : { title: VISITOR.soon, line: VISITOR.soonLine };

/** Why a PDF could not be read: the server's own reason (`book.error`). It tells only those who may edit the book, and an old row may have none. */
export const failedReason = (error: string | null | undefined): string => error?.trim() || "This PDF could not be read.";
/** The reason is that the PDF has no text (backend/app/sources/pdf_source.py): only then is there advice about text to give. */
export const isNoTextReason = (reason: string): boolean => /no extractable/i.test(reason);

/** "made by you" for the person who made the book, "made by @sample" for anyone else, nothing when the book has no owner to name. */
export function madeByWho(mine: boolean, handle: string | null): string {
  if (mine) return "made by you";
  return handle ? `made by @${handle}` : "";
}

/** A page that somebody shared: the strip over the reader ("@writer shared Four Tales with you"), and the line under the title in the preview that a chat shows. */
export const SHARED = {
  shared: " shared ",
  withYou: " with you",
  feed: "Read the feed",
  /** What a chat calls the link: the manga, or one page of it. */
  tagTitle: (title: string, page: number): string => (page > 1 ? `${title}, page ${page}` : title),
  tagLine: (author: string | null | undefined, handle: string | null): string => `Read it as a manga. ${madeByLine(author, handle)}`.trim(),
} as const;

/** The first-visit film (components/intro/Film.tsx): its five scenes, its buttons, and the button in Settings that plays it again. */
export const INTRO = {
  /** The name of the film for a screen reader. */
  label: "How PanelSummary works",
  /** One sentence for each of the first four scenes. */
  lines: ["You drop in a book.", "The AI reads the story.", "Then it draws, panel by panel.", "You read it as manga."],
  turn: "YOUR TURN!",
  /** The second one names the button of the book page. */
  steps: ["Add a PDF.", 'Press "Generate manga".', "Read while it draws."],
  add: "Add a PDF",
  example: "Read the example first",
  skip: "Skip",
  /** Beside Skip, only for somebody who wants no motion: no scene goes on by itself then. */
  next: "Next",
  /** What "Skip" says on the last scene: there is nothing left to skip. */
  close: "Close",
  /** For a screen reader, when the last scene comes: `ways` are the names of its buttons. */
  over: (ways: string[]) => `The film is over. You can choose: ${ways.join(", ")}.`,
  /** For a screen reader, while the paper lies over the feed and it is not known yet whether the film comes. */
  loading: "Loading.",
  again: "Watch the intro",
  notLoaded: "The intro could not be loaded. Try again.",
} as const;

/** The Share button, and the names in its menu that the Privacy page repeats. The other words of the menu are in lib/shareWords.ts, and are loaded with it. */
export const SHARE = {
  share: "Share",
  /** The file of the menu did not come. When the site was changed since the page was opened there is no such file any more: only a new page knows its new name. */
  notLoaded: "The share menu could not be loaded. Reload the page and try again.",
  whatsapp: "WhatsApp",
  x: "X",
  telegram: "Telegram",
  email: "Email",
  more: "More…",
} as const;

/** The kicker over a title for a person who did not make the book: "Book by Jane Austen · made by @sample". */
export function madeByLine(author: string | null | undefined, handle: string | null): string {
  const by = madeByWho(false, handle);
  const who = author?.trim();
  if (who && by) return `Book by ${who} · ${by}`;
  if (who) return `Book by ${who}`;
  return by ? `Made by @${handle}` : "";
}

/**
 * The kicker over a title, in two parts so the page can set the handle as it was typed (the kicker is in capitals, a handle is not).
 * For a person who did not make the book `lead + handle` is `madeByLine`. For the maker the handle is null and the lead says "made by you".
 */
export function kickerParts(author: string | null | undefined, handle: string | null, mine: boolean): { lead: string; handle: string | null } {
  const who = author?.trim();
  if (mine) return { lead: who ? `Book by ${who} · made by you` : "Made by you", handle: null };
  const tag = handle ? `@${handle}` : null;
  if (who && tag) return { lead: `Book by ${who} · made by `, handle: tag };
  if (who) return { lead: `Book by ${who}`, handle: null };
  return tag ? { lead: "Made by ", handle: tag } : { lead: "", handle: null };
}

/** The Keep private switch of a book: its label, and the line under it for each state. The switch itself says On or Off. */
export const KEEP_PRIVATE = {
  label: "Keep private",
  off: `Public, anyone can read it. ${SHOWS_IN_FEED}`,
  /** `off`, while no first page was ever drawn: nobody else sees the book yet (`undrawn`, backend/app/access.py). */
  offUndrawn: `Public once its first page is drawn. ${SHOWS_IN_FEED}`,
  /** The same two when the site owner looks at a member's book: the handle is not theirs. */
  offMembersBook: "Public, anyone can find it on this site and read it",
  offUndrawnMembersBook: "Public once its first page is drawn: then anyone can find it on this site and read it",
  on: "Private, only you and the site owner can see it",
  /** `on`, when the person looking is the site owner. On a phone it takes two lines, as `off` does: the place of the longer line is held, so a shorter one would leave a gap. */
  onSiteOwner: "Private, only you see it. It does not show in the feed.",
  /** `on`, when the site owner looks at a member's book: the server lets only its maker make it public (backend/app/api/library.py), so there is no switch.
   * Nor does it tell them whether there is a secret link, so the line has to be true with and without one. */
  onMembersBook: "Private, only the person who made it, you and people with a secret link, if there is one, can see it. Only its maker can make it public again.",
  /** `on` and `onSiteOwner`, while nobody has said whether there is a secret link. */
  onUnknown: "Private. It does not show in the feed.",
  /** `on` and `onSiteOwner`, with a secret link that is on. */
  onLink: "Private, only you, the site owner and people with the link can read it",
  onSiteOwnerLink: "Private, only you and people with the link can read it.",
  /** `off`, with a secret link from the time when it was private: it goes on, and the switch ends it. */
  offLink: "Public, anyone can read it. Keep private also ends its secret link.",
} as const;

/** The night lamp over the shelf is a button: its name says what a click does. */
export const LAMP = { turnOff: "Turn the lamp off (light theme)", turnOn: "Turn the lamp on (dark theme)" } as const;
/** Dark is night, with the lamp lit: a click turns it off. In light the lamp hangs unlit: a click lights it. */
export const lampLabel = (resolved: ResolvedTheme): string => (resolved === "dark" ? LAMP.turnOff : LAMP.turnOn);
/** The theme a click on the lamp asks for. */
export const lampNext = (resolved: ResolvedTheme): "light" | "dark" => (resolved === "dark" ? "light" : "dark");

// ---------------------------------------------------------------------------
// A model key of the person's own (step 3d): Settings, "Model and key". The provider's name comes from the pair (lib/ownKey/pairs.ts). What is
// said about where the key is must stay true of lib/ownKey, lib/forgetKey.ts and components/settings/OwnKeyForm.tsx.
// ---------------------------------------------------------------------------

/** The two cards under "Draw with". The site owner has no free pages: their first card is the site's key. */
export const WHO_DRAWS = {
  free: { title: "Free pages", text: (s: Pick<FreeState, "left" | "limit"> | null): string => `${s ? `${s.left.toLocaleString()} of ${s.limit.toLocaleString()} left. ` : ""}Drawn with our key. Nothing to set up.` },
  site: { title: "PanelSummary's key", text: "Nothing to set up." },
  own: { title: "My own key", text: "Your provider bills you. The key stays in this browser." },
} as const;

/** What a test of the key came to, and the times when there is no answer: while it runs, in a browser that keeps nothing, and when our own server does not say who is signed in ("not-sent": before the test, "not-saved": after it). */
export type KeySaid = "testing" | "works" | "wrong" | "no-credit" | "limit" | "unreachable" | "no-storage" | "not-sent" | "not-saved";

/** After a sign-out or a deleted account whose key could not be removed. "If": a browser that does not open its store does not say whether there is one. */
export const KEY_STAYED = {
  title: "If you saved a key in this browser, it could not be removed.",
  next: (provider: string): string => `To be sure, delete the key at ${provider}.`,
} as const;

/** Another person signed in, in another tab, behind a page that was loaded for the one before (SomeoneElseNotice, and a press on an own key). */
export const SOMEONE_ELSE = {
  title: "Someone else is signed in here now.",
  press: "Load this page again",
  notStarted: "Someone else is signed in here now, so nothing was started. Load this page again.",
} as const;

/** Settings, for a person who may not use a key of their own now (own keys are off, or making is closed) and still has one in this browser. */
export const OWN_KEYS_OFF = "You can't use your own key right now. Your key is still in this browser.";

/** Settings, when the key panel finds another account here, or none, and has let go of the key it held. `typed`: that one was in the field. */
export const keyLetGo = (typed: boolean): string => `You are no longer signed in to the account this page was opened with${typed ? ", so the key you typed was cleared and not saved" : ""}.`;

export const ownKeyWords = (provider: string) =>
  ({
    model: "Model",
    field: `${provider} key`,
    paste: "Paste your key",
    show: "Show",
    hide: "Hide",
    test: "Test key",
    empty: `Paste the key from your ${provider} account, then test it.`,
    untested: "Test the key before you draw with it.",
    saved: "A key is saved in this browser.",
    another: "Use another key",
    said: {
      testing: ["Testing the key…", `Asking ${provider} for one short answer.`],
      works: [`Key works: ${provider} answered.`, ""],
      wrong: [`${provider} said this key is wrong.`, "Check you copied all of it, then test again."],
      "no-credit": [`The key is right, but your ${provider} account has no credit left.`, `Add credit at ${provider}, then test again.`],
      limit: [`${provider} says this key reached its limit.`, "Try again later."],
      unreachable: [`${provider} did not answer.`, "Check your connection, then test again."],
      "no-storage": ["This browser can't keep a key.", "Private windows often can't. Use a normal window."],
      "not-sent": ["PanelSummary did not answer.", "Your key was not sent. Check your connection, then test again."],
      "not-saved": ["The key works, but it is not saved.", "PanelSummary did not answer. Check your connection, then test again."],
    } satisfies Record<KeySaid, [title: string, next: string]>,
    lives: {
      title: "Where your key lives",
      where: `Your key stays in this browser. It is never sent to PanelSummary's server. When your manga draws, this page talks to ${provider} directly. You can check this in the browser's network tab.`,
      only: "Saved in this browser only.",
      again: "On a new phone or computer, add it again. Signing out removes it.",
      remove: "Remove key from this browser",
      removed: "The key is gone from this browser.",
      notRemoved: ["The key could not be removed.", `Try again. To be sure, delete the key at ${provider}.`],
    },
  }) as const;

/** The words of a stop on the person's own key: what happened, what to do, and what the press says. The server's sentences for the same stops are in own_key_run.py (OWN_KEY_STOPS). */
export interface OwnKeyStopWords {
  title: string;
  next: string;
  press: string;
}

/** A manga that a person draws with a model key of their own. `label` is the model by its name (lib/ownKey/pairs.ts). */
export const ownKeyDrawing = (provider: string, label: string) => {
  const KEEP = "Keep drawing";
  const stay = (drawn: number) => (drawn > 0 ? "The pages drawn so far stay." : "");
  const and = (...sentences: string[]) => sentences.filter(Boolean).join(" ");
  const bills = (r: Range) => `Your provider bills you about ${moneyRange(r).replace(/^about /, "")}.`;
  return {
    estimate: {
      title: `Draws with your own key (${label}).`,
      bills,
      pages: (r: Range) => `About ${roundRange(r, "manga pages", "manga page")}.`,
      time: (first: Range, all: Range) => `Page 1 in ${minutesRange(first)}, all pages in ${minutesRange(all)}.`,
      foot: "Estimates, not a bill.",
      data: (mb: number) => `Drawing uses about ${mb.toLocaleString()} MB of your internet connection.`,
    },
    who: `My own key, ${label}`,
    here: { title: "Keep this tab open.", line: "Your key draws from this browser." },
    calls: `Calls to ${provider}:`,
    cost: "your cost so far about",
    /** Only its length matters: it holds the place of the next part's estimate, and is never read. */
    nextHold: `Draws with your own key (${label}). Your provider bills you about $0.33 to $0.87. About 12 to 17 manga pages. Estimates, not a bill. Drawing uses about 100 MB of your internet connection.`,
    soFar: (cost: string) => `Your cost so far is about ${cost}.`,
    elsewhere: { title: "This manga draws with the key in another browser.", line: "Keep that tab open." },
    noKey: "There is no key in this browser.",
    addKey: "Add my key",
    checkKey: "Check my key",
    keep: KEEP,
    keepOwn: "Keep drawing with my key",
    retryOwn: "Retry with my key",
    tryAgainOwn: "Try again with my key",
    redrawOwn: "Draw again with my key",
    drawOwn: "Draw with my own key",
    /** Beside Draw this page again, and Retry failed pages. */
    redraw: "Your provider bills you about $0.01.",
    eachPage: "Your provider bills you for each page it draws.",
    /** A finished manga. The cost is the least that it was: a call that broke off may have cost more. */
    result: (cost: string) => `Your cost was about ${cost}. The bill of ${provider} can be a little higher.`,
    /** Under "Keep drawing" after a pause: why it paused. */
    why: "Your key draws from this browser, so drawing pauses when the tab closes. Keep it open this time.",
    notConnected: "This browser could not connect to PanelSummary, so nothing was started. Try again in a moment.",
    noAnswer: "PanelSummary did not answer, so nothing was started. Check your connection, then try again.",
    signedOut: "You are not signed in here any more, so nothing was started.",
    stopped(code: OwnKeyStop, drawn: number, total: number): OwnKeyStopWords {
      switch (code) {
        case "OWN_KEY_AWAY":
          return { title: "Paused while you were away.", next: total > 0 ? `${drawn.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? "page is" : "pages are"} drawn.` : "", press: KEEP };
        case "OWN_KEY_WRONG":
          return { title: `${provider} said your key is wrong.`, next: stay(drawn), press: "Check my key" };
        case "OWN_KEY_NO_CREDIT":
          return { title: `Your ${provider} account has no credit left.`, next: `Add credit at ${provider}, then keep drawing.`, press: KEEP };
        case "OWN_KEY_LIMIT":
          return { title: `Your ${provider} key reached its limit.`, next: and(stay(drawn), "Try again later."), press: KEEP };
        case "OWN_KEY_UNAVAILABLE":
          return { title: `${provider} did not answer.`, next: stay(drawn), press: KEEP };
        case "OWN_KEY_BAD_ANSWER":
          return { title: `The answers from ${provider} could not be used.`, next: "Try again later.", press: KEEP };
        case "OWN_KEY_CLOSED":
          return { title: "PanelSummary stopped drawing with your own key.", next: and(stay(drawn), "Try again later."), press: KEEP };
      }
    },
  };
};
/** The way back to PanelSummary's key: beside the own key's button, and where there is no key in this browser. */
export const WITH_OURS = {
  free: { keep: "Keep drawing with free pages", retry: "Retry with free pages", draw: "Draw with free pages" },
  owner: { keep: "Keep drawing with PanelSummary's key", retry: "Retry with PanelSummary's key", draw: "Draw with PanelSummary's key" },
} as const;
/** The words for the model that is there. */
export const OWN_KEY = ownKeyDrawing(PAIRS["minimax-flash"].provider, PAIRS["minimax-flash"].label);
/** The estimate of the next part on the person's own key, in one paragraph. */
export function ownEstimateLine(p: Pick<Preflight, "own_key" | "estimated_manga_pages">): string {
  const o = p.own_key;
  return [OWN_KEY.estimate.title, o ? OWN_KEY.estimate.bills({ low: o.low_usd, high: o.high_usd }) : "", OWN_KEY.estimate.pages(p.estimated_manga_pages), OWN_KEY.estimate.foot, o ? OWN_KEY.estimate.data(o.data_mb) : ""].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// The Privacy page (/privacy), linked from the rail foot and from Settings, About. Every sentence must stay true of the
// code: a change to what is kept, sent or shown changes these words and the date in PRIVACY_UPDATED.
// ---------------------------------------------------------------------------

/** A run of words in a paragraph of the Privacy page, or a link. */
export type PrivacyPart = string | { link: string; href: string };
export interface PrivacySection {
  /** The id of the section's heading. */
  id: string;
  title: string;
  paragraphs: readonly (readonly PrivacyPart[])[];
}

/** The name of the link to /privacy, in the rail foot and in Settings, About. */
export const PRIVACY_LINK = "Privacy";
export const PRIVACY_TITLE = "Privacy";
export const PRIVACY_UPDATED = "Last updated 25 December 2026.";
export const GOOGLE_USER_DATA_POLICY_URL = "https://developers.google.com/terms/api-services-user-data-policy";
export const ISSUES_URL = `${GITHUB_URL}/issues`;

export const PRIVACY_SECTIONS: readonly PrivacySection[] = [
  {
    id: "who",
    title: "Who runs this",
    paragraphs: [["PanelSummary is a small project run by one person. Its code is public on ", { link: "GitHub", href: GITHUB_URL }, "."]],
  },
  {
    id: "google",
    title: "What we get when you sign in with Google",
    paragraphs: [
      [
        "We ask Google only for your basic profile and email address: not your contacts, not your Drive, not your Gmail. From Google's answer we keep four things: your name, email address, profile photo address and Google account id.",
      ],
      [
        "We use them only to sign you in, to show you your account, to suggest your first handle, to know who owns which books and who runs the site, and to count your free pages and the manga you start in a day, so that deleting an account does not start these counts again. We may also write to your email address if your account, your books or a model key of yours could be in danger, and for nothing else. Other people see only your handle, next to your public books, and next to a private one when they have a secret link to it. Both show the title and the author that stand on the PDF's pages. A public book also shows its length, the names of all its sections, when it was added and drawn, and short notes on what the book says, also on points that the manga leaves out. What people with a secret link see is under \"Share links\" below. We try to make your first handle from your name, and you can change it in Settings. The site does not show your photo. We never sell your data or share it with anyone for ads, and there are no ads.",
      ],
      [
        "PanelSummary's use of information received from Google APIs adheres to the ",
        { link: "Google API Services User Data Policy", href: GOOGLE_USER_DATA_POLICY_URL },
        ", including the Limited Use requirements.",
      ],
    ],
  },
  {
    id: "keep",
    title: "What we keep about you",
    paragraphs: [
      [
        "Your account: your name, email address, photo address and Google account id; your handle and when you last changed it; whether you are the site owner or a member; whether your new manga start public or private; whether you have seen the welcome step; how many free pages you used, the last day you added books and how many you added that day; and when the account was made. Each sign-in refreshes your email and photo address from Google. Your account stays until you delete it.",
      ],
      [
        "Your sessions, one for each time you sign in. A session holds your account id, when it started, about when you were last here, and when it ends: about 30 days after your last visit, or when you sign out in that browser. Then it is deleted. We store only a hash of the sign-in cookie, never the cookie itself. While you sign in, we also keep a short record of that sign-in, for about 10 minutes.",
      ],
      [
        "Your books, if you make manga: the PDFs you upload and their file names, the text read from them, the reading notes, plans and manga pages made from them, and a record of each reading and each drawing: who started it and when, and for a drawing also whether it used free pages or a key of your own, which model was used and what it cost. We also store pictures of your PDF's pages with the book, and they go with it.",
      ],
      [
        "The manga you saved, and when. Nobody else sees that list. When someone else's manga becomes private or hidden, your list does not show it until it is public again. When it is removed, or you take it off your list, we delete that you saved it.",
      ],
      [
        "Public manga can be read by anyone and show in the feed with your handle. Private ones only by their maker, the site owner and, if the maker makes a secret link, everybody who has that link (see \"Share links\" below). A book that you add is public, unless you chose in Settings that new manga start private, but other people see it only once its first page is drawn. Until then only you and the site owner see it. You can make it private on its page. The PDF itself can be opened only by you and the site owner, never with a link. Only the PDF of the site's own sample is open to everyone.",
      ],
      [
        "If someone reports a manga we keep the reason and the note, and when the first and the last report of it came, not who sent it. Only the site owner sees that. A report on a private manga also tells the site owner that there is, or was, a secret link to it, because others can't report it without one. The report is deleted when the manga is removed.",
      ],
      [
        "The site owner can hide a manga. Then only its maker and the site owner see it. If you remove a manga of yours while it is hidden, your account keeps a fingerprint of its PDF, a code made from the file, so that the same PDF starts hidden when you add it again. The site owner can end that. The fingerprint is deleted with your account.",
      ],
      [
        "On a day you start a manga on free pages or on a key of your own, go on with one or have a page of one drawn again, we also keep a one-way code made from your Google account id, with that date and how often you did so. A start that was refused can leave this record too. It stays when you delete your account, so that a new account does not get more that day. It is deleted after two days at the most.",
      ],
      [
        "For each day we also keep how much we set aside for each free manga and how much it cost us, by the manga's number, not by your name. This list stays when the manga or the account is deleted.",
      ],
    ],
  },
  {
    // The code that each sentence stands on: components/share (who can share, what the menu does), components/reader/SourceDrawer.tsx, lib/shareTags.ts, middleware.ts, and of
    // backend/app access.py (opened_by, only_by_link), api/library.py and api/editions.py (_NOT_BY_LINK: what a link does not tell), links.py, cards.py and deletion.py. The
    // descriptions in the drawings: packages/manga-render/src/render.ts (desc, aria-label). That all links can be ended is in docs/v0.4/STEP4-GO-LIVE.md.
    id: "share",
    title: "Share links",
    paragraphs: [
      [
        "A public manga has a link that anybody can share, not only its maker. Everyone can open it, without an account. It opens the part of the manga that was shared, at its start or at one page, and everybody can read on from there. Search engines may find and list it.",
      ],
      [
        "For a private manga of yours you can make a secret link. There is none until you press the button for it. Everybody who has the link can read the manga, without an account, and can pass the link on. It opens the part of the manga that you shared, as that part is when somebody opens it. But whoever has the link can get at the whole manga with it: also at its other parts, at earlier versions, and at pages and parts that you draw later.",
      ],
      [
        "People with the link see the pages, the title, the author and your handle, the names of the sections that the manga has pages for, and under \"Sources\" the lines of each page and short notes on what it tells or was meant to tell. Each page also holds a short description of its pictures, for people who can't see them. They never see the PDF, or the rest of our notes on the book, such as our summary of it and what the manga leaves out.",
      ],
      [
        "The manga still does not show in the feed. We keep no list of who opened the link. But the browsers that opened it have its address in their history. What our logs hold is described below.",
      ],
      [
        "A secret link works until you turn it off, remove the manga or delete your account. It also ends when you make the manga public and then private again. In between, while the manga is public, the link still opens it, as its public link does. The site owner can make a public manga private too, and that ends its secret link as well. While the site owner hides a manga, its links don't open it for others; when it is shown again, they work again. When we have to put back a backup or an older version of the site, we end all secret links, and we may do so when some of them may have got out.",
      ],
      [
        "A link that has ended never opens anything again. You can make a new one for the same manga, with another address. But what somebody has already seen may still be on their screen, or in a copy that they made, and a search engine can keep what it took of a manga while it was public. We can't take that back.",
      ],
      [
        "Most chat apps and sites fetch a preview from us as soon as somebody sends or posts a link there: a picture and a few words. The preview shows the page that was shared, or page 1 of the part that was shared, with the title and the author that stand on the PDF's pages, the handle of the manga's maker and the number of pages. The preview of a secret link shows the same, always with page 1 of the part. So when you send a secret link, that app or site gets that page and the title of your private manga, and the link, which opens the rest. It can keep its own copy of the link and of the preview. We can't take that copy back, not even when the link is off, the manga is private or your account is deleted.",
      ],
      [
        "We keep the secret link and the preview pictures on our server, with the manga. The link is deleted when it ends. The pictures are deleted when the manga is removed, or earlier to make room.",
      ],
      [
        `${SHARE.whatsapp}, ${SHARE.x}, ${SHARE.telegram} and ${SHARE.email} in the share menu are only links. Nothing of those services is part of our pages, and they learn nothing before you press one. When you press one, your browser hands it the title and the link, a secret link too. "${SHARE.more}" hands the title and the link to the share menu of your device.`,
      ],
      [
        "The page of a secret link does not tell the site that you go to next where you come from, and it asks search engines not to list it.",
      ],
    ],
  },
  {
    id: "cookies",
    title: "Cookies and your browser",
    paragraphs: [
      [
        `We set two cookies, only to sign you in. __Host-ps_session keeps you signed in for 30 days, and each visit renews it. __Host-ps_flow is set when you press ${SIGN_IN.button} and lasts 10 minutes: it checks that the sign-in that comes back is yours. Scripts on the page cannot read either cookie.`,
      ],
      ["There are no tracking or analytics cookies, and no analytics or ads scripts."],
      [
        "Your browser also keeps a few things in its own storage, on your device: your theme, how the reader shows pages, the last page you read in each manga, whether you were last here signed in and could make manga, and what kind of shelf and book page you saw last (both so that the page does not jump while it loads), whether this browser has seen books on your shelf before, whether this browser has shown you the short film about how the site works, or need not show it because you have signed in here (it does not note which of the two), whether you want to review the plan before drawing, and whose key draws your manga, ours or your own, once you chose these in Settings. The last two go to the server when a drawing starts. When you read on in a manga, the number of that page is part of the address your browser asks for. The others stay on your device. When you sign out or delete your account, your browser forgets whether you were signed in and what kind of shelf and book page you saw last, and goes back to our key for drawing. All the rest stays there, until you clear this site's data in your browser.",
      ],
      [
        "If you press Save and then sign in, your browser remembers that one manga, so that it can be saved when you come back. That works for 10 minutes. Your browser forgets the manga when you are back on this site, or else when you close the tab.",
      ],
      [
        "If you add a model key of your own, your browser keeps that too, in a store of its own (IndexedDB). It is not one of the things that stay when you sign out or delete your account: see \"Your own model key\" below. If it can't be removed then, this tab notes that until the next page has told you.",
      ],
    ],
  },
  {
    id: "others",
    title: "Who else sees data",
    paragraphs: [
      ["Google, when you sign in: your browser goes to Google's sign-in page, and our server then asks Google who you are."],
      [
        "MiniMax, the AI model service that reads a book and plans its manga pages. Nothing of a book goes to MiniMax until you press Generate. When you make a manga, MiniMax gets the text of your book and pictures of its drawn pages. Our server sends them, or your own browser when the manga draws with a key of your own (see \"Your own model key\" below). We never send it your name, email address or anything else from your Google account. But it gets what is written in the PDF, with the title and author: if your name is in there, MiniMax gets it. When you draw only a part, it gets that part, and sometimes some text just before and after it. When you continue a book, it also gets its notes from the part before. We can't delete what MiniMax has already received.",
      ],
      ["The chat app or the site where somebody sends or posts a link to a manga: it gets the link and a preview of the manga (see \"Share links\" above)."],
      ["No other outside service is part of the app. Its fonts and pictures come from this site, and it loads no scripts from anywhere else."],
    ],
  },
  {
    // The code that each sentence stands on: lib/ownKey (keyStore, relayTab, testKey), lib/keyStayed.ts, lib/csp.ts, backend/app/relay.py and backend/app/jobs/own_key_run.py.
    id: "own-key",
    title: "Your own model key",
    paragraphs: [
      [
        "When the site lets you draw with a MiniMax key of your own, you add it in Settings. The key is kept only in this browser, for your account. It is never sent to our server, so it is not in our database, logs or backups. Our server learns that an open tab has a key, for which model and, while a manga draws with it, what MiniMax answers.",
      ],
      [
        "When you press Test key, your browser sends MiniMax the key and one short question, \"Say hello.\", and nothing of a book. When a manga draws with your key, our server sends the text and pictures of each step to your open tab, and your browser sends them to MiniMax with your key. The answers come back to our server the same way. Your browser talks to MiniMax directly only for these two. MiniMax sees them as calls from your own account. It also sees your IP address, the name of your browser and that the call comes from this site.",
      ],
      [
        "Of a manga that draws with your key we keep the same as of any other: the reading notes, the plan, the pages and the record of its drawing. That record says for each step which model was used, how many requests it took, how much went out and came back (in tokens) and what that cost you at the least. It never has the key.",
      ],
      [
        "The key is removed from this browser when you press \"Remove key from this browser\" in Settings, when you sign out in it, and when you delete your account in it. Each of these removes every model key that this site keeps in the browser. When your sign-in runs out by itself, the key stays. If a key can't be removed, the site tells you. The browser may keep old data in files of its own for a while: to end a key for certain, delete it at MiniMax.",
      ],
      [
        "No script from another address runs on our pages. But a browser extension that can read pages can read what you type into them, and so a key too.",
      ],
    ],
  },
  {
    id: "logs",
    title: "Server logs and backups",
    paragraphs: [
      [
        "The web server's log and the app's own log hold IP addresses and the pages asked for. They leave out the address of a secret link and of its preview picture. One exception: when a browser or a program sends something broken or much too large, the web server's log keeps the whole address, also that of a secret link. The web server's log also holds the browser name and the page or site that somebody came from, and the app's log notes each sign-in and each account deletion by account id, each report of a manga and its reason, each time the site owner hides a manga or shows it again, by the manga's number, and the steps of each reading and each drawing by its number. Both are kept for 14 days. So for 14 days the logs can show which IP address read or reported which manga, and when, also with a secret link. Nightly backups of the database and the stored files are kept for 7 days, on the same server. Before some large changes of the site we also make a backup by hand, and keep it until about two weeks after that change. All these backups hold the secret links of that moment too. Logs and backups are not sent anywhere else.",
      ],
    ],
  },
  {
    id: "delete",
    title: "Deleting your account",
    paragraphs: [
      [
        `In Settings, under ${ACCOUNT.accountTitle}, press "${ACCOUNT.deleteButton}" and type your handle to confirm. If you added a model key of your own, it is removed from this browser first. Then this deletes at once your account, the list of manga you saved and all your sessions (you are signed out everywhere). Every link to your manga stops working, and the preview pictures that we kept for these links are deleted. Books that MiniMax has made no reading notes for are deleted too, with their PDF file, unless another book we hold uses the very same file. All your books leave the lists of the people who saved them, and reports about them are deleted. Reports that you sent stay: they do not say who sent them.`,
      ],
      [
        "Books that MiniMax has read and made reading notes for stay, private ones too, with no owner. We keep the PDF file as you uploaded it, its text, the reading notes, the plans, the drawn pages, and technical records of that work, such as which model was used, what it cost and when. Your account and the name of the file you uploaded are removed from them, but anything written inside the PDF is still there. Nobody can open these books on the site. With each of these books we also note the date it was taken off your account. We keep them because reading and drawing a book costs money, and we may use that work again if someone adds the same PDF. The site does not do that yet.",
      ],
      [
        "You can also remove one book, from its page. The same happens to it: if MiniMax has read it and made reading notes for it, it stays with no owner; if not, it is deleted.",
      ],
      [
        "If you used free pages, we also keep a one-way code made from your Google account id, with the number of pages you used, so that a new account with the same Google account does not get new free pages. The code can't be turned back into the id. The record of a day on which you started a manga stays for up to two days, and what each free manga cost us stays in the list of its day. Both are described above.",
      ],
      [
        "Backups made before that still hold all of it: a nightly one for up to 7 days, one made by hand before a large change of the site until about two weeks after that change. Server logs stay for up to 14 days. The site owner's account can't be deleted there, and neither can an account that holds the site's sample book. What a chat app or a site has kept of a link stays there: we can't delete that.",
      ],
    ],
  },
  {
    id: "questions",
    title: "Questions",
    paragraphs: [["Open an issue at ", { link: "github.com/Legend101Zz/PanelSummary/issues", href: ISSUES_URL }, ". Issues are public, so do not post private details or a secret link there."]],
  },
  {
    id: "changes",
    title: "Changes",
    paragraphs: [["If this page changes, the date at the top changes."]],
  },
];
