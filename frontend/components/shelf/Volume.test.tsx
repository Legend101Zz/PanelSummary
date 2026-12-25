import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BookStatus, EditionStatus, EditionSummary, LibraryBook } from "@/lib/api";
import { spineColour, spineLabel, spineWidth, type SpineState } from "./spine";
import { Volume, authorLine, measuresOnFocus, surname, tipShift } from "./Volume";

function edition(status: EditionStatus, page_total: number, pages_accepted: number): EditionSummary {
  return { id: "e1", status, page_total, pages_accepted };
}

function book(over: Partial<LibraryBook> = {}, ed: EditionSummary | null = null): LibraryBook {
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

const BOOKS: Record<SpineState, LibraryBook> = {
  finished: book({ id: "four" }, edition("complete", 18, 18)),
  drawing: book({ id: "self", title: "Self-Reliance", author: "Ralph Waldo Emerson" }, edition("drawing", 38, 12)),
  stopped: book({ id: "prince", title: "The Happy Prince and Other Tales", author: "Oscar Wilde" }, edition("cancelled", 56, 13)),
  unreadable: book({ id: "scan", title: "jataka tales scan", author: "", status: "failed" }),
  saved: book({ id: "justso", title: "Three Just So Stories", author: "Rudyard Kipling", owner_handle: "reader_one", saved: true, mine: false, can_edit: false, can_make: false, can_see_source: false }, edition("complete", 35, 35)),
  "not-drawn": book({ id: "civil", title: "On the Duty of Civil Disobedience", author: "Henry David Thoreau" }),
};

const render = (b: LibraryBook) => renderToStaticMarkup(createElement(Volume, { book: b, onPick: () => undefined }));

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The opening tag of the volume button. */
function buttonTag(html: string): string {
  const tag = html.match(/<button\b[^>]*>/)?.[0];
  if (!tag) throw new Error(`no button in ${html}`);
  return tag;
}
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? unescape(m[1]) : null;
};

