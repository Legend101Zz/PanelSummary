import { describe, expect, it } from "vitest";
import { STAND_INS_NOTE, STAND_INS_TITLE, aboutHeading, kickerParts, madeByLine, notHereHint, readerEnd, settingsLede, shelfButton, shelfIntro, shelfLabel, standInDetail, usedWords } from "./words";
import { detailText, type OwnKeyStop } from "./api";
import { CONTINUE_CHOOSE, CONTINUE_CHOOSE_DONE, CONTINUE_CHOOSE_LEGEND, CONTINUE_LEAD, CONTINUE_TITLE, PARTS_NOTE, PARTS_TITLE, continueLabel, partLabel, partStatusWord } from "./words";
import { DRAWING_AGAIN, DRAWING_STARTING, UNKNOWN_PAGE_REASON, stoppedLine, stoppedNote, bookFacts, failedStageLine, moneyRange, plainReason, readableReason, providerStopLines, scopeLabel, stageLine, readButton } from "./words";
import { FALLBACK_LIMITS, freeBlockWords, limitItems, limitsSentence, limitsSettingsLine, notPdfText, ownKeyDrawing, readSummary, sampleLandingSentence, sampleRunFacts, tooLargeText, withNextStep } from "./words";

describe("words", () => {
  it("maps a token limit to a plain sentence", () => {
    expect(plainReason("token limit hit").plain).toMatch(/ran out of room/);
  });
  it("never shows an unknown raw text as the plain reason", () => {
    const r = plainReason("replay: page 7 is set to fail (FAIL_PAGES), call 2 of 2");
    expect(r.plain).toBe(UNKNOWN_PAGE_REASON);
    expect(r.detail).toBe("replay: page 7 is set to fail (FAIL_PAGES), call 2 of 2");
    expect(plainReason("odd text", "The model could not finish drawing the pages.").plain).toBe("The model could not finish drawing the pages.");
  });
  it("never takes a crash recorded by the job runner for a readable sentence", () => {
    // runner.py records a crash as "<ExceptionClass>: <message>"; it can start with a capital and end with a full stop
    const raw = "RuntimeError: understanding failed after 2 attempts: the book understanding did not pass the checks: section s3 has no claims.";
    const r = plainReason(raw, "The model could not finish reading the book.");
    expect(r.plain).toBe("The model could not finish reading the book.");
    expect(r.detail).toBe(raw);
  });
  it("words a stopped run and a run that starts again", () => {
    expect(stoppedLine(3, 16)).toBe("Stopped at 3 of 16 pages");
    expect(stoppedLine(0, 16)).toBe("Stopped before drawing");
    expect(stoppedNote(3, 16)).toBe("The pages already drawn stay. Resume drawing draws the other 13.");
    expect(stoppedNote(1, 2)).toBe("The page already drawn stays. Resume drawing draws the other 1.");
    expect(DRAWING_AGAIN).toBe("Drawing is starting again");
    expect(DRAWING_STARTING).toBe("Starting to draw");
  });
  it("does not match 429 inside a longer number", () => {
    expect(plainReason("page 14290 broke").plain).not.toMatch(/busy/);
    expect(plainReason("HTTP 429").plain).toMatch(/busy/);
  });
  it("words an edition that waits for a plan review in the stage line", () => {
    expect(stageLine("awaiting_plan_review", [], 16)).toBe("The plan is ready: 16 pages");
    expect(stageLine("awaiting_plan_review", [], 1)).toBe("The plan is ready: 1 page");
  });
  it("marks the PDF page count in the meta line", () => {
    const b: any = { page_count: 22, section_count: 4, word_count: 4775 };
    expect(bookFacts(b)).toBe("PDF: 22 pages, 4 sections, 4,775 words");
  });
  it("formats money", () => {
    expect(moneyRange({ low: 0.6, high: 1.1 })).toBe("$0.60 to $1.10");
  });
  it("joins message and blocking reasons with punctuation", () => {
    expect(detailText({ message: "Book too long", blocking_reasons: ["Too many words (50,000)."] })).toBe("Book too long. Too many words (50,000).");
  });
  it("words the plain reason of a page that failed every check", () => {
    expect(plainReason("rejected on every submit (max_submits)").plain).toBe("Each version of this page that the model wrote failed the page checks.");
  });
  it("says 'Drawn, n key points left out' when every page is drawn (G-O1)", () => {
    const pages: any[] = [{ page_number: 1, status: "accepted" }, { page_number: 2, status: "accepted" }];
    expect(stageLine("completed_with_failures", pages, 2, { keyPointsLeftOut: 2 })).toBe("Drawn, 2 key points left out");
    expect(stageLine("completed_with_failures", pages, 2, { keyPointsLeftOut: 1 })).toBe("Drawn, 1 key point left out");
    expect(stageLine("completed_with_failures", [{ page_number: 1, status: "failed" }, ...pages] as any, 3)).toBe("Finished, but 1 page is missing");
  });
  it("names the stage of a run that stopped with an error", () => {
    expect(failedStageLine("reading")).toBe("Stopped with an error while reading the book");
    expect(failedStageLine("planning")).toBe("Stopped with an error while planning the pages");
    expect(failedStageLine("drawing")).toBe("Stopped with an error while drawing the pages");
  });
  it("tells the next step of the three MiniMax stops", () => {
    const limit = providerStopLines({ code: "PROVIDER_LIMIT", type: "rate_limit_error", message: "Token Plan usage limit reached" }, 11);
    expect(limit.plain).toContain("11 pages were not tried yet");
    expect(limit.detail).toBe("rate_limit_error: Token Plan usage limit reached");
    // `what` is the sentence without the pages kept (a phone shows the pages in the strip under the buttons)
    expect(limit.what).toBe("MiniMax says the usage limit is reached (the plan limit or a short rate limit). Nothing more was sent, so nothing more was spent.");
    expect(limit.plain.startsWith(limit.what)).toBe(true);
    // a failure reason names no button: each place that shows it names its own (Try again, Resume drawing, ...)
    expect(plainReason("insufficient_quota (2056)").plain).not.toMatch(/press/i);
    // only the person who runs the site is told where the key lives
    expect(providerStopLines({ code: "PROVIDER_AUTH" }, 0, true).next).toBe("Check the MiniMax key on the PanelSummary server (MINIMAX_API_KEY) and your MiniMax plan. Then press Resume drawing.");
    expect(providerStopLines({ code: "PROVIDER_AUTH" }).next).toBe("The drawing stopped on our side. Try again later.");
    expect(providerStopLines({ code: "PROVIDER_AUTH" }, 3, false).next).not.toMatch(/MINIMAX_API_KEY|Resume/);
    expect(providerStopLines({ code: "PROVIDER_UNAVAILABLE" }).next).toBe("Wait a few minutes. Then press Resume drawing.");
  });
  it("labels what a run draws", () => {
    expect(scopeLabel(null, 5)).toBeNull();
    expect(scopeLabel({ section_ids: ["s1"] }, 5)).toBe("Drawing 1 of 5 sections");
    expect(scopeLabel({ pdf_page_from: 3, pdf_page_to: 40 }, 5)).toBe("PDF pages 3\u201340");
  });
});

