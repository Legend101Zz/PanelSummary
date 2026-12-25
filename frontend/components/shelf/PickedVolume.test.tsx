import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookStatus, EditionStatus, LibraryBook } from "@/lib/api";
import type { ShelfEdition } from "./spine";
import { volumeActions, volumeLine } from "./pickup";
import { PickedVolume } from "./PickedVolume";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

function edition(status: EditionStatus, page_total: number, pages_accepted: number, over: Partial<ShelfEdition> = {}): ShelfEdition {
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
    owner_handle: "sample_owner", visibility: "public", mine: true, can_edit: true, can_make: true, can_see_source: true,
    latest_edition: ed,
    ...over,
  };
}

const BOOKS: Record<string, LibraryBook> = {
  finished: book({ id: "four" }, edition("complete", 18, 18)),
  short: book({ id: "short" }, edition("completed_with_failures", 8, 6)),
  drawing: book({ id: "self", title: "Self-Reliance", author: "Ralph Waldo Emerson" }, edition("drawing", 38, 12, { page_one_ready: true })),
  stopped: book({ id: "prince", title: "The Happy Prince and Other Tales", author: "Oscar Wilde" }, edition("failed", 56, 13, { provider_stop: { code: "PROVIDER_LIMIT" } })),
  unreadable: book({ id: "scan", title: "jataka tales scan", author: "", status: "failed" }),
  notDrawn: book({ id: "civil", title: "On the Duty of Civil Disobedience", author: "Henry David Thoreau" }),
};

const render = (b: LibraryBook) => renderToStaticMarkup(createElement(PickedVolume, { book: b, spineEl: {} as HTMLElement, onClose: () => undefined }));

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Every link in the markup: [href, visible text]. */
const links = (html: string) =>
  [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => [unescape(m[1]), m[2].replace(/<[^>]+>/g, "").trim()]);

