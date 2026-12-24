import { describe, expect, it, vi } from "vitest";
import { ApiError, type BookStatus, type EditionStatus, type Lane } from "@/lib/api";
import { spineColour, spineWord, waitsInLine, type ShelfBook, type ShelfEdition } from "./spine";
import {
  RESUME_GUARD_MS,
  actionKey,
  coverColour,
  hasResume,
  nextResumeSince,
  RESUME_AGAIN,
  NO_KEY_HERE,
  againLine,
  goesOn,
  resumeArmed,
  RESUME_MARK_MS,
  resumePress,
  resumeTarget,
  flightPath,
  focusDelay,
  isHeldActivation,
  pickupTimings,
  readHref,
  resumeAndOpen,
  resumeTooSoon,
  actionsFor,
  visitorActions,
  volumeActions,
  volumeLine,
} from "./pickup";

function edition(status: EditionStatus, page_total: number, pages_accepted: number, over: Partial<ShelfEdition> = {}): ShelfEdition {
  return { id: "e1", status, page_total, pages_accepted, ...over };
}

function book(over: Partial<ShelfBook> = {}, ed: ShelfEdition | null = null): ShelfBook {
  return {
    id: "b1",
    title: "Four Tales",
    author: "Hans Christian Andersen",
    status: "parsed" as BookStatus,
    error: null,
    page_count: 100,
    word_count: 20000,
    section_count: 4,
    parser: "pymupdf",
    parse_job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
    latest_edition: ed,
    ...over,
  };
}

const FINISHED = book({ id: "four" }, edition("complete", 18, 18));
const SHORT = book({ id: "prince", title: "The Happy Prince and Other Tales" }, edition("completed_with_failures", 8, 6));
// page 1 known drawn (the shelf read it from the running edition's pages)
const DRAWING = book({ id: "self", title: "Self-Reliance", author: "Ralph Waldo Emerson" }, edition("drawing", 38, 12, { page_one_ready: true }));
// 12 pages drawn, but not page 1 (four pages draw at once; page 1 may be late, or it failed)
const DRAWING_P1_LATE = book({ id: "self" }, edition("drawing", 38, 12, { page_one_ready: false }));
// pages drawn, page 1 unknown: never claim it
const DRAWING_P1_UNKNOWN = book({ id: "self" }, edition("drawing", 38, 12));
const DRAWING_NONE = book({ id: "self" }, edition("drawing", 38, 0));
const PLANNING = book({ id: "self" }, edition("planning", 0, 0));
const CANCELLED = book({ id: "prince" }, edition("cancelled", 56, 13));
const CANCELLED_P1 = book({ id: "prince" }, edition("cancelled", 56, 13, { page_one_ready: true }));
const CANCELLED_NONE = book({ id: "prince" }, edition("cancelled", 56, 0));
const PROVIDER = book({ id: "prince" }, edition("failed", 56, 13, { provider_stop: { code: "PROVIDER_LIMIT" } }));
const UNREADABLE = book({ id: "scan", title: "jataka-tales-scan.pdf", author: "", status: "failed" });
const NOT_DRAWN = book({ id: "civil", title: "On the Duty of Civil Disobedience" });
const PLAN = book({ id: "civil" }, edition("awaiting_plan_review", 12, 0));
const READING = book({ id: "civil", status: "parsing" });

describe("pickupTimings", () => {
  it("the flight out is 540 ms, back 420 ms, the shelf dims over 200 ms, the actions wait 320 ms; no plain fade", () => {
    expect(pickupTimings(false)).toEqual({ out: 540, back: 420, dim: 200, actionsDelay: 320, fade: 0 });
    expect(pickupTimings(false).out).toBe(540);
    expect(pickupTimings(false).back).toBe(420);
  });

  it("with reduced motion there is no flight, only a 180 ms fade", () => {
    const t = pickupTimings(true);
    expect(t.fade).toBe(180);
    expect(t.out).toBe(0);
    expect(t).toEqual({ out: 0, back: 0, dim: 0, actionsDelay: 0, fade: 180 });
  });

  it("focus moves to the first action when the cover lands (B10: 560 ms, 200 ms with reduced motion)", () => {
    expect(focusDelay(pickupTimings(false))).toBe(560);
    expect(focusDelay(pickupTimings(true))).toBe(200);
  });
});

describe("flightPath", () => {
  const cover = { l: 584, t: 250, w: 272, h: 408 };
  const slot = { l: 100, t: 600, w: 72, h: 270 };

  it("starts on the spine, turned away: moved and scaled onto the slot, rotateY(-72deg)", () => {
    const { from } = flightPath(cover, slot);
    expect(from).toContain("translate(-484px, 350px)");
    expect(from).toContain("scale(0.662)");
    expect(from).toContain("perspective(900px) rotateY(-72deg)");
  });

  it("halfway: 40 % of the way, 48 px higher, half turned", () => {
    const { mid } = flightPath(cover, slot);
    expect(mid).toContain("translate(-193.6px, 92px)");
    // 0.55 + 0.45 x (270 / 408)
    expect(mid).toContain("scale(0.848)");
    expect(mid).toContain("rotateY(-34deg)");
  });

  it("is the same path either way (put back plays it in reverse)", () => {
    expect(flightPath(cover, slot)).toEqual(flightPath({ ...cover }, { ...slot }));
  });

  it("a cover with no height does not divide by zero", () => {
    const { from } = flightPath({ l: 0, t: 0, w: 0, h: 0 }, slot);
    expect(from).not.toMatch(/NaN|Infinity/);
  });
});

describe("readHref", () => {
  it("is the reader link of the test hooks: /books/{id}/read?edition=&page=", () => {
    expect(readHref(FINISHED, 1)).toBe("/books/four/read?edition=e1&page=1");
  });
});

