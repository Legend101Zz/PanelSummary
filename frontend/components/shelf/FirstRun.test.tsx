import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MeContext, type MeState } from "@/lib/me";
import { FirstRun } from "./FirstRun";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

// The preview and the public copy arrive in effects, which a server render does not run. So the real hook decides who may
// install, and this gives it the two answers: a preview is there, and so is a public copy to link to.
vi.mock("./useSample", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useSample")>();
  return {
    useSample: () => {
      const real = actual.useSample();
      const post = real.mode === "post";
      return { ...real, live: true, mode: post ? "post" : "link", hrefFor: () => (post ? null : "/books/b1/read?edition=e1&page=1") };
    },
  };
});

const render = (canMake: boolean) => renderToStaticMarkup(createElement(FirstRun, { status: null, onRefresh: () => undefined, canMake }));

describe("FirstRun: the orange making control is the maker's", () => {
  it("the maker has Make your own manga, once on the phone column and once on the stand", () => {
    const html = render(true);
    expect(html.match(/Make your own manga/g)).toHaveLength(2);
    expect(html).toContain('href="/upload"');
  });
  it("anyone else (a reader, or nobody known because the server did not answer) has no link to /upload at all", () => {
    const html = render(false);
    expect(html).not.toContain("Make your own manga");
    expect(html).not.toContain('href="/upload"');
  });
});

describe("FirstRun: the second row", () => {
  const row = createElement("p", null, "SECOND ROW");
  const html = renderToStaticMarkup(createElement(FirstRun, { status: null, onRefresh: () => undefined, canMake: true, saved: row }));
  it("stands under the first on the one stand, with the one lamp", () => {
    expect(html.match(/data-stand=/g)).toHaveLength(1);
    expect(html.match(/data-lamp=""/g)).toHaveLength(1);
    expect(html.indexOf('id="shelf-made"')).toBeLessThan(html.indexOf("SECOND ROW"));
    expect(html.indexOf("SECOND ROW")).toBeLessThan(html.indexOf("data-lamp"));
  });
  it("is left out where nobody says whose shelf it is", () => {
    expect(render(false)).not.toContain("Saved from the feed");
  });
});

describe("FirstRun: a member who may make is not the site owner", () => {
  const FULL = {
    api: "ok", version: "0.4", runner: { running: true, last_seen: null }, worker: { reachable: true, key_set: false, replay: false },
    limits: { max_pdf_size_mb: 60, max_pdf_pages: 75, max_source_words: 17500, page_attempts: 3, page_concurrency: 2 }, plan_review_default: false,
  } as const;
  const as = (role: "owner" | "member") => {
    const user = { id: "u", name: "Sample Writer", handle: "writer", email: "writer@example.test", role, default_visibility: "private" as const, welcomed: true, handle_can_change_on: null };
    const value: MeState = { status: "ready", user, signup: "open", google: true, canMake: true, making: "open", canDelete: false, refresh: async () => {} };
    const at = (status: typeof FULL | undefined) =>
      renderToStaticMarkup(createElement(MeContext.Provider, { value }, createElement(FirstRun, { status, onRefresh: () => undefined, canMake: true })));
    return { loaded: at(FULL), checking: at(undefined) };
  };

  it("makes manga, and reads the sample by a link", () => {
    const { loaded } = as("member");
    expect(loaded).toContain("Make your own manga");
    expect(loaded).toMatch(/<a [^>]*href="\/books\/b1\/read\?edition=e1&amp;page=1"/);
    expect(loaded).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*Or read the sample first/);
  });

  it("is told nothing of the server or the key, even if a status with them were handed in", () => {
    const { loaded, checking } = as("member");
    for (const html of [loaded, checking]) {
      expect(html).not.toContain("PanelSummary server");
      expect(html).not.toContain("Job runner");
      expect(html).not.toContain("MiniMax");
    }
  });

  it("the site owner still is, and installs the sample with a button", () => {
    const { loaded, checking } = as("owner");
    expect(loaded).toContain("Job runner running");
    expect(loaded).toContain("PanelSummary has no MiniMax key.");
    expect(loaded).toMatch(/<button[^>]*>(?:(?!<\/button>).)*Or read the sample first/);
    expect(checking).toContain("Checking the PanelSummary server");
  });
});
