import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MeUser } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import type { Features } from "@/lib/features";
import { MeContext } from "@/lib/me";
import type { MeState } from "@/lib/me";
import { APP_VERSION } from "@/lib/version";
import { ACCOUNT } from "@/lib/words";
import { SignOutRow } from "./AccountPanel";
import { SettingsScreen } from "./SettingsScreen";

const person: MeUser = { id: "u1", name: "Sample Reader", handle: "sample", email: "reader@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null };
const GUEST: MeState = { status: "ready", user: null, signup: "owner", google: true, canMake: false, making: "owner", canDelete: false, refresh: async () => {} };
const LOADING: MeState = { ...GUEST, status: "loading" };
const OFFLINE: MeState = { ...GUEST, status: "offline" };

/** Settings as a person sees it. Without `me`, the page is still loading who is signed in (the context's own default). */
const html = (features: Features = FEATURES, me?: MeState) => {
  const screen = createElement(SettingsScreen, { features });
  return renderToStaticMarkup(me ? createElement(MeContext.Provider, { value: me }, screen) : screen).replace(/&#x27;/g, "'");
};
const OFF: Features = { ...FEATURES, accounts: false };

describe("SettingsScreen", () => {
  it("has one h1, a labelled Contents with four links, and four chapters in order (accounts off)", () => {
    const h = html(OFF);
    expect(h.match(/<h1/g)).toHaveLength(1);
    expect(h).toContain('<nav aria-label="Contents"');
    for (const id of ["reading", "look", "drawing", "about"]) {
      expect(h).toContain(`href="#${id}"`);
      expect(h).toContain(`<section id="${id}"`);
    }
    const order = ["#reading", "#look", "#drawing", "#about"].map((a) => h.indexOf(`href="${a}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("shows no Privacy and no Account while accounts are off, whoever is signed in", () => {
    for (const me of [undefined, GUEST, { ...GUEST, user: person }]) {
      const h = html(OFF, me);
      expect(h).not.toContain('href="#privacy"');
      expect(h).not.toContain('href="#account"');
    }
  });

  it("numbers what it shows in order, in the contents and on the labels, for each state", () => {
    const labels = (h: string) => [...h.matchAll(/<span class="[^"]*">(\d\d)<\/span><h2 id="(\w+)-title"/g)].map((m) => `${m[1]} ${m[2]}`);
    const nums = (h: string) => [...h.matchAll(/<span class="[^"]*tocNum[^"]*">(\d\d)<\/span>/g)].map((m) => m[1]);
    const four = ["01 reading", "02 look", "03 drawing", "04 about"];
    expect(labels(html(OFF))).toEqual(four);
    expect(nums(html(OFF))).toEqual(["01", "02", "03", "04"]);
    // a guest, or a page the server did not answer for: Account (it is also the phone's way in), no Privacy, and no Drawing (nobody who cannot make is offered it)
    for (const me of [GUEST, OFFLINE]) {
      expect(labels(html(FEATURES, me))).toEqual(["01 reading", "02 look", "03 account", "04 about"]);
      expect(nums(html(FEATURES, me))).toEqual(["01", "02", "03", "04"]);
    }
    // a member: Privacy and Account, no Drawing
    const five = html(FEATURES, { ...GUEST, user: person });
    expect(labels(five)).toEqual(["01 reading", "02 look", "03 privacy", "04 account", "05 about"]);
    expect(nums(five)).toEqual(["01", "02", "03", "04", "05"]);
    // the site owner: Drawing and Reports, and no Model and key (they have no free pages)
    const owners = html(FEATURES, { ...GUEST, user: { ...person, role: "owner" }, canMake: true });
    expect(labels(owners)).toEqual(["01 reading", "02 look", "03 privacy", "04 drawing", "05 account", "06 about", "07 reports"]);
    expect(nums(owners)).toEqual(["01", "02", "03", "04", "05", "06", "07"]);
    // a member who can make: all seven, Model and key after Drawing
    const seven = html(FEATURES, { ...GUEST, user: person, canMake: true, making: "open" });
    expect(labels(seven)).toEqual(["01 reading", "02 look", "03 privacy", "04 drawing", "05 model", "06 account", "07 about"]);
    expect(seven).toContain('href="#model"');
    expect(seven).toMatch(/<h2 id="model-title"[^>]*>Model and key<\/h2>/);
  });

  it("does not show a release line under the version", () => {
    expect(html()).not.toMatch(/was released/);
  });

  it("holds the choices that work today: theme radios, reading radios, the plan review switch", () => {
    const h = html(OFF);
    expect(h).toContain("Use the system setting");
    expect(h).toContain("A whole page");
    expect(h).toContain("Panel by panel, scrolling");
    expect(h.match(/role="switch"/g)).toHaveLength(1);
    expect(h).toContain("Review the plan before drawing");
    expect(h.match(/<fieldset/g)).toHaveLength(2);
  });

  it("shows the version from the one source the rail uses, and the privacy text", () => {
    const h = html(FEATURES, { ...GUEST, user: { ...person, role: "owner" }, canMake: true });
    expect(h).toContain(`PanelSummary ${APP_VERSION}`);
    expect(h).toContain("What leaves your computer");
    expect(h).toContain("go to MiniMax");
  });

  it("offers no sign-in, key or account words while accounts are off", () => {
    expect(html(OFF)).not.toMatch(/Sign in|Model and key|Delete account|own key/i);
  });
});

describe("a member who may make is not the site owner", () => {
  const h = () => html(FEATURES, { ...GUEST, user: person, canMake: true, making: "open" });

  it("has Drawing with the review-plan switch", () => {
    const drawing = h().slice(h().indexOf('<section id="drawing"'), h().indexOf('<section id="account"'));
    expect(drawing.match(/role="switch"/g)).toHaveLength(1);
    expect(drawing).toContain("Review the plan before drawing");
  });

  it("has no server status, no models, no cost of the server and no word of your computer", () => {
    for (const words of ["Server status", "Models for each step", "Costs are counted at MiniMax-M3's prices. MiniMax-M3.1 Flash costs half of that or less. They are not a bill.", "What leaves your computer"]) expect(h()).not.toContain(words);
    expect(h()).toContain("About PanelSummary");
  });

  it("the site owner has all of them", () => {
    const own = html(FEATURES, { ...GUEST, user: { ...person, role: "owner" }, canMake: true });
    for (const words of ["Server status", "Models for each step", "Costs are counted at MiniMax-M3's prices. MiniMax-M3.1 Flash costs half of that or less. They are not a bill.", "What leaves your computer"]) expect(own).toContain(words);
  });
});

describe("Account chapter", () => {
  const account = (h: string) => h.slice(h.indexOf('<section id="account"'), h.indexOf("</section>", h.indexOf('<section id="account"')));

  it("is only the title while the server did not answer (nobody is shown as signed in)", () => {
    for (const me of [OFFLINE, { ...OFFLINE, user: person }]) {
      const h = html(FEATURES, me);
      const a = account(h);
      expect(a, String(me?.status)).toContain("Account");
      expect(a).not.toMatch(/Continue with Google|only the owner|not set up|Sign out|Display name|Sign in to keep/);
      expect(h).not.toContain('href="#privacy"');
    }
  });

  it("tells a guest in owner mode that only the owner can sign in, with the Google button", () => {
    const a = account(html(FEATURES, GUEST));
    expect(a).toContain("For now only the owner of this site can sign in.");
    expect(a).toContain("Continue with Google");
    expect(a).toContain("next=%2Fsettings");
    expect(a).not.toContain("Sign in to keep your own shelf of manga.");
  });

  it("Account, a guest while making is open to all: what the sign-in dialog says, the free pages too", () => {
    const a = account(html(FEATURES, { ...GUEST, signup: "open", making: "open" }));
    expect(a).toContain("Sign in to save manga to your shelf and make your own. <b>You get 10 free manga pages.</b>");
    for (const me of [{ ...GUEST, signup: "open" as const }, { ...GUEST, signup: "owner" as const, making: "open" as const }]) expect(account(html(FEATURES, me))).not.toMatch(/free/i);
  });
  it("gives a guest in open mode the sign-in line and the Google button", () => {
    const a = account(html(FEATURES, { ...GUEST, signup: "open" }));
    expect(a).toContain("Sign in to keep your own shelf of manga.");
    expect(a).toContain("Continue with Google");
    expect(a).not.toContain("only the owner");
  });

  it("says sign-in is not set up, and shows no button, when Google is not set up", () => {
    const a = account(html(FEATURES, { ...GUEST, google: false, signup: "open" }));
    expect(a).toContain("Sign-in is not set up on this server.");
    expect(a).not.toContain("Continue with Google");
    expect(a).not.toContain("only the owner");
  });

  it("shows a signed-in person their name, handle, email, sign-in method and Sign out", () => {
    const a = account(html(FEATURES, { ...GUEST, user: person }));
    expect(a).toContain("Display name");
    expect(a).toMatch(/<input[^>]*value="Sample Reader"/);
    expect(a).toContain(">@</span>");
    expect(a).toMatch(/<input[^>]*value="sample"/);
    expect(a).toContain("Save handle");
    expect(a).toContain("reader@example.test");
    expect(a).toContain("Sign-in method");
    expect(a).toContain("Google");
    expect(a).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Sign out<\/span><\/button>/);
    expect(a).not.toMatch(/Change photo|Delete account|Continue with Google|only the owner/);
    expect(a).not.toContain("You can change your handle again");
  });

  it("gives only the handle field the no-capital, no-spelling-help settings", () => {
    const a = account(html(FEATURES, { ...GUEST, user: person }));
    const inputs = [...a.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).toContain('value="Sample Reader"');
    expect(inputs[0]).not.toMatch(/autoCapitalize|autoCorrect|spellCheck/i);
    expect(inputs[1]).toContain('autoCapitalize="none"');
    expect(inputs[1]).toContain('spellCheck="false"');
  });

  it("turns Save handle off, with the date written beside it, while the 30 days have not passed", () => {
    const a = account(html(FEATURES, { ...GUEST, user: { ...person, handle_can_change_on: "2027-01-18" } }));
    expect(a).toContain("You can change your handle again on 18 January 2027.");
    expect(a).toMatch(/<button[^>]*aria-disabled="true"[^>]*>(?:(?!<\/button>).)*<span>Save handle<\/span>/);
    expect(a).toMatch(/<input[^>]*disabled=""[^>]*value="sample"|<input[^>]*value="sample"[^>]*disabled=""/);
  });

  it("has no orange button on the page", () => {
    const h = html(FEATURES, { ...GUEST, user: person });
    expect(h).not.toMatch(/<button[^>]*primary/);
  });
});

describe("Privacy chapter", () => {
  const privacy = (h: string) => h.slice(h.indexOf('<section id="privacy"'), h.indexOf("</section>", h.indexOf('<section id="privacy"')));

  it("is there only for a signed-in person", () => {
    expect(html(FEATURES, GUEST)).not.toContain('id="privacy"');
    expect(html(FEATURES)).not.toContain('id="privacy"');
    expect(html(FEATURES, { ...GUEST, user: person })).toContain('<section id="privacy"');
  });

  it("holds the switch New manga are public, on when the default is public, with the hint", () => {
    const on = privacy(html(FEATURES, { ...GUEST, user: person }));
    expect(on).toContain("New manga are public");
    expect(on).toMatch(/role="switch"[^>]*checked=""|checked=""[^>]*role="switch"/);
    expect(on).toContain("Public manga show in the feed with your handle. Each manga also has its own Keep private switch.");
    const off = privacy(html(FEATURES, { ...GUEST, user: { ...person, default_visibility: "private" } }));
    expect(off).not.toMatch(/checked=""/);
  });
});

describe("Settings for a hosted site: what each person sees", () => {
  const MEMBER: MeState = { ...GUEST, user: person, canDelete: true };
  const OWNER_USER: MeUser = { ...person, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" };
  const OWNER: MeState = { ...GUEST, user: OWNER_USER, canMake: true, canDelete: false };
  const account = (h: string) => h.slice(h.indexOf('<section id="account"'), h.indexOf("</section>", h.indexOf('<section id="account"')));

  it("the lede and About speak for a server that is not this computer", () => {
    for (const me of [GUEST, MEMBER, OWNER]) {
      const h = html(FEATURES, me);
      expect(h).toContain(me.user ? "Your reading settings, your privacy and your account." : "Your reading settings, and how to sign in.");
      expect(h).toContain("The book text and a preview of each page go to MiniMax to make the manga.");
      expect(h).toContain("On the PanelSummary server.");
      expect(h).not.toMatch(/How this copy|On your computer|MongoDB|api\.minimax\.io|your own PanelSummary server/);
    }
  });

  it("About says About PanelSummary and shows no cost line to a guest, a member, and when the server did not answer", () => {
    for (const me of [GUEST, MEMBER, OFFLINE]) {
      const h = html(FEATURES, me);
      const about = h.slice(h.indexOf('<section id="about"'));
      expect(about, String(me?.status)).toContain(">About PanelSummary<");
      expect(about).not.toContain("What leaves your computer");
      expect(about).not.toContain("MiniMax-M3");
      expect(about).not.toContain(">Cost<");
    }
    expect(html(FEATURES, GUEST)).not.toContain("how privacy");
  });

  it("the maker's About is unchanged: What leaves your computer, and the cost line", () => {
    const h = html(FEATURES, OWNER);
    const about = h.slice(h.indexOf('<section id="about"'));
    expect(about).toContain(">What leaves your computer<");
    expect(about).not.toContain(">About PanelSummary<");
    expect(about).toContain(">Cost<");
    expect(about).toContain("MiniMax-M3");
  });

  it("a guest's lede does not talk about privacy settings they do not have", () => {
    expect(html(FEATURES, GUEST)).not.toMatch(/your privacy/);
    expect(html(FEATURES, MEMBER)).toContain("your privacy");
  });

  it("a member and a guest do not see Server status or Models for each step", () => {
    for (const me of [GUEST, MEMBER]) {
      const h = html(FEATURES, me);
      expect(h).not.toContain("Server status");
      expect(h).not.toContain("Models for each step");
      expect(h).not.toMatch(/Job runner|Drawing service|Change models/);
      // the plan review choice is the maker's alone: it is not offered here
      expect(h).not.toContain("Review the plan before drawing");
    }
  });

  it("the Drawing chapter (the plan review switch) is the maker's: a guest and a member do not see it, the owner does", () => {
    for (const me of [GUEST, MEMBER]) {
      const h = html(FEATURES, me);
      expect(h).not.toContain("Review the plan before drawing");
      expect(h).not.toContain('href="#drawing"');
      expect(h).not.toContain('<section id="drawing"');
      expect(h).not.toContain("Saved");
    }
    const o = html(FEATURES, OWNER);
    expect(o).toContain("Review the plan before drawing");
    expect(o).toContain('href="#drawing"');
    expect(o).toContain('<section id="drawing"');
  });

  it("the owner sees both", () => {
    const h = html(FEATURES, OWNER);
    expect(h).toContain("Server status");
    expect(h).toContain("Models for each step");
  });

  it("a member has Delete account…, the owner has the line instead of the button", () => {
    const m = account(html(FEATURES, MEMBER));
    expect(m).toMatch(/<button[^>]*>(?:(?!<\/button>).)*<span>Delete account…<\/span><\/button>/);
    expect(m).not.toContain("The owner account can't be deleted here.");
    const o = account(html(FEATURES, OWNER));
    expect(o).not.toContain("Delete account");
    expect(o).toContain("The owner account can't be deleted here.");
  });

  it("a member who holds the sample has no button and is told why", () => {
    const held = account(html(FEATURES, { ...GUEST, user: person, canDelete: false }));
    expect(held).not.toContain("Delete account");
    expect(held).toContain(ACCOUNT.sampleCantDelete);
    expect(held).not.toContain("The owner account can't be deleted here.");
  });

  it("a guest has neither the button nor the line, and the dialog is not on the page until it is asked for", () => {
    const g = account(html(FEATURES, GUEST));
    expect(g).not.toMatch(/Delete account|can't be deleted/);
    expect(html(FEATURES, MEMBER)).not.toContain("Delete your account?");
  });
});

describe("Settings while we ask who this is", () => {
  const OWNER_USER: MeUser = { ...person, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" };
  const CHAPTER_TITLES = ["Reading", "Look", "Privacy", "Drawing", "Account", "About"];

  it("is a skeleton: busy, marked, one Loading line, and not one chapter, link, control or word that depends on the person", () => {
    for (const me of [undefined, LOADING, { ...LOADING, user: person }]) {
      const h = html(FEATURES, me);
      expect(h, String(me?.status)).toContain('aria-busy="true"');
      expect(h).toContain('data-skeleton="settings"');
      expect(h).toContain(">Settings</h1>");
      expect(h).toMatch(/role="status"[^>]*>Loading</);
      expect(h).not.toContain("<section");
      expect(h).not.toContain("<a ");
      expect(h).not.toMatch(/<(input|button|fieldset)/);
      for (const t of CHAPTER_TITLES) expect(h, t).not.toContain(`>${t}<`);
      expect(h).not.toMatch(/Sign in|Sign out|Continue with Google|Contents|Your reading settings/);
    }
  });

  it("the strip of the skeleton is a hidden shape, not links", () => {
    const h = html(FEATURES, LOADING);
    const strip = h.slice(h.indexOf('data-skeleton-strip'), h.indexOf('data-skeleton-strip') + 400);
    expect(strip).toContain('aria-hidden="true"');
    expect(h).not.toContain("<nav");
  });

  it("is a page of its own while accounts are off: nobody has to be asked, the chapters are the same for everyone", () => {
    const h = html(OFF, LOADING);
    expect(h).not.toContain("aria-busy");
    expect(h).toContain('<section id="drawing"');
  });

  it("offline draws the guest's chapters at once, with no busy mark", () => {
    const h = html(FEATURES, OFFLINE);
    expect(h).not.toContain("aria-busy");
    expect(h).not.toContain("data-skeleton");
    for (const id of ["reading", "look", "account", "about"]) expect(h).toContain(`<section id="${id}"`);
    for (const id of ["privacy", "drawing"]) expect(h).not.toContain(`<section id="${id}"`);
  });

  it("the person who can make has Privacy, Drawing, Account and About in the very first render", () => {
    const h = html(FEATURES, { ...GUEST, user: OWNER_USER, canMake: true });
    expect(h).not.toContain("aria-busy");
    for (const id of ["privacy", "drawing", "account", "about"]) expect(h).toContain(`<section id="${id}"`);
  });

  it("a signed-in person's Account holds the sign-out problem slot (empty), a guest's has none", () => {
    for (const user of [person, OWNER_USER]) {
      const h = html(FEATURES, { ...GUEST, user, canMake: user.role === "owner" });
      expect(h).toMatch(/<p[^>]*data-slot="sign-out-problem"[^>]*><\/p>/);
      expect(h).not.toContain('role="alert"');
    }
    expect(html(FEATURES, GUEST)).not.toContain("sign-out-problem");
  });
});

describe("Privacy: the place of the line under the switch", () => {
  it("is held by an invisible copy of the longest line it can say, so a failed save moves nothing", () => {
    const h = html(FEATURES, { ...GUEST, user: person });
    const box = h.slice(h.indexOf('<section id="privacy"'), h.indexOf('<section id="account"'));
    const copy = box.match(/<span [^>]*data-reserve="privacy-line"[^>]*>([\s\S]*?)<\/span>/);
    expect(copy?.[0]).toContain('aria-hidden="true"');
    expect(copy?.[1]).toBe("We could not tell whether this was saved. Load this page again to see.");
    expect(box).not.toContain('role="alert"');
  });
});

describe("Sign out row: the place of the problem", () => {
  const row = (error: string | null, busy = false) => renderToStaticMarkup(createElement(SignOutRow, { busy, error, onSignOut: () => undefined }));
  const slot = (h: string) => h.match(/<p [^>]*data-slot="sign-out-problem"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";

  it("is there before any failure, empty, with no alert role", () => {
    expect(slot(row(null))).toMatch(/^<p [^>]*><\/p>$/);
    expect(slot(row(null))).not.toContain("role=");
  });

  it("after a failure it is the same place, now an alert with the words", () => {
    const h = row(ACCOUNT.signOutFailed);
    expect(slot(h)).toContain('role="alert"');
    expect(slot(h)).toContain(ACCOUNT.signOutFailed);
    expect(h.match(/data-slot="sign-out-problem"/g)).toHaveLength(1);
    expect(h.indexOf("Sign out")).toBeLessThan(h.indexOf('data-slot="sign-out-problem"'));
  });

  it("the button is off while the sign-out runs", () => {
    expect(row(null, true)).toMatch(/<button[^>]*aria-disabled="true"|<button[^>]*disabled/);
  });
});

describe("About links the Privacy page (the phone's way to it: the rail foot is not on a phone)", () => {
  const OWNER_USER: MeUser = { ...person, name: "Sample Owner", handle: "sample_owner", email: "owner@example.test", role: "owner" };
  const about = (h: string) => h.slice(h.indexOf('<section id="about"'), h.indexOf("</section>", h.indexOf('<section id="about"')));
  const privacyLinks = (h: string) =>
    [...h.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].filter((m) => /\bhref="\/privacy"/.test(m[1])).map((m) => ({ attrs: m[1], name: m[2].replace(/<[^>]+>/g, "").trim() }));

  it("for a guest, a member, the site owner, when the server did not answer, and with accounts off", () => {
    const cases: [string, Features, MeState | undefined][] = [
      ["guest", FEATURES, GUEST],
      ["member", FEATURES, { ...GUEST, user: person, canDelete: true }],
      ["owner", FEATURES, { ...GUEST, user: OWNER_USER, canMake: true }],
      ["offline", FEATURES, OFFLINE],
      ["accounts off", OFF, undefined],
    ];
    for (const [who, features, me] of cases) {
      const h = html(features, me);
      const links = privacyLinks(about(h));
      expect(links, who).toHaveLength(1);
      expect(links[0].name, who).toBe("Privacy");
      expect(links[0].attrs, who).not.toContain("aria-label");
      // the one link to the page on the screen; the Privacy chapter of a signed-in person is "#privacy", another place
      expect(privacyLinks(h), who).toHaveLength(1);
    }
  });

  it("stands under the GitHub link, in the first part of About", () => {
    const a = about(html(FEATURES, GUEST));
    expect(a.indexOf('href="/privacy"')).toBeGreaterThan(a.indexOf("github.com/Legend101Zz/PanelSummary"));
    expect(a.indexOf('href="/privacy"')).toBeLessThan(a.indexOf(">About PanelSummary<"));
  });
});

describe("Account when nobody can say who is signed in (GET /auth/me failed)", () => {
  const h = html(FEATURES, OFFLINE);
  const account = h.slice(h.indexOf('<section id="account"'), h.indexOf("</section>", h.indexOf('<section id="account"')));
  it("shows the offline line and Try again, not an empty chapter, and nothing of a person or of signing in", () => {
    expect(account).toContain("Can't reach PanelSummary. Try again in a minute.");
    expect(account.match(/<button[^>]*>(?:(?!<\/button>).)*Try again/g)).toHaveLength(1);
    expect(account).not.toMatch(/<input|Sign out|auth\/google/);
    expect(account).not.toMatch(/<button[^>]*primary/);
  });
});

describe("the Account chapter", () => {
  it("asks isSiteOwner whether the person runs the site, not the role itself", () => {
    const src = readFileSync(new URL("./AccountPanel.tsx", import.meta.url), "utf8");
    expect(src).toContain("isSiteOwner(");
    expect(src).not.toMatch(/\.role\b/);
  });
  it("gives the delete dialog the other dialogs' exit: it stays mounted while it leaves", () => {
    const src = readFileSync(new URL("./AccountPanel.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/usePresence\(open\)/);
    expect(src).toMatch(/closing=\{closing\}/);
  });
  it("makes each opening a new dialog, so one opened again during its exit has no old text or error", () => {
    const src = readFileSync(new URL("./AccountPanel.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/<DeleteAccountDialog key=\{opening\}/);
    expect(src).toMatch(/setOpening\(\(n\) => n \+ 1\)/);
  });
});

describe("About has the first-visit film", () => {
  const buttons = (me: MeState) => {
    const h = html(FEATURES, me);
    const about = h.slice(h.indexOf('<section id="about"'), h.indexOf("</section>", h.indexOf('<section id="about"')));
    return (about.match(/<button[^>]*><span>Watch the intro<\/span><\/button>/g) ?? []).length;
  };
  it("for whoever can make a manga here, or could after signing in", () => {
    for (const me of [{ ...GUEST, signup: "open", making: "open" }, { ...GUEST, user: person, canMake: true }] as MeState[]) expect(buttons(me)).toBe(1);
  });
  it("not while the site does not let them, for the film ends with \"Add a PDF\", nor when the server did not answer", () => {
    for (const me of [GUEST, { ...GUEST, signup: "open" }, { ...GUEST, user: person }, OFFLINE] as MeState[]) expect(buttons(me)).toBe(0);
  });
});
