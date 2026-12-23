import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type FreeState, type Job, type LibraryBook } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { FALLBACK_LIMITS, SIGN_IN, VISITOR, shelfButton } from "@/lib/words";
import { AddBookScreen, AddBookView } from "./AddBookScreen";
import { AlreadyText } from "./UploadPanel";
import { uploadFailure } from "./uploadOutcome";
import type { UploadFlow, UploadPhase } from "./useUploadFlow";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const inputs = (html: string) => html.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
const file = (name: string, mb: number, type = "application/pdf") => ({ name, size: mb * 1048576, type }) as File;

/** A flow in a given phase: the screen only reads `phase` and calls the handlers. */
const flowOf = (phase: UploadPhase): UploadFlow => ({ phase, start: async () => undefined, cancel: () => undefined, reset: () => undefined, again: () => undefined, busy: phase.kind !== "idle" && phase.kind !== "error" });
const view = (phase: UploadPhase, offline = false) =>
  unescape(renderToStaticMarkup(createElement(AddBookView, { flow: flowOf(phase), limits: FALLBACK_LIMITS, offline, onRetry: () => undefined })));
const error = (f: File | undefined, message: string, next: string | null, over: Partial<Extract<UploadPhase, { kind: "error" }>> = {}): UploadPhase => ({ kind: "error", file: f, message, next, offline: false, failed: null, retry: false, ...over });
const job = (status: Job["status"]) => ({ id: "j", status, message: "" }) as unknown as Job;

