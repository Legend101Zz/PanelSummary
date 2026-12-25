import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Page, { metadata } from "@/app/(app)/privacy/page";
import { metadata as rootMetadata } from "@/app/layout";
import { GITHUB_URL, GOOGLE_USER_DATA_POLICY_URL, ISSUES_URL, NEW_MANGA_PUBLIC, KEEP_PRIVATE, ownKeyWords, PRIVACY_SECTIONS, SHARE, UPLOAD_TOLD } from "@/lib/words";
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
    expect(html.indexOf("Last updated 25 December 2026.")).toBeGreaterThan(html.indexOf("</h1>"));
  });

  it("renders every section heading, in order, each labelling its section", () => {
    expect(headings(2)).toEqual([
      "Who runs this",
      "What we get when you sign in with Google",
      "What we keep about you",
      "Share links",
      "Cookies and your browser",
      "Who else sees data",
      "Your own model key",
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
    expect(text).toContain("Server logs stay for up to 14 days.");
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
      'In Settings, under Account, press "Delete account…" and type your handle to confirm. If you added a model key of your own, it is removed from this browser first. Then this deletes at once your account, the list of manga you saved and all your sessions (you are signed out everywhere). Every link to your manga stops working, and the preview pictures that we kept for these links are deleted. Books that MiniMax has made no reading notes for are deleted too, with their PDF file, unless another book we hold uses the very same file. All your books leave the lists of the people who saved them, and reports about them are deleted. Reports that you sent stay: they do not say who sent them.',
      "Books that MiniMax has read and made reading notes for stay, private ones too, with no owner. We keep the PDF file as you uploaded it, its text, the reading notes, the plans, the drawn pages, and technical records of that work, such as which model was used, what it cost and when. Your account and the name of the file you uploaded are removed from them, but anything written inside the PDF is still there. Nobody can open these books on the site. With each of these books we also note the date it was taken off your account. We keep them because reading and drawing a book costs money, and we may use that work again if someone adds the same PDF. The site does not do that yet.",
      "You can also remove one book, from its page. The same happens to it: if MiniMax has read it and made reading notes for it, it stays with no owner; if not, it is deleted.",
      "If you used free pages, we also keep a one-way code made from your Google account id, with the number of pages you used, so that a new account with the same Google account does not get new free pages. The code can't be turned back into the id. The record of a day on which you started a manga stays for up to two days, and what each free manga cost us stays in the list of its day. Both are described above.",
      "Backups made before that still hold all of it: a nightly one for up to 7 days, one made by hand before a large change of the site until about two weeks after that change. Server logs stay for up to 14 days. The site owner's account can't be deleted there, and neither can an account that holds the site's sample book. What a chat app or a site has kept of a link stays there: we can't delete that.",
    ]);
  });

  it("says where the first handle comes from", () => {
    expect(section("google")[1]).toContain("What people with a secret link see is under \"Share links\" below. We try to make your first handle from your name, and you can change it in Settings. The site does not show your photo.");
  });

  it("does not say the Google id is only used to sign in and to know whose books are whose: the codes of the free pages and of a day's starts are made from it", () => {
    expect(section("google")[1]).toContain(
      "We use them only to sign you in, to show you your account, to suggest your first handle, to know who owns which books and who runs the site, and to count your free pages and the manga you start in a day, so that deleting an account does not start these counts again. We may also write to your email address if your account, your books or a model key of yours could be in danger, and for nothing else.",
    );
  });

  it("the whole of What we keep about you", () => {
    expect(section("keep")).toEqual([
      "Your account: your name, email address, photo address and Google account id; your handle and when you last changed it; whether you are the site owner or a member; whether your new manga start public or private; whether you have seen the welcome step; how many free pages you used, the last day you added books and how many you added that day; and when the account was made. Each sign-in refreshes your email and photo address from Google. Your account stays until you delete it.",
      "Your sessions, one for each time you sign in. A session holds your account id, when it started, about when you were last here, and when it ends: about 30 days after your last visit, or when you sign out in that browser. Then it is deleted. We store only a hash of the sign-in cookie, never the cookie itself. While you sign in, we also keep a short record of that sign-in, for about 10 minutes.",
      "Your books, if you make manga: the PDFs you upload and their file names, the text read from them, the reading notes, plans and manga pages made from them, and a record of each reading and each drawing: who started it and when, and for a drawing also whether it used free pages or a key of your own, which model was used and what it cost. We also store pictures of your PDF's pages with the book, and they go with it.",
      "The manga you saved, and when. Nobody else sees that list. When someone else's manga becomes private or hidden, your list does not show it until it is public again. When it is removed, or you take it off your list, we delete that you saved it.",
      "Public manga can be read by anyone and show in the feed with your handle. Private ones only by their maker, the site owner and, if the maker makes a secret link, everybody who has that link (see \"Share links\" below). A book that you add is public, unless you chose in Settings that new manga start private, but other people see it only once its first page is drawn. Until then only you and the site owner see it. You can make it private on its page. The PDF itself can be opened only by you and the site owner, never with a link. Only the PDF of the site's own sample is open to everyone.",
      "If someone reports a manga we keep the reason and the note, and when the first and the last report of it came, not who sent it. Only the site owner sees that. A report on a private manga also tells the site owner that there is, or was, a secret link to it, because others can't report it without one. The report is deleted when the manga is removed.",
      "The site owner can hide a manga. Then only its maker and the site owner see it. If you remove a manga of yours while it is hidden, your account keeps a fingerprint of its PDF, a code made from the file, so that the same PDF starts hidden when you add it again. The site owner can end that. The fingerprint is deleted with your account.",
      "On a day you start a manga on free pages or on a key of your own, go on with one or have a page of one drawn again, we also keep a one-way code made from your Google account id, with that date and how often you did so. A start that was refused can leave this record too. It stays when you delete your account, so that a new account does not get more that day. It is deleted after two days at the most.",
      "For each day we also keep how much we set aside for each free manga and how much it cost us, by the manga's number, not by your name. This list stays when the manga or the account is deleted.",
    ]);
  });

  it("does not say any more that nobody but the site owner can make manga, or that everyone's count is zero", () => {
    expect(text).not.toMatch(/only the site owner can|zero for everyone/i);
  });

  it("says what MiniMax gets, and when: nothing from the Google account, but what is written in the PDF, around a part that is drawn, and the notes from the part before", () => {
    expect(section("others")[1]).toBe(
      "MiniMax, the AI model service that reads a book and plans its manga pages. Nothing of a book goes to MiniMax until you press Generate. When you make a manga, MiniMax gets the text of your book and pictures of its drawn pages. Our server sends them, or your own browser when the manga draws with a key of your own (see \"Your own model key\" below). We never send it your name, email address or anything else from your Google account. But it gets what is written in the PDF, with the title and author: if your name is in there, MiniMax gets it. When you draw only a part, it gets that part, and sometimes some text just before and after it. When you continue a book, it also gets its notes from the part before. We can't delete what MiniMax has already received.",
    );
  });

  it("and the upload page says the same facts: nothing before Generate, then the text and pictures of the drawn pages; public once the first page is drawn", () => {
    expect(UPLOAD_TOLD.sent).toBe("Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.");
    expect(NEW_MANGA_PUBLIC).toMatch(/^New manga are public: once the first page is drawn, anyone can find them on this site\./);
  });

  it("says what everybody reads of a public book, also on what its manga leaves out, and what a secret link shows of a private one", () => {
    expect(section("google")[1]).toContain(
      "Other people see only your handle, next to your public books, and next to a private one when they have a secret link to it. Both show the title and the author that stand on the PDF's pages. A public book also shows its length, the names of all its sections, when it was added and drawn, and short notes on what the book says, also on points that the manga leaves out. What people with a secret link see is under \"Share links\" below. We try to make",
    );
  });

  it("says that a sign-in on its way leaves a short record", () => {
    expect(section("keep")[1]).toContain("While you sign in, we also keep a short record of that sign-in, for about 10 minutes.");
  });

  it("names everything the browser keeps, what of it goes to the server, and what of it outlives the account", () => {
    expect(section("cookies")[2]).toBe(
      "Your browser also keeps a few things in its own storage, on your device: your theme, how the reader shows pages, the last page you read in each manga, whether you were last here signed in and could make manga, and what kind of shelf and book page you saw last (both so that the page does not jump while it loads), whether this browser has seen books on your shelf before, whether this browser has shown you the short film about how the site works, or need not show it because you have signed in here (it does not note which of the two), whether you want to review the plan before drawing, and whose key draws your manga, ours or your own, once you chose these in Settings. The last two go to the server when a drawing starts. When you read on in a manga, the number of that page is part of the address your browser asks for. The others stay on your device. When you sign out or delete your account, your browser forgets whether you were signed in and what kind of shelf and book page you saw last, and goes back to our key for drawing. All the rest stays there, until you clear this site's data in your browser.",
    );
  });

  it("says how long the browser remembers a manga that somebody wanted to save before they signed in", () => {
    expect(section("cookies")[3]).toBe(
      "If you press Save and then sign in, your browser remembers that one manga, so that it can be saved when you come back. That works for 10 minutes. Your browser forgets the manga when you are back on this site, or else when you close the tab.",
    );
    expect(section("cookies")).toHaveLength(5);
  });

  it("names the model key among what the browser keeps, and the mark of a key that could not be removed", () => {
    expect(section("cookies")[4]).toBe(
      "If you add a model key of your own, your browser keeps that too, in a store of its own (IndexedDB). It is not one of the things that stay when you sign out or delete your account: see \"Your own model key\" below. If it can't be removed then, this tab notes that until the next page has told you.",
    );
  });

  it("the whole of Your own model key: each sentence is a promise that the code must keep", () => {
    expect(section("own-key")).toEqual([
      "When the site lets you draw with a MiniMax key of your own, you add it in Settings. The key is kept only in this browser, for your account. It is never sent to our server, so it is not in our database, logs or backups. Our server learns that an open tab has a key, for which model and, while a manga draws with it, what MiniMax answers.",
      "When you press Test key, your browser sends MiniMax the key and one short question, \"Say hello.\", and nothing of a book. When a manga draws with your key, our server sends the text and pictures of each step to your open tab, and your browser sends them to MiniMax with your key. The answers come back to our server the same way. Your browser talks to MiniMax directly only for these two. MiniMax sees them as calls from your own account. It also sees your IP address, the name of your browser and that the call comes from this site.",
      "Of a manga that draws with your key we keep the same as of any other: the reading notes, the plan, the pages and the record of its drawing. That record says for each step which model was used, how many requests it took, how much went out and came back (in tokens) and what that cost you at the least. It never has the key.",
      "The key is removed from this browser when you press \"Remove key from this browser\" in Settings, when you sign out in it, and when you delete your account in it. Each of these removes every model key that this site keeps in the browser. When your sign-in runs out by itself, the key stays. If a key can't be removed, the site tells you. The browser may keep old data in files of its own for a while: to end a key for certain, delete it at MiniMax.",
      "No script from another address runs on our pages. But a browser extension that can read pages can read what you type into them, and so a key too.",
    ]);
  });

  it("never says that nothing can leave the browser, or that a key is safe", () => {
    expect(text).not.toMatch(/nothing (can|will) (ever )?leave|(completely|always|perfectly) safe|secure/i);
  });

  it("repeats what Settings says of the key: where it is, and the button that removes it", () => {
    const { test, lives } = ownKeyWords("MiniMax");
    expect(section("own-key")[1]).toContain(`When you press ${test},`);
    expect(section("own-key")[3]).toContain(`"${lives.remove}"`);
    expect(section("own-key")[1]).toContain(`"${/content: "([^"]*)"/.exec(source("lib/ownKey/testKey.ts"))![1]}"`);
  });

  it("tells of the backup that is made by hand, and that the logs can show where a report came from", () => {
    expect(section("logs")[0]).toBe(
      "The web server's log and the app's own log hold IP addresses and the pages asked for. They leave out the address of a secret link and of its preview picture. One exception: when a browser or a program sends something broken or much too large, the web server's log keeps the whole address, also that of a secret link. The web server's log also holds the browser name and the page or site that somebody came from, and the app's log notes each sign-in and each account deletion by account id, each report of a manga and its reason, each time the site owner hides a manga or shows it again, by the manga's number, and the steps of each reading and each drawing by its number. Both are kept for 14 days. So for 14 days the logs can show which IP address read or reported which manga, and when, also with a secret link. Nightly backups of the database and the stored files are kept for 7 days, on the same server. Before some large changes of the site we also make a backup by hand, and keep it until about two weeks after that change. All these backups hold the secret links of that moment too. Logs and backups are not sent anywhere else.",
    );
  });

  it("says a session is one sign-in, not one browser", () => {
    expect(section("keep")[1]).toMatch(/^Your sessions, one for each time you sign in\. A session holds your account id,/);
  });
});

