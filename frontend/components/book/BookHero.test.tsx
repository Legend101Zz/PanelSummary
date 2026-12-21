import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { BookHero, heroMadeBy, type HeroState } from "./BookHero";
import { softHyphens } from "./Volume";

function book(over: Partial<BookDetail> = {}): BookDetail {
  return {
    id: "1299c0bd0f84fc7722eeb820",
    title: "Four Tales",
    author: "Hans Christian Andersen",
    status: "parsed",
    error: null,
    page_count: 22,
    word_count: 4775,
    section_count: 4,
    parser: "pymupdf",
    parse_job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
    sections: [],
    ...over,
  };
}

function edition(status: EditionStatus, total: number, accepted: number): EditionDetail {
  const pages: EditionPageSummary[] = Array.from({ length: total }, (_, i) => ({
    page_number: i + 1,
    section_id: "s1",
    status: i < accepted ? "accepted" : "pending",
    attempts: 1,
    beat: "",
    error: null,
  }));
  return {
    id: "8bd807c518ebcbba9dc61bee",
    book_id: "1299c0bd0f84fc7722eeb820",
    status,
    page_total: total,
    pages_accepted: accepted,
    pages_failed: 0,
    coverage: {},
    totals: { input_tokens: 0, output_tokens: 0, cost_usd: 0 },
    policy: {},
    error: null,
    job_id: null,
    created_at: "2026-12-18T00:00:00Z",
    finished_at: null,
    job: null,
    pages,
    has_plan: true,
  } as unknown as EditionDetail;
}

const render = (b: BookDetail, state: HeroState, e: EditionDetail | null = null) =>
  renderToStaticMarkup(createElement(BookHero, { book: b, edition: e, state, coverSvg: null }));

const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, canDelete: false, refresh: async () => {}, ...over });
const renderFor = (me: MeState, b: BookDetail, madeBy?: { handle: string | null }) =>
  renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(BookHero, { book: b, edition: null, state: "before", coverSvg: null, madeBy })));

/** The kicker's words as a reader hears them: the handle's own span joins the sentence. */
const kickerText = (html: string) => (html.match(/<p class="[^"]*kicker[^"]*">(.*?)<\/p>/)?.[1] ?? "").replace(/<[^>]*>/g, "");

const ALL: HeroState[] = ["reading", "before", "choose", "review", "drawing", "ready1", "stopped", "partial", "finished", "unreadable", "run-failed"];