describe("U1 copy", () => {
  it("shows every limit before the upload (#49)", () => {
    expect(limitItems(FALLBACK_LIMITS)).toEqual(["Selectable text, not a scan", "In English", "Up to 60 MB", "Up to 75 PDF pages", "Up to 17,500 words"]);
    expect(limitsSentence(FALLBACK_LIMITS)).toBe("A PDF with selectable text, in English, up to 60 MB, 75 PDF pages and 17,500 words.");
    expect(limitItems({ max_pdf_size_mb: 10, max_pdf_pages: 5, max_source_words: 1000 })[2]).toBe("Up to 10 MB");
  });
  it("words the upload errors with a next step", () => {
    expect(notPdfText("notes.txt")).toBe("notes.txt is not a PDF. Choose a .pdf file.");
    expect(tooLargeText("big.pdf", 72 * 1048576, 60)).toBe("big.pdf is 72 MB. The limit is 60 MB.");
    expect(withNextStep("The PDF has no extractable text.")).toBe("The PDF has no extractable text. Use a PDF with selectable text.");
    expect(withNextStep("The PDF has no extractable body text")).toBe("The PDF has no extractable body text. Use a PDF with selectable text.");
    expect(withNextStep("FileDataError: Failed to open stream")).toBe("The PDF could not be read. The file may be damaged. Choose another PDF.");
    expect(withNextStep("That file is not a PDF")).toBe("The PDF could not be read. The file may be damaged. Choose another PDF.");
  });
  it("turns the parse message into plain words", () => {
    expect(readSummary("Parsed 22 pages into 4 sections and 10 source units")).toBe("Read 22 PDF pages and found 4 sections.");
    expect(readSummary("Parsed 1 page into 1 section and 2 source units")).toBe("Read 1 PDF page and found 1 section.");
    expect(readSummary("Something else")).toBe("Something else");
  });
  it("writes the sample run from real fields, with the first page of any number when page_1_at is absent", () => {
    const edition = {
      page_total: 18,
      pages_accepted: 18,
      created_at: "2026-10-09T10:07:38.810000+00:00",
      finished_at: "2026-10-09T10:14:46.695000+00:00",
      active_seconds: null,
      totals: { cost_usd: 0.460227 },
      timings: { generate_started_at: "2026-10-09T10:07:39.478000+00:00", first_page_at: "2026-10-09T10:11:26.164000+00:00" },
    };
    const pre: any = { estimated_manga_pages: { low: 11, high: 18 }, estimated_minutes: { first_page: { low: 2, high: 31 }, total: { low: 5, high: 58 } }, estimated_cost_usd: { low: 0.33, high: 0.75 } };
    const f = sampleRunFacts(edition, pre);
    expect(sampleLandingSentence("Four Tales", 4, 22, f)).toBe("Four Tales: 4 sections, 22 PDF pages, 18 manga pages, drawn in 7 min 08 s. The estimate before the run was 5 to 58 min.");
  });
  it("words the limits of Settings", () => {
    expect(limitsSettingsLine({ ...FALLBACK_LIMITS, page_attempts: 2, page_concurrency: 4 })).toBe("A book can be up to 60 MB, 75 PDF pages and 17,500 words. A page gets 2 tries, and 4 pages are drawn at the same time.");
  });
});