describe("volumeActions with a saved place", () => {
  const EIGHT = book({ id: "four" }, edition("complete", 8, 8));
  const today = volumeActions(EIGHT);

  it("no saved place: exactly today's actions", () => {
    expect(volumeActions(EIGHT)).toEqual([
      { label: "Read", kind: "primary", href: "/books/four/read?edition=e1&page=1" },
      { label: "Book page", kind: "secondary", href: "/books/four" },
    ]);
    expect(volumeActions(EIGHT, null)).toEqual(today);
    expect(volumeActions(EIGHT, undefined)).toEqual(today);
  });

  it("saved page 5 of 8: Continue from page 5, then Start from page 1, then Book page", () => {
    expect(volumeActions(EIGHT, 5)).toEqual([
      { label: "Continue from page 5", kind: "primary", href: "/books/four/read?edition=e1&page=5" },
      { label: "Start from page 1", kind: "secondary", href: "/books/four/read?edition=e1&page=1" },
      { label: "Book page", kind: "secondary", href: "/books/four" },
    ]);
  });

  it("the first and the last page of the book count as a saved place (2 and 8 of 8)", () => {
    expect(volumeActions(EIGHT, 2)[0]).toMatchObject({ label: "Continue from page 2" });
    expect(volumeActions(EIGHT, 8)[0]).toMatchObject({ label: "Continue from page 8", href: "/books/four/read?edition=e1&page=8" });
  });

  it.each([1, 0, 9, Number.NaN, -3, 2.5, Infinity])("a saved page of %s is no place: today's actions", (n) => {
    expect(volumeActions(EIGHT, n)).toEqual(today);
  });

  it("a finished volume that is short of pages uses the edition's page total", () => {
    expect(volumeActions(SHORT, 6)[0]).toMatchObject({ label: "Continue from page 6" });
    expect(volumeActions(SHORT, 9)).toEqual(volumeActions(SHORT));
  });

  it("drawing and stopped volumes ignore the saved page", () => {
    for (const b of [DRAWING, DRAWING_NONE, PLANNING, CANCELLED, CANCELLED_P1, CANCELLED_NONE, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING]) {
      expect(volumeActions(b, 5)).toEqual(volumeActions(b));
    }
  });

  it("stopped, page 1 not known drawn: Read the drawn pages goes to the book page", () => {
    expect(volumeActions(CANCELLED).map((a) => [a.label, a.href])).toEqual([
      ["Resume drawing", undefined],
      ["Read the drawn pages", "/books/prince"],
    ]);
    expect(volumeActions(PROVIDER)[1].href).toBe("/books/prince");
  });
});

describe("volumeActions", () => {
  const labels = (b: ShelfBook) => volumeActions(b).map((a) => a.label);

  it.each([
    ["finished", FINISHED, ["Read", "Book page"]],
    ["finished with pages missing", SHORT, ["Read", "Book page"]],
    ["drawing, page 1 drawn", DRAWING, ["See progress", "Read page 1"]],
    ["drawing, nothing drawn yet", DRAWING_NONE, ["See progress"]],
    ["drawing, pages drawn but not page 1", DRAWING_P1_LATE, ["See progress"]],
    ["drawing, page 1 not known", DRAWING_P1_UNKNOWN, ["See progress"]],
    ["planning", PLANNING, ["See progress"]],
    ["stopped by the reader", CANCELLED, ["Resume drawing", "Read the drawn pages"]],
    ["stopped before any page", CANCELLED_NONE, ["Resume drawing"]],
    ["stopped by the provider", PROVIDER, ["Resume drawing", "Read the drawn pages"]],
    ["couldn't read the PDF", UNREADABLE, ["Choose another PDF"]],
    ["not drawn yet", NOT_DRAWN, ["Start drawing"]],
    ["plan ready to review", PLAN, ["Review the plan"]],
    ["reading the PDF", READING, ["Book page"]],
  ])("%s: %j, in order", (_name, b, expected) => {
    expect(labels(b)).toEqual(expected);
  });

  it.each([FINISHED, SHORT, DRAWING, DRAWING_NONE, PLANNING, CANCELLED, CANCELLED_NONE, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING])(
    "exactly one primary, and it comes first (%#)",
    (b) => {
      const acts = volumeActions(b);
      expect(acts.filter((a) => a.kind === "primary")).toHaveLength(1);
      expect(acts[0].kind).toBe("primary");
    },
  );

  it("Put back is never in the list: the dialog always adds it", () => {
    for (const b of [FINISHED, DRAWING, CANCELLED, UNREADABLE, NOT_DRAWN]) expect(labels(b)).not.toContain("Put back");
  });

  it("finished: Read opens the reader on page 1, Book page the book", () => {
    expect(volumeActions(FINISHED)).toEqual([
      { label: "Read", kind: "primary", href: "/books/four/read?edition=e1&page=1" },
      { label: "Book page", kind: "secondary", href: "/books/four" },
    ]);
  });

  it("drawing: See progress opens the book page, Read page 1 the reader", () => {
    expect(volumeActions(DRAWING)).toEqual([
      { label: "See progress", kind: "primary", href: "/books/self" },
      { label: "Read page 1", kind: "secondary", href: "/books/self/read?edition=e1&page=1" },
    ]);
  });

  it("stopped: Resume drawing is an action (no link); the drawn pages open in the reader only when page 1 is known drawn, else the book page", () => {
    const [resume, read] = volumeActions(CANCELLED);
    expect(resume).toEqual({ label: "Resume drawing", kind: "primary", action: "resume" });
    expect(resume.href).toBeUndefined();
    // the shelf does not read a stopped edition's pages: it cannot say page 1 is drawn, so the reader is not offered
    expect(read).toEqual({ label: "Read the drawn pages", kind: "secondary", href: "/books/prince" });
    expect(volumeActions(PROVIDER)[0].action).toBe("resume");
    // page 1 known drawn: the reader, as before
    expect(volumeActions(CANCELLED_P1)[1]).toEqual({ label: "Read the drawn pages", kind: "secondary", href: "/books/prince/read?edition=e1&page=1" });
  });

  it("couldn't read: choose another PDF on the upload page; not drawn: the book page", () => {
    expect(volumeActions(UNREADABLE)).toEqual([{ label: "Choose another PDF", kind: "primary", href: "/upload" }]);
    expect(volumeActions(NOT_DRAWN)).toEqual([{ label: "Start drawing", kind: "primary", href: "/books/civil" }]);
    expect(volumeActions(PLAN)).toEqual([{ label: "Review the plan", kind: "primary", href: "/books/civil" }]);
    expect(volumeActions(READING)).toEqual([{ label: "Book page", kind: "primary", href: "/books/civil" }]);
  });
});

