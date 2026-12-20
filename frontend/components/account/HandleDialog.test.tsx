import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
import { HandleDialog } from "./HandleDialog";

const person: MeUser = { id: "u1", name: "Sample Reader", handle: "sample_reader", email: "reader@example.test", role: "member", default_visibility: "private", welcomed: false, handle_can_change_on: null };
const html = () => renderToStaticMarkup(createElement(HandleDialog, { user: person, refresh: async () => {}, onDismiss: () => {} })).replace(/&#x27;/g, "'");

describe("HandleDialog", () => {
  it("is a modal dialog with the title and the body words", () => {
    const h = html();
    expect(h).toContain('role="dialog"');
    expect(h).toContain('aria-modal="true"');
    expect(h).toContain("This is your handle");
    expect(h).toContain("People see it next to the manga you make. You can change it now. After that, once every 30 days.");
  });

  it("has a field with the @ prefix holding the suggested handle, and a name for the field", () => {
    const h = html();
    expect(h).toMatch(/<span[^>]*aria-hidden="true"[^>]*>@<\/span>/);
    expect(h).toMatch(/<input[^>]*value="sample_reader"/);
    expect(h).toMatch(/<label[^>]*>Your handle<\/label>/);
  });

  it("has Keep it and Save, and Close, and no error before anything is tried", () => {
    const h = html();
    expect(h).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Keep it<\/span><\/button>/);
    expect(h).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Save<\/span><\/button>/);
    expect(h).toContain('aria-label="Close"');
    expect(h).not.toContain('role="alert"');
  });

  it("makes Save the one orange button", () => {
    const h = html();
    const buttons = [...h.matchAll(/<button([^>]*)>(?:(?!<\/button>).)*?<span>(Keep it|Save)<\/span>/g)];
    expect(buttons.map((m) => m[2])).toEqual(["Keep it", "Save"]);
    expect(buttons[1][1]).toMatch(/primary/);
    expect(buttons[0][1]).not.toMatch(/primary/);
  });
});
