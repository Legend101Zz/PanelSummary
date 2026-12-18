import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BookStatus, EditionStatus, EditionSummary, LibraryBook } from "@/lib/api";
import { volumeActions, volumeLine } from "./pickup";
import { PickedVolume } from "./PickedVolume";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

function edition(status: EditionStatus, page_total: number, pages_accepted: number, over: Partial<EditionSummary> = {}): EditionSummary {
  return { id: "e1", status, page_total, pages_accepted, ...over };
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
    latest_edition: ed,
    ...over,
  };
}

const BOOKS: Record<string, LibraryBook> = {
  finished: book({ id: "four" }, edition("complete", 18, 18)),
  short: book({ id: "short" }, edition("completed_with_failures", 8, 6)),
  drawing: book({ id: "self", title: "Self-Reliance", author: "Ralph Waldo Emerson" }, edition("drawing", 38, 12)),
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
});