describe("volumeLine", () => {
  it("drawing: the count, then page 1 only when page 1 itself is drawn", () => {
    expect(volumeLine(DRAWING)).toBe("12 of 38 pages drawn. Page 1 is ready.");
    expect(volumeLine(DRAWING_NONE)).toBe("0 of 38 pages drawn.");
    expect(volumeLine(DRAWING_P1_LATE)).toBe("12 of 38 pages drawn.");
    expect(volumeLine(DRAWING_P1_UNKNOWN)).toBe("12 of 38 pages drawn.");
  });

  it("drawing before the plan has pages: what it is doing", () => {
    expect(volumeLine(PLANNING)).toBe("Planning the pages.");
    expect(volumeLine(book({}, edition("queued", 0, 0)))).toBe("Waiting to start.");
    expect(volumeLine(book({}, edition("understanding", 0, 0)))).toBe("Reading the book.");
  });

  it("getting ready never counts pages it does not have; a resumed run waiting to start keeps its count", () => {
    expect(volumeLine(book({}, edition("drawing", 0, 0)))).toBe("Getting ready to draw.");
    expect(volumeLine(book({}, edition("queued", 56, 13)))).toBe("Waiting to start. 13 of 56 pages drawn.");
    for (const b of [PLANNING, book({}, edition("drawing", 0, 0)), book({}, edition("queued", 0, 0))]) expect(volumeLine(b)).not.toMatch(/of 0|0 pages/);
  });

  it("stopped by the provider: the frame's words for a used-up plan", () => {
    expect(volumeLine(PROVIDER)).toBe("The MiniMax plan ran out. 13 of 56 pages drawn.");
  });

  it("stopped by the provider: a refused key says so; any other code is neutral (it may not be MiniMax's fault)", () => {
    expect(volumeLine(book({}, edition("failed", 56, 13, { provider_stop: { code: "PROVIDER_AUTH" } })))).toBe("MiniMax refused the key. 13 of 56 pages drawn.");
    expect(volumeLine(book({}, edition("failed", 56, 13, { provider_stop: { code: "PROVIDER_DOWN" } })))).toBe("Drawing stopped. 13 of 56 pages drawn.");
    expect(volumeLine(book({}, edition("failed", 56, 13, { provider_stop: { code: "SOMETHING_NEW" } })))).toBe("Drawing stopped. 13 of 56 pages drawn.");
    expect(volumeLine(book({}, edition("failed", 56, 13)))).toBe("Drawing stopped with an error. 13 of 56 pages drawn.");
  });

  it("stopped by the reader", () => {
    expect(volumeLine(CANCELLED)).toBe("You stopped drawing. 13 of 56 pages drawn.");
    expect(volumeLine(book({}, edition("cancelled", 0, 0)))).toBe("You stopped drawing. No pages drawn yet.");
  });

  it("couldn't read the PDF: the server's own reason", () => {
    const why = (error: string | null) => volumeLine({ ...UNREADABLE, error });
    for (const reason of [
      "This PDF is locked with a password. Upload one without a password.",
      "We could not read this PDF. It may be damaged.",
      "This PDF is too heavy to read. Try a smaller or simpler one.",
      "This PDF has too many pages. We can read up to 3,000.",
      "We could not read this PDF right now. Upload it again in a few minutes.",
    ]) {
      expect(why(reason)).toBe(reason);
    }
    // only a PDF with no text gets the advice about text
    expect(why("The PDF has no extractable text.")).toBe("The PDF has no extractable text. Use a PDF with selectable text.");
    expect(why("The PDF has no extractable body text.")).toBe("The PDF has no extractable body text. Use a PDF with selectable text.");
    for (const none of [null, "", "  "]) expect(why(none)).toBe("This PDF could not be read.");
  });

  it("not drawn yet", () => {
    expect(volumeLine(NOT_DRAWN)).toBe("Added. No pages drawn yet.");
    expect(volumeLine(PLAN)).toBe("The plan is ready to review. No pages drawn yet.");
    expect(volumeLine(READING)).toBe("Reading the PDF. No pages drawn yet.");
  });

  it("finished: no line; finished with pages missing says how many", () => {
    expect(volumeLine(FINISHED)).toBe("");
    expect(volumeLine(book({}, edition("completed_with_failures", 8, 8)))).toBe("");
    expect(volumeLine(SHORT)).toBe("6 of 8 pages drawn. 2 could not be drawn.");
    expect(volumeLine(book({}, edition("completed_with_failures", 8, 7)))).toBe("7 of 8 pages drawn. 1 could not be drawn.");
  });
});

describe("coverColour", () => {
  it("is the spine colour, never orange: a drawing volume is sun, not drawn is white, couldn't read is cream", () => {
    expect(coverColour(FINISHED)).toBe(spineColour("four"));
    expect(coverColour(CANCELLED)).toBe(spineColour("prince"));
    expect(coverColour(DRAWING)).toBe("sun");
    expect(coverColour(NOT_DRAWN)).toBe("blank");
    expect(coverColour(UNREADABLE)).toBe("cream");
  });
});