describe("Gate 1 fix wave copy", () => {
  it("splits an error text into what happened and the next step", async () => {
    const w = await import("./words");
    expect(w.splitNextStep(`big.pdf is 72 MB. The limit is 60 MB. ${w.tooLargeNext(60)}`)).toEqual({ title: "big.pdf is 72 MB. The limit is 60 MB.", next: "Choose a PDF of 60 MB or less." });
    expect(w.splitNextStep(w.withNextStep("FileDataError: x"))).toEqual({ title: "The PDF could not be read. The file may be damaged.", next: "Choose another PDF." });
    expect(w.splitNextStep("The server answered 502. Try again in a moment.")).toEqual({ title: "The server answered 502.", next: "Try again in a moment." });
    expect(w.splitNextStep("Something else")).toEqual({ title: "Something else", next: null });
  });
  it("shows the thinking level that is sent", async () => {
    const w = await import("./words");
    expect(w.thinkingSent("MiniMax-M3.1-Flash-Preview", "off")).toBe("low");
    expect(w.thinkingSent("MiniMax-M3.1-Flash-Preview", "low")).toBe("low");
    expect(w.thinkingSent("MiniMax-M3", "off")).toBe("off");
  });
});

describe("replay worker status copy", () => {
  it("says that no key is used, never 'key set', in replay mode", async () => {
    const w = await import("./words");
    expect(w.workerStatusLine({ reachable: true, key_set: false, replay: true })).toEqual({ ok: true, text: w.REPLAY_WORKER_LINE });
    expect(w.REPLAY_WORKER_LINE).toBe("Replay worker: no MiniMax key is used; pages come from a saved run.");
    expect(w.workerStatusLine({ reachable: true, key_set: true, replay: true }).text).not.toMatch(/key set/i);
  });
  it("keeps the real-worker lines", async () => {
    const w = await import("./words");
    expect(w.workerStatusLine({ reachable: true, key_set: true, replay: false })).toEqual({ ok: true, text: "MiniMax key set" });
    expect(w.workerStatusLine({ reachable: true, key_set: false, replay: false })).toEqual({ ok: false, text: "MiniMax key not set" });
    expect(w.workerStatusLine({ reachable: false, key_set: false, replay: false })).toEqual({ ok: false, text: "Drawing service not reachable" });
  });
});

describe("readableReason", () => {
  const raw = "detail: the Cat's 'very foolish Dog' judgement restates the neighbouring Cat-scorn claim k41";
  const claims = new Map([
    ["k41", "The Cat scorns the Dog"],
    ["k3", "Short one"],
    ["k12", "A very long claim text that goes on and on and on well past sixty characters in length"],
  ]);
  it("replaces the id with the claim text and drops the prefix", () => {
    expect(readableReason(raw, claims)).toBe(`The Cat's 'very foolish Dog' judgement restates the neighbouring Cat-scorn "The Cat scorns the Dog"`);
  });
  it("says another key point when the text is not known", () => {
    const r = readableReason(raw);
    expect(r).toBe("The Cat's 'very foolish Dog' judgement restates the neighbouring Cat-scorn another key point");
    expect(r).not.toMatch(/k41/);
    expect(readableReason(raw, new Map([["k1", "x"]]))).not.toMatch(/k41/);
  });
  it("handles a list of ids and shortens long text", () => {
    expect(readableReason("Same as claims k3 and k12.", claims)).toBe(`Same as "Short one" and "A very long claim text that goes on and on and on well past…".`);
    expect(readableReason("claims k3 and k12")).toBe("Another key point");
  });
  it("handles brackets and bare ids", () => {
    expect(readableReason("Repeats the point (k3).", claims)).toBe(`Repeats the point "Short one".`);
    expect(readableReason("Repeats k3 here", claims)).toBe(`Repeats "Short one" here`);
  });
  it("keeps a reason with no id", () => {
    expect(readableReason("Too minor for a page.", claims)).toBe("Too minor for a page.");
  });
  it("does not touch words that are not claim ids", () => {
    expect(readableReason("Good for kids.", claims)).toBe("Good for kids.");
    expect(readableReason("It is a k9 unit.", claims)).toBe("It is a k9 unit.");
    expect(readableReason("It is a k9 unit.")).toBe("It is a another key point unit.");
  });
});

describe("readableReason, case", () => {
  it("finds an upper-case id and strips a capitalised machine prefix", () => {
    const claims = new Map([["k41", "The Cat scorns the Dog"]]);
    expect(readableReason("Detail: restates Claim K41", claims)).toBe('Restates "The Cat scorns the Dog"');
  });
});


