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
    expect(html.indexOf("Last updated 23 December 2026.")).toBeGreaterThan(html.indexOf("</h1>"));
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
    expect(text).toContain("server logs for up to 14 days");
    expect(text).toContain("It never gets your name, email address or anything else from your Google account.");
  });
});

/** The paragraphs of one section, as a reader gets them. */
const section = (id: string) =>
  [...(html.match(new RegExp(`<section[^>]*aria-labelledby="privacy-${id}"[\\s\\S]*?</section>`))?.[0] ?? "").matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"'),
  );

describe("the Privacy page says what stays after an account is deleted", () => {
  it("the whole of Deleting your account", () => {
    expect(section("delete")).toEqual([
      'In Settings, under Account, press "Delete account…" and type your handle to confirm. This deletes at once your account and all your sessions (you are signed out everywhere). Books that MiniMax has not read yet are deleted too, with their PDF file, unless another book we hold uses the very same file.',
      "Books that MiniMax has already read stay, private ones too, with no owner. We keep the PDF file as you uploaded it, its text, the reading notes, the plans, the drawn pages, and technical records of that work, such as which model was used, what it cost and when. Your account and the name of the file you uploaded are removed from them, but anything written inside the PDF is still there. Nobody can open these books on the site. We keep them so that if someone adds the same PDF later, it does not have to be read and drawn again.",
      "You can also remove one book, from its page. The same happens to it: if MiniMax has already read it, it stays with no owner; if not, it is deleted.",
      "If you used free pages, we also keep a one-way code made from your Google account id, with the number of pages you used, so that a new account with the same Google account does not get new free pages. The code can't be turned back into the id.",
      "Backups made before that still hold all of it for up to 7 days, and server logs for up to 14 days. The site owner's account can't be deleted there, and neither can an account that holds the site's sample book.",
    ]);
  });

  it("says where the first handle comes from", () => {
    expect(section("google")[1]).toContain("next to the manga you make. We try to make your first handle from your name, and you can change it in Settings. The site does not show your photo.");
  });

  it("does not say the Google id is only used to sign in and to know whose books are whose: the free-page code is made from it", () => {
    expect(section("google")[1]).toContain(
      "We use them only to sign you in, to show you your account, to suggest your first handle, to know who owns which books and who runs the site, and so that deleting an account does not bring back free pages.",
    );
  });

  it("says what is kept of a person's books, the reading notes and the record of each run too", () => {
    expect(section("keep")[2]).toBe(
      "Your books, if you make manga: the PDFs you upload and their file names, the text read from them, the reading notes, plans and manga pages made from them, and a record of each run: who started it, when, which model was used and what it cost. Today only the site owner can add books and make manga. Public manga can be read by anyone. Private ones only by their maker and the site owner.",
    );
  });

  it("says a session is one sign-in, not one browser", () => {
    expect(section("keep")[1]).toMatch(/^Your sessions, one for each time you sign in\. A session holds your account id,/);
  });

  it("says the app's log notes account deletions too", () => {
    expect(section("logs")[0]).toContain("and the app's log notes each sign-in and each account deletion by account id. Both are kept for 14 days.");
  });

  it("names the upload count among what is kept, and how long the account stays", () => {
    expect(section("keep")[0]).toBe(
      "Your account: your name, email address, photo address and Google account id; your handle and when you last changed it; whether you are the site owner or a member; whether your new manga start public or private; whether you have seen the welcome step; a count of the free pages you used, which is zero for everyone for now; the day you last added a book and how many you added that day; and when the account was made. Each sign-in refreshes your email and photo address from Google. Your account stays until you delete it.",
    );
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