describe("a volume that was drawn on the person's own key", () => {
  const SAVED = { saved: true, tested_at: "2026-12-20T10:00:00Z" };
  const yes = { can_start: true, code: null, message: null, resets_at: null };
  const own = (code: string | null, over: Partial<ShelfEdition> = {}) => book({ id: "prince" }, edition(code ? "failed" : "cancelled", 5, 2, { provider_stop: code ? { code } : null, go_on: yes, go_on_lanes: ["own_key"], page_one_ready: true, ...over }));
  const labels = (b: ShelfBook, key = SAVED as Parameters<typeof volumeActions>[2]) => volumeActions(b, null, key).map((a) => a.label);

  it("Keep drawing when the key is here, and the request names lane and model", () => {
    expect(labels(own("OWN_KEY_AWAY"))).toEqual(["Keep drawing", "Read the drawn pages"]);
    expect(goesOn(own("OWN_KEY_AWAY"), SAVED)).toEqual({ who: { lane: "own_key", pair: "minimax-flash" } });
    expect(resumeTarget(own("OWN_KEY_AWAY"), SAVED)).toBe("e1 own_key");
  });
  it("no key here, a wrong key, or today's starts used up: the book page says it", () => {
    const today = { can_start: false, code: "OWN_KEY_TODAY", message: "Later.", resets_at: null } as ShelfEdition["go_on"];
    for (const [b, key] of [[own("OWN_KEY_AWAY"), NO_KEY_HERE], [own("OWN_KEY_WRONG"), SAVED], [own("OWN_KEY_AWAY", { go_on: today }), SAVED], [own("OWN_KEY_CLOSED", { go_on_lanes: [] }), SAVED]] as const) {
      expect(labels(b, key)[0]).toBe("Book page");
      expect(goesOn(b, key)).toBeNull();
      expect(resumeTarget(b, key)).toBeNull();
    }
  });
  it("a manga on free pages goes on with them and says so; one from before own keys says nothing", () => {
    expect(goesOn(own(null, { go_on_lanes: ["free", "own_key"] }), SAVED)).toEqual({ who: { lane: "free" } });
    expect(labels(own(null, { go_on_lanes: ["free", "own_key"] }))[0]).toBe("Resume drawing");
    expect(goesOn(CANCELLED, SAVED)).toEqual({ who: undefined });
  });
  it.each([
    ["OWN_KEY_AWAY", "Paused while you were away."],
    ["OWN_KEY_WRONG", "MiniMax said your key is wrong."],
    ["OWN_KEY_NO_CREDIT", "Your MiniMax account has no credit left."],
    ["OWN_KEY_LIMIT", "Your MiniMax key reached its limit."],
    ["OWN_KEY_UNAVAILABLE", "MiniMax did not answer."],
  ])("%s: the book page's words, and the count once", (code, words) => {
    expect(volumeLine(own(code))).toBe(`${words} 2 of 5 pages drawn.`);
  });
  it("a pause is called one, on the spine and in the badge", () => {
    expect(spineWord(own("OWN_KEY_AWAY"))).toBe("Paused · 2 of 5");
    expect(spineWord(own("OWN_KEY_LIMIT"))).toBe("Stopped · 2 of 5");
  });
  it("one that has a place in the line waits; one that only gets ready does not", () => {
    const queued = (queue: object | null) => book({}, edition("queued", 0, 0, { lane: "own_key", queue: queue as ShelfEdition["queue"] }));
    expect(waitsInLine(queued({ ahead: 1, closed: false }))).toBe(true);
    expect(waitsInLine(queued(null))).toBe(false);
  });
  it("Press again names the button that is there", () => {
    expect(againLine(volumeActions(own("OWN_KEY_AWAY"), null, SAVED))).toBe("Press again to keep drawing.");
    expect(againLine(volumeActions(CANCELLED))).toBe("Press again to resume drawing.");
  });
  it("nothing was sent, because the tab could not connect: exactly that, and no word that it may have started", async () => {
    const said = "This browser could not connect to PanelSummary, so nothing was started. Try again in a moment.";
    expect(await resumeAndOpen(own("OWN_KEY_AWAY"), { resume: vi.fn().mockRejectedValue(new ApiError(said, 412, { code: "NOT_CONNECTED" })), go: vi.fn(), lane: "own_key" })).toBe(said);
  });
});

describe("resumeAndOpen (Resume drawing; the paid call is mocked here)", () => {
  it("resumes the edition, then opens the book page", async () => {
    const resume = vi.fn().mockResolvedValue({ edition: {}, job: null });
    const go = vi.fn();
    expect(await resumeAndOpen(CANCELLED, { resume, go })).toBeNull();
    expect(resume).toHaveBeenCalledWith("e1");
    expect(go).toHaveBeenCalledWith("/books/prince");
  });

  it("a refusal stays in the dialog as words, and the page does not change", async () => {
    const resume = vi.fn().mockRejectedValue(new ApiError("The plan waits for review", 409));
    const go = vi.fn();
    expect(await resumeAndOpen(CANCELLED, { resume, go })).toBe("Drawing could not be resumed. The plan waits for review. Try again in a moment.");
    expect(go).not.toHaveBeenCalled();
  });

  it("no clear answer (no server, a time-out, a server error, a request that broke): does not claim that it did not resume", async () => {
    for (const failure of [new ApiError("offline", 0), new ApiError("Request timeout", 408), new ApiError("Bad gateway", 502), new ApiError("Service unavailable", 503), new TypeError("Failed to fetch")]) {
      const go = vi.fn();
      const said = await resumeAndOpen(CANCELLED, { resume: vi.fn().mockRejectedValue(failure), go });
      expect(said).toBe("We could not confirm that the drawing resumed. Open the book to see.");
      expect(said).not.toMatch(/could not be resumed/);
      expect(go).not.toHaveBeenCalled();
    }
  });

  it("a real refusal keeps the server's sentence", async () => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      const said = await resumeAndOpen(CANCELLED, { resume: vi.fn().mockRejectedValue(new ApiError("Edition not found", status)), go: vi.fn() });
      // signed out, or not allowed: trying again does not help
      expect(said).toBe(`Drawing could not be resumed. Edition not found.${status === 401 || status === 403 ? "" : " Try again in a moment."}`);
    }
  });

  it("a book with no edition never calls the server", async () => {
    const resume = vi.fn();
    expect(await resumeAndOpen(NOT_DRAWN, { resume, go: vi.fn() })).not.toBeNull();
    expect(resume).not.toHaveBeenCalled();
  });
});

describe("actionKey (the action buttons update in place when a poll changes the volume)", () => {
  const keys = (b: ShelfBook) => volumeActions(b).map(actionKey);

  it("keys by position and kind, not by label: drawing -> finished keeps both elements", () => {
    expect(keys(DRAWING)).toEqual(["0:link", "1:link"]);
    expect(keys(FINISHED)).toEqual(keys(DRAWING));
    expect(keys(SHORT)).toEqual(keys(DRAWING));
  });

  it("a link that becomes a button is a new element (the dialog then puts focus back on the first action)", () => {
    expect(keys(CANCELLED)).toEqual(["0:button", "1:link"]);
    expect(keys(CANCELLED)[0]).not.toBe(keys(DRAWING)[0]);
  });

  it("never uses the label", () => {
    for (const b of [FINISHED, SHORT, DRAWING, CANCELLED, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING]) {
      for (const [i, a] of volumeActions(b).entries()) expect(actionKey(a, i)).not.toContain(a.label);
    }
  });
});