describe("stand-ins (D30)", () => {
  it("names a neutral item in plain words and falls back to the item's own name", () => {
    expect(usedWords("quad_large")).toBe("a large four-legged figure");
    expect(usedWords("generic_passage")).toBe("a plain passage");
    expect(usedWords("thing_long")).toBe("a long shape");
    expect(usedWords("city_square")).toBe("a city square");
    expect(usedWords("")).toBe("a plain figure");
  });
  it("says a neutral figure or prop is labelled, a near match is drawn as, and a place has no label", () => {
    expect(standInDetail({ type: "cast", name: "The Calf", wanted: "a young elephant", used: "quad_large", fit: "none" })).toBe("a large four-legged figure, labelled");
    expect(standInDetail({ type: "prop", name: "", wanted: "a blade-bone", used: "thing_long", fit: "none" })).toBe("a long shape, labelled");
    expect(standInDetail({ type: "cast", name: "The Mouse", wanted: "a mouse", used: "rat", fit: "near" })).toBe("drawn as a rat");
    expect(standInDetail({ type: "place", name: "The Maze", wanted: "the maze", used: "generic_passage", fit: "none" })).toBe("a plain passage");
  });
  it("keeps the section title and note short and plain", () => {
    expect(STAND_INS_TITLE).toBe("Drawn as stand-ins");
    expect(STAND_INS_NOTE.length).toBeLessThan(200);
  });
});

describe("readButton (one rule for the read button label)", () => {
  it("says Continue only when this browser has a saved place on page 2 or later, and then says where it is kept", () => {
    expect(readButton(5)).toEqual({ label: "Continue from page 5", hint: "Your place is saved in this browser only." });
    expect(readButton(2).label).toBe("Continue from page 2");
  });
  it("says Start reading with no hint when this browser has no place or the place is page 1", () => {
    expect(readButton(null)).toEqual({ label: "Start reading", hint: null });
    expect(readButton(1)).toEqual({ label: "Start reading", hint: null });
  });
});

describe("continue with the next section (M1)", () => {
  it("labels a part with its pages in the series numbering", () => {
    expect(partLabel(2, 23, 40)).toBe("Part 2 · pages 23–40");
    expect(partLabel(1, 1, 1)).toBe("Part 1 · page 1");
    expect(partLabel(3, 41, null)).toBe("Part 3 · from page 41");
  });
  it("labels the Continue button by the section or the count", () => {
    expect(continueLabel(["Chapter Two"])).toBe("Continue with “Chapter Two”");
    expect(continueLabel(["A", "B"])).toBe("Continue with 2 sections");
    expect(continueLabel([])).toBe("Choose a section to continue");
  });
  it("never uses the words of the Generate button (the test hook is one button 'Generate manga')", () => {
    const all = [CONTINUE_CHOOSE, CONTINUE_CHOOSE_DONE, CONTINUE_CHOOSE_LEGEND, CONTINUE_LEAD, CONTINUE_TITLE, PARTS_NOTE, PARTS_TITLE, continueLabel(["x"]), continueLabel(["x", "y"]), continueLabel([]), partLabel(2, 3, 4)];
    for (const text of all) expect(text.toLowerCase()).not.toContain("generate");
  });
  it("says a part's status in one phrase, and nothing for a complete part", () => {
    expect(partStatusWord("complete", 0)).toBeNull();
    expect(partStatusWord("completed_with_failures", 2)).toBe("2 pages not drawn");
    expect(partStatusWord("completed_with_failures", 0)).toBe("Some points are not covered");
    expect(partStatusWord("drawing", 0)).toBe("Drawing");
    expect(partStatusWord("failed", 0)).toBe("Stopped");
  });
});

describe("version text", () => {
  it("names the version it is given", async () => {
    const w = await import("./words");
    const { APP_VERSION } = await import("./version");
    expect(APP_VERSION).toBe("v0.4");
    expect(w.settingsVersion(APP_VERSION)).toBe("PanelSummary v0.4");
  });
  it("confirms a saved choice in words", async () => {
    const w = await import("./words");
    expect(w.settingSaved("Dark")).toBe("Saved: Dark.");
  });
});

