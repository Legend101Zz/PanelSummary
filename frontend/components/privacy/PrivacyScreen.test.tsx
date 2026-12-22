import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Page, { metadata } from "@/app/(app)/privacy/page";
import { metadata as rootMetadata } from "@/app/layout";
import { GITHUB_URL, GOOGLE_USER_DATA_POLICY_URL, ISSUES_URL, PRIVACY_SECTIONS } from "@/lib/words";
import { PrivacyScreen } from "./PrivacyScreen";

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const html = renderToStaticMarkup(createElement(PrivacyScreen));
/** The words a reader gets: the markup without its tags (a block ends a run of words, a link does not), with the entities React writes put back. */
const text = html
  .replace(/<\/?(?:main|h1|h2|p|section|div)\b[^>]*>/g, " ")
  .replace(/<[^>]+>/g, "")
  .replace(/&#x27;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");
const headings = (level: number) => [...html.matchAll(new RegExp(`<h${level}[^>]*>([\\s\\S]*?)</h${level}>`, "g"))].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'"));
const LIMITED_USE = "PanelSummary's use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.";

describe("the Privacy page", () => {
  it("has one h1, Privacy, then the date it was last changed", () => {
    expect(headings(1)).toEqual(["Privacy"]);
    expect(html).toMatch(/<main id="main"/);
    expect(html.indexOf("Last updated 22 December 2026.")).toBeGreaterThan(html.indexOf("</h1>"));
  });

  it("renders every section heading, in order, each labelling its section", () => {
    expect(headings(2)).toEqual([
      "Who runs this",
      "What we get when you sign in with Google",
      "What we keep about you",
      "Cookies and your browser",
      "Who else sees data",
      "Server logs and backups",
      "Deleting your account",
      "Questions",
      "Changes",
    ]);
    for (const s of PRIVACY_SECTIONS) expect(html).toContain(`aria-labelledby="privacy-${s.id}"`);
  });

  it("says the Limited Use sentence word for word, with the policy name linked to Google's policy", () => {
    expect(text).toContain(LIMITED_USE);
    expect(html).toMatch(new RegExp(`<a [^>]*href="${GOOGLE_USER_DATA_POLICY_URL}"[^>]*>(?:(?!</a>).)*Google API Services User Data Policy`));
  });

  it("links the code on GitHub and the issues, and gives no other way to write", () => {
    expect(html).toContain(`href="${GITHUB_URL}"`);
    expect(html).toContain(`href="${ISSUES_URL}"`);
    expect(ISSUES_URL).toBe("https://github.com/Legend101Zz/PanelSummary/issues");
    expect(html).not.toMatch(/href="mailto:/i);
  });

  it("holds no email address and no path of a machine", () => {
    expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(text).not.toMatch(/\/(Users|Volumes|home|private|tmp|var|opt|root|srv|etc)\//);
    expect(text).not.toMatch(/[A-Za-z]:\\/);
    expect(text).not.toMatch(/~\//);
  });

  it("names the two cookies and the facts given for logs and backups", () => {
    expect(text).toContain("__Host-ps_session");
    expect(text).toContain("__Host-ps_flow");
    expect(text).toContain("kept for 14 days");
    expect(text).toContain("kept for 7 days");
    expect(text).toContain("Delete account…");
    expect(text).toContain("app's own log");
    expect(text).toContain("Both are kept for 14 days.");
    expect(text).toContain("server logs within 14 days");
    expect(text).toContain("It never gets your name, email address or anything else from your Google account.");
  });
});

describe("the /privacy route", () => {
  it("is the same page, titled Privacy in the site's title pattern", () => {
    expect(renderToStaticMarkup(createElement(Page))).toBe(html);
    expect(metadata.title).toBe("Privacy");
    expect(rootMetadata.title).toEqual({ default: "PanelSummary", template: "%s | PanelSummary" });
  });

  it("is a server page that asks nobody who is reading: a guest reads it as it is", () => {
    for (const path of ["app/(app)/privacy/page.tsx", "components/privacy/PrivacyScreen.tsx"]) {
      const src = source(path);
      expect(src, path).not.toMatch(/^\s*["']use client["']/m);
      expect(src, path).not.toMatch(/useMe|useCanMake|@\/lib\/api|fetch\(/);
    }
  });
});