describe("the held-key guard (a held Enter must not reach Resume drawing)", () => {
  it("a repeated Enter or Space is held, a fresh press is not, other keys never", () => {
    expect(isHeldActivation({ key: "Enter", repeat: true })).toBe(true);
    expect(isHeldActivation({ key: " ", repeat: true })).toBe(true);
    expect(isHeldActivation({ key: "Enter", repeat: false })).toBe(false);
    expect(isHeldActivation({ key: " ", repeat: false })).toBe(false);
    expect(isHeldActivation({ key: "Tab", repeat: true })).toBe(false);
    expect(isHeldActivation({ key: "Escape", repeat: true })).toBe(false);
  });

  it("Resume drawing is ignored until 400 ms after the cover lands", () => {
    expect(RESUME_GUARD_MS).toBe(400);
    const t = pickupTimings(false); // lands at 540 ms
    const clock = { openedAt: 1000, resumeSince: 1000 }; // a stopped volume: the action is there from the start
    expect(resumeTooSoon(1000, clock, t)).toBe(true);
    expect(resumeTooSoon(1000 + 560, clock, t)).toBe(true); // focus has just arrived on it
    expect(resumeTooSoon(1000 + 939, clock, t)).toBe(true);
    expect(resumeTooSoon(1000 + 940, clock, t)).toBe(false);
    expect(resumeTooSoon(1000 + 5000, clock, t)).toBe(false);
  });

  it("with reduced motion the cover lands when the 180 ms fade ends", () => {
    const t = pickupTimings(true);
    expect(resumeTooSoon(579, { openedAt: 0, resumeSince: 0 }, t)).toBe(true);
    expect(resumeTooSoon(580, { openedAt: 0, resumeSince: 0 }, t)).toBe(false);
  });

  it("a Resume drawing that appears later (a drawing book stopped while out) waits 400 ms from when it appeared", () => {
    const t = pickupTimings(false);
    // opened at 0, landed at 540; the book stopped at 10 000: the button is new at 10 000
    const clock = { openedAt: 0, resumeSince: 10_000 };
    expect(resumeTooSoon(10_000, clock, t)).toBe(true);
    expect(resumeTooSoon(10_399, clock, t)).toBe(true);
    expect(resumeTooSoon(10_400, clock, t)).toBe(false);
    // appeared before landing: landing still counts
    expect(resumeTooSoon(939, { openedAt: 0, resumeSince: 300 }, t)).toBe(true);
    expect(resumeTooSoon(940, { openedAt: 0, resumeSince: 300 }, t)).toBe(false);
  });

  it("not opened yet, or no Resume drawing on the volume: too soon (never)", () => {
    expect(resumeTooSoon(5000, { openedAt: null, resumeSince: 0 }, pickupTimings(false))).toBe(true);
    expect(resumeTooSoon(5000, { openedAt: 0, resumeSince: null }, pickupTimings(false))).toBe(true);
  });
});

describe("when Resume drawing appeared", () => {
  it("hasResume: only a stopped volume offers it", () => {
    expect(hasResume(volumeActions(CANCELLED))).toBe(true);
    expect(hasResume(volumeActions(PROVIDER))).toBe(true);
    for (const b of [FINISHED, DRAWING, UNREADABLE, NOT_DRAWN, PLAN]) expect(hasResume(volumeActions(b))).toBe(false);
  });

  it("resumeTarget: the edition Resume drawing would resume, or null when the volume does not offer it", () => {
    expect(resumeTarget(CANCELLED)).toBe("e1");
    expect(resumeTarget(book({ id: "prince" }, edition("cancelled", 56, 13, { id: "e2" })))).toBe("e2");
    for (const b of [FINISHED, DRAWING, UNREADABLE, NOT_DRAWN]) expect(resumeTarget(b)).toBeNull();
  });

  it("nextResumeSince: set when it appears, kept while it stays, cleared when it goes, set again when it comes back", () => {
    expect(nextResumeSince(null, null, "e1", 100)).toBe(100); // there at mount, or just appeared
    expect(nextResumeSince(100, "e1", "e1", 5000)).toBe(100); // still there: the clock does not restart
    expect(nextResumeSince(100, "e1", null, 6000)).toBeNull(); // gone (it started drawing again)
    expect(nextResumeSince(null, null, null, 7000)).toBeNull();
    expect(nextResumeSince(null, null, "e1", 8000)).toBe(8000); // back: a new 400 ms
  });

  it("the same edition, and another payer: the clock restarts, and a press that began before is none", () => {
    const stopped = (lanes: Lane[]) => resumeTarget(book({ id: "prince" }, edition("cancelled", 56, 13, { go_on_lanes: lanes, go_on: null })), { saved: true, tested_at: "2026-12-20T10:00:00Z" });
    const [free, own] = [stopped(["free", "own_key"]), stopped(["own_key", "free"])];
    expect(free).not.toBe(own);
    expect(nextResumeSince(100, free, own, 9000)).toBe(9000);
    expect(nextResumeSince(100, own, stopped(["own_key"]), 9000)).toBe(100);
  });
  it("nextResumeSince: the clock restarts when the edition behind Resume drawing changes", () => {
    expect(nextResumeSince(100, "e1", "e2", 9000)).toBe(9000);
  });
});