describe("PickedVolume", () => {
  it.each(Object.keys(BOOKS))("%s: a modal dialog named by its title", (key) => {
    const b = BOOKS[key];
    const html = unescape(render(b));
    const dialog = html.match(/<div\b[^>]*role="dialog"[^>]*>/)?.[0] ?? "";
    expect(dialog).toContain('aria-modal="true"');
    const labelledBy = dialog.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(html).toMatch(new RegExp(`<h2[^>]*id="${labelledBy}"[^>]*>${b.title}</h2>`));
    expect(html.match(/role="dialog"/g)).toHaveLength(1);
  });

  it.each(Object.keys(BOOKS))("%s: one real link per action that has an href, Put back as a button", (key) => {
    const b = BOOKS[key];
    const html = render(b);
    const expected = volumeActions(b)
      .filter((a) => a.href)
      .map((a) => [a.href, a.label]);
    expect(links(html)).toEqual(expected);
    expect(html).toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*Put back<\/span><\/button>/);
  });

  it("finished: the first render has no saved place (the place is read after mount), so it is the same on the server and the client", () => {
    const html = render(BOOKS.finished);
    expect(links(html)).toEqual([
      ["/books/four/read?edition=e1&page=1", "Read"],
      ["/books/four", "Book page"],
    ]);
    expect(html).not.toContain("Continue from page");
    expect(html).not.toContain("Start from page 1");
  });

  it("stopped: Resume drawing is a button, not a link", () => {
    const html = render(BOOKS.stopped);
    expect(html).toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*Resume drawing<\/span><\/button>/);
    expect(links(html).map(([, text]) => text)).not.toContain("Resume drawing");
  });

  it("says the state in words: the badge and the line", () => {
    expect(render(BOOKS.finished)).toContain(">Finished<");
    expect(render(BOOKS.drawing)).toContain(">Drawing now<");
    expect(render(BOOKS.stopped)).toContain(">Stopped<");
    expect(unescape(render(BOOKS.unreadable))).toContain(">Couldn’t read PDF<");
    expect(render(BOOKS.notDrawn)).toContain(">Not drawn yet<");
    for (const key of ["short", "drawing", "stopped", "notDrawn"]) expect(unescape(render(BOOKS[key]))).toContain(volumeLine(BOOKS[key]));
    // the unreadable line is the server's reason, as one line with no name pulled out of it
    const locked = "This PDF is locked with a password. Upload one without a password.";
    expect(unescape(render({ ...BOOKS.unreadable, error: locked }))).toContain(`>${locked}</p>`);
  });

  it("drawing and stopped show the progress grid as a picture with words", () => {
    expect(render(BOOKS.drawing)).toContain('role="img" aria-label="12 of 38 pages drawn"');
    expect(render(BOOKS.stopped)).toContain('role="img" aria-label="13 of 56 pages drawn"');
    expect(render(BOOKS.finished)).not.toContain('role="img"');
  });

  it("the Esc hint: Esc also puts it back", () => {
    const html = render(BOOKS.finished);
    expect(html).toMatch(/<kbd[^>]*>Esc<\/kbd>\s*also puts it back/);
  });

  it("the cover repeats the panel's words, so it is hidden from assistive technology", () => {
    const html = render(BOOKS.finished);
    expect(html).toMatch(/<div\b[^>]*data-fly=""[^>]*aria-hidden="true"|<div\b[^>]*aria-hidden="true"[^>]*data-fly=""/);
  });

  it("the not-drawn cover is the dashed sheet and the unreadable one says ?! with the file name", () => {
    expect(render(BOOKS.notDrawn)).toContain(">Not drawn yet<");
    const html = render(BOOKS.unreadable);
    expect(html).toContain(">?!<");
  });

  it("the phone sheet gives a shadow to the buttons that have an edge, and none to Remove from my shelf", () => {
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.actions > \.plain \{ box-shadow: none; \}/);
    expect(css.indexOf(".actions > .plain")).toBeGreaterThan(css.indexOf(".actions > .act { width: 100%"));
    const button = render({ ...BOOKS.finished, saved: true, mine: false }).match(/<button[^>]*>(?:(?!<\/button>).)*Remove from my shelf/)?.[0] ?? "";
    expect(button).toMatch(/class="[^"]*plain/);
    expect(render(BOOKS.finished)).not.toMatch(/class="[^"]*plain/);
  });

  it("nothing in the dialog is orange but the primary button (the cover takes the spine colour)", () => {
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/--app-action|F26B1D/i);
  });

  it.each(Object.keys(BOOKS))("%s: the badge comes before the title in the page, as on screen (B7)", (key) => {
    const html = unescape(render(BOOKS[key]));
    const word = { finished: "Finished", short: "Finished", drawing: "Drawing now", stopped: "Stopped", unreadable: "Couldn’t read PDF", notDrawn: "Not drawn yet" }[key]!;
    const badge = html.indexOf(`>${word}<`);
    expect(badge).toBeGreaterThan(-1);
    expect(badge).toBeLessThan(html.indexOf("<h2"));
    // no visual reordering left in the styles
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/\border\s*:/);
  });

  it.each(Object.keys(BOOKS))("%s: the dialog's description says the author (the phone sheet shows none) and the line", (key) => {
    const b = BOOKS[key];
    const html = unescape(render(b));
    const dialog = html.match(/<div\b[^>]*role="dialog"[^>]*>/)?.[0] ?? "";
    const ids = (dialog.match(/aria-describedby="([^"]+)"/)?.[1] ?? "").split(" ").filter(Boolean);
    const text = ids
      .map((id) => html.match(new RegExp(`<p[^>]*id="${id}"[^>]*>([\\s\\S]*?)</p>`))?.[1] ?? "")
      .map((t) => t.replace(/<[^>]+>/g, ""))
      .join(" ");
    if (b.author) expect(text).toContain(b.author);
    const line = volumeLine(b);
    if (line) expect(text).toContain(line);
    if (!b.author && !line) expect(ids).toEqual([]);
  });

  it("a book getting ready to draw says so, never 0 of 0", () => {
    const html = unescape(render(book({ id: "plan" }, edition("planning", 0, 0))));
    expect(html).toContain(">Getting ready to draw<");
    expect(html).not.toContain(">Drawing now<");
    expect(html).toContain("Planning the pages.");
    expect(html).not.toContain("0 of 0");
  });

  it("progress grid: the frame's fixed columns on a desktop (19 of 12 px drawing, 31 of 7 px stopped); the phone fills its column", () => {
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const desktop = css.split("@media")[0];
    expect(desktop).toMatch(/grid-template-columns:\s*repeat\(19,\s*12px\)/);
    expect(desktop).toMatch(/grid-template-columns:\s*repeat\(31,\s*7px\)/);
    expect(desktop).not.toContain("auto-fill");
    // the square size follows the state, as in the frame
    const cls = (b: LibraryBook) => render(b).match(/<div\b[^>]*role="img"[^>]*>/)?.[0].match(/class="([^"]*)"/)?.[1];
    const long = book({ id: "long" }, edition("drawing", 75, 3));
    expect(cls(BOOKS.drawing)).toBe(cls(long));
    expect(cls(BOOKS.drawing)).not.toBe(cls(BOOKS.stopped));
  });

  it("drawing: Read page 1 and 'Page 1 is ready.' only when page 1 itself is drawn", () => {
    const ready = render(BOOKS.drawing);
    expect(links(ready).map(([, text]) => text)).toEqual(["See progress", "Read page 1"]);
    expect(ready).toContain("Page 1 is ready.");
    for (const flag of [false, undefined]) {
      const html = render(book({ id: "late" }, edition("drawing", 38, 12, { page_one_ready: flag })));
      expect(links(html).map(([, text]) => text)).toEqual(["See progress"]);
      expect(html).not.toContain("Page 1 is ready.");
      expect(html).toContain("12 of 38 pages drawn.");
    }
  });

  it("until the cover lands nothing on the stage takes a click, and while it flies back neither", () => {
    // the first render has not landed: the dialog carries the class that turns the stage off
    const html = render(BOOKS.stopped);
    const dialogClass = /<div[^>]*role="dialog"[^>]*>/.exec(html)?.[0].match(/class="([^"]*)"/)?.[1] ?? "";
    expect(dialogClass.split(" ").some((c) => /inactive/.test(c))).toBe(true);
    expect(dialogClass).not.toMatch(/\bout\b|_out_/);
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = /([^{}]+)\{\s*pointer-events:\s*none;\s*\}/g;
    const off = [...css.matchAll(rule)].flatMap((m) => m[1].split(",").map((x) => x.trim()));
    for (const sel of [".inactive .stage", ".inactive .stage *", ".out .stage", ".out .stage *"]) expect(off).toContain(sel);
  });

  it("a status line is there from the start, empty, and its room is kept while Resume drawing is offered", () => {
    const status = (html: string) => /<p[^>]*role="status"[^>]*>([^<]*)<\/p>/.exec(html);
    const box = (html: string) => /<div[^>]*data-status-box[^>]*>/.exec(html)?.[0] ?? "";
    const stopped = render(BOOKS.stopped);
    expect(status(stopped)?.[1]).toBe("");
    // the room: the line's own words, hidden, so it wraps exactly as the line will at any width (nothing moves when it shows)
    expect(box(stopped)).toContain('data-room="Press again to resume drawing."');
    const finished = render(BOOKS.finished);
    expect(status(finished)?.[1]).toBe("");
    expect(box(finished)).not.toContain("data-room");
    const css = readFileSync(new URL("./pickup.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toMatch(/\.statusBox\[data-room\]::before\s*\{[^}]*content:\s*attr\(data-room\)[^}]*visibility:\s*hidden/);
    // with no room (no Resume drawing), the box takes no room but stays in the tree (a live region must be heard)
    const none = /\.statusBox:not\(\[data-room\]\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(none).toMatch(/position:\s*absolute/);
    expect(none).not.toMatch(/display:\s*none/);
    // the line and its room share one type: 16 px bold
    for (const sel of [/\.status\s*\{([^}]*)\}/, /\.statusBox\[data-room\]::before\s*\{([^}]*)\}/]) {
      const body = sel.exec(css)?.[1] ?? "";
      expect(body).toMatch(/font-size:\s*16px/);
      expect(body).toMatch(/font-weight:\s*700/);
    }
  });
});

