import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeContext, type MeState } from "@/lib/me";
import { ACCOUNT, KEEP_PRIVATE } from "@/lib/words";
import { KeepPrivate, KeepPrivateBody, keepPrivateLine } from "./KeepPrivate";

const render = (visibility: "public" | "private") => renderToStaticMarkup(createElement(KeepPrivate, { book: { id: "b1", visibility, mine: true, hasLink: false } }));
/** The visible line: the one `<p>` under the switch. The invisible copies that hold its place are not part of it. */
const lineOf = (html: string) => html.match(/<p [^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("KeepPrivate", () => {
  it("off: a switch named Keep private, not checked, and the line that says the book is public and where it shows", () => {
    const html = unescape(render("public"));
    expect(html).toContain('role="switch"');
    expect(html).not.toMatch(/<input[^>]*checked/);
    expect(html).toContain(KEEP_PRIVATE.label);
    expect(lineOf(html)).toContain("Public, anyone can read it. Public manga show in the feed with your handle.");
    expect(lineOf(html)).not.toContain("Private,");
    expect(html).toContain('data-keep-private="public"');
  });

  describe("off, and the first page is not drawn: nobody else sees the book yet, and the line says when they will", () => {
    const undrawn = (over: object = {}) => unescape(renderToStaticMarkup(createElement(KeepPrivate, { book: { id: "b1", visibility: "public", mine: true, undrawn: true, hasLink: false, ...over } })));

    it("the maker, and the site owner on a member's book, whose handle it is not", () => {
      expect(lineOf(undrawn()).replace(/<[^>]+>/g, "")).toBe("Public once its first page is drawn. Public manga show in the feed with your handle.");
      expect(lineOf(undrawn({ mine: false })).replace(/<[^>]+>/g, "")).toBe("Public once its first page is drawn: then anyone can find it on this site and read it");
    });
    it("a private one says that it is private, and a refusal is a refusal", () => {
      expect(lineOf(undrawn({ visibility: "private" })).replace(/<[^>]+>/g, "")).toBe(KEEP_PRIVATE.on);
      expect(keepPrivateLine(false, ACCOUNT.saveFailed, KEEP_PRIVATE.on, KEEP_PRIVATE.offUndrawn)).toEqual({ text: ACCOUNT.saveFailed, alert: true });
    });
    it("the line's place is held for the longer sentence, also while the switch says private", () => {
      for (const visibility of ["public", "private"]) {
        const copies = [...undrawn({ visibility }).matchAll(/<span [^>]*data-reserve="keep-private-line"[^>]*>[\s\S]*?<\/span>/g)].map((m) => m[0]).join("");
        expect(copies).toContain(KEEP_PRIVATE.offUndrawn);
      }
      expect(render("public")).not.toContain(KEEP_PRIVATE.offUndrawn); // a drawn book keeps no room for it
    });
    it("its first page is drawn while the page is open: the line is the plain one, and the place stays as high", () => {
      const html = unescape(renderToStaticMarkup(createElement(KeepPrivateBody, { lineId: "l", visibility: "public", error: null, offReserve: KEEP_PRIVATE.offUndrawn, onChoose: () => undefined })));
      expect(lineOf(html)).toContain(KEEP_PRIVATE.off);
      expect(html.slice(html.indexOf("data-reserve"))).toContain(KEEP_PRIVATE.offUndrawn);
    });
  });

  it("on: the switch is checked, the line says who can see it, with the padlock", () => {
    const html = unescape(render("private"));
    expect(html).toMatch(/<input[^>]*checked/);
    expect(lineOf(html)).toContain("Private, only you and the site owner can see it");
    expect(lineOf(html)).not.toContain("anyone can");
    expect(lineOf(html)).toMatch(/<svg[^>]*><rect[^>]*x="5" y="10"/); // the lock icon is drawn beside the line
    expect(html).toContain('data-keep-private="private"');
  });

  it("on, for the site owner: only you see it, and the line's place is held by that sentence", () => {
    const me = { status: "ready", user: { role: "owner" } } as unknown as MeState;
    const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(KeepPrivate, { book: { id: "b1", visibility: "private", mine: true, hasLink: false } }))));
    expect(lineOf(html)).toContain("Private, only you see it. It does not show in the feed.");
    expect(html).not.toContain("site owner can see it");
  });

  it("on, for a member: the site owner can see it too", () => {
    const me = { status: "ready", user: { role: "member" } } as unknown as MeState;
    const html = unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(KeepPrivate, { book: { id: "b1", visibility: "private", mine: true, hasLink: false } }))));
    expect(lineOf(html)).toContain("Private, only you and the site owner can see it");
  });

  describe("the site owner on a member's book: they can make it private, and only its maker can make it public again", () => {
    const members = (visibility: "public" | "private", me: unknown) => unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me as MeState }, createElement(KeepPrivate, { book: { id: "b1", visibility, mine: false } }))));
    const LOOKING = [{ status: "ready", user: { role: "owner" } }, { status: "loading", user: null }];

    it("while it is private there is no switch, only the line, with the padlock", () => {
      for (const me of LOOKING) {
        const html = members("private", me);
        expect(html).not.toMatch(/<input|role="switch"|Keep private/);
        expect(lineOf(html)).toMatch(/<svg[^>]*><rect[^>]*x="5" y="10"/);
        expect(html.replace(/<[^>]+>/g, "")).toBe("Private, only the person who made it, you and people with a secret link, if there is one, can see it. Only its maker can make it public again.");
        expect(html).toContain('data-keep-private="private"');
      }
    });
    it("while it is public the switch is there", () => {
      for (const me of LOOKING) {
        const html = members("public", me);
        expect(html).toMatch(/<input[^>]*role="switch"/);
        expect(html).not.toMatch(/<input[^>]*checked/);
        expect(lineOf(html).replace(/<[^>]+>/g, "")).toBe("Public, anyone can find it on this site and read it");
        expect(html).not.toContain("your handle"); // not in the copies that hold the place either
      }
    });
    it("no other sentence about who sees it stands on their page", () => {
      for (const v of ["public", "private"] as const) expect(members(v, LOOKING[0])).not.toMatch(/only you see it|only you and the site owner/);
    });
  });

  it("made private in this view: the switch goes, its place stays (nothing moves), and the line can take the focus", () => {
    const body = (held: boolean) => renderToStaticMarkup(createElement(KeepPrivateBody, { lineId: "l", visibility: "private", error: null, onLine: KEEP_PRIVATE.onMembersBook, locked: true, held, onChoose: () => undefined }));
    expect(body(true)).not.toMatch(/<input|role="switch"/);
    expect(body(true)).toMatch(/<div [^>]*aria-hidden="true"[^>]*data-reserve="keep-private-switch"/);
    expect(body(true).match(/data-reserve="keep-private-line"/g)).toHaveLength(3);
    expect(body(true)).toMatch(/<p [^>]*tabindex="-1"/i);
    expect(body(false)).not.toContain("data-reserve");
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
      // no room for the sentence that almost nobody sees: it is a line longer on a phone, and every private book would show that line empty
      expect(copies.join("")).not.toContain(ACCOUNT.saveUnclear);
      // nothing in a copy can be reached, named or described
      expect(copies.join("")).not.toMatch(/<(a|button|input)\b|\sid=|role=|tabindex/);
      // the copies come after the line in the same box, so the line is the one the switch points at
      expect(html.indexOf('id="line-1"')).toBeLessThan(html.indexOf('data-reserve="keep-private-line"'));
    }
  });
});