describe("a resume press must begin on the button (pointerdown or a fresh Enter / Space on it)", () => {
  it("resumeArmed: a start on the button after it appeared arms it; no start, or one from before, does not", () => {
    expect(resumeArmed(1200, 1000)).toBe(true);
    expect(resumeArmed(1000, 1000)).toBe(true);
    expect(resumeArmed(900, 1000)).toBe(false); // began before the button appeared (on See progress)
    expect(resumeArmed(null, 1000)).toBe(false); // no start: a synthetic click, or a touch that began elsewhere
    expect(resumeArmed(1200, null)).toBe(false); // the volume does not offer it
  });

  it("resumePress: an armed press after the time window is accepted without needing the line", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 };
    expect(resumePress(11_000, clock, 10_500, null, t)).toEqual({ accept: true, lineAt: null });
  });

  it("resumePress: a bare click (no start on the button) is refused and shows the line", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 1000 };
    expect(resumePress(5000, clock, null, null, t)).toEqual({ accept: false, lineAt: 5000 });
    expect(resumePress(5000, clock, 900, null, t)).toEqual({ accept: false, lineAt: 5000 }); // began before it appeared
  });

  it("resumePress: once the line shows, the next press 400 ms after it is accepted, bare or not; sooner is refused", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 1000 };
    expect(resumePress(5100, clock, null, 5000, t)).toEqual({ accept: false, lineAt: 5000 }); // 100 ms: refused, line kept
    expect(resumePress(5399, clock, null, 5000, t)).toEqual({ accept: false, lineAt: 5000 });
    expect(resumePress(5400, clock, null, 5000, t)).toEqual({ accept: true, lineAt: null }); // 400 ms: accepted
    expect(resumePress(5450, clock, 5400, 5000, t)).toEqual({ accept: true, lineAt: null }); // armed too: it began 400 ms after the line
  });

  it("resumePress: an armed press inside the time window is refused and shows the line; the time guard still holds", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 };
    expect(resumePress(10_200, clock, 10_100, null, t)).toEqual({ accept: false, lineAt: 10_200 });
    // a line shown before the cover settled does not open the door before the time guard does
    expect(resumePress(700, { openedAt: 0, resumeSince: 0 }, null, 200, t)).toEqual({ accept: false, lineAt: 200 });
    expect(resumePress(940, { openedAt: 0, resumeSince: 0 }, null, 200, t)).toEqual({ accept: true, lineAt: null });
    // no Resume drawing offered: never
    expect(resumePress(9000, { openedAt: 0, resumeSince: null }, 8000, 100, t).accept).toBe(false);
  });

  it("A: an armed press is judged by when it began: begun inside the window, clicked after it, refused with the line", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 }; // the window ends at 10 400
    expect(resumePress(10_450, clock, 10_350, null, t)).toEqual({ accept: false, lineAt: 10_450 });
    expect(resumePress(10_500, clock, 10_400, null, t)).toEqual({ accept: true, lineAt: null }); // began at the end of it
  });

  it("B: once the line shows, every press waits 400 ms after it, armed or bare", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 };
    // a first tap inside the window shows the line at 10 300; a second, armed tap past the window comes 150 ms later
    expect(resumePress(10_300, clock, 10_290, null, t)).toEqual({ accept: false, lineAt: 10_300 });
    expect(resumePress(10_450, clock, 10_440, 10_300, t)).toEqual({ accept: false, lineAt: 10_300 });
    expect(resumePress(10_710, clock, 10_700, 10_300, t)).toEqual({ accept: true, lineAt: null }); // began 400 ms after the line
    expect(resumePress(10_700, clock, null, 10_300, t)).toEqual({ accept: true, lineAt: null }); // bare, the same
  });

  it("D: with the line showing, a press is judged by when it BEGAN, not when its click came", () => {
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 };
    const line = 10_300;
    // began 300 ms after the line, clicked 450 ms after it: the start was inside the window, so refused (line kept)
    expect(resumePress(line + 450, clock, line + 300, line, t)).toEqual({ accept: false, lineAt: line });
    // the boundary: began 399 ms after the line is refused, 400 ms is taken
    expect(resumePress(line + 420, clock, line + 399, line, t)).toEqual({ accept: false, lineAt: line });
    // began exactly 400 ms after the line, clicked 20 ms later: taken
    expect(resumePress(line + 420, clock, line + 400, line, t)).toEqual({ accept: true, lineAt: null });
    // a bare click with no recorded start 450 ms after the line: taken, as before
    expect(resumePress(line + 450, clock, null, line, t)).toEqual({ accept: true, lineAt: null });
    // a start from before the line (an old mark) is no later press: refused
    expect(resumePress(line + 450, clock, line - 10, line, t)).toEqual({ accept: false, lineAt: line });
  });

  it("C: a press mark older than 1000 ms is treated as a bare click", () => {
    expect(RESUME_MARK_MS).toBe(1000);
    const t = pickupTimings(false);
    const clock = { openedAt: 0, resumeSince: 10_000 };
    expect(resumePress(13_000, clock, 11_999, null, t)).toEqual({ accept: false, lineAt: 13_000 }); // 1001 ms old
    expect(resumePress(13_000, clock, 12_000, null, t)).toEqual({ accept: true, lineAt: null }); // 1000 ms: still its own
  });

  it("a refused press says so, in a short line", () => {
    expect(RESUME_AGAIN).toBe("Press again to resume drawing.");
  });
});

// A public book that is not the viewer's: no making access (what the server says for a guest or a member).
const READER = { mine: false, can_edit: false, can_make: false, can_see_source: false, owner_handle: "sample_owner" } as const;
const asReader = (b: ShelfBook): ShelfBook => ({ ...b, ...READER });

describe("what a reader of someone else's book is offered", () => {
  const labels = (b: ShelfBook, saved?: number | null) => visitorActions(asReader(b), saved).map((a) => a.label);

  it("a finished volume: Read and Book page, and nothing that draws", () => {
    expect(visitorActions(asReader(FINISHED))).toEqual([
      { label: "Read", kind: "primary", href: "/books/four/read?edition=e1&page=1" },
      { label: "Book page", kind: "secondary", href: "/books/four" },
    ]);
    expect(labels(SHORT)).toEqual(["Read", "Book page"]);
  });

  it("a saved place: Continue from page N, then Book page (no Start from page 1 beside it)", () => {
    expect(labels(FINISHED, 5)).toEqual(["Continue from page 5", "Book page"]);
    expect(visitorActions(asReader(FINISHED), 5)[0].href).toBe("/books/four/read?edition=e1&page=5");
    expect(labels(FINISHED, 99)).toEqual(["Read", "Book page"]);
  });

  it("a volume still drawing reads only once page 1 is drawn; every other state offers the book page alone", () => {
    expect(labels(DRAWING)).toEqual(["Read", "Book page"]);
    expect(labels(DRAWING_P1_LATE)).toEqual(["Book page"]);
    expect(labels(DRAWING_P1_UNKNOWN)).toEqual(["Book page"]);
    for (const b of [CANCELLED, CANCELLED_P1, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING]) expect(labels(b)).toEqual(["Book page"]);
  });

  it("never offers anything that draws, resumes, retries or starts", () => {
    for (const b of [FINISHED, SHORT, DRAWING, CANCELLED, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING]) {
      const all = actionsFor(asReader(b), 5);
      expect(hasResume(all)).toBe(false);
      for (const a of all) expect(a.label).not.toMatch(/Resume|Start drawing|Review the plan|Choose another PDF|Generate|Retry/);
      expect(resumeTarget(asReader(b))).toBeNull();
    }
  });

  it("the maker's own volume still gets the maker's actions", () => {
    expect(actionsFor(FINISHED)).toEqual(volumeActions(FINISHED));
    expect(hasResume(actionsFor(CANCELLED))).toBe(true);
  });

  it("the line says what can be read: no stop reason, no provider, no key, no plan", () => {
    expect(volumeLine(asReader(PROVIDER))).toBe("13 pages to read.");
    expect(volumeLine(asReader(CANCELLED))).toBe("13 pages to read.");
    expect(volumeLine(asReader(book({}, edition("failed", 56, 13))))).toBe("13 pages to read.");
    expect(volumeLine(asReader(book({}, edition("failed", 56, 1))))).toBe("1 page to read.");
    expect(volumeLine(asReader(book({}, edition("cancelled", 0, 0))))).toBe("No pages to read yet.");
    expect(volumeLine(asReader(UNREADABLE))).toBe("This PDF could not be read.");
    // the site owner on a member's book may edit it, so the server tells them why
    const locked = "This PDF is locked with a password. Upload one without a password.";
    expect(volumeLine({ ...UNREADABLE, can_make: false, error: locked })).toBe(locked);
    expect(volumeLine(asReader(PLAN))).toBe("Not drawn yet.");
    expect(volumeLine(asReader(READING))).toBe("Not drawn yet.");
    for (const b of [FINISHED, SHORT, DRAWING, CANCELLED, PROVIDER, UNREADABLE, NOT_DRAWN, PLAN, READING, book({}, edition("failed", 56, 13))]) {
      expect(volumeLine(asReader(b))).not.toMatch(/MiniMax|key|plan ran|stopped with an error|Drawing stopped|You stopped|Try a PDF|Added\./);
    }
  });

  it("a finished or drawing volume's line is the same for a reader and for its maker", () => {
    for (const b of [FINISHED, SHORT, DRAWING, DRAWING_NONE, PLANNING]) expect(volumeLine(asReader(b))).toBe(volumeLine(b));
  });
});