describe("Volume", () => {
  it.each(Object.keys(BOOKS) as SpineState[])("%s: one button named by spineLabel, opening a dialog", (state) => {
    const b = BOOKS[state];
    const html = render(b);
    expect(html.match(/<button\b/g)?.length).toBe(1);
    const tag = buttonTag(html);
    expect(attr(tag, "type")).toBe("button");
    expect(attr(tag, "aria-label")).toBe(spineLabel(b));
    expect(attr(tag, "aria-haspopup")).toBe("dialog");
  });

  it.each(Object.keys(BOOKS) as SpineState[])("%s: the inline width is spineWidth(book, false) px, the phone width beside it", (state) => {
    const b = BOOKS[state];
    const style = attr(buttonTag(render(b)), "style") ?? "";
    expect(style).toContain(`--w:${spineWidth(b, false)}px`);
    expect(style).toContain(`--w-phone:${spineWidth(b, true)}px`);
  });

  it("the unreadable volume is torn and says ?!", () => {
    const html = render(BOOKS.unreadable);
    expect(html).toContain("?!");
    expect(html).toContain("jataka tales scan");
  });

  it("the drawing volume carries FWOOSH, hidden from assistive technology", () => {
    const html = render(BOOKS.drawing);
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>FWOOSH<\/span>/);
    // inked from the bottom: 12 of 38
    expect(attr(buttonTag(html), "style")).toContain("--inked:0.3158");
  });

  it("only the drawing volume says FWOOSH and only the unreadable one says ?!", () => {
    for (const state of Object.keys(BOOKS) as SpineState[]) {
      const html = render(BOOKS[state]);
      expect(html.includes("FWOOSH")).toBe(state === "drawing");
      expect(html.includes("?!")).toBe(state === "unreadable");
    }
  });

  it("the stopped volume has the ribbon", () => {
    expect(render(BOOKS.stopped)).toContain('data-ribbon="true"');
    expect(render(BOOKS.finished)).not.toContain('data-ribbon="true"');
  });

  it("shows the title, the surname in capitals and the page count", () => {
    const html = render(BOOKS.finished);
    expect(html).toContain(">Four Tales<");
    expect(html).toContain(">ANDERSEN<");
    expect(html).toMatch(/>18<\/span><span[^>]*>pages</);
  });

  it("a book finished with pages missing counts the drawn pages of the planned total", () => {
    const b = book({ id: "prince" }, edition("completed_with_failures", 8, 6));
    const html = render(b);
    expect(html).toMatch(/>6<\/span><span[^>]*>of 8</);
    expect(html).not.toMatch(/>8<\/span><span[^>]*>pages</);
    expect(html).toContain("Finished · 6 of 8 pages");
    expect(attr(buttonTag(html), "aria-label")).toBe("Four Tales, Hans Christian Andersen. Finished · 6 of 8 pages. Press Enter to pick up.");
    // still a finished spine in its own colour, as wide as the planned total
    expect(attr(buttonTag(html), "data-colour")).toBe(spineColour("prince"));
    expect(attr(buttonTag(html), "style")).toContain(`--w:${spineWidth(b, false)}px`);
  });

  it("a book finished with every page drawn says its total", () => {
    const html = render(book({}, edition("completed_with_failures", 8, 8)));
    expect(html).toMatch(/>8<\/span><span[^>]*>pages</);
    expect(attr(buttonTag(html), "aria-label")).toBe("Four Tales, Hans Christian Andersen. Finished · 8 pages. Press Enter to pick up.");
  });

  it("drawing and stopped volumes count the drawn pages of the planned total", () => {
    expect(render(BOOKS.drawing)).toMatch(/>12<\/span><span[^>]*>of 38</);
    expect(render(BOOKS.stopped)).toMatch(/>13<\/span><span[^>]*>of 56</);
  });

  it.each(["queued", "understanding", "planning", "drawing"] as EditionStatus[])(
    "%s with no pages planned yet: the tip says getting ready, the foot is the not-drawn foot, never 0 of 0",
    (s) => {
      const html = render(book({}, edition(s, 0, 0)));
      expect(html).not.toContain("0 of 0");
      expect(html).not.toMatch(/>of 0</);
      expect(html).toMatch(/>0<\/span><span[^>]*>pages</);
      expect(html).toContain("Getting ready to draw");
      expect(attr(buttonTag(html), "aria-label")).toBe("Four Tales, Hans Christian Andersen. Getting ready to draw. Press Enter to pick up.");
    },
  );

  it("a resumed run waiting to start keeps its real count on the foot", () => {
    const html = render(book({}, edition("queued", 56, 13)));
    expect(html).toMatch(/>13<\/span><span[^>]*>of 56</);
    expect(html).toContain("Getting ready to draw");
  });

  it("the tip words are the spine word, hidden from assistive technology (the button is named)", () => {
    const html = render(BOOKS.stopped);
    expect(html).toMatch(/aria-hidden="true"[^>]*>(?:(?!<\/span><\/span>).)*Stopped · 13 of 56/);
  });

  it("finished and stopped spines take the book's own colour; the others are paper, white or torn", () => {
    expect(attr(buttonTag(render(BOOKS.finished)), "data-colour")).toBe(spineColour("four"));
    expect(attr(buttonTag(render(BOOKS.stopped)), "data-colour")).toBe(spineColour("prince"));
    expect(attr(buttonTag(render(BOOKS.drawing)), "data-colour")).toBe("paper");
    expect(attr(buttonTag(render(BOOKS["not-drawn"])), "data-colour")).toBe("blank");
    expect(attr(buttonTag(render(BOOKS.unreadable)), "data-colour")).toBe("torn");
  });

  it("spines and the stand are never orange: the action colour is only in the logo's first panel", () => {
    const css = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const stand = css("stand.module.css");
    expect(stand).not.toMatch(/--app-action|F26B1D/i);
    const volume = css("volume.module.css");
    expect(volume).not.toMatch(/F26B1D/i);
    // the one rule that may use it is the logo mark's orange first panel (as in the kit's Mark)
    const rules = volume.match(/[^{}]+\{[^{}]*--app-action[^{}]*\}/g) ?? [];
    expect(rules.map((r) => r.trim())).toEqual([".markFirst { fill: var(--app-action); }"]);
  });

  describe("long shelves", () => {
    it("a title of 60+ characters is kept whole in the name; the spine shows what fits and ends in …", () => {
      const title = "The Remarkable and Entirely True Adventures of a Very Long Book Title Indeed";
      expect(title.length).toBeGreaterThan(60);
      const b = book({ id: "long", title, author: "Ann Writer" }, edition("complete", 40, 40));
      const html = render(b);
      expect(attr(buttonTag(html), "aria-label")).toBe(spineLabel(b));
      // the author's column goes to the title
      expect(html).not.toContain('data-part="author"');
      expect(spineLabel(b)).toContain("Ann Writer");
      // the lettering is the start of the title, in whole words, ending in …
      const shown = html.match(/<span[^>]*data-part="title"[^>]*>([^<]*)<\/span>/)?.[1] ?? "";
      expect(shown.endsWith("…")).toBe(true);
      expect(title.startsWith(shown.slice(0, -1))).toBe(true);
      expect(title.charAt(shown.length - 1)).toBe(" ");
    });

    it("a 1-page book is the narrowest drawn spine and says page", () => {
      const b = book({ id: "one" }, edition("complete", 1, 1));
      const html = render(b);
      expect(attr(buttonTag(html), "style")).toContain("--w:53px");
      expect(html).toMatch(/>1<\/span><span[^>]*>page</);
    });

    it("a 400-page book is capped at 150 px and shows its count", () => {
      const b = book({ id: "big" }, edition("complete", 400, 400));
      const html = render(b);
      expect(attr(buttonTag(html), "style")).toContain("--w:150px");
      expect(html).toMatch(/>400<\/span><span[^>]*>pages</);
    });

    it("an author with no name leaves the surname out", () => {
      const html = render(book({ author: "" }, edition("complete", 18, 18)));
      expect(html).not.toContain('data-part="author"');
    });
  });

  it("takes a roving tab index", () => {
    const html = renderToStaticMarkup(createElement(Volume, { book: BOOKS.finished, onPick: () => undefined, tabIndex: -1 }));
    expect(attr(buttonTag(html), "tabindex")).toBe("-1");
  });
});