describe("BookHero", () => {
  it("before: the cover says Not drawn yet, the kicker says Book by", () => {
    const html = render(book(), "before");
    expect(html).toContain("Not drawn yet");
    expect(html).toContain("Book by");
    expect(html).toContain("Hans Christian Andersen");
  });

  it("unreadable: the torn cover says ?!", () => {
    const html = render(book({ status: "failed", title: "jataka tales scan", author: "" }), "unreadable");
    expect(html).toContain("?!");
  });

  it("the h1 is 52 px for a long title and 72 px for a short one", () => {
    const h1 = (html: string) => html.match(/<h1\b[^>]*>/)?.[0] ?? "";
    expect(h1(render(book({ title: "The Happy Prince and Other Tales", author: "Oscar Wilde" }), "before"))).toMatch(/font-size:\s*52px/);
    expect(h1(render(book(), "before"))).toMatch(/font-size:\s*72px/);
  });

  it.each(ALL)("%s: the hero never holds the words of the Generate button", (state) => {
    const b = state === "unreadable" ? book({ status: "failed" }) : state === "reading" ? book({ status: "parsing" }) : book();
    const e = ["before", "choose", "reading", "unreadable"].includes(state) ? null : edition("drawing", 18, 6);
    expect(render(b, state, e)).not.toContain("Generate manga");
  });

  it("the PDF line counts pages, sections and words; one section is singular", () => {
    expect(render(book(), "before")).toContain("PDF: 22 pages, 4 sections, 4,775 words");
    expect(render(book({ section_count: 1, page_count: 31, word_count: 9240 }), "before")).toContain("PDF: 31 pages, 1 section, 9,240 words");
  });

  it("the back link says My shelf for the maker and goes to the shelf", () => {
    const html = renderFor(ME({ canMake: true }), book());
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>[\s\S]*?My shelf/);
    expect(html).not.toContain("Your shelf");
  });

  it("the back link says only Shelf to a visitor, and while we do not know who this is", () => {
    for (const me of [ME({}), ME({ user: { id: "u", name: "A", handle: "a", email: "a@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null } }), ME({ status: "loading", canMake: true })]) {
      const html = renderFor(me, book({ mine: false, can_make: false, can_edit: false }), { handle: "sample_owner" });
      expect(html).toMatch(/<a[^>]*href="\/"[^>]*>[\s\S]*?<span[^>]*>Shelf<\/span><\/a>/);
      expect(html).not.toContain("My shelf");
    }
    expect(render(book(), "before")).not.toContain("My shelf"); // no provider: the server has not answered
  });

  it("the kicker keeps the handle apart, as typed, in its own part", () => {
    const html = renderFor(ME({}), book({ mine: false }), { handle: "sample_owner" });
    expect(html).toContain('data-part="handle">@sample_owner<');
    expect(html).toContain("Book by Hans Christian Andersen · made by ");
    expect(renderFor(ME({ canMake: true }), book())).not.toContain('data-part="handle"');
  });

  it("drawing: the count says 6 of 18 and the band is inked a third of the way up", () => {
    const html = render(book(), "drawing", edition("drawing", 18, 6));
    expect(html).toContain("6 of 18");
    expect(html).toMatch(/height:\s*33\.3\d*%/);
  });

  it("partial with every page drawn: the badge says Finished, not missing", () => {
    const e = edition("completed_with_failures", 8, 8);
    const html = render(book(), "partial", e);
    expect(html).toContain("Finished");
    expect(html).not.toMatch(/missing/i);
  });

  it("stopped: a ribbon hangs from the volume; the badge says Stopped", () => {
    const html = render(book(), "stopped", edition("cancelled", 18, 6));
    expect(html).toContain('data-ribbon="true"');
    expect(html).toContain("Stopped");
  });
});

describe("softHyphens (the lettering on the volume)", () => {
  // Chrome never hyphenates a capitalised word, and the phone cover is 91 px wide: "Disobedience" broke as "Disobedien / ce"
  it("lets a long word break with a hyphen, four letters or more on each side", () => {
    const out = softHyphens("On the Duty of Civil Disobedience");
    expect(out.replace(/\u00AD/g, "")).toBe("On the Duty of Civil Disobedience");
    expect(out).toContain("Diso" + "b\u00ADe\u00ADd\u00ADi\u00AD" + "ence");
  });
  it("leaves short words alone", () => {
    expect(softHyphens("The Happy Prince and Other Tales")).toBe("The Happy Prince and Other Tales");
  });
});

describe("BookHero made-by on the maker page (the page passes heroMadeBy(book))", () => {
  const maker = (b: BookDetail) => renderToStaticMarkup(createElement(BookHero, { book: b, edition: null, state: "before", coverSvg: null, madeBy: heroMadeBy(b) }));

  it("a book the person made says made by you", () => {
    const html = maker(book({ mine: true }));
    expect(heroMadeBy(book({ mine: true }))).toBeUndefined();
    expect(html).toContain("made by you");
    expect(html).not.toContain("@sample_owner");
  });

  it("a book the person did not make (the site owner on a member's book) says made by @handle, never by you", () => {
    const b = book({ mine: false, owner_handle: "sample" });
    expect(heroMadeBy(b)).toEqual({ handle: "sample" });
    const html = maker(b);
    expect(kickerText(html)).toBe("Book by Hans Christian Andersen · made by @sample");
    expect(html).not.toMatch(/made by you/i);
  });

  it("the kicker leaves out a bracket in the author, as the spine does (the installed sample's author carries its Gutenberg note)", () => {
    const sample = book({ mine: false, owner_handle: "sample_owner", author: "Hans Christian Andersen (Project Gutenberg eBook #1597)" });
    expect(kickerText(maker(sample))).toBe("Book by Hans Christian Andersen · made by @sample_owner");
    // the maker's page has a wide and a narrow kicker; neither holds the bracket
    const own = kickerText(maker(book({ author: "Hans Christian Andersen (Project Gutenberg eBook #1597)" })));
    expect(own).toBe("Book by Hans Christian Andersen · made by youBy Hans Christian Andersen");
    expect(own).not.toMatch(/1597|Gutenberg/);
    expect(kickerText(maker(book({ mine: false, owner_handle: "sample", author: "(anon)" })))).toBe("Made by @sample");
  });

  it("without an author it still names the maker, and never says you", () => {
    const html = maker(book({ mine: false, owner_handle: "sample", author: "" }));
    expect(kickerText(html)).toBe("Made by @sample");
    expect(html).not.toMatch(/by you/i);
  });
});
