import { describe, expect, it } from "vitest";
import type { BookStatus, EditionDetail, EditionStatus, LibraryBook } from "@/lib/api";
import type { ShelfEdition } from "./spine";
import {
  SPINE_COLOURS,
  authorLine,
  surname,
  fitSpineTitle,
  gettingReady,
  heroTitleSize,
  liveBook,
  waitsInLine,
  pageOneKey,
  pageOneWanted,
  inkedFraction,
  spineColour,
  spineLabel,
  spineState,
  spineLettering,
  spineTitleFit,
  spineTitleRoom,
  spineWidth,
  spineWord,
} from "./spine";

function edition(status: EditionStatus, page_total = 18, pages_accepted = 0, over: Partial<ShelfEdition> = {}): ShelfEdition {
  return { id: "e1", status, page_total, pages_accepted, ...over };
}

function book(over: Partial<LibraryBook> = {}, ed: ShelfEdition | null = null): LibraryBook {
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
    owner_handle: "sample_owner",
    visibility: "public",
    mine: true,
    can_edit: true,
    can_make: true,
    can_see_source: true,
    latest_edition: ed,
    ...over,
  };
}

describe("spineState", () => {
  it("is unreadable for a failed book, even with an edition", () => {
    expect(spineState(book({ status: "failed" }))).toBe("unreadable");
    expect(spineState(book({ status: "failed" }, edition("complete")))).toBe("unreadable");
  });
  it("is not-drawn while the book is uploaded or parsing", () => {
    expect(spineState(book({ status: "uploaded" }))).toBe("not-drawn");
    expect(spineState(book({ status: "parsing" }))).toBe("not-drawn");
  });
  it("is not-drawn with no edition", () => {
    expect(spineState(book())).toBe("not-drawn");
  });
  it.each(["queued", "understanding", "planning", "drawing"] as EditionStatus[])("is drawing for %s", (s) => {
    expect(spineState(book({}, edition(s)))).toBe("drawing");
  });
  it("is not-drawn when the plan awaits review", () => {
    expect(spineState(book({}, edition("awaiting_plan_review")))).toBe("not-drawn");
  });
  it.each(["complete", "completed_with_failures"] as EditionStatus[])("is finished for %s", (s) => {
    expect(spineState(book({}, edition(s)))).toBe("finished");
  });
  it.each(["cancelled", "failed"] as EditionStatus[])("is stopped for %s", (s) => {
    expect(spineState(book({}, edition(s)))).toBe("stopped");
  });
});

describe("spineWord", () => {
  it("finished", () => {
    expect(spineWord(book({}, edition("complete", 18, 18)))).toBe("Finished · 18 pages");
    expect(spineWord(book({}, edition("completed_with_failures", 8, 8)))).toBe("Finished · 8 pages");
    expect(spineWord(book({}, edition("complete", 1, 1)))).toBe("Finished · 1 page");
  });
  it("finished with pages missing says drawn of planned", () => {
    expect(spineWord(book({}, edition("completed_with_failures", 8, 6)))).toBe("Finished · 6 of 8 pages");
    expect(spineWord(book({}, edition("completed_with_failures", 18, 15)))).toBe("Finished · 15 of 18 pages");
  });
  it("drawing", () => {
    expect(spineWord(book({}, edition("drawing", 38, 12)))).toBe("Drawing now · 12 of 38");
  });
  it.each(["queued", "understanding", "planning"] as EditionStatus[])("before drawing (%s) there is no page count yet: getting ready", (s) => {
    expect(spineWord(book({}, edition(s, 0, 0)))).toBe("Getting ready to draw");
    // a resumed run waiting to start is getting ready too
    expect(spineWord(book({}, edition(s, 56, 13)))).toBe("Getting ready to draw");
  });
  it("drawing with no pages planned yet is getting ready, never 0 of 0", () => {
    expect(spineWord(book({}, edition("drawing", 0, 0)))).toBe("Getting ready to draw");
    for (const s of ["queued", "understanding", "planning", "drawing"] as EditionStatus[]) {
      expect(spineWord(book({}, edition(s, 0, 0)))).not.toContain("0 of 0");
    }
  });
  it("stopped", () => {
    expect(spineWord(book({}, edition("cancelled", 56, 13)))).toBe("Stopped · 13 of 56");
    expect(spineWord(book({}, edition("failed", 56, 13)))).toBe("Stopped · 13 of 56");
  });
  it("stopped before any page was planned has no count, never 0 of 0", () => {
    expect(spineWord(book({}, edition("cancelled", 0, 0)))).toBe("Stopped");
    expect(spineWord(book({}, edition("failed", 0, 0)))).toBe("Stopped");
  });
  it("unreadable", () => {
    expect(spineWord(book({ status: "failed" }))).toBe("Couldn’t read the PDF");
  });
  it("not drawn", () => {
    expect(spineWord(book())).toBe("Not drawn yet");
    expect(spineWord(book({ status: "uploaded" }))).toBe("Reading the PDF");
    expect(spineWord(book({ status: "parsing" }))).toBe("Reading the PDF");
    expect(spineWord(book({}, edition("awaiting_plan_review")))).toBe("Plan ready to review");
  });
  it("a plan waiting for review is the maker's to see: anyone else gets the not-drawn word, on the spine tip and in its name", () => {
    const visitor = book({ mine: false, can_edit: false, can_make: false, can_see_source: false }, edition("awaiting_plan_review"));
    expect(spineWord(visitor)).toBe("Not drawn yet");
    expect(spineLabel(visitor)).toContain("Not drawn yet.");
    expect(spineLabel(visitor)).not.toContain("Plan ready");
  });
});

