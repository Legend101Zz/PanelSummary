import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { emptyPage, stage } from "@/lib/testing/stage";
import { Notice } from "@/components/ui";
import { HiddenNote } from "./HiddenNote";

vi.mock("react", async (original) => (await import("@/lib/testing/stage")).staged(await original()));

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

describe("in the place of a switch that went", () => {
  it.each([
    ["the switch had the focus", "[data-keep-private]", 1],
    ["something else had it", "header", 0],
  ])("%s", (_, at, times) => {
    vi.stubGlobal("document", emptyPage({ document: { activeElement: { closest: (what: string) => (what === at ? {} : null) } } }).document);
    const focus = vi.fn();
    const ref = { focus };
    // on the shelf the line itself is the element; on the book page the notice has it
    stage(HiddenNote, { book: { mine: true }, line: true }, [[MeContext, who("member")]], (el) => (el.type === "p" ? ref : null));
    expect(focus).toHaveBeenCalledTimes(times);
    const box = stage(HiddenNote, { book: { mine: true } }, [[MeContext, who("member")]]);
    expect(box.props(Notice)!.boxRef !== undefined).toBe(times === 1);
    vi.unstubAllGlobals();
  });
});