describe("a member's free manga on the shelf", () => {
  const FREE = { can_start: true, code: null, message: null, resets_at: null };
  const no = (code: "FREE_PAGES_OUT" | "FREE_AGAIN_TODAY" | "FREE_DAY_BUDGET" | "ONE_RUN" | null) => ({ can_start: false, code, message: null, resets_at: null });
  const stopped = (over: Partial<ShelfEdition> = {}) => book({ id: "mine" }, edition("failed", 10, 4, { provider_stop: { code: "FREE_PAGES_OUT" }, go_on: FREE, ...over }));

  it("Resume drawing is there only when the server would accept it, else Book page", () => {
    expect(actionsFor(stopped()).map((a) => a.label)).toEqual(["Resume drawing", "Read the drawn pages"]);
    for (const code of ["FREE_PAGES_OUT", "FREE_AGAIN_TODAY", "FREE_DAY_BUDGET", "ONE_RUN", null] as const) {
      const b = stopped({ go_on: no(code) });
      // the drawn pages are on the book page: no second button that goes to the same place
      expect(actionsFor(b)).toEqual([{ label: "Book page", kind: "primary", href: "/books/mine" }]);
      expect(resumeTarget(b)).toBeNull();
    }
    expect(actionsFor(stopped({ go_on: no("FREE_PAGES_OUT"), page_one_ready: true }))).toEqual([
      { label: "Book page", kind: "primary", href: "/books/mine" },
      { label: "Read the drawn pages", kind: "secondary", href: "/books/mine/read?edition=e1&page=1" },
    ]);
  });
  it("no answer about going on (the site owner, an older server) keeps Resume drawing", () => {
    for (const go_on of [null, undefined]) expect(hasResume(actionsFor(stopped({ go_on })))).toBe(true);
  });
  it("why it stopped is one line with no MiniMax in it", () => {
    const line = (code: string, status: EditionStatus = "failed") => volumeLine(stopped({ status, provider_stop: { code } }));
    expect(line("FREE_PAGES_OUT")).toBe("Your free pages ran out. 4 of 10 pages drawn.");
    expect(line("FREE_DAY_CAP")).toBe("Free pages were used up for the day. 4 of 10 pages drawn.");
    expect(line("FREE_NOT_WORKING")).toBe("PanelSummary can't draw right now. 4 of 10 pages drawn.");
    expect(line("FREE_SOMETHING_NEW")).toBe("PanelSummary can't draw right now. 4 of 10 pages drawn.");
    for (const c of ["FREE_PAGES_OUT", "FREE_DAY_CAP", "FREE_NOT_WORKING"]) expect(line(c)).not.toMatch(/MiniMax|key|plan/i);
  });
  it("the day's shared pages are used up: when they come back, for as long as that is true", () => {
    const RESET = "2026-12-23T00:00:00Z";
    const line = (over: Partial<ShelfEdition>, now = "2026-12-22T18:00:00Z") => volumeLine(stopped({ provider_stop: { code: "FREE_DAY_CAP" }, go_on: { ...no("FREE_DAY_BUDGET"), resets_at: RESET }, ...over }), Date.parse(now));
    // as the reader and the book page say it: "for now" when the server's day ends on the reader's own today (ruling 20)
    const back = /Free pages are used up for (now\. They come back today|today\. They come back tomorrow) at [^.]+\./;
    expect(line({})).toMatch(new RegExp(`^${back.source} 4 of 10 pages drawn\\.$`));
    // it stopped for another reason: that, and why it cannot go on
    expect(line({ status: "cancelled", provider_stop: null })).toMatch(new RegExp(`^You stopped drawing\\. ${back.source} 4 of 10`));
    expect(line({ provider_stop: { code: "FREE_NOT_WORKING" } })).toMatch(new RegExp(`^PanelSummary can't draw right now\\. ${back.source} 4 of 10`));
    // the day has ended while the shelf was open: "They come back today at 5:30" is over
    expect(line({}, "2026-12-23T00:00:01Z")).toBe("Free pages were used up for the day. 4 of 10 pages drawn.");
    expect(line({ status: "cancelled", provider_stop: null }, "2026-12-23T00:00:01Z")).toBe("You stopped drawing. 4 of 10 pages drawn.");
    // a reader of somebody else's book is told nothing of it
    expect(volumeLine(asReader(stopped({ go_on: { ...no("FREE_DAY_BUDGET"), resets_at: RESET } })))).toBe("4 pages to read.");
  });
  it("a manga that waits says where it stands in the line; with no place known, only that it is in line", () => {
    const waits = (over: Partial<ShelfEdition>) => volumeLine(book({ id: "mine" }, edition("queued", 0, 0, { lane: "free", ...over })));
    expect(waits({ queue: { ahead: 2, closed: false } })).toBe("In line: 2 books ahead of yours.");
    expect(waits({ queue: { ahead: 0, closed: false } })).toBe("In line. Yours is next.");
    expect(waits({ queue: { ahead: 0, closed: true } })).toBe("Making new manga is closed right now.");
    expect(waits({ queue: null })).toBe("In line.");
    expect(waits({ queue: { ahead: 1, closed: false }, page_total: 10, pages_accepted: 3 })).toBe("In line: 1 book ahead of yours. 3 of 10 pages drawn.");
  });
});