describe("spineLabel", () => {
  it("reads title, author, word and the key hint", () => {
    expect(spineLabel(book({}, edition("complete", 18, 18)))).toBe(
      "Four Tales, Hans Christian Andersen. Finished · 18 pages. Press Enter to pick up.",
    );
  });
  it("follows the word for a book finished with pages missing", () => {
    expect(spineLabel(book({}, edition("completed_with_failures", 8, 6)))).toBe(
      "Four Tales, Hans Christian Andersen. Finished · 6 of 8 pages. Press Enter to pick up.",
    );
  });
  it("leaves out an empty author", () => {
    expect(spineLabel(book({ author: "" }))).toBe("Four Tales. Not drawn yet. Press Enter to pick up.");
  });
  it("reads the author as the spine shows it: the installed sample's bracket stays out, the title stays whole", () => {
    const sample = book({ title: "Four Tales by Hans Christian Andersen", author: "Hans Christian Andersen (Project Gutenberg eBook #1597)" });
    const label = spineLabel(sample);
    expect(label).toBe("Four Tales by Hans Christian Andersen, Hans Christian Andersen. Not drawn yet. Press Enter to pick up.");
    expect(label).not.toContain("1597");
    expect(label).not.toContain("Gutenberg");
    expect(spineLabel(book({ author: "(anon)" }))).toBe("Four Tales. Not drawn yet. Press Enter to pick up.");
  });
  it("says getting ready before the plan has pages", () => {
    expect(spineLabel(book({}, edition("planning", 0, 0)))).toBe("Four Tales, Hans Christian Andersen. Getting ready to draw. Press Enter to pick up.");
  });
});

describe("gettingReady", () => {
  it("is true while a drawing book waits, reads or plans, or has no pages planned", () => {
    for (const s of ["queued", "understanding", "planning"] as EditionStatus[]) expect(gettingReady(book({}, edition(s, 0, 0)))).toBe(true);
    expect(gettingReady(book({}, edition("queued", 56, 13)))).toBe(true);
    expect(gettingReady(book({}, edition("drawing", 0, 0)))).toBe(true);
  });
  it("is false once pages are being drawn, and for every other state", () => {
    expect(gettingReady(book({}, edition("drawing", 38, 0)))).toBe(false);
    expect(gettingReady(book({}, edition("drawing", 38, 12)))).toBe(false);
    for (const s of ["complete", "completed_with_failures", "cancelled", "failed", "awaiting_plan_review"] as EditionStatus[]) {
      expect(gettingReady(book({}, edition(s, 0, 0)))).toBe(false);
    }
    expect(gettingReady(book())).toBe(false);
    expect(gettingReady(book({ status: "failed" }, edition("planning", 0, 0)))).toBe(false);
  });
});

describe("inkedFraction", () => {
  it("is 0 when page_total is 0", () => {
    expect(inkedFraction(book({}, edition("drawing", 0, 0)))).toBe(0);
  });
  it("is accepted over total", () => {
    expect(inkedFraction(book({}, edition("drawing", 18, 6)))).toBeCloseTo(1 / 3, 10);
  });
  it("is 0 with no edition", () => {
    expect(inkedFraction(book())).toBe(0);
  });
  it("stays within 0..1", () => {
    expect(inkedFraction(book({}, edition("drawing", 10, 20)))).toBe(1);
  });
});