describe("Add a book in the B look", () => {
  it("lists what works with the limits of the server", async () => {
    const w = await import("./words");
    const items = w.whatWorks({ max_pdf_size_mb: 10, max_pdf_pages: 5, max_source_words: 1000 });
    expect(items.map((i) => i.bold)).toEqual(["A PDF with text you can select", "In English", "Up to 10 MB", "Up to 5 PDF pages and 1,000 words"]);
    expect(items.map((i) => i.icon)).toEqual(["file", "book", "upload", "pages"]);
  });

  it("writes a file size and the sent part of it", async () => {
    const w = await import("./words");
    expect(w.uploadSentText(3250585, 0.62)).toBe("3.1 MB · 1.9 MB sent");
    expect(w.fileSizeText(2048)).toBe("2 KB");
    expect(w.uploadSentText(3250585, 0)).toBe("3.1 MB · 0 KB sent");
    expect(w.fileSizeText(10)).toBe("1 KB");
    expect(w.uploadSentText(1048576, 2)).toBe("1.0 MB · 1.0 MB sent");
  });

  it("words the three upload errors of the frames, and the rest", async () => {
    const w = await import("./words");
    const large = w.uploadProblem({ fileName: "big.pdf", message: "big.pdf is 84 MB. The limit is 60 MB.", next: "Choose a PDF of 60 MB or less.", failed: { limit: "size", fileMb: 84 } });
    expect(large).toMatchObject({ kind: "too-large", title: "This PDF is too large", what: "big.pdf is 84 MB. The limit is 60 MB." });
    const scan = w.uploadProblem({ fileName: "scan.pdf", message: "The PDF has no extractable text.", next: "Use a PDF with selectable text.", failed: { limit: "scan" } });
    expect(scan).toMatchObject({ kind: "no-text", title: "We couldn’t find any text", what: "scan.pdf looks like photos of pages, so there is no text to read." });
    const word = w.uploadProblem({ fileName: "notes.docx", message: w.notPdfText("notes.docx").replace(" Choose a .pdf file.", ""), next: "Choose a .pdf file.", failed: null });
    expect(word).toMatchObject({ kind: "not-pdf", title: "This file is not a PDF", what: "notes.docx is a Word file.", todo: "Save it as a PDF, then add it again." });
    expect(w.uploadProblem({ fileName: "a.xyz", message: "a.xyz is not a PDF.", next: "Choose a .pdf file.", failed: null }).what).toBe("a.xyz is not a PDF.");
    const other = w.uploadProblem({ fileName: "a.pdf", message: "The server answered 502.", next: "Try again in a moment.", failed: null });
    expect(other).toMatchObject({ kind: "other", what: "The server answered 502.", todo: "Try again in a moment." });
    // a damaged file: the button already says "Choose another PDF"
    expect(w.uploadProblem({ fileName: "a.pdf", message: "The PDF could not be read. The file may be damaged.", next: "Choose another PDF.", failed: null }).todo).toBeNull();
  });
  it("a PDF that the server could not read just now is not called damaged, on any screen: its sentence is shown as it is", async () => {
    const w = await import("./words");
    const now = "We could not read this PDF right now. Upload it again in a few minutes.";
    expect(w.withNextStep(w.failedReason(now))).toBe(now); // the shelf, the book page and a visitor's page
    const p = w.uploadProblem({ fileName: "a.pdf", message: w.withNextStep(now), next: null, failed: null }); // the upload page
    expect(JSON.stringify(p)).not.toMatch(/damaged/i);
    expect(p.what).toBe(now);
  });
  it("the upload errors that do not say whether the PDF was added, or that are about the person or a book that went", async () => {
    const w = await import("./words");
    const of = (about: "unsure" | "signed-out" | "gone" | "stranger", message = "", next: string | null = null) => w.uploadProblem({ fileName: "a.pdf", message, next, failed: null, about });
    expect(w.UPLOAD_MAY_BE_THERE).toBe("Your PDF may have been added: look at your shelf.");
    expect(of("unsure", "The server answered 502.", w.TRY_AGAIN_NEXT)).toEqual({ kind: "unsure", title: "We can’t tell if this PDF was added", what: "The server answered 502. Your PDF may have been added: look at your shelf.", todo: "Try again in a moment." });
    expect(of("unsure").what).toBe("Your PDF may have been added: look at your shelf.");
    expect(of("signed-out", "Sign in first.")).toEqual({ kind: "signed-out", title: "We couldn’t add this PDF", what: "Sign in first.", todo: null });
    expect(of("gone")).toEqual({ kind: "gone", title: "This book was removed.", what: null, todo: null });
    const stranger = of("stranger");
    expect(`${stranger.title} ${stranger.what}`).toBe(w.REMOVE_BOOK.notYou);
  });
});

describe("the paid buttons' \"Press again\" lines (the press guard)", () => {
  it("one line for each paid button of the book page", async () => {
    const { PAID_AGAIN } = await import("./words");
    expect(PAID_AGAIN).toEqual({
      generate: "Press again to generate the manga.",
      draw: "Press again to draw the pages.",
      resume: "Press again to resume drawing.",
      keep: "Press again to keep drawing.",
      tryAgain: "Press again to try again.",
      retry: "Press again to retry the failed pages.",
      continueNext: "Press again to continue with the next section.",
      redraw: "Press again to draw this page again.",
    });
  });
});

