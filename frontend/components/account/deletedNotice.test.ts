import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SignInNoticeBox } from "./SignInNotice";
import { landAfterDelete, landedAfterDelete, withoutDeletedMark } from "./deletedNotice";

/** A browser as far as this goes: one history entry, and a reload that keeps its state (as the browser's does). */
function browser(state: unknown = { __NA: true, tree: ["settings"] }) {
  const entry = { state, url: "/settings" };
  const reload = vi.fn();
  return {
    entry,
    reload,
    win: { history: { get state() { return entry.state; }, replaceState: (next: unknown, _t: string, url: string) => void Object.assign(entry, { state: next, url }) }, location: { reload } } as unknown as Pick<Window, "history" | "location">,
  };
}

describe("after an account was deleted: the shelf, loaded anew, says so once", () => {
  it("puts the mark on the browser's own entry, takes the person to the shelf and loads it", () => {
    const b = browser();
    landAfterDelete(b.win);
    expect(b.entry.url).toBe("/shelf"); // nothing in the address: a link can't claim it
    expect(landedAfterDelete(b.entry.state)).toBe(true);
    expect(b.entry.state).toMatchObject({ __NA: true }); // Next's own part of the entry stays
    expect(b.reload).toHaveBeenCalledTimes(1);
  });
  it("is said only where the mark is", () => {
    for (const state of [null, undefined, {}, { __NA: true }, "deleted", { accountDeleted: "yes" }]) expect(landedAfterDelete(state)).toBe(false);
  });
  it("the mark is taken off, and the rest of the entry stays", () => {
    const b = browser();
    landAfterDelete(b.win);
    expect(withoutDeletedMark(b.entry.state)).toEqual({ __NA: true, tree: ["settings"] });
  });
  it("works on an entry with no state of its own", () => {
    const b = browser(null);
    landAfterDelete(b.win);
    expect(landedAfterDelete(b.entry.state)).toBe(true);
  });
  it("is one plain sentence, not a warning, with a Close", () => {
    const h = renderToStaticMarkup(createElement(SignInNoticeBox, { result: "deleted", onClose: () => undefined }));
    expect(h).toContain("Your account was deleted.");
    expect(h).not.toMatch(/_needs_/);
    expect(h).toContain('aria-label="Close"');
  });
});