describe("spineColour", () => {
  it("is stable for the same id", () => {
    expect(spineColour("book-1")).toBe(spineColour("book-1"));
  });
  it("gives a book the colour that its preview picture has (the same table stands in backend/tests/test_cards.py)", () => {
    const table = {
      "321d8d99844b3fb2884c6bfa": "green",
      "91d062b18d92b70b153c5028": "green",
      ffffffffffffffffffffffff: "sky",
      "1299c0bd0f84fc7722eeb820": "sky",
      "4c89809b862a4dbbbe431ac6": "sun",
      dc20c50ffc21e38ae56233be: "sun",
      "000000000000000000000001": "ink",
      "6b2ce12b262b402e236efeed": "ink",
      "07c683a831a8a4db8a11a3b1": "cream",
      db77ade08795a939a21e065c: "cream",
    };
    expect(Object.fromEntries(Object.keys(table).map((id) => [id, spineColour(id)]))).toEqual(table);
  });
  it("lists the five colours in order", () => {
    expect(SPINE_COLOURS).toEqual(["green", "sky", "sun", "ink", "cream"]);
  });
  it("never leaves SPINE_COLOURS and uses all five over 50 ids", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const c = spineColour(`book-id-${i}`);
      expect(SPINE_COLOURS).toContain(c);
      seen.add(c);
    }
    expect(seen.size).toBe(5);
  });
});

describe("spineWidth", () => {
  const fin = (n: number) => book({}, edition("complete", n, n));
  it("scales finished books with the planned total", () => {
    expect(spineWidth(fin(18), false)).toBe(72);
    expect(spineWidth(fin(56), false)).toBe(114);
    expect(spineWidth(fin(35), false)).toBe(91);
  });
  it("uses the planned total for drawing and stopped", () => {
    expect(spineWidth(book({}, edition("drawing", 18, 2)), false)).toBe(72);
    expect(spineWidth(book({}, edition("cancelled", 18, 2)), false)).toBe(72);
  });
  it("uses the planned total for a book finished with pages missing", () => {
    expect(spineWidth(book({}, edition("completed_with_failures", 18, 15)), false)).toBe(72);
  });
  it("caps at 150", () => {
    expect(spineWidth(fin(1000), false)).toBe(150);
  });
  it("counts a non-finite or negative total as 0", () => {
    expect(spineWidth(fin(Number.NaN), false)).toBe(52);
    expect(spineWidth(fin(-5), false)).toBe(52);
    expect(spineWidth(fin(Number.POSITIVE_INFINITY), false)).toBe(52);
  });
  it("is 90 not drawn and 80 unreadable", () => {
    expect(spineWidth(book(), false)).toBe(90);
    expect(spineWidth(book({ status: "failed" }), false)).toBe(80);
  });
  it("narrows on a phone, never below 44", () => {
    expect(spineWidth(fin(18), true)).toBe(47);
    expect(spineWidth(book({ status: "failed" }), true)).toBe(52);
    expect(spineWidth(fin(Number.NaN), true)).toBe(44);
  });
});

describe("heroTitleSize", () => {
  it("desktop", () => {
    expect(heroTitleSize("Four Tales", false)).toBe(72);
    expect(heroTitleSize("The Happy Prince and Other Tales", false)).toBe(52);
  });
  it("phone", () => {
    expect(heroTitleSize("Four Tales", true)).toBe(30);
    expect(heroTitleSize("The Happy Prince and Other Tales", true)).toBe(24);
  });
  it("switches after 24 characters", () => {
    expect(heroTitleSize("a".repeat(24), false)).toBe(72);
    expect(heroTitleSize("a".repeat(25), false)).toBe(52);
  });
});

describe("page 1 on the spine (the page band)", () => {
  it("pageOneWanted: a drawn, drawing or stopped book with a page drawn, unless page 1 is known not drawn yet", () => {
    expect(pageOneWanted(book({}, edition("complete", 18, 18)))).toBe(true);
    expect(pageOneWanted(book({}, edition("drawing", 38, 12)))).toBe(true); // not known: try
    expect(pageOneWanted(book({}, edition("drawing", 38, 12, { page_one_ready: true })))).toBe(true);
    expect(pageOneWanted(book({}, edition("drawing", 38, 12, { page_one_ready: false })))).toBe(false); // pages 2-4 first
    expect(pageOneWanted(book({}, edition("drawing", 38, 0)))).toBe(false);
    expect(pageOneWanted(book({}, edition("cancelled", 56, 13)))).toBe(true);
    expect(pageOneWanted(book())).toBe(false);
    expect(pageOneWanted(book({ status: "failed" }))).toBe(false);
  });

  it("pageOneKey changes when page 1 is drawn or the edition moves on, so a page band that found nothing asks again", () => {
    const late = pageOneKey(book({}, edition("drawing", 38, 12, { page_one_ready: false })));
    const ready = pageOneKey(book({}, edition("drawing", 38, 13, { page_one_ready: true })));
    const done = pageOneKey(book({}, edition("complete", 38, 38)));
    expect(new Set([late, ready, done]).size).toBe(3);
    // the count alone does not ask again (a poll every 4 s would refetch page 1 for nothing)
    expect(pageOneKey(book({}, edition("drawing", 38, 12)))).toBe(pageOneKey(book({}, edition("drawing", 38, 14))));
  });
});