describe("a private book on the spine", () => {
  const priv = (b: LibraryBook): LibraryBook => ({ ...b, visibility: "private" });

  it("says Private. in its accessible name, before the pick-up hint, and only then", () => {
    for (const state of Object.keys(BOOKS) as SpineState[]) {
      const name = spineLabel(priv(BOOKS[state]));
      expect(name).toContain(" Private. Press Enter to pick up.");
      expect(spineLabel(BOOKS[state])).not.toContain("Private");
      expect(attr(buttonTag(render(priv(BOOKS[state]))), "aria-label")).toBe(name);
    }
  });

  it("draws a padlock in the foot of the spine, hidden from assistive technology", () => {
    const html = render(priv(BOOKS.finished));
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"[^>]*data-private=""|<svg[^>]*data-private=""[^>]*aria-hidden="true"/);
    expect(html.indexOf("data-private")).toBeGreaterThan(html.indexOf('class="' + (html.match(/class="([^"]*foot[^"]*)"/i)?.[1] ?? "")));
  });

  it("a public book has no padlock", () => {
    for (const state of Object.keys(BOOKS) as SpineState[]) expect(render(BOOKS[state])).not.toContain("data-private");
  });
});

describe("the author line and the spine title", () => {
  it("the author line drops what is in brackets", () => {
    expect(surname("Hans Christian Andersen (Project Gutenberg #1597)")).toBe("ANDERSEN");
    expect(surname("Andersen [tr. Someone]")).toBe("ANDERSEN");
    expect(surname("Andersen (#1597")).toBe("ANDERSEN");
    expect(surname("(anon)")).toBe("");
    expect(authorLine("Oscar Wilde (1854-1900)")).toBe("Oscar Wilde");
    expect(authorLine("Hans Christian Andersen (Project Gutenberg eBook #1597)")).toBe("Hans Christian Andersen");
  });

  it("the sample's spine reads ANDERSEN", () => {
    const html = render(book({ author: "Hans Christian Andersen (Project Gutenberg eBook #1597)" }, edition("complete", 18, 18)));
    expect(html).toContain(">ANDERSEN<");
    expect(html).not.toContain("1597)</span>");
  });

  it("a short title stays whole, a long one ends in … and the full title stays in the name", () => {
    const short = render(BOOKS.finished);
    expect(short).toMatch(/<span[^>]*data-part="title"[^>]*>Four Tales<\/span>/);
    const longTitle = "The Happy Prince and Other Tales of Wonder and Sorrow for Every Season";
    const html = render(book({ title: longTitle }, edition("complete", 18, 18)));
    const shown = html.match(/<span[^>]*data-part="title"[^>]*>([^<]*)<\/span>/)?.[1] ?? "";
    expect(shown.endsWith("…")).toBe(true);
    expect(longTitle.startsWith(shown.slice(0, -1))).toBe(true);
    expect(attr(buttonTag(html), "aria-label")).toContain(longTitle);
  });

  it("the stepped-down size is a custom property the stylesheet reads from 821 px up, never an inline font size (a phone's first paint is 14 px)", () => {
    const html = render(book({ title: "Stopped Pages" }, edition("complete", 12, 12)));
    const tag = /<span[^>]*data-part="title"[^>]*>/.exec(html)?.[0] ?? "";
    expect(tag).toMatch(/--title-size:\s*15px/);
    expect(tag).not.toMatch(/font-size/);
    const css = readFileSync(new URL("./volume.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const wide = /@media\s*\(min-width:\s*821px\)\s*\{([\s\S]*?\n\})/.exec(css)?.[1] ?? "";
    expect(wide).toMatch(/\.title\s*\{[^}]*font-size:\s*var\(--title-size,\s*16px\)/);
    // the base rule and the phone rule keep their own sizes
    expect(css).toMatch(/\.title\s*\{[^}]*font-family[^}]*font-size:\s*16px/);
    expect(css).toMatch(/@media\s*\(max-width:\s*820px\)\s*\{[\s\S]*\.title\s*\{\s*font-size:\s*14px/);
  });

  it("the title never breaks inside a word", () => {
    const css = readFileSync(new URL("./volume.module.css", import.meta.url), "utf8");
    const title = /\.title\s*\{([^}]*font-family[^}]*)\}/.exec(css)?.[1] ?? "";
    expect(title).toMatch(/overflow-wrap:\s*normal/);
    expect(title).not.toMatch(/overflow-wrap:\s*(break-word|anywhere)/);
  });
});

describe("tipShift (the tag stays inside the stand and clear of the lamp)", () => {
  const stand = { left: 0, right: 1000 };
  const lamp = { left: 470, right: 530, bottom: 320 };
  const tag = (left: number, width: number, top = 300) => ({ left, right: left + width, top });
  it("leaves a tag that is inside the stand and nowhere near the lamp", () => {
    expect(tipShift(tag(200, 130), stand, lamp, 265)).toBe(0);
  });
  it("keeps a tag clear of the stand's two ends", () => {
    expect(tipShift(tag(0, 130), stand, lamp, 65)).toBe(34);
    expect(tipShift(tag(900, 130), stand, lamp, 965)).toBe(-50);
  });
  it("moves a tag under the lamp to the side its spine is on", () => {
    // left of the lamp: the tag ends 4 px before it. Right of it: it starts 4 px after, and 14 px more for the lift's tilt
    expect(tipShift(tag(385, 130), stand, lamp, 450)).toBe(466 - 515);
    expect(tipShift(tag(485, 130), stand, lamp, 550)).toBe(548 - 485);
  });
  it("takes the other side when the spine's side has no room", () => {
    expect(tipShift(tag(185, 130), { left: 0, right: 330 }, { left: 200, right: 260, bottom: 320 }, 250)).toBe(196 - 315);
    expect(tipShift(tag(40, 130), { left: 0, right: 600 }, { left: 100, right: 160, bottom: 320 }, 105)).toBe(178 - 40);
  });
  it("puts the tag of a spine right under the lamp before it, also when the lift has tilted the tag", () => {
    expect(tipShift(tag(421, 130), stand, lamp, 500.4)).toBe(466 - 551);
    expect(tipShift(tag(435, 130), stand, lamp, 500)).toBe(466 - 565);
  });
  it("leaves a tag on a lower row, which the lamp does not reach, over its spine", () => {
    expect(tipShift(tag(435, 130, 700), stand, lamp, 500)).toBe(0);
  });
});

describe("measuresOnFocus: a spine the pointer has lifted is not measured again", () => {
  const spine = (hovered: boolean) => ({ matches: (selector: string) => hovered && selector === ":hover" });
  it("measures for the keyboard, not for the click on a hovered spine", () => {
    expect(measuresOnFocus(spine(false))).toBe(true);
    expect(measuresOnFocus(spine(true))).toBe(false);
  });
});

describe("the empty shelf's height above the stand: no width between two ranges", () => {
  const css = readFileSync(new URL("./shelf.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  /** The last value `.emptyMain` gets for a custom property at a window width, as the cascade gives it. */
  const at = (name: string, width: number) => {
    let value: string | undefined;
    for (const [, query, body] of css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      const min = /min-width: (\d+)px/.exec(query);
      const max = /max-width: (\d+)px/.exec(query);
      if ((min && width < Number(min[1])) || (max && width > Number(max[1]))) continue;
      for (const [, selectors, rules] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!selectors.split(",").some((s) => s.trim() === ".emptyMain")) continue;
        value = new RegExp(`${name}: ([^;]+);`).exec(rules)?.[1] ?? value;
      }
    }
    return value;
  };

  it.each([
    [821, 246, "388px"],
    [832, 246, "388px"],
    [832.5, 246, "388px"],
    [833, 218, "362px"],
    [893.5, 218, "362px"],
    [894, 194, "362px"],
    [1280, 194, "362px"],
    [1280.5, 194, "362px"],
    [1281, 203, "362px"],
  ])("at %s px", (width, px, row) => {
    expect(at("--first-chrome", width)).toBe(`${px}px`);
    expect(at("--first-tall", width)).toBe(row);
    // the page itself counts the notice that there is no key as well
    expect(at("--stand-chrome", width)).toBe("calc(var(--first-chrome) + var(--key-notice, 0px))");
    expect(at("--row-tall", width)).toBe("var(--first-tall)");
  });
});

describe("a member's manga in line", () => {
  const waiting = book({ id: "wait" }, { ...edition("queued", 0, 0), lane: "free", queue: { ahead: 2, closed: false } } as EditionSummary);
  it('its tip says "In line", and no FWOOSH says that it is being drawn', () => {
    const html = render(waiting);
    expect(html).toContain(">In line<");
    expect(html).toContain("In line. Press Enter to pick up.");
    expect(html).not.toContain("FWOOSH");
    // the site owner's own waiting run is as it was
    expect(render(book({ id: "own" }, edition("queued", 0, 0)))).toContain("FWOOSH");
  });
});

describe("a volume saved from the feed", () => {
  const saved = (over: Partial<LibraryBook> = {}, ed: EditionSummary | null = BOOKS.saved.latest_edition) => render({ ...BOOKS.saved, ...over, latest_edition: ed });
  it("names its maker on the spine, beside the title and the author", () => {
    const html = render(BOOKS.saved);
    expect(html).toMatch(/data-part="handle"[^>]*>@reader_one<\/span>/);
    expect(html).toContain(">KIPLING<");
    expect(html).toContain(">Three Just So Stories<");
    for (const state of Object.keys(BOOKS) as SpineState[]) expect(render(BOOKS[state]).includes('data-part="handle"'), state).toBe(state === "saved");
  });
  it("a thin one gives the maker's column to a title that needs it; the tip and its name keep the maker", () => {
    const html = saved({ title: "The Swineherd" }, edition("complete", 6, 6));
    expect(html).toContain(">The Swineherd<");
    expect(html).not.toMatch(/data-part="(handle|author)"|withHandle|withAuthor/);
    expect(html).toContain(">Saved · made by @reader_one<");
    expect(attr(buttonTag(html), "aria-label")).toContain("Saved · made by @reader_one.");
  });
  it("its tip and its foot carry the bookmark, and it stands in its own colour also while it is drawn", () => {
    const bookmark = /<path d="M6 3h12v18l-6-4-6 4z"/g;
    expect(render(BOOKS.saved).match(bookmark)).toHaveLength(2);
    expect(render(BOOKS.finished)).not.toMatch(bookmark);
    const drawing = saved({}, edition("drawing", 38, 12));
    expect(attr(buttonTag(drawing), "data-colour")).toBe(spineColour("justso"));
    expect(drawing).not.toContain("FWOOSH");
    expect(saved({}, edition("cancelled", 38, 12))).not.toContain("data-ribbon");
  });
  it("counts the pages there are", () => {
    expect(render(BOOKS.saved)).toMatch(/>35<\/span><span[^>]*>pages</);
    expect(saved({}, edition("drawing", 38, 12))).toMatch(/>12<\/span><span[^>]*>of 38</);
    expect(saved({}, edition("queued", 0, 0))).toMatch(/>0<\/span><span[^>]*>pages</);
  });
  it("a title that needs the author's column gets it", () => {
    const html = saved({ title: "Thirteen Jataka Tales", author: "Ellen C. Babbitt" }, edition("complete", 28, 28));
    expect(html).toContain(">Thirteen Jataka Tales<");
    expect(html).not.toContain(">BABBITT<");
    expect(attr(buttonTag(html), "aria-label")).toContain("Ellen C. Babbitt");
  });
});
