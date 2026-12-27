import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canShare } from "@/components/share/ShareButton";
import { FEATURES } from "./features";
import { isMember, makingKnown } from "./me";
import type { MeUser } from "./api";
import { GUEST_FREE_PAGES, MODEL_KEY, SIGN_IN, UPLOAD_TOLD, makeLater, queueKept, queueLine, signInWords, usedUpLine, whatHappensNext } from "./words";

const USER: MeUser = { id: "u1", name: "Sample Writer", handle: "writer", email: "writer@example.test", role: "member", default_visibility: "public", welcomed: true, handle_can_change_on: null };

describe("the words of sign-in follow what the server says about making", () => {
  const today = { title: SIGN_IN.title, body: SIGN_IN.body, free: null };
  it("today's words while making is closed and while nobody has said (loading, or no answer)", () => {
    expect(signInWords("owner", FEATURES)).toEqual(today);
    expect(signInWords(null, FEATURES)).toEqual(today);
    expect(today.body).toBe("Sign in to keep your own shelf of manga.");
  });
  it("making is open: make your own, and the free pages; Save is not named while it is off", () => {
    expect(signInWords("open", { ...FEATURES, feed: false })).toEqual({
      title: "Sign in to make your own manga",
      body: "Sign in to keep your own shelf and make your own manga.",
      free: "You get 10 free manga pages.",
    });
  });
  it("Save is named when it is on. Share never is: a guest shares a public manga without an account", () => {
    expect(signInWords("open", FEATURES).body).toBe("Sign in to save manga to your shelf and make your own.");
    expect(canShare({ visibility: "public", mine: false, undrawn: false, hidden: false })).toBe(true);
    for (const making of ["open", "owner", null] as const) for (const reason of ["save", undefined] as const) expect(JSON.stringify(signInWords(making, FEATURES, reason))).not.toMatch(/share/i);
  });
  it("a sign-in that began with Save says so, and names making and the free pages only when making is open", () => {
    const on = { ...FEATURES, feed: true };
    for (const making of ["owner", null] as const) expect(signInWords(making, on, "save")).toEqual({ title: "Sign in to save", body: "Sign in to save manga to your shelf.", free: null });
    for (const feed of [true, false]) {
      expect(signInWords("open", { ...on, feed }, "save")).toEqual({ title: "Sign in to save", body: "Sign in to save manga to your shelf and make your own.", free: "You get 10 free manga pages." });
    }
  });
  it("the number for a guest is the server's own setting", () => {
    const settings = readFileSync(new URL("../../backend/app/settings.py", import.meta.url), "utf8");
    expect(Number(/free_pages_per_account: int = (\d+)/.exec(settings)?.[1])).toBe(GUEST_FREE_PAGES);
  });
});

describe("making is known only from a ready answer", () => {
  it("loading and offline say nothing; ready says what the server said", () => {
    expect(makingKnown({ status: "loading", making: "open" })).toBeNull();
    expect(makingKnown({ status: "offline", making: "open" })).toBeNull();
    expect(makingKnown({ status: "ready", making: "open" })).toBe("open");
    expect(makingKnown({ status: "ready", making: "owner" })).toBe("owner");
  });
  it("a member is a signed-in person who does not run the site", () => {
    expect(isMember({ status: "ready", user: USER })).toBe(true);
    expect(isMember({ status: "ready", user: { ...USER, role: "owner" } })).toBe(false);
    expect(isMember({ status: "ready", user: null })).toBe(false);
    expect(isMember({ status: "offline", user: USER })).toBe(false);
  });
});

describe("a person who cannot make manga", () => {
  it("is told that making is closed when the server says so, else that it opens soon", () => {
    expect(makeLater("owner")).toEqual({ title: "Making new manga is closed right now.", line: "Until it opens, read the public manga." });
    for (const m of ["open", null] as const) expect(makeLater(m)).toEqual({ title: "Making your own manga opens soon.", line: "Until then, read the public manga in the feed." });
  });
});

describe("before a member chooses a PDF", () => {
  it("says what is sent, when, and what is kept, exactly", () => {
    expect(UPLOAD_TOLD).toEqual({
      sent: "Nothing of your PDF goes to MiniMax, an AI service, until you press Generate. Then it gets the text of your PDF and pictures of its drawn pages.",
      kept: "If you remove a book after MiniMax has made reading notes from it, we keep it without your account on it. Nobody can open it on the site.",
    });
  });
  it("no free page left: the number is the server's", () => {
    expect(usedUpLine(10)).toBe("You used your 10 free pages, so a new book can't be drawn.");
    expect(usedUpLine(1)).toBe("You used your 1 free page, so a new book can't be drawn.");
  });
  it("what happens next: a member pays nothing, so the estimate is pages and time; with no page left nothing is estimated or drawn", () => {
    expect(whatHappensNext(false, false)[1].soft).toBe("Pages, time and cost, before anything is drawn.");
    expect(whatHappensNext(true, false)[1].soft).toBe("Pages and time, before anything is drawn.");
    expect(whatHappensNext(true, true).map((n) => n.bold)).toEqual(["We read your PDF"]);
  });
});

describe("Model and key", () => {
  it("says whose key draws, and what comes after only when own keys exist", () => {
    expect(MODEL_KEY).toEqual({ title: "Model and key", ours: "Free pages are drawn with our key.", own: "When they run out, add your own key to keep drawing." });
  });
});

describe("the line of a member's manga, for the site owner", () => {
  it("speaks of the manga, not of 'yours'", () => {
    expect(queueLine({ ahead: 2, closed: false }, false)).toBe("In line: 2 books ahead of it.");
    expect(queueLine({ ahead: 0, closed: false }, false)).toBe("In line. This one is next.");
    expect(queueLine({ ahead: 2, closed: true }, false)).toBe("Making new manga is closed right now.");
    expect(queueKept(false)).toBe("Its place is kept.");
  });
  it("its maker reads what they always read", () => {
    expect(queueLine({ ahead: 2, closed: false })).toBe("In line: 2 books ahead of yours.");
    expect(queueLine({ ahead: 0, closed: false })).toBe("In line. Yours is next.");
    expect(queueKept(true)).toBe("You can close this page. Your place is kept.");
  });
});