describe("fitSpineTitle", () => {
  it("a spine title is cut at a whole word and ends in …", () => {
    expect(fitSpineTitle("The Happy Prince", { columns: 2, perColumn: 12 })).toBe("The Happy Prince");
    expect(fitSpineTitle("The Happy Prince and Other Tales", { columns: 2, perColumn: 12 })).toBe("The Happy Prince and…");
    expect(fitSpineTitle("Supercalifragilistic", { columns: 1, perColumn: 10 })).toBe("Supercali…");
    const long = fitSpineTitle("word ".repeat(40).trim(), { columns: 3, perColumn: 11 });
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/ …$/);
  });

  it("a word longer than a column is cut where whole words alone would leave a column empty", () => {
    // "Misunderstandings" (17) cannot sit in a 12-character column, and "On…" would leave two of the three empty
    expect(fitSpineTitle("On Misunderstandings Everywhere", { columns: 3, perColumn: 12 })).toBe("On Misunderst…");
    expect(fitSpineTitle("The Swineherd", { columns: 2, perColumn: 8 })).toBe("The Swineh…");
    // no column is left for it
    expect(fitSpineTitle("The Swineherd", { columns: 1, perColumn: 8 })).toBe("The…");
    // the word before it needs no room for a "…"
    expect(fitSpineTitle("Princess Swineherd Tales", { columns: 2, perColumn: 8 })).toBe("Princess Swineh…");
    // a word that is a whole column has no room for its "…"
    expect(fitSpineTitle("The Thousand Swineherds", { columns: 2, perColumn: 8 })).toBe("The Thousa…");
  });

  it("where whole words fill the columns it stays as it was", () => {
    expect(fitSpineTitle("The Little Match Girl", { columns: 2, perColumn: 8 })).toBe("The Little…");
    expect(fitSpineTitle("The Emperor's New Clothes", { columns: 3, perColumn: 11 })).toBe("The Emperor's New…");
  });

  it("a cut ends on a letter, the third of its word at least, and only in letters whose width is known", () => {
    expect(fitSpineTitle("The Emperor's New Clothes", { columns: 2, perColumn: 9 })).toBe("The Emperor…"); // not "Emperor'…"
    expect(fitSpineTitle("The Emperor’s New Clothes", { columns: 2, perColumn: 10 })).toBe("The Emperor…");
    expect(fitSpineTitle("Le “Cœurs” brisés", { columns: 2, perColumn: 5 })).toBe("Le…"); // “Cœ… would fit, with two letters
    expect(fitSpineTitle("One Cafe\u0301teria Tale", { columns: 2, perColumn: 6 })).toBe("One Caf…"); // never between a letter and its accent
    expect(fitSpineTitle("Cat 吾輩は猫である名前", { columns: 2, perColumn: 6 })).toBe("Cat…");
    // and the words that are whole stay whole
    expect(fitSpineTitle("Hello Princess 吾輩は猫である名前はまだ無い", { columns: 3, perColumn: 10 })).toBe("Hello Princess…");
    expect(fitSpineTitle("Cat 📚📚📚📚📚📚📚", { columns: 2, perColumn: 6 })).toBe("Cat…");
  });

  it("a first word that is the whole column still takes the …, so it is cut to leave room for it", () => {
    expect(fitSpineTitle("Understand Alice", { columns: 1, perColumn: 10 })).toBe("Understan…");
  });

  it("capitals and the widest letters take more room than lowercase letters", () => {
    // "FAR AND AWAY" is 12 characters: in lowercase it fits a 13-character column, in capitals it does not
    expect(fitSpineTitle("far and away", { columns: 1, perColumn: 13 })).toBe("far and away");
    expect(fitSpineTitle("FAR AND AWAY", { columns: 1, perColumn: 13 })).toBe("FAR AND…");
    // a first word of capitals is cut shorter than one of lowercase letters
    expect(fitSpineTitle("ABCDEFGHIJKLM", { columns: 1, perColumn: 10 })).toBe("ABCDEFG…");
  });

  it("a title that is cut keeps whole words and joins the … to the last one", () => {
    expect(fitSpineTitle("Alpha Beta Gamma Delta", { columns: 2, perColumn: 10 })).toBe("Alpha Beta Gamma…");
  });
});

