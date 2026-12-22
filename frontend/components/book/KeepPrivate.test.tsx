import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeContext, type MeState } from "@/lib/me";
import { ACCOUNT, KEEP_PRIVATE } from "@/lib/words";
import { KeepPrivate, KeepPrivateBody, keepPrivateLine } from "./KeepPrivate";

const render = (visibility: "public" | "private") => renderToStaticMarkup(createElement(KeepPrivate, { book: { id: "b1", visibility, mine: true } }));
/** The visible line: the one `<p>` under the switch. The invisible copies that hold its place are not part of it. */
const lineOf = (html: string) => html.match(/<p [^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("KeepPrivate", () => {
  it("off: a switch named Keep private, not checked, and the line that says the book is public", () => {
    const html = unescape(render("public"));
    expect(html).toContain('role="switch"');
    expect(html).not.toMatch(/<input[^>]*checked/);
    expect(html).toContain(KEEP_PRIVATE.label);
    expect(lineOf(html)).toContain("Public, anyone with the link can read it");
    expect(lineOf(html)).not.toContain("Private,");
    expect(html).toContain('data-keep-private="public"');
  });

  it("on: the switch is checked, the line says who can see it, with the padlock", () => {
    const html = unescape(render("private"));
    expect(html).toMatch(/<input[^>]*checked/);
    expect(lineOf(html)).toContain("Private, only you and the site owner can see it");
    expect(lineOf(html)).not.toContain("anyone with the link");
    expect(lineOf(html)).toMatch(/<svg[^>]*><rect[^>]*x="5" y="10"/); // the lock icon is drawn beside the line
    expect(html).toContain('data-keep-private="private"');
  });

  it("on, for the site owner: only you see it, and the line's place is held by that sentence", () => {
    const me = { status: "ready", user: { role: "owner" } } as unknown as MeState;
    const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(KeepPrivate, { book: { id: "b1", visibility: "private", mine: true } }))));
    expect(lineOf(html)).toContain("Private, only you see it");
    expect(html).not.toContain("site owner can see it");
  });

  it("on, for a member: the site owner can see it too", () => {
    const me = { status: "ready", user: { role: "member" } } as unknown as MeState;
    const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(KeepPrivate, { book: { id: "b1", visibility: "private", mine: true } }))));
    expect(lineOf(html)).toContain("Private, only you and the site owner can see it");
  });

  it("on a member's book the site owner is told that its maker sees it too", () => {
    for (const me of [{ status: "ready", user: { role: "owner" } }, { status: "loading", user: null }] as unknown as MeState[]) {
      const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(KeepPrivate, { book: { id: "b1", visibility: "private", mine: false } }))));
      expect(lineOf(html)).toContain("Private, only the person who made it and you can see it");
      expect(html).not.toContain("only you see it");
      expect(html).not.toContain("only you and the site owner");
    }
  });

  it("the line does not say On or Off: the switch already says it", () => {
    for (const v of ["public", "private"] as const) {
      const html = unescape(render(v));
      expect(html).not.toContain("On ·");
      expect(html).not.toContain("Off ·");
    }
  });

  it("the line describes the switch, so a screen reader hears what the state means", () => {
    const html = render("private");
    const describedBy = html.match(/<input[^>]*aria-describedby="([^"]*)"/)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`<p id="${describedBy}"`);
  });

  it("shows no refusal until a save was refused", () => {
    expect(render("public")).not.toContain('role="alert"');
  });

  it("has no paid button and no word of making", () => {
    for (const v of ["public", "private"] as const) expect(render(v)).not.toMatch(/Generate|Retry|Resume/);
  });
});

describe("keepPrivateLine: one line, one place", () => {
  it("says what the state means when nothing went wrong", () => {
    expect(keepPrivateLine(true, null)).toEqual({ text: KEEP_PRIVATE.on, alert: false });
    expect(keepPrivateLine(false, null)).toEqual({ text: KEEP_PRIVATE.off, alert: false });
  });

  it("a refusal takes the hint's place, and is the alert", () => {
    expect(keepPrivateLine(false, ACCOUNT.saveFailed)).toEqual({ text: "Saving did not work. Try again.", alert: true });
    expect(keepPrivateLine(true, ACCOUNT.saveFailed)).toEqual({ text: "Saving did not work. Try again.", alert: true });
  });

  it("the markup has one line under the switch, with the hint and no alert", () => {
    const html = render("private");
    expect(html.match(/<p[ >]/g)).toHaveLength(1);
    expect(html).not.toContain('role="alert"');
  });
});

describe("KeepPrivateBody: the line in each state", () => {
  const body = (visibility: "public" | "private", error: string | null) => unescape(renderToStaticMarkup(createElement(KeepPrivateBody, { lineId: "line-1", visibility, error, onChoose: () => undefined })));
  const describedBy = (html: string) => html.match(/<input[^>]*aria-describedby="([^"]*)"/)?.[1];

  it("a refusal is the alert, on the very line the switch is described by, and the hint is not there", () => {
    for (const v of ["public", "private"] as const) {
      const html = body(v, ACCOUNT.saveFailed);
      expect(lineOf(html)).toBe(`<p id="line-1" class="${/class="([^"]*)"/.exec(lineOf(html))?.[1]}" role="alert">${ACCOUNT.saveFailed}</p>`);
      expect(describedBy(html)).toBe("line-1");
      expect(lineOf(html)).not.toMatch(/Public, anyone|Private, only|<svg/);
      expect(html.match(/role="alert"/g)).toHaveLength(1);
    }
  });

  it("the server's own sentence is shown whole, never cut", () => {
    const long = "The handle can not be used for a book. ".repeat(3).trim();
    expect(lineOf(body("public", long))).toContain(long);
  });

  it("after a later success the same line is the hint again, with no alert", () => {
    const failed = body("private", ACCOUNT.saveFailed);
    const later = body("private", null);
    expect(lineOf(failed)).toContain('role="alert"');
    expect(lineOf(later)).not.toContain("role=");
    expect(lineOf(later)).toContain(KEEP_PRIVATE.on);
    expect(describedBy(later)).toBe(describedBy(failed));
    expect(lineOf(later)).toContain('id="line-1"');
  });

  it("the place of the line is held by invisible copies of the two hints and the refusal: hidden, not read, nothing to press, and not the line", () => {
    for (const html of [body("public", null), body("private", ACCOUNT.saveFailed)]) {
      const copies = [...html.matchAll(/<span [^>]*data-reserve="keep-private-line"[^>]*>[\s\S]*?<\/span>/g)].map((m) => m[0]);
      expect(copies).toHaveLength(3);
      for (const c of copies) expect(c).toContain('aria-hidden="true"');
      expect(copies.join("")).toContain(KEEP_PRIVATE.on);
      expect(copies.join("")).toContain(KEEP_PRIVATE.off);
      expect(copies.join("")).toContain(ACCOUNT.saveFailed);
      // nothing in a copy can be reached, named or described
      expect(copies.join("")).not.toMatch(/<(a|button|input)\b|\sid=|role=|tabindex/);
      // the copies come after the line in the same box, so the line is the one the switch points at
      expect(html.indexOf('id="line-1"')).toBeLessThan(html.indexOf('data-reserve="keep-private-line"'));
    }
  });
});
