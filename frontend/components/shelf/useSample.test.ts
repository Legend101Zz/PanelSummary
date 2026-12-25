import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SamplePreview } from "@/lib/api";
import { MeContext, type MeState } from "@/lib/me";
import { factsFromPreview, sampleHref, sampleMode, sampleModeFor, sampleRoomHeld, useSample } from "./useSample";
import { ANDERSEN_FACTS } from "./sampleFacts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

const IDS = { book_id: "b1", edition_id: "e1" };

describe("sampleMode: who may install the sample", () => {
  it("the site owner installs it (a POST, as before), with or without a copy", () => {
    expect(sampleMode(true, null)).toBe("post");
    expect(sampleMode(true, IDS)).toBe("post");
  });
  it("everyone else never posts: a link to the installed public copy, or nothing", () => {
    expect(sampleMode(false, IDS)).toBe("link");
    expect(sampleMode(false, null)).toBe("none");
  });
});

// the server does not yet say this about a member; the screens must already hold when it does
describe("useSample: a member who may make is not the site owner", () => {
  const user = (role: "owner" | "member") => ({ id: "u", name: "Sample Writer", handle: "writer", email: "writer@example.test", role, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null });
  const modeFor = (role: "owner" | "member") => {
    const value: MeState = { status: "ready", user: user(role), signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} };
    let mode = "";
    const Probe = () => {
      mode = useSample().mode;
      return null;
    };
    renderToStaticMarkup(createElement(MeContext.Provider, { value }, createElement(Probe)));
    return mode;
  };
  it("the site owner installs; the member does not", () => {
    expect(modeFor("owner")).toBe("post");
    // the server render has no ids yet: what matters is that it is not "post"
    expect(modeFor("member")).toBe("none");
    expect(sampleMode(false, IDS)).toBe("link");
  });
});

describe("sampleModeFor: nothing is offered before /auth/me has answered", () => {
  it("while we do not know who this is, a public copy gives no link and no button", () => {
    expect(sampleModeFor("loading", false, IDS)).toBe("none");
    expect(sampleModeFor("loading", true, IDS)).toBe("none");
    expect(sampleModeFor("offline", false, IDS)).toBe("none");
  });
  it("once it has answered, it is sampleMode", () => {
    expect(sampleModeFor("ready", false, IDS)).toBe("link");
    expect(sampleModeFor("ready", false, null)).toBe("none");
    expect(sampleModeFor("ready", true, null)).toBe("post");
  });
});

describe("sampleRoomHeld: the row's room comes from the request state, never from the remembered view", () => {
  it("is held for everyone while GET /samples has not answered", () => {
    expect(sampleRoomHeld({ listed: false, ids: null, meStatus: "loading" })).toBe(true);
    expect(sampleRoomHeld({ listed: false, ids: null, meStatus: "ready" })).toBe(true);
  });
  it("is dropped when the answer says there is no public copy", () => {
    expect(sampleRoomHeld({ listed: true, ids: null, meStatus: "ready" })).toBe(false);
    expect(sampleRoomHeld({ listed: true, ids: null, meStatus: "loading" })).toBe(false);
  });
  it("with a public copy it is held until /auth/me answers, then the button takes its place", () => {
    expect(sampleRoomHeld({ listed: true, ids: IDS, meStatus: "loading" })).toBe(true);
    expect(sampleRoomHeld({ listed: true, ids: IDS, meStatus: "ready" })).toBe(false);
  });
});

describe("sampleHref", () => {
  it("opens the reader on a page, page 1 by default", () => {
    expect(sampleHref(IDS)).toBe("/books/b1/read?edition=e1&page=1");
    expect(sampleHref(IDS, { page: 13 })).toBe("/books/b1/read?edition=e1&page=13");
  });
  it("opens the PDF viewer on a page of the source, and comes back to the reader", () => {
    expect(sampleHref(IDS, { source: 3 })).toBe(`/books/b1/source?page=3&from=${encodeURIComponent("/books/b1/read?edition=e1&page=1")}`);
  });
});

describe("factsFromPreview: the preview has no money", () => {
  const preview = {
    pages_accepted: 18,
    page_total: 18,
    timings: { first_page_seconds: 200, first_is_page_1: true, total_seconds: 700 },
    estimate: { estimated_manga_pages: { low: 11, high: 18 }, estimated_minutes: { first_page: { low: 2, high: 31 }, total: { low: 5, high: 58 } } },
  } as unknown as SamplePreview;
  it("keeps the pages and the time, and carries no cost", () => {
    const facts = factsFromPreview(preview);
    expect(facts.pages).toBe(18);
    expect(facts.totalSeconds).toBe(700);
    expect(facts.costUsd).toBeNull();
    expect(facts.estimate?.costUsd).toBeNull();
    expect(facts.estimate?.totalMin).toEqual({ low: 5, high: 58 });
  });
});

describe("ANDERSEN_FACTS: the fallback holds no money either", () => {
  it("keeps the pages and the times, with no spend and no cost range", () => {
    expect(ANDERSEN_FACTS.pages).toBe(18);
    expect(ANDERSEN_FACTS.totalSeconds).not.toBeNull();
    expect(ANDERSEN_FACTS.costUsd).toBeNull();
    expect(ANDERSEN_FACTS.estimate?.costUsd).toBeNull();
    expect(ANDERSEN_FACTS.estimate?.totalMin).toEqual({ low: 5, high: 58 });
  });
});
