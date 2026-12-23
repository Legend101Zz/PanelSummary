import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { HiddenNote } from "./HiddenNote";

const who = (role: "owner" | "member") => ({ status: "ready", user: { id: "u1", role } as MeUser }) as unknown as MeState;
const note = (role: "owner" | "member", mine: boolean, line = false) =>
  renderToStaticMarkup(createElement(MeContext.Provider, { value: who(role) }, createElement(HiddenNote, { book: { mine }, line })))
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<\/p>/g, " ")
    .replace(/<[^>]+>/g, "")
    .trim();

describe("a manga that the site owner hid", () => {
  it.each([
    ["its maker", "member", true, "The site owner hid this manga. Only you and the site owner can see it."],
    ["the site owner, on a member's", "owner", false, "You hid this manga. Only you and the person who made it can see it."],
    ["the site owner, on their own", "owner", true, "You hid this manga. Only you can see it."],
  ] as const)("tells %s, on the book page and on the shelf", (_, role, mine, says) => {
    expect(note(role, mine)).toBe(says);
    expect(note(role, mine, true)).toBe(says);
  });
  it("has nothing to press", () => {
    expect(renderToStaticMarkup(createElement(HiddenNote, { book: { mine: true } }))).not.toMatch(/<(button|input|a)\b/);
  });
});