describe("words for a hosted site", () => {
  it("the server being unreachable: the plain line for everyone, the operator's check only on request", async () => {
    const w = await import("./words");
    expect(w.OFFLINE_SENTENCE).toBe("Can't reach PanelSummary. Try again in a minute.");
    expect(w.offlineSentence(false)).toBe("Can't reach PanelSummary. Try again in a minute.");
    expect(w.offlineSentence(true)).toBe("Can't reach the PanelSummary server. Check that it is running (./start.sh).");
    expect(w.bookOfflineLine(false)).toBe(w.OFFLINE_SENTENCE);
    expect(w.bookOfflineLine(true)).toMatch(/\.\/start\.sh/);
    expect(w.bookLoadErrorLine(false)).not.toMatch(/start\.sh|server is running/);
    expect(w.bookLoadErrorLine(true)).toMatch(/\.\/start\.sh/);
  });
  it("a started upload with no job: the operator's runner check, or try again", async () => {
    const w = await import("./words");
    expect(w.noJobNext(true)).toBe(w.NO_JOB_NEXT);
    expect(w.noJobNext(false)).toBe(w.TRY_AGAIN_NEXT);
  });
  it("Settings and About speak for a server that is not on this computer", async () => {
    const w = await import("./words");
    expect(w.SETTINGS_LEDE).toBe("Your reading settings, your privacy and your account.");
    expect(w.SETTINGS_LEAVES).toBe("The book text and a preview of each page go to MiniMax to make the manga.");
    expect(w.SETTINGS_DATA).toBe("On the PanelSummary server.");
  });
  it("no sentence for a visitor names this computer, a command or an environment key", async () => {
    const w = await import("./words");
    for (const t of [w.OFFLINE_SENTENCE, w.SETTINGS_LEDE, w.SETTINGS_LEAVES, w.SETTINGS_DATA, w.PROVIDER_AUTH_PLAIN_NEXT, w.bookOfflineLine(false), w.bookLoadErrorLine(false), w.noJobNext(false)]) {
      expect(t).not.toMatch(/start\.sh|stop\.sh|MINIMAX_API_KEY|your computer|backend|MongoDB/);
    }
  });
  it("the 404 line follows accounts: private or removed manga exist only with them", async () => {
    const { notFoundLine } = await import("./words");
    expect(notFoundLine({ accounts: true, feed: false, share: false })).toBe("The link may be old, or the manga was made private or removed.");
    expect(notFoundLine({ accounts: false, feed: false, share: true })).toBe("The link may be old, or the address may be mistyped.");
  });
  it("a manga that is not there or not for this person", async () => {
    const { NOT_HERE } = await import("./words");
    expect(NOT_HERE.title).toBe("This manga is not here.");
    expect("hint" in NOT_HERE).toBe(false); // the hint depends on who reads it: notHereHint
  });
  it("Delete account: the button, the dialog and the owner line", async () => {
    const { ACCOUNT } = await import("./words");
    expect(ACCOUNT.deleteButton).toBe("Delete account…");
    expect(ACCOUNT.ownerCantDelete).toBe("The owner account can't be deleted here.");
    expect(ACCOUNT.sampleCantDelete).toBe("This account holds the site's sample book, so it can't be deleted here.");
    expect(ACCOUNT.deleteTitle).toBe("Delete your account?");
    expect(ACCOUNT.deleteBody).toEqual([
      "This deletes your account: your name, handle, email address, photo address and sign-ins. You can't undo this.",
      "When you press Generate for a book, MiniMax, the AI service, reads it and makes reading notes. Books with reading notes stay with us, private ones too: the PDF, its text, the notes, the plans and the drawn pages. We remove your account from them, and nobody can open them on the site, not even you. Your other books are deleted.",
      "If you used free pages, we also keep a code made from your Google id and how many pages you used. The code can't be turned back into the id.",
    ]);
    expect(ACCOUNT.deleteUnclear).toBe("We could not tell whether your account was deleted. Load this page again: if you are still signed in, your account is still there. Some of your books may already be gone.");
    expect(ACCOUNT.deleteSignedOut).toBe("You are signed out, so we could not tell whether your account was deleted. Sign in again: if your books are still there, it was not deleted. If you are asked to choose a handle, it was deleted, and this is a new account.");
    expect(ACCOUNT.deleted).toBe("Your account was deleted.");
    expect(ACCOUNT.deleteField("sample")).toBe("Type @sample to confirm");
    expect(ACCOUNT.deleteCancel).toBe("Cancel");
    expect(ACCOUNT.deleteConfirm).toBe("Delete my account");
  });
  it("who made it: you, @handle, or nobody named", async () => {
    const { madeByWho } = await import("./words");
    expect(madeByWho(true, "sample_owner")).toBe("made by you");
    expect(madeByWho(true, null)).toBe("made by you");
    expect(madeByWho(false, "sample_owner")).toBe("made by @sample_owner");
    expect(madeByWho(false, null)).toBe("");
  });
});

describe("readerEnd: the reader's dead ends say nothing of making to a visitor (final review m-4)", () => {
  it("the maker keeps the words that say what to do next", () => {
    expect(readerEnd("missing", true, false).lines).toEqual(["This edition does not exist."]);
    expect(readerEnd("empty", true, false).lines).toEqual(["This book has no manga yet. Generate it from the book's page."]);
  });
  it("a visitor reads the same words as every other not-here page, and no word of making", () => {
    expect(readerEnd("missing", false, false).lines).toEqual(["This manga is not here.", "Check the link, or go to the shelf."]);
    expect(readerEnd("empty", false, false).lines).toEqual(["No manga to read yet."]);
    for (const kind of ["missing", "empty", "load"] as const) {
      const text = readerEnd(kind, false, false).lines.join(" ");
      expect(text).not.toMatch(/Generate|Resume|Retry|draw|MiniMax|server is running/i);
    }
  });
  it("the maker on an address that has no edition and no book reads the hint and the button in the same voice", () => {
    // no book loaded, so the book says nothing of making; the viewer is the maker: "your shelf", over "Go to my shelf"
    expect(readerEnd("missing", false, false, true).lines).toEqual(["This manga is not here.", "Check the link, or go to your shelf."]);
    expect(readerEnd("missing", false, false, false).lines).toEqual(["This manga is not here.", "Check the link, or go to the shelf."]);
    expect(readerEnd("missing", false, false).lines).toEqual(["This manga is not here.", "Check the link, or go to the shelf."]);
    // the viewer's word changes nothing for a book the person may make
    expect(readerEnd("missing", true, false, true).lines).toEqual(["This edition does not exist."]);
  });
  it("a failed load says to check the server only where operator hints show", () => {
    expect(readerEnd("load", true, true).lines.join(" ")).toContain("Check that the PanelSummary server is running.");
    expect(readerEnd("load", false, false).lines.join(" ")).toContain("Try again in a minute.");
  });
});