const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const MEMBER = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" as const, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null };
const screenFor = (me: MeState) => unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(AddBookScreen))));
const OWNER_ME = ME({ user: { ...MEMBER, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" }, canMake: true });

describe("/upload for a person who cannot make manga", () => {
  it("a member gets MakeSoon: the title, the way to what there is to read, and no upload control", () => {
    const html = screenFor(ME({ user: MEMBER }));
    expect(html).toContain(">Making new manga is closed right now.</h1>");
    expect(html).toMatch(/<a[^>]*href="\/feed"[^>]*>(?:(?!<\/a>).)*Go to the feed/);
    expect(inputs(html)).toHaveLength(0);
    expect(html).not.toContain("Choose a PDF");
    expect(html).not.toContain("Add a book");
  });

  it("a guest where anyone may sign in gets the line under the sign-in dialog, a Sign in button and the way back, and no upload control", () => {
    const html = screenFor(ME({ signup: "open", making: "open" }));
    expect(html).toContain(`>${VISITOR.signInToMake}</h1>`);
    expect(html).toContain(SIGN_IN.railButton);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/shelf"[^>]*>(?:(?!</a>).)*${shelfButton(false)}`));
    expect(html).not.toContain("my shelf");
    expect(inputs(html)).toHaveLength(0);
    expect(html).not.toContain("Choose a PDF");
  });

  it("while making is closed a guest reads what a member reads, and is not asked to sign in for it", () => {
    const guest = screenFor(ME({ signup: "open", making: "owner" }));
    expect(guest).toBe(screenFor(ME({ user: MEMBER })));
    expect(guest).toContain("Until it opens, read the public manga.");
    expect(guest).not.toMatch(/Sign in/);
  });

  it("a guest where only the owner may sign in is told that making is closed (or, should it be open, that it opens soon)", () => {
    const html = screenFor(ME({ signup: "owner" }));
    expect(html).toContain(">Making new manga is closed right now.</h1>");
    expect(screenFor(ME({ signup: "owner", making: "open" }))).toContain(`>${VISITOR.soon}</h1>`);
    expect(inputs(html)).toHaveLength(0);
  });

  it("while we do not know who this is (loading) there is nothing to upload to and nothing to read", () => {
    const html = screenFor(ME({ status: "loading", signup: "open", canMake: true }));
    expect(inputs(html)).toHaveLength(0);
    expect(html).not.toContain("<h1");
    expect(html).not.toContain(VISITOR.soon);
    expect(html).not.toContain("Try again");
  });

  it("while loading, the page is a skeleton: aria-busy, data-skeleton=upload, one Loading line, a hidden box, and no input", () => {
    const html = screenFor(ME({ status: "loading", signup: "open", canMake: true }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-skeleton="upload"');
    expect(html).not.toContain("<input");
    expect(html).not.toMatch(/<(a|button)\b/);
    expect((html.match(/role="status"/g) ?? []).length).toBe(1);
    expect(html).toMatch(/<p[^>]*role="status"[^>]*class="sr-only"[^>]*>Loading<\/p>|<p[^>]*class="sr-only"[^>]*role="status"[^>]*>Loading<\/p>/);
    expect(html).toMatch(/<div[^>]*aria-hidden="true"/);
  });

  it("when the server did not answer the page shows the offline band and Try again, and still no upload control", () => {
    for (const over of [{ signup: "open" as const, canMake: true }, { signup: "owner" as const, canMake: false }]) {
      const html = screenFor(ME({ status: "offline", ...over }));
      expect(html).toContain('role="alert"');
      expect(html).toContain("Can't reach PanelSummary");
      expect(html).toContain("Try again");
      expect(html).toContain(">Add a book</h1>"); // the page keeps its heading while the server is away (final review m-2)
      expect(inputs(html)).toHaveLength(0);
      expect(html).not.toContain("Choose a PDF");
      expect(html).not.toContain(VISITOR.soon);
      expect(html).not.toContain("start.sh");
    }
  });
});

describe("Add a book, the first view (/upload)", () => {
  const html = screenFor(OWNER_ME);

  it("has exactly one file input, for PDFs, and the visible Choose a PDF control", () => {
    const found = inputs(html);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('accept="application/pdf,.pdf"');
    expect(found[0]).not.toContain("disabled");
    expect(html).toContain("Choose a PDF");
  });

  it("the phone's back link is named for where it goes", () => {
    expect(html).toMatch(/<a[^>]*aria-label="Back to My shelf"[^>]*href="\/shelf"|<a[^>]*href="\/shelf"[^>]*aria-label="Back to My shelf"/);
  });
  it("shows the title in the page heading and the lede of the frame", () => {
    expect(html).toContain(">Add a book</h1>");
    expect(html).toContain("Give us a PDF and we draw it as a black-and-white manga.");
    expect(html).toContain("New volume");
  });

  it("the first heading of the page is the h1: the New volume label is not a heading", () => {
    expect(html.match(/<h[1-6][ >]/)?.[0]).toBe("<h1 ");
    expect(html).toMatch(/<p[^>]*>New volume<\/p>/);
  });

  it("says the drop words for a desktop and for a phone", () => {
    expect(html).toContain("Drop a PDF here");
    expect(html).toContain("Add a PDF");
    expect(html).toContain("From your files. You can also drop one here.");
  });

  it("lists what works with the limits of the server, and what happens next", () => {
    expect(html).toContain("What works");
    expect(html).toContain("A PDF with text you can select");
    expect(html).toContain("Not a scan or photos of pages.");
    expect(html).toContain("In English");
    expect(html).toContain("Up to 60 MB");
    expect(html).toContain("Up to 75 PDF pages and 17,500 words");
    expect(html).toContain("A longer book is fine: you choose the sections to draw.");
    expect(html).toContain("What happens next");
    expect(html).toContain("We read your PDF");
    expect(html).toContain("You check the estimate");
    expect(html).toContain("We draw it");
  });

  it("has one orange main action and the drop-over status is a live region that starts empty", () => {
    expect(html.match(/data-main-action/g)).toHaveLength(1);
    expect(html).toMatch(/<p[^>]*role="status"[^>]*><\/p>/);
  });
});

describe("Add a book, each state of the zone", () => {
  it("uploading: the percent, the sent size, a progress bar named by the file, Cancel, and no Choose a PDF", () => {
    const html = view({ kind: "uploading", file: file("four-tales.pdf", 3.1), fraction: 0.62 });
    expect(html).toContain("four-tales.pdf");
    expect(html).toContain("3.1 MB · 1.9 MB sent");
    expect(html).toContain("Uploading");
    expect(html).toContain("62%");
    expect(html).toMatch(/role="progressbar"[^>]*aria-label="Uploading four-tales.pdf"|aria-label="Uploading four-tales.pdf"[^>]*role="progressbar"/);
    expect(html).toContain('aria-valuenow="62"');
    expect(html).toContain("Cancel");
    expect(html).not.toContain("Choose a PDF");
    expect(html).not.toContain("data-main-action");
    expect(inputs(html)).toHaveLength(1);
    // one live region, in the page before the words change; it says the file and never the percent
    const status = html.match(/<p[^>]*role="status"[^>]*>([^<]*)<\/p>/g) ?? [];
    expect(status.some((s) => s.includes("Uploading four-tales.pdf") && !s.includes("62"))).toBe(true);
  });

  it("reading: FLIP FLIP, the three steps with their words, and the line about the book page", () => {
    const html = view({ kind: "reading", file: file("four-tales.pdf", 3.1), bookId: "b", jobId: "j", since: Date.now(), job: job("running") });
    expect(html).toContain('role="status"');
    expect(html).toContain("FLIP FLIP");
    expect(html).toContain("Reading your PDF");
    expect(html).toContain("Uploaded");
    expect(html).toContain("Finding the text…");
    expect(html).toContain("Counting sections and words");
    expect(html).toContain(", done");
    expect(html).toContain(", now");
    expect(html).toContain(", next");
    expect(html).toContain("When it’s read, the book page opens by itself.");
    expect(html).not.toContain("Choose a PDF");
    expect(inputs(html)).toHaveLength(1);
  });

  it("too large: the alert, ?!, the two sentences, what to do, and Choose another PDF as the one orange action", () => {
    const html = view(
      error(file("four-tales-illustrated.pdf", 84), "four-tales-illustrated.pdf is 84 MB. The limit is 60 MB.", "Choose a PDF of 60 MB or less.", { failed: { limit: "size", fileMb: 84 } }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("?!");
    expect(html).toContain("This PDF is too large");
    expect(html).toContain("four-tales-illustrated.pdf is 84 MB. The limit is 60 MB.");
    expect(html).toContain("What to do:");
    expect(html).toContain("Save a smaller copy, for example without the pictures, or split the book into parts. Then add it again.");
    expect(html).toContain("Choose another PDF");
    expect(html.match(/data-main-action/g)).toHaveLength(1);
    expect(inputs(html)).toHaveLength(1);
  });

  it("no text: the scan sentence and the OCR advice", () => {
    const html = view(error(file("jataka-tales-scan.pdf", 4), "The PDF has no extractable text.", "Use a PDF with selectable text.", { failed: { limit: "scan" } }));
    expect(html).toContain("We couldn’t find any text");
    expect(html).toContain("jataka-tales-scan.pdf looks like photos of pages, so there is no text to read.");
    expect(html).toContain("Use a PDF where you can select the text, or run this one through a text recognition (OCR) tool first.");
    expect(html).toContain("Choose another PDF");
  });

  it("not a PDF: the title, the Word file sentence and the advice", () => {
    const html = view(error(file("story-notes.docx", 1, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "story-notes.docx is not a PDF.", "Choose a .pdf file."));
    expect(html).toContain("This file is not a PDF");
    expect(html).toContain("story-notes.docx is a Word file.");
    expect(html).toContain("Save it as a PDF, then add it again.");
  });

  it("a server problem that may pass: Try again is the orange action and Choose another PDF stays", () => {
    const html = view(error(file("a.pdf", 1), "The server answered 502.", "Try again in a moment.", { retry: true }));
    expect(html).toContain("The server answered 502.");
    expect(html).toContain("Try again in a moment.");
    expect(html).toContain("Try again");
    expect(html).toContain("Choose another PDF");
    expect(html.match(/data-main-action/g)).toHaveLength(1);
  });

  it("offline: the band says it once and the zone is the idle zone", () => {
    // nobody is known here (the context's own default), so the band is the plain line, not the operator's
    const html = view(error(file("a.pdf", 1), "Can't reach PanelSummary. Try again in a minute.", null, { offline: true, retry: true }), true);
    expect(html.split("Can't reach PanelSummary").length - 1).toBe(1);
    expect(html).not.toMatch(/start\.sh/);
    expect(html).toContain("Drop a PDF here");
  });

  it("already on the shelf: one sentence and Open the book", () => {
    const html = view({ kind: "done", file: file("a.pdf", 1), bookId: "1299c0bd0f84fc7722eeb820", summary: "", already: true });
    expect(html).toContain("This book is already on your shelf.");
    expect(html).toContain("Open the book");
    expect(html).toContain('href="/books/1299c0bd0f84fc7722eeb820"');
    expect(html).toMatch(/<a[^>]*data-main-action/);
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>This book is already on your shelf\.<\/p>/);
    expect(inputs(html)).toHaveLength(1);
  });
});

describe("the book that is already on the shelf", () => {
  const text = (book: Partial<LibraryBook> | null) => unescape(renderToStaticMarkup(createElement(AlreadyText, { book: book as LibraryBook | null })));

  it("shows the author as the spine does: what is in brackets is dropped", () => {
    const html = text({ title: "The Happy Prince", author: "Oscar Wilde (1854-1900) [Project Gutenberg #902]", latest_edition: { page_total: 46 } as LibraryBook["latest_edition"] });
    expect(html).toContain("The Happy Prince");
    expect(html).toContain(">Oscar Wilde</p>");
    expect(html).not.toContain("1854");
    expect(html).not.toContain("Gutenberg");
    expect(html).toContain("46 manga pages");
  });

  it("leaves the author line out when only a bracket is left, and says Your book before the list answers", () => {
    const html = text({ title: "Notes", author: "(unknown)" });
    expect(html.match(/<p/g)).toHaveLength(1);
    expect(html).not.toContain("unknown");
    expect(text(null)).toContain("Your book");
  });
});

describe("Add a book, when nobody can say whether the PDF was added, or it is not theirs to add", () => {
  const f = file("a-test.pdf", 2);
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
  const orange = (html: string) => html.match(/data-main-action/g)?.length;

  it("a lost answer: the offline band says that the PDF may have been added, the zone is ready for another try", () => {
    const html = view(error(f, "Can't reach PanelSummary. Try again in a minute.", null, { offline: true, retry: true, about: "unsure" }), true);
    const band = html.match(/<div[^>]*role="alert"[^>]*>[\s\S]*?<\/div>/)?.[0].replace(/<[^>]+>/g, "");
    expect(band).toBe("Can't reach PanelSummary. Try again in a minute. Your PDF may have been added: look at your shelf.");
    expect(inputs(html)).toHaveLength(1);
    // the server that could not be reached with nothing on its way says only that
    expect(view({ kind: "idle" }, true)).not.toContain("may have been added");
  });
  it("a 5xx: the error in the zone says so, and no sentence says that it was not added", () => {
    const html = view(error(f, "The server answered 500.", "Try again in a moment.", { retry: true, about: "unsure" }));
    expect(html).toContain("The server answered 500. Your PDF may have been added: look at your shelf.");
    expect(html).not.toContain("couldn’t add");
    expect(buttons(html)).toEqual(["Try again"]);
    expect(orange(html)).toBe(1);
  });
  it("a 401: Sign in first, with the Sign in button as the main action", () => {
    const html = view(error(f, "Sign in first.", null, { about: "signed-out" }));
    expect(html).toContain("Sign in first.");
    expect(buttons(html)).toEqual(["Sign in"]);
    expect(orange(html)).toBe(1);
    expect(inputs(html)).toHaveLength(1);
  });
  it("the book was removed while it was read: that, and another PDF", () => {
    const html = view(error(f, "", null, { about: "gone" }));
    expect(html).toMatch(/<h2[^>]*>This book was removed\.<\/h2>/);
    expect(html).not.toMatch(/<p[^>]*><\/p><p|errText"><\/p>/); // no empty line under it
    expect(buttons(html)).toEqual([]);
    expect(html).toContain("Choose another PDF");
  });
  it("another person is signed in now: nothing is said about the book, and there is a way back in", () => {
    const html = view(error(f, "", null, { about: "stranger" }));
    expect(html).toContain("You are signed out, or signed in with another account.");
    expect(html).toContain("Sign in again and look at your shelf.");
    expect(html).not.toContain("removed");
    expect(buttons(html)).toEqual(["Sign in"]);
  });
});

describe("Add a book for a member with free pages", () => {
  const FREE: FreeState = { limit: 10, used: 4, left: 6, goes_on_left: 5, resets_at: "2026-12-23T00:00:00Z" };
  const page = (over: { member?: boolean; free?: FreeState | null; startsPublic?: boolean }, phase: UploadPhase = { kind: "idle" }) =>
    unescape(renderToStaticMarkup(createElement(AddBookView, { flow: flowOf(phase), limits: FALLBACK_LIMITS, offline: false, onRetry: () => undefined, ...over })));
  const SENT = "Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.";
  const KEPT = "If you remove a book after MiniMax has made reading notes from it, we keep it without your account on it. Nobody can open it on the site.";
  const OUT = "You used your 10 free pages, so a new book can't be drawn.";

  it("before a PDF is chosen it says what is sent and what is kept, with the way to the Privacy page", () => {
    const html = page({ member: true, free: FREE });
    expect(html).toContain(SENT);
    expect(html).toContain(KEPT);
    expect(html).toMatch(/<a [^>]*href="\/privacy"[^>]*>(?:(?!<\/a>).)*Privacy/);
    expect(html).not.toContain("so a new book can't be drawn");
    // a member pays nothing: no cost is promised
    expect(html).toContain("Pages and time, before anything is drawn.");
    expect(html).not.toMatch(/\bcost\b/);
  });
  it("says that a new manga is public before a PDF is chosen, unless this person's new manga start private", () => {
    const PUBLIC = 'New manga are public: once the first page is drawn, anyone can find them on this site. "Keep private" changes that.';
    expect(page({ member: true, free: FREE })).toContain(PUBLIC);
    const may = { canMake: true, making: "open" as const, free: FREE };
    expect(screenFor(ME({ user: { ...MEMBER, default_visibility: "public" }, ...may }))).toContain(PUBLIC);
    expect(screenFor(ME({ user: { ...MEMBER, default_visibility: "private" }, ...may }))).not.toContain(PUBLIC);
    expect(page({})).not.toContain(PUBLIC);
  });
  it("no page left: that is said before the chooser, in place of the promise to draw it, and a book can still be added", () => {
    const html = page({ member: true, free: { ...FREE, used: 10, left: 0 } });
    expect(html).toContain(OUT);
    expect(html.indexOf(OUT)).toBeLessThan(html.indexOf("Choose a PDF"));
    expect(html).not.toContain("we draw it as a black-and-white manga");
    expect(html).not.toContain("You check the estimate");
    expect(inputs(html)).toHaveLength(1);
    expect(html).toContain("Choose a PDF");
    expect(html).toContain(SENT);
  });
  it("while the numbers are not known nothing of it shows", () => {
    for (const free of [null, undefined]) {
      const html = page({ member: true, free });
      expect(html).not.toMatch(/free page/);
      expect(html).toContain("Give us a PDF and we draw it as a black-and-white manga.");
    }
  });
  it("the site owner's page has none of it", () => {
    for (const html of [page({}), screenFor(OWNER_ME)]) {
      expect(html).not.toContain(SENT);
      expect(html).not.toContain("free page");
      expect(html).toContain("Pages, time and cost, before anything is drawn.");
    }
  });
  it("the page of a member who may make is that page; the numbers of a visit that began here are used at once", () => {
    const me = ME({ user: MEMBER, canMake: true, making: "open", free: FREE });
    const html = screenFor(me);
    expect(html).toContain(SENT);
    expect(inputs(html)).toHaveLength(1);
  });
});

describe("Add a book, a refusal that is not about this PDF", () => {
  const f = file("a-test.pdf", 2);
  const refused = (status: number, message: string) => view(uploadFailure(f, new ApiError(message, status), { maxMb: 60, hints: false }));
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

  it("the day's limit, no room, making closed: the server's sentence, and nothing asks for another PDF", () => {
    for (const [status, sentence] of [
      [429, "You can add 5 books a day. Try again tomorrow."],
      [429, "Your other PDF is still being added. Try again when that is done."],
      [503, "PanelSummary has no room for new books right now. Try again later."],
      [403, "Making manga is only open to the site owner right now."],
    ] as const) {
      const html = refused(status, sentence);
      expect(html, sentence).toContain(`>${sentence}</p>`);
      expect(html, sentence).not.toMatch(/another PDF|different PDF/i);
      expect(html, sentence).not.toContain("What to do:"); // the sentence says it already
      expect(inputs(html), sentence).toHaveLength(1);
      expect(html.match(/data-main-action/g), sentence).toHaveLength(1);
    }
    expect(buttons(refused(429, "You can add 5 books a day. Try again tomorrow."))).toEqual([]);
    expect(buttons(refused(429, "Your other PDF is still being added. Try again when that is done."))).toEqual(["Try again"]);
  });
  it("a refusal that is about this PDF still asks for another one", () => {
    expect(refused(422, "The PDF has no extractable text.")).toContain("Choose another PDF");
    expect(refused(400, "That file is not a PDF")).toContain("Choose another PDF");
  });
});
