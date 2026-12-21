import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ACCOUNT, KEEP_PRIVATE } from "@/lib/words";
import { KeepPrivate, keepPrivateLine } from "./KeepPrivate";

const render = (visibility: "public" | "private") => renderToStaticMarkup(createElement(KeepPrivate, { book: { id: "b1", visibility } }));
const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

describe("KeepPrivate", () => {
  it("off: a switch named Keep private, not checked, and the line that says the book is public", () => {
    const html = unescape(render("public"));
    expect(html).toContain('role="switch"');
    expect(html).not.toMatch(/<input[^>]*checked/);
    expect(html).toContain(KEEP_PRIVATE.label);
    expect(html).toContain("Public, anyone with the link can read it");
    expect(html).not.toContain("Private, only you see it");
    expect(html).toContain('data-keep-private="public"');
  });

  it("on: the switch is checked, the line says only you see it, with the padlock", () => {
    const html = unescape(render("private"));
    expect(html).toMatch(/<input[^>]*checked/);
    expect(html).toContain("Private, only you see it");
    expect(html).not.toContain("Anyone with the link");
    expect(html).toMatch(/<svg[^>]*><rect[^>]*x="5" y="10"/); // the lock icon is drawn beside the line
    expect(html).toContain('data-keep-private="private"');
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
