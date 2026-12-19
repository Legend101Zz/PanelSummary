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
    // the unreadable line names the file in bold
    expect(unescape(render(BOOKS.unreadable))).toContain("We found no text to read in <b>jataka tales scan</b>. Try a PDF with selectable text.");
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