// The same volumes as a person sees them who did not make them (a public book, a guest or a member asking).
const READER = { mine: false, can_edit: false, can_make: false, can_see_source: false } as const;
const asReader = (b: LibraryBook): LibraryBook => ({ ...b, ...READER });

describe("PickedVolume for a reader of someone else's book", () => {
  it.each(Object.keys(BOOKS))("%s: no paid or making control, no stop reason, no provider, key or plan words", (key) => {
    const html = unescape(render(asReader(BOOKS[key])));
    expect(html).not.toMatch(/Resume drawing|Start drawing|Review the plan|Choose another PDF|Generate manga|Retry failed pages|Draw this page again/);
    expect(html).not.toMatch(/MiniMax|provider|plan ran out|refused the key|stopped with an error|Drawing stopped|You stopped|Try a PDF|Press again to resume/);
    expect(html).not.toContain("Keep private");
    expect(html).not.toContain('role="switch"');
    expect(html).not.toContain("PDF page");
    // the only buttons are Put back and Share
    expect([...html.matchAll(/<button\b(?![^>]* aria-label="Share")[^>]*>/g)]).toHaveLength(1);
  });

  it("a finished volume offers Read and Book page; a stopped one the book page and says what can be read", () => {
    expect(links(render(asReader(BOOKS.finished)))).toEqual([
      ["/books/four/read?edition=e1&page=1", "Read"],
      ["/books/four", "Book page"],
    ]);
    const stopped = unescape(render(asReader(BOOKS.stopped)));
    expect(links(stopped)).toEqual([["/books/prince", "Book page"]]);
    expect(stopped).toContain("13 pages to read.");
  });

  it("a plan waiting for review is the maker's: a reader's badge and blank cover say not drawn yet", () => {
    const plan = book({ id: "civil" }, edition("awaiting_plan_review", 12, 0));
    expect(render(plan)).toContain("Plan ready to review");
    const html = unescape(render(asReader(plan)));
    expect(html).not.toContain("Plan ready to review");
    // the badge and the blank cover each say it
    expect(html.match(/Not drawn yet/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("names who made it on the cover", () => {
    expect(render({ ...asReader(BOOKS.finished), owner_handle: "sample_owner" })).toContain("@sample_owner");
    expect(render(BOOKS.finished)).not.toContain("@sample_owner");
  });
});

/**
 * The Keep private line a person sees: the <p> the switch is described by. The block also holds invisible copies of both lines (they keep
 * its height), so a plain look for the words in the markup would find them whatever the line says.
 */
const keepLine = (html: string) => {
  const id = /aria-describedby="([^"]+)"/.exec(html.slice(html.indexOf("data-keep-private")))?.[1];
  if (!id) return null;
  const p = new RegExp(`<p id="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>([\\s\\S]*?)</p>`).exec(html)?.[1];
  return p === undefined ? null : p.replace(/<[^>]+>/g, "");
};

describe("Keep private on the picked-up volume", () => {
  it("is offered to the maker on a finished volume (and a finished one with a page missing), in both states", () => {
    for (const key of ["finished", "short"]) {
      const html = unescape(render(BOOKS[key]));
      expect(html).toContain("Keep private");
      expect(keepLine(html)).toBe("Public, anyone can read it. Public manga show in the feed with your handle.");
      expect(html).toContain('role="switch"');
    }
    const priv = unescape(render({ ...BOOKS.finished, visibility: "private" }));
    expect(keepLine(priv)).toBe("Private. It does not show in the feed."); // nobody has said yet whether a secret link is on
  });

  it("is not in the first action's group: the primary action stays the first thing to take focus", () => {
    const html = render(BOOKS.finished);
    expect(html.indexOf("data-actions")).toBeLessThan(html.indexOf("data-keep-private"));
    const actions = html.match(/data-actions=""[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    expect(actions).not.toContain('role="switch"');
  });

  it("is offered to the maker in every other state too, under the actions, and to no reader", () => {
    for (const key of ["drawing", "stopped", "unreadable", "notDrawn"]) {
      const html = unescape(render(BOOKS[key]));
      expect(keepLine(html), key).toBe("Public, anyone can read it. Public manga show in the feed with your handle.");
      expect(html.indexOf("data-actions"), key).toBeLessThan(html.indexOf("data-keep-private"));
      expect(render(asReader(BOOKS[key])), key).not.toContain("Keep private");
    }
  });
});

describe("PickedVolume: a member's free manga", () => {
  it("in line: the badge and the line say it waits, and no page is marked as being drawn", () => {
    const html = render(book({ id: "wait" }, edition("drawing", 10, 3, { lane: "free", queue: { ahead: 1, closed: false } })));
    expect(html).toContain("In line: 1 book ahead of yours. 3 of 10 pages drawn.");
    expect(html).toContain("In line</");
    expect(html).not.toMatch(/Drawing now|Getting ready to draw/);
    const cells = (h: string) => (h.match(/class="[^"]*_now_[^"]*"/g) ?? []).length;
    expect(cells(html)).toBe(0);
    expect(cells(render(book({ id: "run" }, edition("drawing", 10, 3, { lane: "free", queue: null }))))).toBe(1);
  });
  it("stopped, and the server would refuse to go on: Book page, no Resume drawing and no room for its line", () => {
    const html = render(book({ id: "out" }, edition("failed", 10, 4, { provider_stop: { code: "FREE_PAGES_OUT" }, go_on: { can_start: false, code: "FREE_PAGES_OUT", message: "", resets_at: null } })));
    expect(links(html)).toEqual([["/books/out", "Book page"]]);
    expect(html).not.toContain("Resume drawing");
    expect(html).toContain("Your free pages ran out. 4 of 10 pages drawn.");
  });

  it("has the site owner's word in its place when they hid the manga: one sentence, and no switch", () => {
    const html = unescape(render({ ...BOOKS.finished, visibility: "private", hidden: true }));
    expect(html).not.toContain('role="switch"');
    expect(html.replace(/<[^>]+>/g, "")).toContain("The site owner hid this manga. Only you and the site owner can see it.");
    expect(html.indexOf("data-actions")).toBeLessThan(html.indexOf("The site owner hid"));
  });
});
