import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookDetail, EditionDetail, EditionPageSummary, EditionStatus } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { BookHero, heroMadeBy, type HeroState } from "./BookHero";
import { softHyphens } from "./Volume";
import { BookSkeleton } from "./BookSkeleton";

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

const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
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

  describe("the back link goes to where the book stands", () => {
    const MEMBER = ME({ user: { id: "u", name: "A", handle: "a", email: "a@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null } });
    const others = (over: Partial<BookDetail> = {}) => book({ mine: false, can_make: false, can_edit: false, ...over });
    const back = (me: MeState, b: BookDetail) => {
      const [, href, inner] = /<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/.exec(renderFor(me, b, b.mine ? undefined : { handle: "sample_owner" }))!;
      return `${inner.replace(/<[^>]*>/g, "")} -> ${href}`;
    };
    it("their own, and one they saved: My shelf", () => {
      expect(back(ME({ canMake: true, user: MEMBER.user }), book())).toBe("My shelf -> /shelf");
      expect(back(MEMBER, book({ can_make: false }))).toBe("My shelf -> /shelf");
      expect(back(MEMBER, others({ saved: true }))).toBe("My shelf -> /shelf");
    });
    it("somebody else's that is not saved: its place in the feed, whoever looks", () => {
      for (const me of [ME({}), MEMBER, ME({ status: "loading" })]) expect(back(me, others())).toBe("Feed -> /feed?book=1299c0bd0f84fc7722eeb820");
    });
    it("a member's book that is not in the feed, for the site owner: the shelf", () => {
      for (const over of [{ visibility: "private" as const }, { undrawn: true }]) expect(back(MEMBER, others({ can_edit: true, ...over }))).toBe("My shelf -> /shelf");
    });
    it("only Shelf while we do not know who this is", () => {
      expect(back(ME({ status: "loading", canMake: true, user: MEMBER.user }), book())).toBe("Shelf -> /shelf");
      expect(render(book(), "before")).not.toContain("My shelf"); // no provider: the server has not answered
    });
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

describe("the skeleton and the hero draw the same top", () => {
  const hero = () => renderToStaticMarkup(createElement(BookHero, { book: book(), edition: null, state: "before", coverSvg: null }));
  const skeleton = () => renderToStaticMarkup(createElement(BookSkeleton));

  it("the skeleton and the hero draw the burst at the same size", () => {
    expect(skeleton()).toContain('style="width:820px;height:820px"');
    expect(hero()).toContain('style="width:820px;height:820px"');
  });

  it("both put the burst in the cover's box, aria-hidden, behind everything", () => {
    for (const html of [hero(), skeleton()]) {
      const wrap = /<div class="[^"]*coverWrap[^"]*">([\s\S]*?)<div class="[^"]*(?:skVolume|volume)_/.exec(html)?.[1] ?? "";
      expect(wrap).toMatch(/<span aria-hidden="true"[^>]*style="width:820px;height:820px"/);
    }
  });

  it("both are one .top: the skeleton's box has the hero's own top class (and holds its height with .skTop)", () => {
    const top = (html: string) => (/<div class="([^"]*top[^"]*)"/.exec(html)?.[1] ?? "").split(/\s+/);
    expect(top(hero())[0]).toMatch(/top/);
    expect(top(skeleton())[0]).toBe(top(hero())[0]);
  });

  it("the skeleton says Loading to a screen reader, holds no heading, link or button, and its blocks are hidden", () => {
    const html = skeleton();
    expect(html).toContain("Loading the book");
    expect(html).not.toMatch(/<(h1|a|button|input)\b/);
  });
});

describe("the real top keeps its own height; only the skeleton holds one (book-hero.module.css)", () => {
  const css = readFileSync(new URL("./book-hero.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  /** Every rule `.top { ... }` (the hero's top, not .skTop) with its declarations, at any media width. */
  const topRules = [...css.matchAll(/(?:^|[{}\s])\.top\s*\{([^}]*)\}/g)].map((m) => m[1]);

  it(".top has no min-height or height at any width (it has its natural height, so no page is padded to a tallest state)", () => {
    expect(topRules.length).toBeGreaterThan(0);
    for (const body of topRules) expect(body).not.toMatch(/(?:^|;|\s)(?:min-)?height\s*:/);
  });

  it("the skeleton holds a height: a guest's by default, the maker's finished book for the remembered maker view, per breakpoint", () => {
    expect(css).toMatch(/^\.skTop \{ min-height: \d+px; \}/m);
    expect(css).toMatch(/^:global\(html\[data-view="maker"\]\) \.skTop \{ min-height: \d+px; \}/m);
    expect(css).toMatch(/@media \(max-width: 1179px\) \{\s*\.skTop \{ min-height: \d+px; \}\s*:global\(html\[data-view="maker"\]\) \.skTop \{ min-height: \d+px; \}/);
    expect(css).toMatch(/@media \(max-width: 820px\) \{[^@]*\.skTop \{ min-height: \d+px; \}\s*:global\(html\[data-view="maker"\]\) \.skTop \{ min-height: \d+px; \}/);
  });

  it("after somebody else's book the skeleton is a reader's again, whoever looks: at each width the rule comes after the maker's, with a guest's height", () => {
    const heights = [...css.matchAll(/(^|\n)\s*(\.skTop|:global\(html\[data-view="maker"\]\) \.skTop|:global\(html\[data-view-book="other"\]\) \.skTop) \{ min-height: (\d+)px; \}/g)].map((m) => [m[2].includes("other") ? "other" : m[2].includes("maker") ? "maker" : "guest", m[3]]);
    expect(heights.map(([who]) => who)).toEqual(["guest", "maker", "other", "guest", "maker", "other", "guest", "maker", "other"]);
    for (let i = 0; i < 9; i += 3) expect(heights[i + 2][1]).toBe(heights[i][1]);
    expect(css.lastIndexOf(':global(html[data-view-book="other"]) .skCard { display: none; }')).toBeGreaterThan(css.lastIndexOf(':global(html[data-view="maker"]) .skCard { display: block;'));
  });

  it("the skeleton's top is an aria-hidden box with no control in it, marked as a reserve; the real top is not", () => {
    const skeleton = renderToStaticMarkup(createElement(BookSkeleton));
    const box = /<div class="[^"]*skTop[^"]*"[^>]*>/.exec(skeleton)?.[0] ?? "";
    expect(box).toContain('aria-hidden="true"');
    expect(box).toContain('data-reserve="book-top"');
    const hero = renderToStaticMarkup(createElement(BookHero, { book: book(), edition: null, state: "before", coverSvg: null }));
    expect(hero).not.toContain("skTop");
  });

  it("the volume's box is fixed (286 x 500, phone 136 x 289) and the burst sits at fixed pixel offsets in it, never at 50%", () => {
    expect(css).toMatch(/\.coverWrap \{[^}]*padding: 18px 0 0 14px;[^}]*min-height: 518px/);
    expect(css).toMatch(/@media \(max-width: 820px\) \{[^@]*\.coverWrap \{[^}]*padding: 12px 0 0 6px;[^}]*min-height: 301px/);
    expect(css).toMatch(/\n\.burst \{ left: 157px; top: 268px; \}/);
    expect(css).toMatch(/\.burst \{ left: 74px; top: 169px;/);
    expect(css).not.toMatch(/\.burst \{[^}]*(?:left|top): 50%/);
  });

  it("the skeleton's volume is that box: 286 x 500, phone 136 x 289", () => {
    expect(css).toMatch(/\.skVolume \{[^}]*width: 286px; height: 500px;/);
    expect(css).toMatch(/\.skVolume \{ width: 136px; height: 289px; \}/);
  });

  it("the skeleton's blocks fit in the hold: a guest's body is the one button, the maker's view adds the card (display and height by the view rule, on an aria-hidden reserve box)", () => {
    const skeleton = renderToStaticMarkup(createElement(BookSkeleton));
    const card = /<div class="[^"]*skCard[^"]*"[^>]*>/.exec(skeleton)?.[0] ?? "";
    expect(card, "the card block carries skCard").not.toBe("");
    expect(card).toContain('aria-hidden="true"');
    expect(card).toContain('data-reserve="book-card"');
    // a guest sees no card: it is display none until the remembered view is the maker's
    expect(css).toMatch(/^\.skCard \{ display: none; \}/m);
    expect(css).toMatch(/^:global\(html\[data-view="maker"\]\) \.skCard \{ display: block; height: \d+px; \}/m);
    expect(css).toMatch(/@media \(max-width: 1179px\) \{[^@]*:global\(html\[data-view="maker"\]\) \.skCard \{ height: \d+px; \}/);
    expect(css).toMatch(/@media \(max-width: 820px\) \{[^@]*:global\(html\[data-view="maker"\]\) \.skCard \{ height: \d+px; \}/);
    // the two text lines that made the skeleton taller than any finished top are gone, and the card's height is not a variable shared with the guest
    expect(skeleton.match(/skActions/g)).toHaveLength(1);
    expect(skeleton).not.toMatch(/width:60%|width:30%/);
  });
});
