import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FeedItem, MeUser } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { FeedEmpty, FeedEnd } from "./FeedEnd";

const user = { id: "u1", name: "Sample Reader", handle: "sample", role: "member" } as MeUser;
const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "open", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const PEOPLE = {
  maker: ME({ user, canMake: true }),
  "guest while making is open": ME({ making: "open" }),
  "guest while making is closed": ME({}),
  "member who cannot make": ME({ user }),
  "nobody we know (the server did not answer)": ME({ status: "offline" }),
};
const show = (me: MeState, el: ReactElement) => renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, el));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const links = (html: string) => Array.from(html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/g), (m) => `${text(m[2])} -> ${m[1]}`);
const MAKE = "Make your own manga -> /upload";
const item = (id: string, title: string): FeedItem => ({ book_id: id, edition_id: `e-${id}`, title, author: "", owner_handle: "sample", pages: [1, 2], drawing: false, mine: false, saved: false });

describe("the end of the feed", () => {
  const end = (me: MeState, read: { item: FeedItem; page: number }[] = []) => show(me, createElement(FeedEnd, { read }));

  it("says so in one heading, and what comes next", () => {
    const html = end(PEOPLE.maker);
    expect(html).toMatch(/<h1[^>]*>You’re caught up\.<\/h1>/);
    expect(text(html)).toContain("That’s every new manga in the feed for now. New ones show up here when people finish them.");
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>FIN<\/span>/);
  });

  it("invites to make a manga only who can make one; the shelf is a way on for everybody", () => {
    expect(links(end(PEOPLE.maker))).toEqual([MAKE, "Go to my shelf -> /shelf"]);
    expect(links(end(PEOPLE["guest while making is open"]))).toEqual([MAKE, "Go to the shelf -> /shelf"]);
    expect(links(end(PEOPLE["member who cannot make"]))).toEqual(["Go to my shelf -> /shelf"]);
    for (const who of ["guest while making is closed", "nobody we know (the server did not answer)"] as const) expect(links(end(PEOPLE[who])), who).toEqual(["Go to the shelf -> /shelf"]);
  });

  it("shows the manga of this visit, each named with its page, and no empty row", () => {
    const html = end(PEOPLE.maker, [{ item: item("a", "Four Tales"), page: 1 }, { item: item("b", "The Happy Prince"), page: 5 }]);
    expect(text(html)).toContain("Read today");
    expect(Array.from(html.matchAll(/role="img" aria-label="([^"]*)"/g), (m) => m[1])).toEqual(["Four Tales, page 1", "The Happy Prince, page 5"]);
    expect(text(end(PEOPLE.maker))).not.toContain("Read today");
  });
});

describe("a feed with nothing in it", () => {
  it("says so, and always has a way on", () => {
    for (const [who, me] of Object.entries(PEOPLE)) {
      const html = show(me, createElement(FeedEmpty));
      expect(html, who).toMatch(/<h1[^>]*>No manga here yet\.<\/h1>/);
      const can = who === "maker" || who === "guest while making is open";
      expect(links(html), who).toEqual([can ? MAKE : `Go to ${me.user ? "my" : "the"} shelf -> /shelf`]);
    }
  });
});