describe("the Privacy page says what a link shows, to whom, and until when", () => {
  it("the whole of Share links: each sentence is a promise that the code must keep", () => {
    expect(section("share")).toEqual([
      "A public manga has a link that anybody can share, not only its maker. Everyone can open it, without an account. It opens the part of the manga that was shared, at its start or at one page, and everybody can read on from there. Search engines may find and list it.",
      "For a private manga of yours you can make a secret link. There is none until you press the button for it. Everybody who has the link can read the manga, without an account, and can pass the link on. It opens the part of the manga that you shared, as that part is when somebody opens it. But whoever has the link can get at the whole manga with it: also at its other parts, at earlier versions, and at pages and parts that you draw later.",
      "People with the link see the pages, the title, the author and your handle, the names of the sections that the manga has pages for, and under \"Sources\" the lines of each page and short notes on what it tells or was meant to tell. Each page also holds a short description of its pictures, for people who can't see them. They never see the PDF, or the rest of our notes on the book, such as our summary of it and what the manga leaves out.",
      "The manga still does not show in the feed. We keep no list of who opened the link. But the browsers that opened it have its address in their history. What our logs hold is described below.",
      "A secret link works until you turn it off, remove the manga or delete your account. It also ends when you make the manga public and then private again. In between, while the manga is public, the link still opens it, as its public link does. The site owner can make a public manga private too, and that ends its secret link as well. While the site owner hides a manga, its links don't open it for others; when it is shown again, they work again. When we have to put back a backup or an older version of the site, we end all secret links, and we may do so when some of them may have got out.",
      "A link that has ended never opens anything again. You can make a new one for the same manga, with another address. But what somebody has already seen may still be on their screen, or in a copy that they made, and a search engine can keep what it took of a manga while it was public. We can't take that back.",
      "Most chat apps and sites fetch a preview from us as soon as somebody sends or posts a link there: a picture and a few words. The preview shows the page that was shared, or page 1 of the part that was shared, with the title and the author that stand on the PDF's pages, the handle of the manga's maker and the number of pages. The preview of a secret link shows the same, always with page 1 of the part. So when you send a secret link, that app or site gets that page and the title of your private manga, and the link, which opens the rest. It can keep its own copy of the link and of the preview. We can't take that copy back, not even when the link is off, the manga is private or your account is deleted.",
      "We keep the secret link and the preview pictures on our server, with the manga. The link is deleted when it ends. The pictures are deleted when the manga is removed, or earlier to make room.",
      "WhatsApp, X, Telegram and Email in the share menu are only links. Nothing of those services is part of our pages, and they learn nothing before you press one. When you press one, your browser hands it the title and the link, a secret link too. \"More…\" hands the title and the link to the share menu of your device.",
      "The page of a secret link does not tell the site that you go to next where you come from, and it asks search engines not to list it.",
    ]);
  });

  it("names the buttons of the share menu as they are, and never says that a secret link is safe or that nobody else can see it", () => {
    expect(section("share")[8]).toContain(`${SHARE.whatsapp}, ${SHARE.x}, ${SHARE.telegram} and ${SHARE.email} in`);
    expect(section("share")[8]).toContain(`"${SHARE.more}" hands`);
    expect(section("share").join(" ")).not.toMatch(/nobody else|only you can|anonymous/i);
  });

  it("no other sentence of the page still says that a private manga is for its maker and the site owner alone", () => {
    expect(text).not.toContain("only by their maker and the site owner");
    expect(KEEP_PRIVATE.onLink).toContain("people with the link"); // the switch on the manga's page says the same
  });

  it("names those who get a link among those who see data, and asks for no secret link in a public issue", () => {
    expect(section("others")[2]).toBe("The chat app or the site where somebody sends or posts a link to a manga: it gets the link and a preview of the manga (see \"Share links\" above).");
    expect(section("questions")[0]).toContain("so do not post private details or a secret link there.");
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