describe("words for people who cannot make manga", () => {
  it("a signed-in person has a shelf of their own, a guest reads on the shelf", () => {
    expect([shelfLabel(true), shelfLabel(false)]).toEqual(["My shelf", "Shelf"]);
    expect([shelfButton(true), shelfButton(false)]).toEqual(["Go to my shelf", "Go to the shelf"]);
    expect(notHereHint(false)).toBe("Check the link, or go to the shelf.");
    expect(notHereHint(true)).toBe("Check the link, or go to your shelf.");
  });
  it("About and the lede say nothing a visitor does not have", () => {
    expect(aboutHeading(false)).toBe("About PanelSummary");
    expect(aboutHeading(true)).toBe("What leaves your computer");
    expect(settingsLede(false)).not.toMatch(/privacy/i);
    expect(settingsLede(false)).toBe("Your reading settings, and how to sign in.");
    expect(settingsLede(true)).toBe("Your reading settings, your privacy and your account.");
  });
  it("the kicker keeps the handle apart, as typed", () => {
    const k = kickerParts("Oscar Wilde", "sample_owner", false);
    expect(k.handle).toBe("@sample_owner");
    expect(k.lead + k.handle).toBe(madeByLine("Oscar Wilde", "sample_owner"));
    expect(kickerParts("Oscar Wilde", "sample_owner", true).handle).toBeNull();
  });
  it("the kicker's lead and handle read like madeByLine in every case", () => {
    for (const [author, handle] of [["Oscar Wilde", "sample_owner"], ["  Oscar Wilde ", null], ["", "sample_owner"], [undefined, null]] as const) {
      const k = kickerParts(author, handle, false);
      expect(k.lead + (k.handle ?? "")).toBe(madeByLine(author, handle));
    }
    expect(kickerParts("Oscar Wilde", null, true)).toEqual({ lead: "Book by Oscar Wilde · made by you", handle: null });
    expect(kickerParts(null, null, true)).toEqual({ lead: "Made by you", handle: null });
  });
  it("Keep private says on or off once", async () => {
    const { KEEP_PRIVATE } = await import("./words");
    expect(KEEP_PRIVATE.on).toBe("Private, only you and the site owner can see it");
    expect(KEEP_PRIVATE.onSiteOwner).toBe("Private, only you see it");
    expect(KEEP_PRIVATE.off).toBe("Public, anyone can read it. Public manga show in the feed with your handle.");
    expect(KEEP_PRIVATE.offMembersBook).toBe("Public, anyone can find it on this site and read it");
    expect(KEEP_PRIVATE.offUndrawn).toBe("Public once its first page is drawn. Public manga show in the feed with your handle.");
    expect(KEEP_PRIVATE.offUndrawnMembersBook).toBe("Public once its first page is drawn: then anyone can find it on this site and read it");
  });
});

describe("removing one book", () => {
  it("has its words letter for letter", async () => {
    const { REMOVE_BOOK } = await import("./words");
    expect(REMOVE_BOOK).toMatchObject({ button: "Remove this book…", title: "Remove this book?", confirm: "Remove it", cancel: "Cancel", busy: "Removing" });
  });
  it("is told on the Privacy page, in the part about deleting, without changing its date", async () => {
    const { PRIVACY_SECTIONS, PRIVACY_UPDATED } = await import("./words");
    const section = PRIVACY_SECTIONS.find((s) => s.id === "delete")!;
    const text = section.paragraphs.map((p) => p.join(""));
    const read = text.findIndex((p) => p.startsWith("Books that MiniMax has read and made reading notes for stay"));
    expect(text[read + 1]).toBe("You can also remove one book, from its page. The same happens to it: if MiniMax has read it and made reading notes for it, it stays with no owner; if not, it is deleted.");
    expect(text[text.length - 1].startsWith("Backups made before that")).toBe(true);
    expect(PRIVACY_UPDATED).toBe("Last updated 23 December 2026.");
  });
});

describe("the stop of a free run never reads as a stop of MiniMax", () => {
  const all = (code: string) => {
    const l = providerStopLines({ code }, 3);
    return [l.title, l.plain, l.what, l.next, l.detail].join(" ");
  };
  it.each([
    ["FREE_PAGES_OUT", "Your free pages ran out"],
    ["FREE_DAY_CAP", "Free pages were used up for the day"],
    ["FREE_NOT_WORKING", "PanelSummary can't draw right now"],
  ])("%s: %s", (code, title) => {
    expect(providerStopLines({ code }).title).toBe(title);
    expect(all(code)).not.toMatch(/MiniMax|key|credits|plan\b|spent/i);
  });
  it("a refusal of ours that the page does not know yet is not blamed on MiniMax either", () => {
    expect(all("FREE_SOMETHING_NEW")).not.toMatch(/MiniMax/);
  });
});