describe("spineTitleRoom", () => {
  const b = (over: Partial<LibraryBook>, ed: ShelfEdition | null) => book(over, ed);
  it("a wider spine has more columns, a taller title box more characters per column", () => {
    const wide = spineTitleRoom(b({}, edition("complete", 80, 80)), false, true);
    const thin = spineTitleRoom(b({}, edition("complete", 8, 8)), false, true);
    expect(wide.columns).toBeGreaterThan(thin.columns);
    // a spine with no page band (not drawn yet) has a taller title box
    const blank = spineTitleRoom(b({}, null), false, true);
    expect(blank.perColumn).toBeGreaterThan(thin.perColumn);
  });
  it("no author column leaves one more column of room", () => {
    const e = edition("complete", 40, 40);
    expect(spineTitleRoom(b({}, e), false, false).columns).toBeGreaterThan(spineTitleRoom(b({}, e), false, true).columns);
  });
  it("a phone has a shorter box and a smaller type, and never fewer than one column", () => {
    const e = edition("complete", 6, 6);
    const room = spineTitleRoom(b({}, e), true, true);
    expect(room.columns).toBeGreaterThanOrEqual(1);
    expect(room.perColumn).toBeGreaterThanOrEqual(1);
  });
});

describe("spineTitleFit (a thin spine steps the title's size down before it cuts)", () => {
  const thin = (pages: number) => book({ title: "x" }, edition("complete", pages, pages));
  const fit = (title: string, pages: number, phone = false, withAuthor = true) => spineTitleFit({ ...thin(pages), title }, phone, withAuthor);

  it("a title that fits at the full size stays at the full size, whole", () => {
    expect(fit("Four Tales", 18)).toEqual({ text: "Four Tales", size: 16 });
    // the same on a phone: 14 px is the full size there and the floor
    expect(fit("Four Tales", 60, true)).toEqual({ text: "Four Tales", size: 14 });
    // a thin phone spine still cuts, at 14 px: there is no smaller size to step to
    expect(fit("The Happy Prince and Other Tales", 18, true).size).toBe(14);
  });

  it("a title that does not fit at 16 px is set whole at the largest size from 15 down to 14 at which all of it fits", () => {
    // 12 pages is a 65 px spine: at 16 px "Stopped Pages" was cut to "Stopped…"
    expect(fitSpineTitle("Stopped Pages", spineTitleRoom(thin(12), false, true))).toBe("Stopped…");
    expect(fit("Stopped Pages", 12)).toEqual({ text: "Stopped Pages", size: 15 });
    expect(fit("Stopped Pages", 8)).toEqual({ text: "Stopped Pages", size: 14 });
    expect(fit("The Picture of Dorian Gray", 30)).toEqual({ text: "The Picture of Dorian Gray", size: 15 });
    expect(fit("The Happy Prince and Other Tales", 30)).toEqual({ text: "The Happy Prince and Other Tales", size: 15 });
  });

  it("a title that does not fit at 14 px either is cut with … at 14 px, never smaller", () => {
    // 8 pages: "The…" at 16 px, "The Strange Case of…" at 14 px
    expect(fit("The Strange Case of Dr Jekyll and Mr Hyde", 8)).toEqual({ text: "The Strange Case of…", size: 14 });
    expect(fit("The Happy Prince and Other Tales", 18)).toEqual({ text: "The Happy Prince…", size: 14 });
    // a single long word is cut as before, at 14 px
    expect(fit("Frankenstein", 8)).toEqual({ text: "Frankenste…", size: 14 });
    const sized = fit("The Strange Case of Dr Jekyll and Mr Hyde", 8);
    expect(sized.text).toBe(fitSpineTitle("The Strange Case of Dr Jekyll and Mr Hyde", spineTitleRoom(thin(8), false, true, 14)));
  });

  it("never below 14 px, at any width, on any title, for any state", () => {
    for (const pages of [0, 1, 4, 8, 18, 40, 80, 200]) {
      for (const title of ["A", "Frankenstein", "The Happy Prince and Other Tales", "word ".repeat(30).trim()]) {
        for (const phone of [false, true]) {
          const sized = fit(title, pages, phone);
          expect(sized.size).toBeGreaterThanOrEqual(14);
          expect(sized.size).toBeLessThanOrEqual(phone ? 14 : 16);
          expect(sized.text.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("a size is chosen only when the whole title fits there: a cut title is always at 14", () => {
    for (const pages of [4, 8, 12, 18, 30]) {
      for (const title of ["The Happy Prince and Other Tales", "Civil Disobedience and Other Essays", "Alice's Adventures in Wonderland"]) {
        const sized = fit(title, pages);
        if (sized.text.endsWith("…") && !title.endsWith("…")) expect(sized.size).toBe(14);
      }
    }
  });

  it("an empty or blank title is shown as nothing, at the full size", () => {
    expect(fit("", 8)).toEqual({ text: "", size: 16 });
    expect(fit("   ", 8)).toEqual({ text: "", size: 16 });
    expect(fit("", 8, true)).toEqual({ text: "", size: 14 });
  });

  it("a CJK title and an emoji title never go under 14 px and are never emptied", () => {
    // the 0.72 em advance is a Latin estimate (an upright CJK character is about 1 em), so a long CJK word with no spaces can be clipped
    // by the box without an ellipsis: this is how it was at 16 px, and it is no worse in kind at 14 px
    for (const title of ["吾輩は猫である 名前はまだ無い", "吾輩は猫である", "🌸🌸🌸 🌸🌸🌸 🌸🌸🌸 🌸🌸🌸", "📚", "Café 📚 Naïve"]) {
      for (const pages of [4, 8, 18, 40]) {
        const sized = fit(title, pages);
        expect(sized.size).toBeGreaterThanOrEqual(14);
        expect(sized.size).toBeLessThanOrEqual(16);
        expect(sized.text.length).toBeGreaterThan(0);
        expect(sized.text === title.trim().split(/\s+/).join(" ") || sized.text.endsWith("…")).toBe(true);
      }
    }
  });

  it("the room at a smaller size has more columns and more characters per column, and 16 is the room as before", () => {
    const b = thin(8);
    expect(spineTitleRoom(b, false, true, 16)).toEqual(spineTitleRoom(b, false, true));
    expect(spineTitleRoom(b, false, true, 14).columns).toBeGreaterThanOrEqual(spineTitleRoom(b, false, true, 16).columns);
    expect(spineTitleRoom(b, false, true, 14).perColumn).toBeGreaterThan(spineTitleRoom(b, false, true, 16).perColumn);
  });
});

describe("spineLettering: thin volumes are told apart", () => {
  const TITLES = ["The Swineherd", "The Real Princess", "The Little Match Girl", "The Emperor's New Clothes", "A Tale of Two Cities", "The Happy Prince and Other Tales"];
  const OWN = { author: "Hans Christian Andersen" };
  const SAVED = { ...OWN, saved: true, mine: false, can_edit: false, can_make: false, can_see_source: false, owner_handle: "writer" };
  const on = (title: string, pages: number, over: Partial<LibraryBook>) => book({ title, ...over }, edition("complete", pages, pages));
  /** What stands on it: the title and its size, then who is named beside it. */
  const reads = (title: string, pages: number, phone: boolean, over: Partial<LibraryBook>) => {
    const { title: shown, author, maker } = spineLettering(on(title, pages, over), phone);
    return [`${shown.text} ${shown.size}`, author, maker].filter(Boolean).join(" | ");
  };
  const NOBODY = { author: "" };

  it("390 px, made by you and public: 1, 6 and 10 pages are the same spine", () => {
    for (const pages of [1, 6, 10])
      for (const over of [OWN, NOBODY])
        expect(TITLES.map((x) => reads(x, pages, true, over)), `${pages} ${over.author}`).toEqual(["The Swineh… 14", "The Real Princess 14", "The Little… 14", "The Empero… 14", "A Tale of Two… 14", "The Happy… 14"]);
  });
  it("390 px, saved: the maker stands there where it costs the title no letter", () => {
    for (const pages of [1, 6, 10])
      for (const over of [SAVED, { ...SAVED, ...NOBODY }])
        expect(TITLES.map((x) => reads(x, pages, true, over)), `${pages} ${over.author}`).toEqual(["The Swineh… 14 | writer", "The Real Princess 14 | writer", "The Little Match Girl 14", "The Empero… 14 | writer", "A Tale of Two Cities 14", "The Happy Prince and… 14"]);
  });
  const ONE = ["The Swineherd 16", "The Real Princess 16", "The Little Match Girl 15", "The Emperor's… 14", "A Tale of Two Cities 15", "The Happy Prince… 14"];
  const SIX = ["The Swineherd 16", "The Real Princess 16", "The Little Match Girl 15", "The Emperor's New… 14", "A Tale of Two Cities 15", "The Happy Prince and Other Tales 14"];
  it("1440 px, 1 and 6 pages: no name beside the title on any row", () => {
    for (const over of [OWN, NOBODY, SAVED, { ...SAVED, ...NOBODY }]) {
      expect(TITLES.map((x) => reads(x, 1, false, over)), JSON.stringify(over)).toEqual(ONE);
      expect(TITLES.map((x) => reads(x, 6, false, over)), JSON.stringify(over)).toEqual(SIX);
    }
  });
  it("1440 px, 10 pages: one name, the author or on a saved one the maker, where the whole title still fits beside it", () => {
    const ten = (name: string) => [`The Swineherd 15${name}`, `The Real Princess 15${name}`, `The Little Match Girl 15${name}`, "The Emperor's New… 14", `A Tale of Two Cities 15${name}`, "The Happy Prince and Other Tales 15"];
    expect(TITLES.map((x) => reads(x, 10, false, OWN))).toEqual(ten(" | ANDERSEN"));
    expect(TITLES.map((x) => reads(x, 10, false, SAVED))).toEqual(ten(" | writer"));
  });

  it("the author goes first, then the maker, then letters of the title; what goes stays on the tip and in the name", () => {
    const seen = [61, 28, 6].map((pages) => spineLettering(on("Thirteen Jataka Tales", pages, SAVED), false)).map(({ title, author, maker }) => [title.text, author, maker]);
    expect(seen).toEqual([
      ["Thirteen Jataka Tales", "ANDERSEN", "writer"],
      ["Thirteen Jataka Tales", "", "writer"],
      ["Thirteen Jataka Tales", "", ""],
    ]);
    const thin = on("The Emperor's New Clothes", 6, SAVED);
    expect(spineWord(thin)).toBe("Saved · made by @writer");
    expect(spineLabel(thin)).toContain("The Emperor's New Clothes, Hans Christian Andersen. Saved · made by @writer.");
  });

  it("a name never costs the title a letter, and a cut title ends at a whole word or after three letters of one", () => {
    for (const title of [...TITLES, "On the Duty of Civil Disobedience", "Alice's Adventures in Wonderland", "Frankenstein; or, The Modern Prometheus", "WUTHERING HEIGHTS AND OTHERS", "A"])
      for (const pages of [1, 4, 8, 10, 14, 18, 30, 40, 80, 200])
        for (const phone of [false, true])
          for (const over of [OWN, NOBODY, SAVED]) {
            const { title: shown, author, maker } = spineLettering(on(title, pages, over), phone);
            const at = `${title} ${pages} ${phone}`;
            expect(shown.size, at).toBeGreaterThanOrEqual(14);
            expect(shown.text, at).toBe(spineTitleFit(on(title, pages, over), phone, false, false).text);
            // the author goes before the maker
            if (over === SAVED && author) expect(maker, at).toBe("writer");
            if (shown.text === title) continue;
            expect(shown.text, at).toMatch(/[\p{L}\p{N};,]…$/u);
            expect(title.startsWith(shown.text.slice(0, -1)), at).toBe(true);
            const rest = title.slice(shown.text.length - 1);
            if (!/^\s/.test(rest)) expect(shown.text.split(" ").at(-1)!.length, at).toBeGreaterThanOrEqual(4);
          }
  });
});

describe("authorLine and surname (the author as it is shown)", () => {
  it("drops what is in brackets, and an unclosed bracket with all that follows it", () => {
    expect(authorLine("Oscar Wilde (1854-1900)")).toBe("Oscar Wilde");
    expect(authorLine("Hans Christian Andersen (Project Gutenberg eBook #1597)")).toBe("Hans Christian Andersen");
    expect(authorLine("Andersen [tr. Someone]")).toBe("Andersen");
    expect(authorLine("Andersen (#1597")).toBe("Andersen");
    expect(surname("Hans Christian Andersen (Project Gutenberg #1597)")).toBe("ANDERSEN");
    expect(surname("(anon)")).toBe("");
  });
});

describe("a member's manga that waits for its turn", () => {
  const waiting = (over: Partial<ShelfEdition> = {}) => book({}, edition("queued", 0, 0, { lane: "free", queue: { ahead: 2, closed: false }, ...over }));

  it('its spine says "In line", also without a place in the line, and when a run was cut because making closed', () => {
    expect(spineWord(waiting())).toBe("In line");
    expect(spineWord(waiting({ queue: null }))).toBe("In line");
    expect(spineWord(waiting({ status: "drawing", page_total: 10, pages_accepted: 3, queue: { ahead: 0, closed: true } }))).toBe("In line");
    expect(spineLabel(waiting())).toBe("Four Tales, Hans Christian Andersen. In line. Press Enter to pick up.");
  });
  it("a free run at work, a finished one and the site owner's own waiting run keep their words", () => {
    expect(spineWord(waiting({ status: "drawing", page_total: 10, pages_accepted: 3, queue: null }))).toBe("Drawing now · 3 of 10");
    expect(spineWord(waiting({ status: "complete", page_total: 10, pages_accepted: 10, queue: null }))).toBe("Finished · 10 pages");
    for (const lane of ["owner", null, undefined] as const) {
      const own = book({}, edition("queued", 0, 0, { lane, queue: { ahead: 1, closed: false } }));
      expect(waitsInLine(own)).toBe(false);
      expect(spineWord(own)).toBe("Getting ready to draw");
    }
  });
});

describe("liveBook: the shelf's answer with what the running edition itself says", () => {
  const detail = (over: Partial<EditionDetail>) => ({ id: "e1", status: "queued", page_total: 0, pages: [], lane: "free", queue: { ahead: 1, closed: false }, go_on: null, provider_stop: null, ...over }) as unknown as EditionDetail;
  const listed = book({}, edition("queued", 0, 0));

  it("takes the lane and the place in the line", () => {
    expect(liveBook(listed, detail({}), true).latest_edition).toMatchObject({ status: "queued", lane: "free", queue: { ahead: 1, closed: false } });
  });
  it("the edition did not answer: a member's own waiting manga is still in line, with no number; nobody else's is", () => {
    expect(spineWord(liveBook(listed, null, true))).toBe("In line");
    expect(liveBook(listed, null, true).latest_edition?.queue ?? null).toBeNull();
    expect(spineWord(liveBook(listed, null, false))).toBe("Getting ready to draw");
    expect(spineWord(liveBook({ ...listed, mine: false }, null, true))).toBe("Getting ready to draw");
  });
  it("a run that stopped between the two answers brings its own reason and whether it may go on", () => {
    const go_on = { can_start: false, code: "FREE_PAGES_OUT" as const, message: "You used your 10 free pages.", resets_at: null };
    const after = liveBook(book({}, edition("drawing", 10, 2)), detail({ status: "failed", queue: null, page_total: 10, go_on, provider_stop: { code: "FREE_PAGES_OUT" } }), true);
    expect(after.latest_edition).toMatchObject({ status: "failed", go_on, provider_stop: { code: "FREE_PAGES_OUT" } });
  });
  it("a book at rest is not touched", () => {
    const done = book({}, edition("complete", 18, 18));
    expect(liveBook(done, null, true)).toBe(done);
  });
});

describe("a manga saved from the feed", () => {
  const SAVED = { saved: true, mine: false, can_edit: false, can_make: false, can_see_source: false, owner_handle: "reader_one" } as const;
  const just = (ed: ShelfEdition | null = edition("complete", 35, 35), over: Partial<LibraryBook> = {}) =>
    book({ title: "Three Just So Stories", author: "Rudyard Kipling", ...SAVED, ...over }, ed);

  it("is saved, whatever its edition does: how far the maker is, is the maker's to see", () => {
    for (const s of ["complete", "completed_with_failures", "drawing", "queued", "cancelled", "failed"] as EditionStatus[]) expect(spineState(just(edition(s, 35, 12)))).toBe("saved");
  });
  it("is not for the person who made it, nor for a book that nobody saved", () => {
    expect(spineState(just(undefined, { mine: true }))).toBe("finished");
    expect(spineState(just(undefined, { saved: false }))).toBe("finished");
  });
  it("says who made it, on the tip and in its name", () => {
    expect(spineWord(just())).toBe("Saved · made by @reader_one");
    expect(spineLabel(just())).toBe("Three Just So Stories, Rudyard Kipling. Saved · made by @reader_one. Press Enter to pick up.");
    expect(spineWord(just(undefined, { owner_handle: null }))).toBe("Saved");
  });
  it("is as wide as any other volume of its pages, and on a phone wide enough for the third column (B4.9: 91, 83, 119; 74, 74, 88)", () => {
    const widths = [35, 28, 61].map((n) => just(edition("complete", n, n)));
    expect(widths.map((b) => spineWidth(b, false))).toEqual([91, 83, 119]);
    expect(widths.map((b) => spineWidth(b, true))).toEqual([74, 74, 88]);
  });
  it("the maker's name takes a column of its own from the title's room", () => {
    const e = edition("complete", 61, 61);
    const room = (b: LibraryBook) => spineTitleRoom(b, false, true).columns;
    expect(room(just(e))).toBe(3);
    expect(room(book({}, e))).toBe(5);
    expect(room(just(e, { owner_handle: null }))).toBe(room(book({}, e)));
  });
  it("the author stands beside the title only when the whole title still fits: the title and the maker go first", () => {
    expect(spineLettering(just(), false)).toEqual({ title: { text: "Three Just So Stories", size: 16 }, author: "KIPLING", maker: "reader_one" });
    // 28 pages: with the author the title would be cut
    const jataka = just(edition("complete", 28, 28), { title: "Thirteen Jataka Tales", author: "Ellen C. Babbitt" });
    expect(spineLettering(jataka, false)).toEqual({ title: { text: "Thirteen Jataka Tales", size: 16 }, author: "", maker: "reader_one" });
  });
  it("a short title on a spine too thin for three columns has no author either", () => {
    expect(spineLettering(just(edition("complete", 4, 4), { title: "Ox" }), false)).toMatchObject({ author: "", maker: "reader_one" });
  });
  it("fetches page 1 as soon as there is a page, also while the rest is drawn", () => {
    expect(pageOneWanted(just())).toBe(true);
    expect(pageOneWanted(just(edition("drawing", 38, 12, { page_one_ready: true })))).toBe(true);
    expect(pageOneWanted(just(edition("drawing", 38, 3, { page_one_ready: false })))).toBe(false);
    expect(pageOneWanted(just(edition("queued", 0, 0)))).toBe(false);
  });
});
