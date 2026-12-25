import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MeContext, type MeState } from "@/lib/me";
import { SIGN_IN, VISITOR } from "@/lib/words";
import type { SampleMode, useSample } from "@/components/shelf/useSample";
import { LandingScreen, SampleButton } from "./LandingScreen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

const unescape = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const ME = (over: Partial<MeState>): MeState => ({ status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {}, ...over });
const MEMBER = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member" as const, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null };
const OWNER = ME({ user: { ...MEMBER, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" }, canMake: true });
const page = (me: MeState) => unescape(renderToStaticMarkup(createElement(MeContext.Provider, { value: me }, createElement(LandingScreen))));
const fileInputs = (html: string) => [...html.matchAll(/<input[^>]*type="file"[^>]*>/g)];

type Sample = ReturnType<typeof useSample>;
const sample = (mode: SampleMode, href: string | null = null): Sample => ({ live: true, mode, opening: false, error: null, open: () => undefined, hrefFor: () => href }) as unknown as Sample;
const button = (s: Sample) => unescape(renderToStaticMarkup(createElement(SampleButton, { sample: s })));

it("the limits say what a longer book needs, and name no old version of the site", () => {
  const html = page(OWNER);
  expect(html).toContain("If a book is longer, choose the sections to draw.");
  expect(html).not.toMatch(/version 0\.\d/i);
});

describe("/welcome: the drop zone belongs to the person who can make manga", () => {
  it("the maker has the working drop zone", () => {
    const html = page(OWNER);
    expect(fileInputs(html)).toHaveLength(1);
    expect(html).toContain("Choose a PDF");
    expect(html).not.toContain(VISITOR.signInToMake);
  });

  it("a guest where anyone may sign in gets the line and a Sign in button, and no upload control", () => {
    const html = page(ME({ signup: "open", making: "open" }));
    expect(fileInputs(html)).toHaveLength(0);
    expect(html).not.toContain("Choose a PDF");
    expect(html).toContain(VISITOR.signInToMake);
    expect(html).toContain(SIGN_IN.railButton);
  });

  it("a member, and a guest where only the owner may sign in, get the line that making is closed, and no upload control", () => {
    for (const me of [ME({ user: MEMBER }), ME({ signup: "owner" })]) {
      const html = page(me);
      expect(fileInputs(html)).toHaveLength(0);
      expect(html).not.toContain("Choose a PDF");
      expect(html).toContain("Making new manga is closed right now.");
      expect(html).not.toContain(VISITOR.soon);
    }
    expect(page(ME({ signup: "owner", making: "open" }))).toContain(VISITOR.soon);
  });

  it("while making is closed a guest reads the same line as a member, and is not asked to sign in for it", () => {
    const html = page(ME({ signup: "open", making: "owner" }));
    expect(html).toContain("Making new manga is closed right now.");
    expect(html).not.toContain(VISITOR.signInToMake);
    expect(html).not.toContain(SIGN_IN.railButton);
  });

  it("while we do not know who this is (loading, or the server did not answer) the place is kept with no control and no line", () => {
    for (const status of ["loading", "offline"] as const) {
      const html = page(ME({ status, canMake: true }));
      expect(fileInputs(html)).toHaveLength(0);
      expect(html).not.toContain("Choose a PDF");
      expect(html).not.toContain(VISITOR.signInToMake);
      expect(html).not.toContain(VISITOR.soon);
      expect(html).not.toContain("Making new manga is closed");
    }
  });
});

describe("/welcome: nothing jumps for the maker while we ask who this is", () => {
  it("while loading, the upload panel's room is kept with no control in it", () => {
    const html = page(ME({ status: "loading" }));
    expect(html).toContain('data-reserve="upload"');
    expect(fileInputs(html)).toHaveLength(0);
  });
  it("while loading, the make area is one hidden room: data-reserve=\"make\", no button, no link, no input", () => {
    const html = page(ME({ status: "loading" }));
    expect(html).toContain('data-reserve="make"');
    const room = /<div[^>]*data-reserve="make"[\s\S]*?data-reserve="upload"[\s\S]*?<\/div><\/div><\/div>/.exec(html)?.[0] ?? "";
    expect(room).toContain('aria-hidden="true"');
    expect(room).not.toMatch(/<(button|a|input)\b/);
    expect(html).not.toContain("<button"); // nothing on the loading page presses before the answer (the sample button's room is a div)
  });
  it("holds the hero's place while the sample's preview is on its way: an empty framed page and a hidden caption, nothing to read or press", () => {
    const html = page(ME({ status: "loading" }));
    const room = /<figure[^>]*data-reserve="hero"[\s\S]*?<\/figure>/.exec(html)?.[0] ?? "";
    expect(room).toContain('aria-hidden="true"');
    expect(room).toContain("visibility:hidden");
    expect(room).not.toMatch(/<(a|button|input|img)\b/);
  });
  it("it is kept only while loading: the maker has the zone itself, a guest or a member their one line, an unanswered server a line", () => {
    for (const me of [OWNER, ME({ signup: "open" }), ME({ user: MEMBER }), ME({ status: "offline" })]) {
      for (const room of ["make", "upload"]) expect(page(me)).not.toContain(`data-reserve="${room}"`);
    }
  });
  it("the sample's room is not the view's: while GET /samples has not answered (the server render) every person who gets no button has it, as a hidden box with no control (the maker's button waits for /auth/me alone)", () => {
    for (const me of [ME({ signup: "open" }), ME({ user: MEMBER }), ME({ status: "loading" })]) {
      const html = page(me);
      const room = /<div[^>]*data-reserve="sample"[^>]*><\/div>/.exec(html)?.[0] ?? "";
      expect(room, `no sample room for ${me.status}`).toContain('aria-hidden="true"');
      expect(html).not.toContain("Read a sample");
    }
  });
});

describe("/welcome: nothing about this computer or the person's own key", () => {
  it("says neither that it runs on your computer nor that you need your own MiniMax plan and API key, for anyone", () => {
    for (const me of [OWNER, ME({ signup: "open" }), ME({ user: MEMBER }), ME({ status: "loading" })]) {
      const html = page(me);
      expect(html).not.toMatch(/runs on your (own )?computer/);
      expect(html).not.toMatch(/MiniMax plan|API key/);
      expect(html).toContain("GitHub");
    }
  });
});

describe("SampleButton keeps the maker's room while we ask who this is", () => {
  it("shows an empty room of a button's height while asking, and nothing once we know there is no button", () => {
    expect(button({ ...sample("none"), asking: true } as Sample)).toContain('data-reserve="sample"');
    expect(button({ ...sample("none"), asking: false } as Sample)).toBe("");
    expect(button({ ...sample("none"), asking: true } as Sample)).not.toContain("<button");
  });
});

describe("SampleButton holds the row's room for every view while GET /samples has not answered", () => {
  it("is an empty hidden room with the held class, no link and no button, whoever is asking", () => {
    const html = button({ ...sample("none"), asking: false, held: true } as Sample);
    expect(html).toContain('data-reserve="sample"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("Read a sample");
    expect(html).toMatch(/class="[^"]*sampleHeld[^"]*"/);
  });
  it("the remembered maker view alone does not hold it on its own (that is the stylesheet's view rule)", () => {
    expect(button({ ...sample("none"), asking: true, held: false } as Sample)).not.toMatch(/sampleHeld/);
  });
  it("a public copy while /auth/me is asking draws no Read a sample", () => {
    const html = button({ ...sample("none"), asking: true, held: true } as Sample);
    expect(html).not.toContain("Read a sample");
  });
  it("is nothing at all once the answer says there is no copy", () => {
    expect(button({ ...sample("none"), asking: false, held: false } as Sample)).toBe("");
  });
});

describe("Read a sample on /welcome", () => {
  it("the site owner's is a button (the install is a click, as before)", () => {
    const html = button(sample("post"));
    expect(html).toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*Read a sample/);
  });

  it("anyone else with an installed public copy gets a link to its reader, never a button", () => {
    const html = button(sample("link", "/books/b1/read?edition=e1&page=1"));
    expect(html).toMatch(/<a\b[^>]*href="\/books\/b1\/read\?edition=e1&page=1"[^>]*>(?:(?!<\/a>).)*Read a sample/);
    expect(html).not.toContain("<button");
  });

  it("with no public copy there is no control at all", () => {
    expect(button(sample("none"))).toBe("");
  });

  it("the page of a guest or a member has no Read a sample button (the copy is not known on the first render)", () => {
    for (const me of [ME({ signup: "open" }), ME({ user: MEMBER })]) expect(page(me)).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*Read a sample/);
  });
});

describe("/welcome: the facts are true for everyone who may make manga", () => {
  it("promises an estimate of pages and time (a member sees no cost), and says when the text leaves for the AI service", () => {
    for (const me of [OWNER, ME({ signup: "open", making: "open" }), ME({ user: MEMBER, canMake: true, making: "open" }), ME({ status: "loading" })]) {
      const html = page(me);
      expect(html).toContain("You see the estimated pages and time before you start.");
      expect(html).not.toContain("estimated cost");
      expect(html).toContain("Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.");
    }
  });
});