describe("Resume drawing refused with the free pages' own reason", () => {
  const go = () => undefined;
  const refused = (code: string, message: string, resetsAt?: string) =>
    resumeAndOpen(CANCELLED, { resume: vi.fn().mockRejectedValue(new ApiError(message, 409, { code, resetsAt })), go, limit: 10, now: Date.parse("2026-12-22T18:00:00Z") });

  it("says that reason and nothing that is not true ('Try again in a moment.')", async () => {
    await expect(refused("FREE_PAGES_OUT", "You used your 10 free pages.")).resolves.toBe("You used your 10 free pages.");
    await expect(refused("ONE_RUN", "You already have a manga being drawn. Wait until it is done, or stop it.")).resolves.toBe("You already have a manga being drawn. Wait until it is done, or stop it.");
    await expect(refused("FREE_AGAIN_TODAY", "You continued a free manga 5 times today. Try again tomorrow.", "2026-12-23T00:00:00Z")).resolves.toMatch(/^You continued a free manga 5 times today\. You can continue (today|tomorrow) at \d{1,2}:\d{2}( am| pm)?\.$/);
    await expect(refused("FREE_DAY_BUDGET", "Free pages are used up for today.", "2026-12-23T00:00:00Z")).resolves.toMatch(/^Free pages are used up for today\. They come back (today|tomorrow) at /);
  });
  it("a code that this page does not know: the server's own sentence, and nothing after it", async () => {
    await expect(refused("FREE_LATER_RULE", "Free manga rest on Sundays")).resolves.toBe("Free manga rest on Sundays.");
    await expect(refused("FREE_LATER_RULE", " ")).resolves.toBe("Drawing could not be resumed. Try again in a moment.");
  });
  it("another 409 keeps its words", async () => {
    await expect(resumeAndOpen(CANCELLED, { resume: vi.fn().mockRejectedValue(new ApiError("This edition is complete.", 409)), go })).resolves.toBe("Drawing could not be resumed. This edition is complete. Try again in a moment.");
  });
});

describe("a volume saved from the feed", () => {
  const SAVED = { ...READER, saved: true, owner_handle: "reader_one" } as const;
  const saved = (ed: ShelfBook["latest_edition"]): ShelfBook => ({ ...FINISHED, id: "justso", ...SAVED, latest_edition: ed });
  const whole = saved(edition("complete", 35, 35));
  const REMOVE = { label: "Remove from my shelf", kind: "quiet", action: "unsave" };

  it("Read, the book page, and off the shelf again", () => {
    expect(actionsFor(whole)).toEqual([
      { label: "Read", kind: "primary", href: "/books/justso/read?edition=e1&page=1" },
      { label: "Book page", kind: "secondary", href: "/books/justso" },
      REMOVE,
    ]);
  });
  it("with a saved place it goes on there, or starts again", () => {
    expect(actionsFor(whole, 9).map((a) => [a.label, a.href])).toEqual([
      ["Continue from page 9", "/books/justso/read?edition=e1&page=9"],
      ["Start from page 1", "/books/justso/read?edition=e1&page=1"],
      ["Book page", "/books/justso"],
      ["Remove from my shelf", undefined],
    ]);
  });
  it("one that is still drawn, or stopped, reads too: it came from the feed, where its first page stands", () => {
    for (const ed of [edition("drawing", 38, 12, { page_one_ready: true }), edition("failed", 56, 13), edition("cancelled", 56, 13)]) expect(actionsFor(saved(ed)).map((a) => a.label)).toEqual(["Read", "Book page", "Remove from my shelf"]);
  });
  it("drawn again from the start, with no first page yet: the book page alone, and off the shelf", () => {
    for (const ed of [edition("queued", 0, 0), edition("drawing", 38, 3, { page_one_ready: false }), null]) {
      expect(actionsFor(saved(ed)).map((a) => [a.label, a.kind])).toEqual([["Book page", "primary"], ["Remove from my shelf", "quiet"]]);
    }
  });
  it("the site owner's saved volume offers nothing that draws", () => {
    expect(actionsFor({ ...whole, can_edit: true }).map((a) => a.label)).toEqual(["Read", "Book page", "Remove from my shelf"]);
    expect(resumeTarget({ ...saved(edition("failed", 56, 13)), can_edit: true })).toBeNull();
  });
  it("the line says who made it, how many pages there are, and where it is from", () => {
    expect(volumeLine(whole)).toBe("Made by @reader_one · 35 pages. Saved from the feed.");
    expect(volumeLine(saved(edition("complete", 1, 1)))).toBe("Made by @reader_one · 1 page. Saved from the feed.");
    expect(volumeLine(saved(edition("drawing", 38, 12)))).toBe("Made by @reader_one · 12 of 38 pages drawn. Saved from the feed.");
    expect(volumeLine(saved(edition("queued", 0, 0)))).toBe("Made by @reader_one. Saved from the feed.");
    expect(volumeLine({ ...whole, owner_handle: null })).toBe("35 pages. Saved from the feed.");
    expect(volumeLine({ ...saved(null), owner_handle: null })).toBe("Saved from the feed.");
  });
  it("says nothing of a stop, a provider or a plan", () => {
    const stopped = saved(edition("failed", 56, 13, { provider_stop: { code: "PROVIDER_LIMIT" } }));
    expect(volumeLine(stopped)).toBe("Made by @reader_one · 13 of 56 pages drawn. Saved from the feed.");
  });
  it("its cover has the colour of its spine", () => {
    expect(coverColour(whole)).toBe(spineColour("justso"));
    expect(coverColour(saved(edition("drawing", 38, 12)))).toBe(spineColour("justso"));
  });
});