describe("freeBlockWords", () => {
  const b = (code: string, message: string | null = null) => ({ code, message, times: null }) as Parameters<typeof freeBlockWords>[0];
  it("the day's budget: `for now` when the pages come back on the reader's own today, else `for today`", () => {
    expect(freeBlockWords(b("FREE_DAY_BUDGET"), { when: "today at 4:00 pm" })).toMatchObject({ title: "Free pages are used up for now.", more: ["They come back today at 4:00 pm."] });
    expect(freeBlockWords(b("FREE_DAY_BUDGET"), { when: "tomorrow at 5:30 am" }).title).toBe("Free pages are used up for today.");
    expect(freeBlockWords(b("FREE_DAY_BUDGET")).title).toBe("Free pages are used up for today.");
  });
  it("the limit that everyone shares: today's is not gone when it comes back on the reader's own today", () => {
    const soft = (when: string | null, left: number | null = null) => freeBlockWords(b("FREE_DAY_BUDGET"), { when, left }).soft;
    expect(soft("today at 4:00 pm")).toEqual(["We share a daily limit across everyone, and it is used up for now."]);
    expect(soft("today at 4:00 pm", 6)).toEqual(["You still have 6 free pages. We share a daily limit across everyone, and it is used up for now."]);
    for (const when of ["tomorrow at 5:30 am", null]) expect(soft(when)).toEqual(["We share a daily limit across everyone, and today's is gone."]);
  });
  it("a code that the page does not know has the server's sentence, or a general one", () => {
    expect(freeBlockWords(b("FREE_LATER_RULE", "New free manga start again on Monday."))).toEqual({ title: "New free manga start again on Monday.", more: [], soft: [] });
    for (const none of [null, "", "  "]) expect(freeBlockWords(b("FREE_LATER_RULE", none)).title).toBe("This manga can't be drawn right now.");
  });
});

describe("the line under My shelf", () => {
  it("counts both rows, and says what to do with a volume", () => {
    expect(shelfIntro(5, 3)).toBe("5 volumes made by you. 3 saved from the feed. Pick one up to see what you can do with it.");
    expect(shelfIntro(1, 1)).toBe("1 volume made by you. 1 saved from the feed. Pick one up to see what you can do with it.");
  });
  it("names only the row that has something: nobody is told of zero", () => {
    expect(shelfIntro(5, 0)).toBe("5 volumes made by you. Pick one up to see what you can do with it.");
    expect(shelfIntro(0, 3)).toBe("3 volumes saved from the feed. Pick one up to see what you can do with it.");
    expect(shelfIntro(0, 1)).toBe("1 volume saved from the feed. Pick one up to see what you can do with it.");
    expect(shelfIntro(0, 0)).toBe("");
  });
});

describe("a manga on the person's own key", () => {
  const w = ownKeyDrawing("MiniMax", "MiniMax M3.1 Flash");
  it("says who pays, what it costs and what it takes of the connection", () => {
    expect(w.estimate.title).toBe("Draws with your own key (MiniMax M3.1 Flash).");
    expect(w.estimate.bills({ low: 0.44, high: 1.23 })).toBe("Your provider bills you about $0.44 to $1.23.");
    expect(w.estimate.bills({ low: 0.02, high: 0.02 })).toBe("Your provider bills you about $0.02.");
    expect(w.estimate.data(12)).toBe("Drawing uses about 12 MB of your internet connection.");
    expect(w.who).toBe("My own key, MiniMax M3.1 Flash");
  });

  it("names each stop, what stays and what to do", () => {
    const said = (code: OwnKeyStop, drawn: number) => Object.values(w.stopped(code, drawn, 18));
    expect(said("OWN_KEY_AWAY", 7)).toEqual(["Paused while you were away.", "7 of 18 pages are drawn.", "Keep drawing"]);
    expect(w.stopped("OWN_KEY_AWAY", 0, 0).next).toBe("");
    expect(said("OWN_KEY_WRONG", 7)).toEqual(["MiniMax said your key is wrong.", "The pages drawn so far stay.", "Check my key"]);
    expect(said("OWN_KEY_NO_CREDIT", 7)).toEqual(["Your MiniMax account has no credit left.", "Add credit at MiniMax, then keep drawing.", "Keep drawing"]);
    expect(said("OWN_KEY_LIMIT", 7)).toEqual(["Your MiniMax key reached its limit.", "The pages drawn so far stay. Try again later.", "Keep drawing"]);
    expect(said("OWN_KEY_UNAVAILABLE", 7)).toEqual(["MiniMax did not answer.", "The pages drawn so far stay.", "Keep drawing"]);
    expect(said("OWN_KEY_BAD_ANSWER", 7)[0]).toBe("The answers from MiniMax could not be used.");
    expect(said("OWN_KEY_CLOSED", 7)[1]).toBe("The pages drawn so far stay. Try again later.");
    for (const code of ["OWN_KEY_WRONG", "OWN_KEY_LIMIT", "OWN_KEY_UNAVAILABLE", "OWN_KEY_CLOSED"] as const) expect(said(code, 0)[1]).not.toMatch(/stay/);
  });
});
