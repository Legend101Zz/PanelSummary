import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { notFoundLine } from "@/lib/words";
import GlobalError from "@/app/global-error";
import { THEME_KEY } from "@/lib/theme";
import { ErrorScreen } from "./ErrorScreen";
import { MeContext, type MeState } from "@/lib/me";
import { BookNotFound, NotFoundScreen } from "./NotFoundScreen";

// the shell (rail and tab bar) reads the path
vi.mock("next/navigation", () => ({ usePathname: () => "/nope" }));

const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const MEMBER = ME({ user: { id: "u", name: "A", handle: "a", email: "a@example.test", role: "member", default_visibility: "private", welcomed: true, handle_can_change_on: null } });
const MAKER = ME({ canMake: true, user: MEMBER.user });
const inContext = (me: MeState, el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, el));

const count = (html: string, re: RegExp) => html.match(re)?.length ?? 0;
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("NotFoundScreen (the 404)", () => {
  const out = inContext(MAKER, createElement(NotFoundScreen));

  it("says the page is not here, in the words of the frame, in one h1", () => {
    expect(count(out, /<h1[ >]/g)).toBe(1);
    expect(out).toMatch(/<h1[^>]*>This page is not here\.<\/h1>/);
    expect(out).toContain("The link may be old, or the manga was made private or removed.");
    expect(out).not.toContain("address may be mistyped");
  });

  it("has two ways on: the feed, which is the one orange control, and the shelf", () => {
    // the rail and the tab bar are links too, but only the main region holds a primary button
    const main = out.slice(out.indexOf("<main"), out.indexOf("</main>"));
    const ways = [...main.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => [/href="([^"]*)"/.exec(m[1])![1], text(m[2]).trim(), /primary/.test(m[1])]);
    expect(ways).toEqual([["/feed", "Go to the feed", true], ["/shelf", "Go to my shelf", false]]);
  });

  it("says Go to the shelf to a guest and while we do not know who this is", () => {
    expect(text(inContext(MEMBER, createElement(NotFoundScreen)))).toContain("Go to my shelf");
    for (const me of [ME({}), ME({ status: "loading", canMake: true, user: MEMBER.user })]) {
      const html = inContext(me, createElement(NotFoundScreen));
      expect(text(html)).toContain("Go to the shelf");
      expect(text(html)).not.toContain("my shelf");
      expect(text(html)).not.toContain("My shelf");
    }
  });

  it("stands in the shell and its sound word is decoration", () => {
    expect(out).toContain('aria-label="Main"');
    expect(out).toMatch(/<span aria-hidden="true"[^>]*><span[^>]*><\/span><span[^>]*><\/span><span[^>]*>HUH\?!<\/span><\/span>/);
    expect(text(out)).not.toContain("My shelf My shelf");
  });
});

describe("notFoundLine (what is true today)", () => {
  it("does not talk about private or removed manga while accounts are off", () => {
    expect(notFoundLine({ accounts: false, feed: false, share: false })).toBe("The link may be old, or the address may be mistyped.");
    expect(notFoundLine({ accounts: false, feed: false, share: true })).toBe("The link may be old, or the address may be mistyped.");
  });
  it("is the frame's sentence when accounts are on, whatever sharing says", () => {
    expect(notFoundLine({ accounts: true, feed: false, share: false })).toBe("The link may be old, or the manga was made private or removed.");
    expect(notFoundLine({ accounts: true, feed: false, share: true })).toBe("The link may be old, or the manga was made private or removed.");
  });
});

describe("BookNotFound (a book that does not exist)", () => {
  const out = inContext(MAKER, createElement(BookNotFound));
  it("tells a visitor to go to the shelf, not to their own", () => {
    const html = inContext(ME({}), createElement(BookNotFound));
    expect(html).toContain("Check the link, or go to the shelf.");
    expect(text(html)).toContain("Go to the shelf");
    expect(html).not.toContain("your shelf");
    expect(html).not.toContain("my shelf");
  });
  it("keeps its way back, in the same look as the 404, with the words of a manga that is not here", () => {
    expect(out).toMatch(/<main id="main"/);
    expect(out).toMatch(/<h1[^>]*>This manga is not here\.<\/h1>/);
    expect(out).toContain("Check the link, or go to your shelf.");
    expect(out).not.toContain("not on your shelf");
    expect(out).toMatch(/<a [^>]*href="\/shelf"/);
    expect(out).toContain("HUH?!");
    expect(count(out, /class="[^"]*primary[^"]*"/g)).toBe(1);
  });
});

describe("ErrorScreen (the crash page)", () => {
  const crash = createElement(ErrorScreen, { error: Object.assign(new Error("boom"), { digest: "abc-123" }) });
  const out = inContext(MAKER, crash);

  it("says Go to the shelf to a guest and while we do not know who this is; Go to my shelf only to a signed-in person", () => {
    for (const me of [ME({}), ME({ status: "loading", canMake: true, user: MEMBER.user }), ME({ status: "offline", canMake: true, user: MEMBER.user })]) {
      const html = text(inContext(me, crash));
      expect(html).toContain("Go to the shelf");
      expect(html).not.toMatch(/my shelf/i);
    }
    for (const me of [MAKER, MEMBER]) expect(text(inContext(me, crash))).toContain("Go to my shelf");
  });

  it("has the crash heading in one h1 and the sentence", () => {
    expect(count(out, /<h1[ >]/g)).toBe(1);
    expect(out).toMatch(/<h1[^>]*>Something broke on this page\.<\/h1>/);
    expect(out).toContain("Your books and pages are safe. Reload to try again.");
  });

  it("has a Reload button (the one orange control) and a way to the shelf", () => {
    expect(out).toMatch(/<button [^>]*type="button"[^>]*>(?:(?!<\/button>).)*Reload<\/span><\/button>/);
    const main = out.slice(out.indexOf("<main"), out.indexOf("</main>"));
    expect(count(main, /class="[^"]*primary[^"]*"/g)).toBe(1);
    expect(main).toMatch(/<a [^>]*href="\/shelf"[^>]*>(?:(?!<\/a>).)*Go to my shelf/);
  });

  it("shows the error id quietly and keeps the report link, and never the message or a stack", () => {
    expect(text(out)).toContain("Error ID abc-123");
    expect(out).toContain("/issues/new");
    expect(out).not.toContain("boom");
  });

  it("leaves out the id when there is none", () => {
    const plain = renderToStaticMarkup(createElement(ErrorScreen, { error: new Error("boom") }));
    expect(text(plain)).not.toContain("Error ID");
    expect(text(plain)).toContain("If it keeps happening, it’s on our side.");
  });
});

describe("global-error (the root layout crashed)", () => {
  const boom = new Error("boom");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const out = renderToStaticMarkup(createElement(GlobalError, { error: boom }));
  afterAll(() => logged.mockRestore());

  it("still reports the error to the console, once", () => {
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith(boom);
  });

  it("renders its own html and body, with one h1", () => {
    expect(out.startsWith("<html")).toBe(true);
    expect(out).toContain("<body");
    expect(count(out, /<h1[ >]/g)).toBe(1);
    expect(out).toContain("Something broke on this page.");
    expect(out).toContain("Your books and pages are safe. Reload to try again.");
  });

  it("carries the values of both themes inline, and follows the system and the stored choice", () => {
    expect(out).toContain("#F4EFE3"); // light paper
    expect(out).toContain("#0E1424"); // night paper
    expect(out).toContain("#F26B1D"); // orange
    expect(out).toContain("prefers-color-scheme: dark");
    expect(out).toContain('[data-theme="dark"]');
    // the root layout's own script, with its own key
    expect(out).toContain(`localStorage.getItem("${THEME_KEY}")`);
  });

  it("needs no stylesheet of the app: no link rel=stylesheet", () => {
    expect(out).not.toContain('rel="stylesheet"');
  });

  it("has the one orange Reload button and a plain link to the shelf", () => {
    expect(out).toMatch(/<button [^>]*type="button"[^>]*>(?:(?!<\/button>).)*Reload/);
    expect(out).toMatch(/<a [^>]*href="\/shelf"/);
  });

  it("does not know who is looking, so the link says the shelf, never my shelf", () => {
    expect(out).toMatch(/<a [^>]*href="\/shelf"[^>]*>(?:(?!<\/a>).)*<span>Go to the shelf<\/span><\/a>/);
    expect(text(out)).not.toContain("my shelf");
  });
});

describe("the shelf page's tab title (the server cannot know who is looking)", () => {
  it("says Shelf, not My shelf", async () => {
    const { metadata } = await import("@/app/(app)/(shelf)/shelf/page");
    expect(metadata.title).toBe("Shelf");
  });
});
